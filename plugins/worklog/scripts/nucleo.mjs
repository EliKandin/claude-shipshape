// Núcleo de la bitácora: lo que necesitan tanto el registro del día como la coordinación entre
// sesiones. Rutas de los datos, proyecto (a qué repo pertenece una carpeta), sesiones (registro, rol,
// si siguen vivas), archivos que tocó cada una, su nota y los cambios sin commitear del repo.
//
// Los datos van a ~/.claude/bitacora/ (fuera de los repos y fuera de la carpeta del plugin, así
// sobreviven a sus actualizaciones).

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------------------------
// Rutas base

export const RAIZ = path.join(os.homedir(), '.claude', 'bitacora');
const DATOS = path.join(RAIZ, 'datos');
const CACHE = path.join(RAIZ, 'cache');
export const ERRORES = path.join(RAIZ, 'errores.log');
// El script de entrada (el que corren los hooks y el comando `bitacora`).
const SCRIPT = fileURLToPath(new URL('./bitacora.mjs', import.meta.url));

// ---------------------------------------------------------------------------------------------
// Utilidades generales

export const ahora = () => new Date().toISOString();
export const horaCorta = (iso) => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
// Día local (AAAA-MM-DD) de un momento: los días se cuentan en la zona horaria de la máquina.
export const fechaLocal = (iso = ahora()) => new Date(iso).toLocaleDateString('sv-SE');
export const fechaValida = (valor) => typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valor) && !Number.isNaN(Date.parse(valor));

// Clave de comparación de una ruta: barras normales y minúsculas (Windows no distingue mayúsculas).
export const claveRuta = (p) => path.resolve(p).replace(/\\/g, '/').toLowerCase();
export const conBarras = (ruta) => ruta.replace(/\\/g, '/');

export function leerJson(archivo, porDefecto = null) {
  try {
    return JSON.parse(fs.readFileSync(archivo, 'utf8'));
  } catch {
    return porDefecto;
  }
}

// Escribe un JSON entero de una vez (archivo temporal + renombrar) para que nadie lea uno a medias.
export function escribirJson(archivo, datos) {
  fs.mkdirSync(path.dirname(archivo), { recursive: true });
  const temporal = `${archivo}.${process.pid}.tmp`;
  fs.writeFileSync(temporal, JSON.stringify(datos, null, 1));
  fs.renameSync(temporal, archivo);
}

export function anotarError(error) {
  try {
    fs.mkdirSync(RAIZ, { recursive: true });
    fs.appendFileSync(ERRORES, `${ahora()} ${error?.stack || error}\n`);
  } catch {
    // Si ni siquiera se puede anotar el error, no hay nada más que hacer.
  }
}

export function git(carpeta, ...argumentos) {
  return execFileSync('git', ['-C', carpeta, ...argumentos], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
}

// Un número de proceso existe si se le puede "mandar" la señal 0 (no hace nada, sólo comprueba).
function existeProceso(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// ---------------------------------------------------------------------------------------------
// Identidad de un proceso: su número más la hora en que arrancó
//
// El número solo no alcanza: Windows reusa los números de proceso enseguida, y cualquier programa
// puede recibir el de una sesión que ya terminó. Dos procesos con el mismo número tienen distinta
// hora de arranque, así que número + hora identifican a uno solo.
//
// Leer la hora de arranque de otro proceso cuesta (en Windows, una consulta de PowerShell de ~0,3 s),
// así que se hace sólo si el número existe, una sola consulta para todos los que hagan falta y una vez
// por proceso del script, con una caché corta en disco para los eventos seguidos.

// No se pudo saber la hora (sin permiso, o falló la consulta): se decide sólo por el número.
const DESCONOCIDO = 'desconocido';
const ARCHIVO_PROCESOS = path.join(CACHE, 'procesos.json');
// Cuánto vale una hora leída por otro evento. Es la única ventana en la que un número recién reusado
// todavía puede pasar por el proceso anterior.
const VIGENCIA_CACHE_MS = 10000;
// Lo ya averiguado en este proceso del script: número -> hora, DESCONOCIDO o null (ya no existe).
const iniciosLeidos = new Map();
// Números de proceso de los registros leídos: se consultan todos juntos (ver todasLasSesiones).
const pidsConocidos = new Set();

// Pregunta al sistema la hora de arranque de varios procesos de una vez. Devuelve número -> hora
// (texto opaco: sólo se compara con otro sacado igual), DESCONOCIDO, o null si el proceso ya no existe.
function consultarInicios(pids) {
  const resultado = new Map(pids.map((pid) => [pid, null]));
  try {
    if (process.platform === 'win32') {
      // Hora en formato FILETIME (UTC), el mismo que usa Claude Code en su archivo de cada proceso.
      const comando =
        `Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | ForEach-Object { $p = $_; ` +
        `try { '{0} {1}' -f $p.Id, $p.StartTime.ToFileTimeUtc() } catch { '{0} ?' -f $p.Id } }`;
      const salida = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', comando], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        timeout: 5000,
      });
      for (const linea of salida.split(/\r?\n/)) {
        const [pid, inicio] = linea.trim().split(' ');
        if (resultado.has(Number(pid))) resultado.set(Number(pid), inicio === '?' ? DESCONOCIDO : inicio);
      }
    } else {
      let salida;
      try {
        salida = execFileSync('ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
      } catch (error) {
        // `ps` sale con error si alguno no existe, pero igual lista los que sí.
        if (typeof error.stdout !== 'string' || error.status == null) throw error;
        salida = error.stdout;
      }
      for (const linea of salida.split('\n')) {
        const [, pid, inicio] = linea.trim().match(/^(\d+)\s+(.+)$/) || [];
        if (pid && resultado.has(Number(pid))) resultado.set(Number(pid), inicio);
      }
    }
  } catch (error) {
    anotarError(error);
    for (const pid of pids) resultado.set(pid, DESCONOCIDO);
  }
  return resultado;
}

// La hora de arranque del proceso de Claude Code que corre este script, según el archivo que Claude
// Code mantiene de cada proceso suyo (~/.claude/sessions/<número>.json, campo procStart). Es gratis y
// confiable: ese proceso existe (nos está corriendo) y su archivo lo escribe él al arrancar. Sólo en
// Windows, donde está comprobado que usa el mismo formato que la consulta. null si no está.
function inicioSegunClaudeCode(pid) {
  if (process.platform !== 'win32' || pid !== Number(process.env.CLAUDE_PID)) return null;
  const carpeta = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const datos = leerJson(path.join(carpeta, 'sessions', `${pid}.json`));
  return datos?.pid === pid && /^\d+$/.test(String(datos.procStart ?? '')) ? String(datos.procStart) : null;
}

// La hora de arranque del proceso con ese número (null si no existe). `fresca`: sin la caché en
// disco (para registrar una sesión: la hora guardada tiene que ser la del proceso de ahora).
function inicioDeProceso(pid, { fresca = false } = {}) {
  if (!existeProceso(pid)) return null;
  const propia = inicioSegunClaudeCode(pid);
  if (propia) return propia;
  if (iniciosLeidos.has(pid)) return iniciosLeidos.get(pid);

  const cache = fresca ? {} : leerJson(ARCHIVO_PROCESOS, {});
  const vigente = (n) => cache[n] && Date.now() - cache[n].hora < VIGENCIA_CACHE_MS;
  if (vigente(pid)) return cache[pid].inicio;

  // Una sola consulta para este número y los de los otros registros que existen y no se saben.
  const pedir = [pid, ...[...pidsConocidos].filter((n) => n !== pid && !iniciosLeidos.has(n) && !vigente(n) && existeProceso(n))];
  const inicios = consultarInicios(pedir);
  const nuevaCache = Object.fromEntries(Object.entries(leerJson(ARCHIVO_PROCESOS, {})).filter(([, e]) => Date.now() - e.hora < VIGENCIA_CACHE_MS));
  for (const [n, inicio] of inicios) {
    iniciosLeidos.set(n, inicio);
    if (inicio && inicio !== DESCONOCIDO) nuevaCache[n] = { inicio, hora: Date.now() };
    else delete nuevaCache[n];
  }
  try {
    escribirJson(ARCHIVO_PROCESOS, nuevaCache);
  } catch (error) {
    anotarError(error);
  }
  return inicios.get(pid);
}

// La hora de arranque para guardar al registrar una sesión (null si no se pudo saber).
function inicioParaRegistrar(pid) {
  const inicio = inicioDeProceso(pid, { fresca: true });
  return inicio === DESCONOCIDO ? null : inicio;
}

// ¿El proceso con ese número es el mismo que arrancó a esa hora? Sin hora guardada (registros de
// antes de guardarla) o sin poder leerla, alcanza con que el número exista.
function mismoProceso(pid, inicio) {
  if (!existeProceso(pid)) return false;
  if (!inicio) return true;
  const actual = inicioDeProceso(pid);
  return actual === DESCONOCIDO || actual === inicio;
}

// Fecha de modificación de un archivo (en milisegundos), o 0 si no existe.
export function modificado(archivo) {
  try {
    return fs.statSync(archivo).mtimeMs;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------------------------
// Proyecto: a qué repo pertenece una carpeta

// Devuelve { arbol, proyecto, clave } o null si la carpeta no está en un repo git.
//   arbol    = la carpeta de trabajo (cambia entre worktrees)
//   proyecto = el repo principal (es el mismo para todos sus worktrees)
// Se guarda en caché por carpeta para no correr git en cada evento.
export function proyectoDe(carpeta) {
  const archivoCache = path.join(CACHE, crypto.createHash('sha1').update(claveRuta(carpeta)).digest('hex') + '.json');
  const guardado = leerJson(archivoCache);
  if (guardado && fs.existsSync(guardado.arbol)) return guardado;

  let salida;
  try {
    salida = git(carpeta, 'rev-parse', '--show-toplevel', '--git-common-dir').trim().split(/\r?\n/);
  } catch {
    return null;
  }
  const arbol = path.resolve(salida[0]);
  const comun = path.resolve(carpeta, salida[1]);
  const proyecto = path.basename(comun) === '.git' ? path.dirname(comun) : comun;
  const resultado = { arbol, proyecto, clave: proyecto.replace(/[^A-Za-z0-9]/g, '-') };
  try {
    escribirJson(archivoCache, resultado);
  } catch (error) {
    anotarError(error);
  }
  return resultado;
}

export const carpetaProyecto = (p) => path.join(DATOS, p.clave);
export const relativa = (p, ruta) => conBarras(path.relative(p.arbol, ruta));

// ---------------------------------------------------------------------------------------------
// Sesiones
//
// Cada sesión tiene sus propios archivos: su registro (sesiones/<id>.json), los archivos que tocó
// (archivos/<id>.jsonl), su nota (notas/<id>.md), su resumen (resumenes/<id>.json) y sus traspasos
// (traspasos/<id>.jsonl). Cada sesión escribe SÓLO lo suyo, así dos sesiones nunca escriben el mismo
// archivo a la vez. Leer lo de las otras sí está permitido.
//
// El id de un registro es el primer session_id de la sesión. Un /clear cambia el session_id pero no
// el proceso, y un --resume reabre el mismo session_id en otro proceso: en los dos casos se sigue
// usando el mismo registro (campo `sids`).
//
// Una sesión existe para la bitácora recién desde el primer mensaje del usuario: abrir una terminal y
// cerrarla sin escribir nada no deja rastro (campo `primerMensaje`).
//
// Una sesión pertenece al día (local) en que arrancó, aunque pase la medianoche. Sus datos se borran
// recién después de quedar archivados en el resumen de ese día.

const carpetaSesiones = (p) => path.join(carpetaProyecto(p), 'sesiones');
export const archivoSesion = (p, id) => path.join(carpetaSesiones(p), `${id}.json`);
export const archivoArchivos = (p, id) => path.join(carpetaProyecto(p), 'archivos', `${id}.jsonl`);
export const archivoNota = (p, id) => path.join(carpetaProyecto(p), 'notas', `${id}.md`);
export const archivoVistos = (p, id) => path.join(carpetaProyecto(p), 'vistos', `${id}.json`);
export const archivoResumen = (p, id) => path.join(carpetaProyecto(p), 'resumenes', `${id}.json`);
export const carpetaTraspasos = (p) => path.join(carpetaProyecto(p), 'traspasos');

export function todasLasSesiones(p) {
  let nombres = [];
  try {
    nombres = fs.readdirSync(carpetaSesiones(p)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const sesiones = nombres
    .map((n) => leerJson(path.join(carpetaSesiones(p), n)))
    .filter(Boolean)
    .sort((a, b) => a.inicio.localeCompare(b.inicio));
  // Sus procesos se consultan juntos si hace falta saber si siguen vivos (ver inicioDeProceso).
  for (const s of sesiones) if (s.pid && s.inicioProceso) pidsConocidos.add(s.pid);
  return sesiones;
}

// ¿El registro está vacío? Sin `primerMensaje`, sin nada anotado (nota, archivos, commits, resumen) y
// sin eventos después del arranque (`ultima` se mueve con la actividad; en un registro que sólo vio el
// arranque queda igual a `inicio`). Es un chequeo barato: no lee el transcript.
export const registroVacio = (p, s) =>
  !s.primerMensaje &&
  !s.commits?.length &&
  !(Date.parse(s.ultima) - Date.parse(s.inicio) > 1000) &&
  ![archivoNota(p, s.id), archivoArchivos(p, s.id), archivoResumen(p, s.id)].some((a) => fs.existsSync(a));

// Todas las sesiones menos las de registro vacío. `propia` (un id) se incluye siempre.
export const sesionesQueCuentan = (p, propia = null) => todasLasSesiones(p).filter((s) => s.id === propia || !registroVacio(p, s));

// Viva = su proceso de Claude Code sigue existiendo: el mismo número y la misma hora de arranque
// (`inicioProceso`, guardada al registrarla). El aviso de fin (SessionEnd) NO cuenta: Claude Code lo
// puede disparar sin que el proceso se cierre (por ejemplo, al cambiar de sesión desde el IDE). El
// aviso sólo dice si cerró prolijo.
export const estaViva = (s) => mismoProceso(s.pid, s.inicioProceso);

// El día al que pertenece una sesión: el día local en que arrancó.
export const diaDe = (s) => fechaLocal(s.inicio);

// Id corto para mostrar y para nombrar una sesión en los comandos (alcanza con el comienzo del id).
export const idCorto = (s) => s.id.slice(0, 8);

// Cambia campos del registro de una sesión releyéndolo justo antes, para no pisar lo que haya
// escrito otro proceso en el medio. Devuelve el registro actualizado.
export function actualizarSesion(p, id, cambios) {
  const actual = leerJson(archivoSesion(p, id));
  if (!actual) return null;
  const nuevo = { ...actual, ...(typeof cambios === 'function' ? cambios(actual) : cambios) };
  escribirJson(archivoSesion(p, id), nuevo);
  return nuevo;
}

// Log de eventos del proyecto (aperturas, cierres, registros, borrados): para poder diagnosticar con
// datos qué pasó. Cuando pasa de ~200 KB se queda con la segunda mitad.
export function registrarEvento(p, texto) {
  try {
    const archivo = path.join(carpetaProyecto(p), 'eventos.log');
    fs.mkdirSync(path.dirname(archivo), { recursive: true });
    fs.appendFileSync(archivo, `${ahora()} ${texto}\n`);
    const tamano = fs.statSync(archivo).size;
    if (tamano > 200 * 1024) fs.writeFileSync(archivo, fs.readFileSync(archivo, 'utf8').slice(Math.floor(tamano / 2)));
  } catch {
    // El log nunca frena nada.
  }
}

export function archivosDe(p, id) {
  try {
    return fs
      .readFileSync(archivoArchivos(p, id), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

// Anota un archivo en la lista de la sesión (siempre, aunque haya una sola sesión: si después se abre
// otra, la lista tiene que estar completa desde el principio).
export function anotarArchivo(p, sesion, ruta, herramienta) {
  fs.mkdirSync(path.dirname(archivoArchivos(p, sesion.id)), { recursive: true });
  fs.appendFileSync(archivoArchivos(p, sesion.id), JSON.stringify({ hora: ahora(), ruta: path.resolve(ruta), herramienta }) + '\n');
}

// Carpetas (relativas al repo) donde editó una sesión, de la más reciente a la más vieja.
export function carpetasDe(p, s, maximo = 6) {
  const carpetas = [];
  for (const a of archivosDe(p, s.id).reverse()) {
    const relativaDir = conBarras(path.relative(p.arbol, path.dirname(a.ruta)));
    if (relativaDir.startsWith('..')) continue; // Fuera del repo (memorias): no es dominio del código.
    const carpeta = relativaDir || '(raíz)';
    if (!carpetas.includes(carpeta)) carpetas.push(carpeta);
  }
  return carpetas.slice(0, maximo);
}

// Busca el registro de una sesión por su session_id. Con `porProceso` (después de un /clear, que
// cambia el session_id sin cambiar el proceso) también por el proceso: el mismo número y la misma hora
// de arranque. Sólo en ese caso, y con la hora: Windows reusa los números de proceso, y una terminal
// nueva podría tomar el registro de una sesión vieja que ya terminó.
export function buscarSesion(sesiones, sid, pid, porProceso = false) {
  return (
    sesiones.find((s) => s.sids.includes(sid)) ||
    // Si hay más de un registro con ese proceso, el más reciente (los anteriores son de procesos viejos).
    (porProceso && [...sesiones].sort((a, b) => a.inicio.localeCompare(b.inicio)).findLast((s) => s.pid && s.pid === pid && mismoProceso(pid, s.inicioProceso))) ||
    null
  );
}

// Busca una sesión por su id o el comienzo de su id (lo que muestran `dias` y `ver`).
export function sesionPorRef(p, ref) {
  if (!ref) return null;
  const candidatas = todasLasSesiones(p).filter((s) => s.id.startsWith(ref) || s.sids.includes(ref));
  return candidatas.length === 1 ? candidatas[0] : null;
}

// Toma un candado corto (archivo creado en exclusiva) para que dos sesiones que arrancan juntas no
// se asignen el mismo rol. Si el candado quedó colgado más de 10 s, se considera abandonado.
function conCandado(p, funcion) {
  const candado = path.join(carpetaProyecto(p), 'rol.lock');
  fs.mkdirSync(carpetaProyecto(p), { recursive: true });
  const limite = Date.now() + 3000;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(candado, 'wx'));
      break;
    } catch {
      try {
        if (Date.now() - fs.statSync(candado).mtimeMs > 10000) fs.rmSync(candado, { force: true });
      } catch {}
      if (Date.now() > limite) break; // Sin candado: seguimos igual (mejor un rol repetido que trabar).
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    return funcion();
  } finally {
    fs.rmSync(candado, { force: true });
  }
}

// El rol que le toca a una sesión: "main" si no hay otra main viva; si no, "paralela N", con N
// creciente dentro del día.
// El número sigue a las sesiones de hoy y a las vivas (una de ayer que pasó la medianoche sigue
// abierta y no puede repetirse); las terminadas de días anteriores que siguen guardadas no cuentan.
// Una sesión retomada (--resume) que era paralela y vuelve como paralela conserva su número, salvo
// que hoy ya lo tenga otra: ahí recibe el siguiente, para que no haya dos con la misma etiqueta.
function rolPara(p, sesiones, previa, otrasVivas) {
  const rol = otrasVivas.some((s) => s.rol === 'main') ? 'paralela' : 'main';
  const hoy = fechaLocal();
  const delDia = sesiones.filter((s) => s.id !== previa?.id && (diaDe(s) === hoy || estaViva(s)));
  const numeroSiguiente = Math.max(0, ...delDia.map((s) => s.numero || 0)) + 1;
  const conservaNumero = previa?.rol === 'paralela' && !delDia.some((s) => s.rol === 'paralela' && s.numero === previa.numero);
  const numero = rol === 'main' ? 0 : conservaNumero ? previa.numero : numeroSiguiente;
  const etiqueta = rol === 'main' ? 'main' : `paralela-${numero}`;
  const nombreProyecto = path.basename(p.proyecto).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return { rol, numero, etiqueta, nombre: `${nombreProyecto}-${etiqueta}` };
}

// Una sesión sin registro, con el rol que tendría si se registrara ahora: no escribe nada. El rol
// puede no ser el definitivo (otra sesión puede registrarse antes).
export function sesionProvisoria(p, sid, pid) {
  const otrasVivas = sesionesQueCuentan(p).filter((s) => estaViva(s));
  return { id: sid, sids: [sid], inicio: ahora(), pid, provisoria: true, ...rolPara(p, todasLasSesiones(p), null, otrasVivas) };
}

// Registra la sesión (o la retoma) y le asigna rol: la primera viva del proyecto es la "main"; las
// que llegan mientras hay una main viva son "paralela N", con N creciente. Las de registro vacío no
// cuentan como vivas. Opciones: `porProceso` (buscar el registro también por proceso, ver
// buscarSesion) y `conMensaje` (el usuario ya escribió: se anota `primerMensaje` dentro del candado,
// así otra sesión que se registra justo después ya la ve como no vacía).
export function registrarSesion(p, sid, pid, arbol, { porProceso = false, conMensaje = false } = {}) {
  return conCandado(p, () => {
    const sesiones = todasLasSesiones(p);
    let sesion = buscarSesion(sesiones, sid, pid, porProceso);
    const otrasVivas = sesiones.filter((s) => s !== sesion && estaViva(s) && !registroVacio(p, s));
    const mensaje = conMensaje && !sesion?.primerMensaje ? { primerMensaje: ahora() } : {};
    const inicioProceso = inicioParaRegistrar(pid);

    if (sesion && sesion.pid === pid && (!sesion.inicioProceso || !inicioProceso || sesion.inicioProceso === inicioProceso)) {
      // La misma sesión de siempre, en el mismo proceso (compactación, /clear, o un aviso de fin que
      // no cerró el proceso): sólo suma el session_id nuevo y borra el fin si lo tenía. Un registro
      // de antes de guardar la hora de arranque la recibe ahora.
      if (!sesion.sids.includes(sid)) sesion.sids.push(sid);
      if (sesion.fin) registrarEvento(p, `${sesion.etiqueta} sigue viva después de un aviso de fin (${sesion.fin.motivo})`);
      sesion.fin = null;
      if (!sesion.inicioProceso && inicioProceso) sesion.inicioProceso = inicioProceso;
      Object.assign(sesion, mensaje);
      escribirJson(archivoSesion(p, sesion.id), sesion);
      return { sesion, nueva: false };
    }

    const { rol, numero, etiqueta, nombre } = rolPara(p, sesiones, sesion, otrasVivas);

    sesion = {
      ...(sesion || { id: sid, sids: [sid], inicio: ahora(), coordinada: false, cierre: null, transcripts: {}, commits: [] }),
      rol,
      numero,
      etiqueta,
      nombre,
      pid,
      inicioProceso,
      arbol,
      fin: null,
      ultima: ahora(),
      ...mensaje,
    };
    if (!sesion.sids.includes(sid)) sesion.sids.push(sid);
    escribirJson(archivoSesion(p, sesion.id), sesion);
    registrarEvento(p, `registro: ${etiqueta} (sesión ${sid}, proceso ${pid}; otras vivas: ${otrasVivas.map((s) => `${s.etiqueta}/${s.pid}`).join(', ') || 'ninguna'})`);
    return { sesion, nueva: true };
  });
}

// Borra todos los datos de una sesión. Sus traspasos se conservan mientras alguno no se haya
// entregado (la tarea todavía tiene que llegarle a alguien).
export function borrarSesion(p, id) {
  for (const archivo of [archivoSesion(p, id), archivoArchivos(p, id), archivoNota(p, id), archivoVistos(p, id), archivoResumen(p, id)]) {
    fs.rmSync(archivo, { force: true });
  }
  const traspasos = path.join(carpetaTraspasos(p), `${id}.jsonl`);
  let lineas = [];
  try {
    lineas = fs.readFileSync(traspasos, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return;
  }
  const entregado = (t) => fs.existsSync(path.join(carpetaTraspasos(p), 'entregados', t.id));
  if (lineas.every(entregado)) {
    for (const t of lineas) fs.rmSync(path.join(carpetaTraspasos(p), 'entregados', t.id), { force: true });
    fs.rmSync(traspasos, { force: true });
  }
}

// ---------------------------------------------------------------------------------------------
// Nota de la sesión: renglones con hora que escribe la propia sesión (sólo ella escribe la suya).

export function anotarEnNota(p, sesion, texto) {
  const hora = ahora();
  // Si la sesión pasó la medianoche, el renglón lleva también la fecha.
  const cuando = fechaLocal(hora) === diaDe(sesion) ? horaCorta(hora) : `${fechaLocal(hora).slice(5).split('-').reverse().join('/')} ${horaCorta(hora)}`;
  fs.mkdirSync(path.dirname(archivoNota(p, sesion.id)), { recursive: true });
  fs.appendFileSync(archivoNota(p, sesion.id), `- ${cuando} · ${String(texto).replace(/\s*\n\s*/g, ' ').trim()}\n`);
}

// Los renglones de la nota de una sesión, como texto (sin el encabezado que llevaban las notas viejas).
export function leerNota(p, id) {
  try {
    return fs
      .readFileSync(archivoNota(p, id), 'utf8')
      .split('\n')
      .filter((l) => l.trim() && !l.startsWith('## '))
      .join('\n');
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------------------------
// Git: cambios sin commitear y comandos

// Devuelve un Map (clave de ruta → ruta original) con cada archivo modificado, nuevo o borrado del árbol.
export function cambiosSinCommitear(arbol) {
  const resultado = new Map();
  let salida = '';
  try {
    salida = git(arbol, 'status', '--porcelain=v1', '-z', '--untracked-files=all');
  } catch {
    return resultado;
  }
  const partes = salida.split('\0');
  for (let i = 0; i < partes.length; i++) {
    const linea = partes[i];
    if (linea.length < 4) continue;
    const estado = linea.slice(0, 2);
    const ruta = path.join(arbol, linea.slice(3));
    resultado.set(claveRuta(ruta), ruta);
    if (estado.includes('R') || estado.includes('C')) i++; // El renombre trae además la ruta vieja.
  }
  return resultado;
}

// Parte un comando de consola en invocaciones de git: [{ sub, args }]. Respeta comillas (así el
// mensaje de un commit nunca se confunde con un comando) y separa por ; | && || y saltos de línea.
export function invocacionesDeGit(comando) {
  const tokens = String(comando).match(/"(?:[^"\\]|\\.)*"|'[^']*'|&&|\|\||[;|\n]|[^\s;|&]+/g) || [];
  const tramos = [[]];
  for (const t of tokens) {
    if (/^(&&|\|\||[;|\n])$/.test(t)) tramos.push([]);
    else tramos.at(-1).push(t.replace(/^(["'])([\s\S]*)\1$/, '$2'));
  }
  const resultado = [];
  for (const tramo of tramos) {
    let i = tramo.findIndex((t) => /(^|[\\/])git(\.exe)?$/i.test(t));
    if (i < 0) continue;
    i++;
    // Opciones globales de git antes del subcomando (-C carpeta, -c clave=valor, --no-pager, ...).
    while (i < tramo.length && tramo[i].startsWith('-')) {
      if (['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(tramo[i])) i++;
      i++;
    }
    if (i < tramo.length) resultado.push({ sub: tramo[i], args: tramo.slice(i + 1) });
  }
  return resultado;
}

export const esCommit = (comando) => invocacionesDeGit(comando).some((g) => g.sub === 'commit');

// ---------------------------------------------------------------------------------------------
// Salida de los hooks y de los comandos

export function responder(evento, especifico = {}) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: evento, ...especifico } }));
}

// Avisos para la sesión, marcados para que Claude sepa de dónde vienen.
export function contexto(evento, textos) {
  if (textos.length) responder(evento, { additionalContext: `[Bitácora de sesiones]\n${textos.join('\n')}` });
}

// Cómo correr un comando de la bitácora desde la consola Bash de la sesión. `bitacora` está en el PATH
// de Bash cuando viene del plugin; la ruta completa sirve siempre.
export const comandoCli = (sub) => `\`bitacora ${sub}\` (o \`node "${conBarras(SCRIPT)}" ${sub}\`)`;

export function proyectoActual() {
  const p = proyectoDe(process.cwd());
  if (!p) {
    console.log('Esta carpeta no está en un repo git: la bitácora no aplica.');
    process.exit(1);
  }
  return p;
}

// La sesión que corre un comando: la identifican las variables que Claude Code le pasa a la consola.
export function sesionActual(p) {
  const sid = process.env.CLAUDE_CODE_SESSION_ID;
  const pid = Number(process.env.CLAUDE_PID) || null;
  return sid ? buscarSesion(todasLasSesiones(p), sid, pid) : null;
}
