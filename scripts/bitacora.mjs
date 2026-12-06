#!/usr/bin/env node
// Bitácora de sesiones paralelas de Claude Code.
//
// Lleva la cuenta de qué sesiones de Claude Code están abiertas sobre un mismo repo y qué archivos
// tocó cada una, para que varias sesiones puedan trabajar en la misma carpeta sin pisarse.
//
// Se usa de dos maneras:
//   - Como hook de Claude Code:  node bitacora.mjs hook   (lee el evento por stdin)
//   - A mano o desde un skill:   bitacora <comando>   (estado, mis-archivos, cierre-hecho, apagar,
//                                prender, limpiar). `bitacora` es el atajo de bin/; equivale a
//                                node bitacora.mjs <comando>.
//
// Los datos van a ~/.claude/bitacora/ (fuera de los repos y fuera de la carpeta del plugin, así
// sobreviven a sus actualizaciones).
//
// Con UNA sola sesión en el proyecto sólo anota en silencio qué archivos se editan. Cuando hay dos o
// más vivas a la vez ("modo coordinado") avisa de archivos compartidos, bloquea los comandos de git
// que arrastran o borran trabajo ajeno y pide notas después de cada commit.
//
// Regla de diseño: si algo falla, el script no bloquea nada (sale sin decir nada y anota el error en
// errores.log). Un hook roto nunca debe frenar el trabajo.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

// ---------------------------------------------------------------------------------------------
// Rutas base

const RAIZ = path.join(os.homedir(), '.claude', 'bitacora');
const DATOS = path.join(RAIZ, 'datos');
const CACHE = path.join(RAIZ, 'cache');
const ERRORES = path.join(RAIZ, 'errores.log');
const SCRIPT = fileURLToPathSafe(import.meta.url);

function fileURLToPathSafe(url) {
  return decodeURIComponent(new URL(url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
}

// ---------------------------------------------------------------------------------------------
// Utilidades generales

const ahora = () => new Date().toISOString();
const horaCorta = (iso) => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });

// Clave de comparación de una ruta: barras normales y minúsculas (Windows no distingue mayúsculas).
const claveRuta = (p) => path.resolve(p).replace(/\\/g, '/').toLowerCase();

function leerJson(archivo, porDefecto = null) {
  try {
    return JSON.parse(fs.readFileSync(archivo, 'utf8'));
  } catch {
    return porDefecto;
  }
}

// Escribe un JSON entero de una vez (archivo temporal + renombrar) para que nadie lea uno a medias.
function escribirJson(archivo, datos) {
  fs.mkdirSync(path.dirname(archivo), { recursive: true });
  const temporal = `${archivo}.${process.pid}.tmp`;
  fs.writeFileSync(temporal, JSON.stringify(datos, null, 1));
  fs.renameSync(temporal, archivo);
}

function anotarError(error) {
  try {
    fs.mkdirSync(RAIZ, { recursive: true });
    fs.appendFileSync(ERRORES, `${ahora()} ${error?.stack || error}\n`);
  } catch {
    // Si ni siquiera se puede anotar el error, no hay nada más que hacer.
  }
}

function git(carpeta, ...argumentos) {
  return execFileSync('git', ['-C', carpeta, ...argumentos], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
}

// Un proceso existe si se le puede "mandar" la señal 0 (no hace nada, sólo comprueba).
function procesoVivo(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// ---------------------------------------------------------------------------------------------
// Proyecto: a qué repo pertenece una carpeta

// Devuelve { arbol, proyecto, clave } o null si la carpeta no está en un repo git.
//   arbol    = la carpeta de trabajo (cambia entre worktrees)
//   proyecto = el repo principal (es el mismo para todos sus worktrees)
// Se guarda en caché por carpeta para no correr git en cada evento.
function proyectoDe(carpeta) {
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

const carpetaProyecto = (p) => path.join(DATOS, p.clave);
const estaApagado = (p) => fs.existsSync(path.join(carpetaProyecto(p), 'APAGADO'));

// ---------------------------------------------------------------------------------------------
// Sesiones
//
// Cada sesión tiene su propio registro (sesiones/<id>.json) y su propia lista de archivos
// (archivos/<id>.jsonl). Cada sesión escribe SÓLO lo suyo, así dos sesiones nunca escriben el mismo
// archivo a la vez. Leer lo de las otras sí está permitido.
//
// El id de un registro es el primer session_id de la sesión. Un /clear cambia el session_id pero no
// el proceso, y un --resume reabre el mismo session_id en otro proceso: en los dos casos se sigue
// usando el mismo registro (campo `sids`).

const carpetaSesiones = (p) => path.join(carpetaProyecto(p), 'sesiones');
const archivoSesion = (p, id) => path.join(carpetaSesiones(p), `${id}.json`);
const archivoArchivos = (p, id) => path.join(carpetaProyecto(p), 'archivos', `${id}.jsonl`);
const archivoNota = (p, id) => path.join(carpetaProyecto(p), 'notas', `${id}.md`);
const archivoVistos = (p, id) => path.join(carpetaProyecto(p), 'vistos', `${id}.json`);

function todasLasSesiones(p) {
  let nombres = [];
  try {
    nombres = fs.readdirSync(carpetaSesiones(p)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  return nombres.map((n) => leerJson(path.join(carpetaSesiones(p), n))).filter(Boolean);
}

// Viva = no avisó que terminó y su proceso sigue existiendo.
const estaViva = (s) => !s.fin && procesoVivo(s.pid);

function archivosDe(p, id) {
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

// Busca el registro de la sesión actual: por session_id, o (tras un /clear) por el mismo proceso.
function buscarSesion(sesiones, sid, pid) {
  return (
    sesiones.find((s) => s.sids.includes(sid)) ||
    sesiones.find((s) => s.pid && s.pid === pid && !s.fin && procesoVivo(pid)) ||
    null
  );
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

// Registra la sesión (o la retoma) y le asigna rol: la primera viva del proyecto es la "main"; las
// que llegan mientras hay una main viva son "paralela N", con N creciente desde el último cierre.
function registrarSesion(p, sid, pid, arbol) {
  return conCandado(p, () => {
    const sesiones = todasLasSesiones(p);
    let sesion = buscarSesion(sesiones, sid, pid);
    const otrasVivas = sesiones.filter((s) => s !== sesion && estaViva(s));
    const hayMain = otrasVivas.some((s) => s.rol === 'main');

    if (sesion && !sesion.fin && sesion.pid === pid) {
      // La misma sesión de siempre (compactación, /clear): sólo suma el session_id nuevo.
      if (!sesion.sids.includes(sid)) sesion.sids.push(sid);
      escribirJson(archivoSesion(p, sesion.id), sesion);
      return { sesion, nueva: false };
    }

    const numeroSiguiente = Math.max(0, ...sesiones.map((s) => s.numero || 0)) + 1;
    const rol = hayMain ? 'paralela' : 'main';
    // Una sesión retomada (--resume) conserva su número si era paralela y vuelve como paralela.
    const numero = rol === 'main' ? 0 : sesion?.rol === 'paralela' ? sesion.numero : numeroSiguiente;
    const etiqueta = rol === 'main' ? 'main' : `paralela-${numero}`;
    const nombreProyecto = path.basename(p.proyecto).toLowerCase().replace(/[^a-z0-9]+/g, '-');

    sesion = {
      ...(sesion || { id: sid, sids: [sid], inicio: ahora(), coordinada: false, cierre: null }),
      rol,
      numero,
      etiqueta,
      nombre: `${nombreProyecto}-${etiqueta}`,
      pid,
      arbol,
      fin: null,
      ultima: ahora(),
    };
    if (!sesion.sids.includes(sid)) sesion.sids.push(sid);
    escribirJson(archivoSesion(p, sesion.id), sesion);

    // La nota arranca con su encabezado; la sesión después le agrega renglones.
    const nota = archivoNota(p, sesion.id);
    if (!fs.existsSync(nota)) {
      fs.mkdirSync(path.dirname(nota), { recursive: true });
      fs.writeFileSync(nota, `## [${etiqueta}] desde las ${horaCorta(sesion.inicio)}\n\n`);
    }
    return { sesion, nueva: true };
  });
}

// Borra lo que quedó de sesiones muertas que ya no aportan nada: sin archivos pendientes de commit y
// que nunca trabajaron en paralelo (o que ya hicieron su cierre). Lo demás espera al cierre del día.
function limpiarMuertas(p, arbol) {
  const pendientes = cambiosSinCommitear(arbol);
  for (const s of todasLasSesiones(p)) {
    if (estaViva(s)) continue;
    const tienePendientes = archivosDe(p, s.id).some((a) => pendientes.has(claveRuta(a.ruta)));
    if (tienePendientes) continue;
    if (s.coordinada && !s.cierre) continue;
    borrarSesion(p, s.id);
  }
}

function borrarSesion(p, id) {
  for (const archivo of [archivoSesion(p, id), archivoArchivos(p, id), archivoNota(p, id), archivoVistos(p, id)]) {
    fs.rmSync(archivo, { force: true });
  }
}

// ---------------------------------------------------------------------------------------------
// Git: qué archivos tienen cambios sin commitear

// Devuelve un Map (clave de ruta → ruta original) con cada archivo modificado, nuevo o borrado del árbol.
function cambiosSinCommitear(arbol) {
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

// Dueño de un archivo: la sesión que lo editó primero (entre las que lo tienen en su lista).
function duenioDe(p, ruta, sesiones) {
  const clave = claveRuta(ruta);
  let duenio = null;
  for (const s of sesiones) {
    const primera = archivosDe(p, s.id).find((a) => claveRuta(a.ruta) === clave);
    if (primera && (!duenio || primera.hora < duenio.hora)) duenio = { sesion: s, hora: primera.hora };
  }
  return duenio?.sesion || null;
}

// ---------------------------------------------------------------------------------------------
// Reglas de comandos peligrosos en modo coordinado

// Parte un comando de consola en invocaciones de git: [{ sub, args }]. Respeta comillas (así el
// mensaje de un commit nunca se confunde con un comando) y separa por ; | && || y saltos de línea.
function invocacionesDeGit(comando) {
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

// Opción corta combinada (-Am, -av) que incluye cierta letra.
const tieneLetra = (args, letra) => args.some((a) => /^-[a-zA-Z]+$/.test(a) && a.includes(letra));
const todoElArbol = (args) => args.some((a) => a === '.' || a === ':/' || a === '*' || a === './');

// Comandos de git que arrastran o descartan trabajo de otras sesiones de la misma carpeta.
const COMANDOS_PROHIBIDOS = [
  { que: 'git add de todo el árbol (-A, ., -u)', es: ({ sub, args }) => sub === 'add' && (args.some((a) => ['--all', '--update'].includes(a)) || tieneLetra(args, 'A') || tieneLetra(args, 'u') || todoElArbol(args)) },
  { que: 'git commit -a', es: ({ sub, args }) => sub === 'commit' && (args.includes('--all') || args.some((a, i) => /^-[a-zA-Z]+$/.test(a) && a.includes('a') && !['-m', '-F'].includes(args[i - 1]))) },
  { que: 'git stash', es: ({ sub, args }) => sub === 'stash' && !['list', 'show'].includes(args[0]) },
  { que: 'git reset --hard', es: ({ sub, args }) => sub === 'reset' && args.includes('--hard') },
  { que: 'descartar cambios de todo el árbol (checkout/restore .)', es: ({ sub, args }) => ['checkout', 'restore'].includes(sub) && todoElArbol(args) },
  { que: 'git clean', es: ({ sub, args }) => sub === 'clean' && !args.some((a) => a === '--dry-run' || tieneLetra([a], 'n')) },
];
const COMANDO_DEPLOY = /\b(wrangler\s+(pages\s+)?deploy|gcloud\b[^|;&\n]*\bdeploy\b|firebase\s+deploy|vercel\s+(deploy|--prod)|netlify\s+deploy|(npm|pnpm|yarn)\s+(run\s+)?deploy\S*)/;
const esCommit = (comando) => invocacionesDeGit(comando).some((g) => g.sub === 'commit');
function comandoProhibido(comando) {
  for (const g of invocacionesDeGit(comando)) {
    const regla = COMANDOS_PROHIBIDOS.find((r) => r.es(g));
    if (regla) return regla;
  }
  return null;
}

// Memorias de Claude: se editan con Edit, nunca se reescriben enteras, para no pisar a otra sesión.
function esMemoria(ruta) {
  const clave = claveRuta(ruta);
  const base = claveRuta(path.join(os.homedir(), '.claude'));
  return clave === `${base}/claude.md` || (clave.startsWith(`${base}/projects/`) && clave.includes('/memory/') && clave.endsWith('.md'));
}

// ---------------------------------------------------------------------------------------------
// Textos para la sesión

// Cómo correr un comando de la bitácora desde la consola Bash de la sesión. `bitacora` está en el PATH
// de Bash cuando viene del plugin; la ruta completa sirve siempre.
const comandoCli = (sub) => `\`bitacora ${sub}\` (o \`node "${SCRIPT.replace(/\\/g, '/')}" ${sub}\`)`;

function reglas(p, sesion) {
  return [
    `Reglas mientras haya otras sesiones abiertas en este proyecto:`,
    `- Commiteá sólo tus archivos: ${comandoCli('mis-archivos')} te los lista; agregalos por nombre (git add -- <archivos>). Están bloqueados git add -A/./-u, commit -a, stash, reset --hard, checkout/restore . y clean.`,
    `- Un archivo que tocaron dos sesiones lo commitea su dueño (la primera que lo editó). Si no sos el dueño, coordiná con él por SendMessage antes de commitear.`,
    `- Después de cada commit y de cada decisión o cambio grande, agregá 2 a 4 renglones a tu nota (qué hiciste, por qué, archivos principales): ${archivoNota(p, sesion.id).replace(/\\/g, '/')}`,
    `- Memorias: actualizá las de lo que trabajaste, sólo con Edit (reescribir una memoria existente con Write está bloqueado).`,
    `- Pushear y deployar lo hace la main, salvo que el usuario diga otra cosa. Nunca deployar con cambios sin commitear en la carpeta.`,
    `- Al terminar tu trabajo: /cierre-sesion. El cierre del día lo hace la main con /cierre-dia (o cualquier sesión, si la main ya se cerró).`,
  ].join('\n');
}

const describir = (s) => `${s.etiqueta} (nombre para mensajes: ${s.nombre})`;

// Compara las otras sesiones con lo que esta sesión ya sabía y arma los avisos de lo que cambió.
function avisosNuevos(p, sesion, sesiones, arbol) {
  const vistos = leerJson(archivoVistos(p, sesion.id), { sesiones: {}, reglasDadas: false });
  const avisos = [];
  // Terminadas desde la última vez: las que estaban vivas, y también las que se abrieron y se cerraron
  // mientras esta sesión no usaba herramientas (nunca llegó a verlas vivas).
  const terminoRecien = (s) => !estaViva(s) && (vistos.sesiones[s.id]?.viva || (!vistos.sesiones[s.id] && s.inicio > sesion.inicio));
  const terminadas = sesiones.filter((s) => s.id !== sesion.id && terminoRecien(s));
  const pendientes = terminadas.length ? cambiosSinCommitear(arbol) : null;

  for (const s of sesiones) {
    if (s.id === sesion.id) continue;
    const viva = estaViva(s);
    const antes = vistos.sesiones[s.id];
    if (!antes && viva) avisos.push(`Se abrió otra sesión en este proyecto: ${describir(s)}.`);
    if (terminadas.includes(s)) {
      const suyos = archivosDe(p, s.id).filter((a) => pendientes?.has(claveRuta(a.ruta)));
      const sinCommit = [...new Set(suyos.map((a) => path.relative(arbol, a.ruta).replace(/\\/g, '/')))];
      const como = (antes ? '' : 'se abrió y ') + (s.fin ? 'se cerró' : 'dejó de responder (su proceso ya no existe)');
      if (s.cierre && !sinCommit.length) {
        avisos.push(`La sesión ${s.etiqueta} ${como}; había hecho su cierre.`);
      } else {
        avisos.push(
          `La sesión ${s.etiqueta} ${como} SIN cierre completo` +
            (sinCommit.length ? `, con cambios sin commitear en: ${sinCommit.join(', ')}` : '') +
            `. Avisale al usuario en una línea.`,
        );
      }
    }
    vistos.sesiones[s.id] = { viva };
  }

  // Si se fue la main y quedan paralelas, no se promueve a nadie (cambiarían sus reglas a mitad de
  // trabajo): sólo se avisa. La próxima sesión que se abra será la main.
  const seFueLaMain = terminadas.some((s) => s.rol === 'main') && !sesiones.some((s) => s.rol === 'main' && estaViva(s));
  if (seFueLaMain && sesion.rol !== 'main') {
    avisos.push('La main se cerró y no hay otra main abierta. Seguí con tu trabajo; push y deploy sólo si el usuario lo pide. Si hace falta, cualquier sesión puede hacer el /cierre-dia.');
  }

  const hayOtras = sesiones.some((s) => s.id !== sesion.id && estaViva(s));
  if (hayOtras && !vistos.reglasDadas) {
    avisos.push(`Ahora hay sesiones en paralelo: sos ${describir(sesion)}.\n${reglas(p, sesion)}`);
    vistos.reglasDadas = true;
  }
  if (!hayOtras && vistos.reglasDadas) {
    avisos.push('Ya no quedan otras sesiones abiertas en este proyecto: se terminó el modo coordinado.');
    vistos.reglasDadas = false;
  }
  // Sólo reescribe el archivo si algo cambió (este chequeo corre en cada herramienta).
  const antes = JSON.stringify(leerJson(archivoVistos(p, sesion.id), null));
  if (JSON.stringify(vistos) !== antes) escribirJson(archivoVistos(p, sesion.id), vistos);
  return avisos;
}

// ---------------------------------------------------------------------------------------------
// Hook: punto de entrada de los eventos de Claude Code

function responder(evento, extra = {}) {
  process.stdout.write(JSON.stringify(extra.raiz || { hookSpecificOutput: { hookEventName: evento, ...extra.especifico } }));
}

function contexto(evento, textos) {
  if (textos.length) responder(evento, { especifico: { additionalContext: `[Bitácora de sesiones]\n${textos.join('\n')}` } });
}

function hook() {
  const entrada = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  const evento = entrada.hook_event_name;
  const sid = entrada.session_id;
  const pid = Number(process.env.CLAUDE_PID) || null;
  const p = proyectoDe(entrada.cwd || process.cwd());
  if (!p || !sid || estaApagado(p)) return;

  // Fin de sesión: sólo marcarla (hay 1,5 s de margen). Un /clear no termina la sesión.
  if (evento === 'SessionEnd') {
    if (entrada.reason === 'clear') return;
    const sesion = buscarSesion(todasLasSesiones(p), sid, pid);
    if (sesion) escribirJson(archivoSesion(p, sesion.id), { ...sesion, fin: { motivo: entrada.reason, hora: ahora() } });
    return;
  }

  // Cualquier otro evento registra la sesión si hace falta (así funciona aunque SessionStart no haya
  // corrido) y anota la actividad.
  let sesion = buscarSesion(todasLasSesiones(p), sid, pid);
  let nueva = false;
  if (!sesion || evento === 'SessionStart' || sesion.fin || sesion.pid !== pid) {
    ({ sesion, nueva } = registrarSesion(p, sid, pid, p.arbol));
  }

  const sesiones = todasLasSesiones(p);
  const otrasVivas = sesiones.filter((s) => s.id !== sesion.id && estaViva(s));
  const coordinado = otrasVivas.length > 0;
  if (coordinado && !sesion.coordinada) {
    sesion.coordinada = true;
    escribirJson(archivoSesion(p, sesion.id), sesion);
  }

  if (evento === 'SessionStart') return alArrancar(p, sesion, nueva, entrada, otrasVivas);
  if (evento === 'UserPromptSubmit') return contexto(evento, avisosNuevos(p, sesion, sesiones, p.arbol));
  if (evento === 'PreToolUse') return antesDeHerramienta(p, sesion, sesiones, otrasVivas, entrada);
  if (evento === 'PostToolUse') return despuesDeHerramienta(p, sesion, sesiones, coordinado, entrada);
}

function alArrancar(p, sesion, nueva, entrada, otrasVivas) {
  if (!nueva && entrada.source === 'compact' && !otrasVivas.length) return;
  if (!otrasVivas.length) {
    limpiarMuertas(p, p.arbol);
    const restos = todasLasSesiones(p).filter((s) => s.id !== sesion.id && s.coordinada && !s.cierre);
    const textos = [`Bitácora activa: sos la main y la única sesión abierta. Registro silencioso, no hace falta hacer nada.`];
    if (restos.length) {
      textos.push(
        `Quedaron datos de sesiones paralelas sin cierre del día (${restos.map((s) => s.etiqueta).join(', ')}). ` +
          `Mencionáselo al usuario en una línea: se revisan con /cierre-dia.`,
      );
    }
    marcarVistos(p, sesion);
    const extra = { additionalContext: `[Bitácora de sesiones]\n${textos.join('\n')}` };
    // El nombre sirve para que una paralela le pueda escribir a la main por SendMessage.
    if (nueva && !entrada.session_title) extra.sessionTitle = sesion.nombre;
    return responder('SessionStart', { especifico: extra });
  }

  const lista = otrasVivas.map(describir).join('; ');
  const textos = [`Bitácora activa: sos ${describir(sesion)}. Otras sesiones abiertas en este proyecto: ${lista}.`, reglas(p, sesion)];
  marcarVistos(p, sesion, true);
  const extra = { additionalContext: `[Bitácora de sesiones]\n${textos.join('\n')}` };
  if (nueva && !entrada.session_title) extra.sessionTitle = sesion.nombre;
  responder('SessionStart', { especifico: extra });
}

// Al arrancar, lo que ya existe no es "nuevo" para esta sesión.
function marcarVistos(p, sesion, reglasDadas = false) {
  const vistos = { sesiones: {}, reglasDadas };
  for (const s of todasLasSesiones(p)) if (s.id !== sesion.id) vistos.sesiones[s.id] = { viva: estaViva(s) };
  escribirJson(archivoVistos(p, sesion.id), vistos);
}

const HERRAMIENTAS_DE_ARCHIVO = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const HERRAMIENTAS_DE_CONSOLA = new Set(['Bash', 'PowerShell']);
const rutaDe = (entrada) => entrada.tool_input?.file_path || entrada.tool_input?.notebook_path;

function antesDeHerramienta(p, sesion, sesiones, otrasVivas, entrada) {
  const avisos = avisosNuevos(p, sesion, sesiones, p.arbol);
  const herramienta = entrada.tool_name;

  // Deploy: se bloquea si hay cambios sin commitear de OTRA sesión, aunque ya esté cerrada (una
  // paralela que se cerró sin su cierre deja cambios en la carpeta que el deploy subiría). Con otras
  // sesiones vivas, se bloquea con cualquier cambio sin commitear.
  if (HERRAMIENTAS_DE_CONSOLA.has(herramienta) && COMANDO_DEPLOY.test(String(entrada.tool_input?.command || ''))) {
    const cambios = cambiosSinCommitear(p.arbol);
    const ajenos = [...cambios.keys()].filter((clave) =>
      sesiones.some((s) => s.id !== sesion.id && archivosDe(p, s.id).some((a) => claveRuta(a.ruta) === clave)),
    );
    if (ajenos.length || (otrasVivas.length && cambios.size)) {
      const lista = (ajenos.length ? ajenos : [...cambios.keys()]).slice(0, 10).map((c) => relativa(p, cambios.get(c))).join(', ');
      return negar(`Bloqueado por la bitácora: hay cambios sin commitear ${ajenos.length ? 'de otra sesión' : 'en la carpeta'} (${lista}) y un deploy los subiría. Resolvelos (o /cierre-dia) y deployá con la carpeta limpia.`);
    }
  }

  if (!otrasVivas.length) return contexto('PreToolUse', avisos);

  if (HERRAMIENTAS_DE_ARCHIVO.has(herramienta)) {
    const ruta = rutaDe(entrada);
    if (!ruta) return contexto('PreToolUse', avisos);
    if (herramienta === 'Write' && esMemoria(ruta) && fs.existsSync(ruta)) {
      return negar('Hay otras sesiones abiertas: una memoria que ya existe se edita con Edit (cambios puntuales), no se reescribe entera con Write, para no pisar lo que haya escrito otra sesión.');
    }
    // ¿Otra sesión viva tocó este archivo y todavía tiene cambios sin commitear (o es una memoria)?
    const clave = claveRuta(ruta);
    const conEse = otrasVivas.filter((s) => archivosDe(p, s.id).some((a) => claveRuta(a.ruta) === clave));
    if (conEse.length) {
      const dentroDelRepo = clave.startsWith(claveRuta(p.arbol) + '/');
      const pendiente = !dentroDelRepo || cambiosSinCommitear(p.arbol).has(clave);
      if (pendiente) {
        const duenio = duenioDe(p, ruta, [...conEse, sesion]);
        avisos.push(
          `Archivo compartido: ${conEse.map((s) => s.etiqueta).join(', ')} también editó ${path.basename(ruta)} y tiene cambios sin commitear. ` +
            (herramienta === 'Write' ? 'Ojo: Write reescribe el archivo entero y puede borrar sus cambios; preferí Edit. ' : '') +
            `Dueño (lo commitea): ${duenio ? duenio.etiqueta : 'la primera que lo editó'}. Si no sos el dueño, coordiná por SendMessage antes de commitearlo.`,
        );
      }
    }
    return contexto('PreToolUse', avisos);
  }

  if (HERRAMIENTAS_DE_CONSOLA.has(herramienta)) {
    const comando = String(entrada.tool_input?.command || '');
    const mismoArbol = otrasVivas.filter((s) => claveRuta(s.arbol || p.arbol) === claveRuta(p.arbol));
    if (mismoArbol.length) {
      const prohibido = comandoProhibido(comando);
      if (prohibido) {
        return negar(
          `Bloqueado por la bitácora: ${prohibido.que} afecta los cambios de las otras sesiones abiertas en esta carpeta (${mismoArbol.map((s) => s.etiqueta).join(', ')}). ` +
            `Para commitear, agregá tus archivos por nombre: ${comandoCli('mis-archivos')} te los lista.`,
        );
      }
    }
    return contexto('PreToolUse', avisos);
  }
  return contexto('PreToolUse', avisos);
}

function negar(motivo) {
  responder('PreToolUse', { especifico: { permissionDecision: 'deny', permissionDecisionReason: motivo } });
}

function despuesDeHerramienta(p, sesion, sesiones, coordinado, entrada) {
  const herramienta = entrada.tool_name;
  const avisos = avisosNuevos(p, sesion, sesiones, p.arbol);

  // Anota el archivo editado (siempre, aunque haya una sola sesión: si después se abre otra, la lista
  // tiene que estar completa desde el principio).
  if (HERRAMIENTAS_DE_ARCHIVO.has(herramienta) && rutaDe(entrada)) {
    fs.mkdirSync(path.dirname(archivoArchivos(p, sesion.id)), { recursive: true });
    fs.appendFileSync(archivoArchivos(p, sesion.id), JSON.stringify({ hora: ahora(), ruta: path.resolve(rutaDe(entrada)), herramienta }) + '\n');
  }

  if (coordinado && HERRAMIENTAS_DE_CONSOLA.has(herramienta) && esCommit(entrada.tool_input?.command)) {
    avisos.push(`Hiciste un commit: agregá 2 a 4 renglones a tu nota (${archivoNota(p, sesion.id).replace(/\\/g, '/')}) con qué hiciste y por qué.`);
  }
  return contexto('PostToolUse', avisos);
}

// ---------------------------------------------------------------------------------------------
// Comandos de consola

function proyectoActual() {
  const p = proyectoDe(process.cwd());
  if (!p) {
    console.log('Esta carpeta no está en un repo git: la bitácora no aplica.');
    process.exit(1);
  }
  return p;
}

function sesionActual(p) {
  const sid = process.env.CLAUDE_CODE_SESSION_ID;
  const pid = Number(process.env.CLAUDE_PID) || null;
  return sid ? buscarSesion(todasLasSesiones(p), sid, pid) : null;
}

const relativa = (p, ruta) => path.relative(p.arbol, ruta).replace(/\\/g, '/');

// Archivos de una sesión que siguen con cambios sin commitear, con su dueño si son compartidos.
function pendientesDe(p, sesion, sesiones, cambios) {
  const vistos = new Map();
  for (const a of archivosDe(p, sesion.id)) {
    const clave = claveRuta(a.ruta);
    if (!cambios.has(clave) || vistos.has(clave)) continue;
    const otras = sesiones.filter((s) => s.id !== sesion.id && archivosDe(p, s.id).some((b) => claveRuta(b.ruta) === clave));
    const duenio = otras.length ? duenioDe(p, a.ruta, [sesion, ...otras]) : sesion;
    vistos.set(clave, { ruta: a.ruta, compartidoCon: otras.map((s) => s.etiqueta), duenio: duenio?.etiqueta });
  }
  return [...vistos.values()];
}

function cmdMisArchivos() {
  const p = proyectoActual();
  const sesion = sesionActual(p);
  if (!sesion) return console.log('Esta sesión no está registrada en la bitácora (¿corrió el hook?). Revisá git status a mano.');
  const pendientes = pendientesDe(p, sesion, todasLasSesiones(p), cambiosSinCommitear(p.arbol));
  if (!pendientes.length) return console.log(`[${sesion.etiqueta}] No tenés archivos con cambios sin commitear.`);
  const propios = pendientes.filter((a) => a.duenio === sesion.etiqueta);
  const ajenos = pendientes.filter((a) => a.duenio !== sesion.etiqueta);
  console.log(`[${sesion.etiqueta}] Tus archivos con cambios sin commitear:`);
  for (const a of propios) console.log(`  ${relativa(p, a.ruta)}${a.compartidoCon.length ? `   (compartido con ${a.compartidoCon.join(', ')}; sos el dueño, incluye sus cambios)` : ''}`);
  if (ajenos.length) {
    console.log('Compartidos cuyo dueño es otra sesión (no los commitees vos; coordiná por mensaje):');
    for (const a of ajenos) console.log(`  ${relativa(p, a.ruta)}   (dueño: ${a.duenio})`);
  }
  if (propios.length) console.log(`\nPara agregarlos:  git add -- ${propios.map((a) => `"${relativa(p, a.ruta)}"`).join(' ')}`);
  console.log('(Los archivos fuera del repo, como las memorias, no se commitean.)');
}

function cmdCierreHecho() {
  const p = proyectoActual();
  const sesion = sesionActual(p);
  if (!sesion) return console.log('Esta sesión no está registrada en la bitácora.');
  escribirJson(archivoSesion(p, sesion.id), { ...sesion, cierre: ahora() });
  console.log(`[${sesion.etiqueta}] Cierre registrado.`);
}

// Puertos escuchando y el proceso de cada uno (para encontrar dev servers que quedaron vivos).
function puertosAbiertos() {
  if (process.platform !== 'win32') {
    try {
      return execFileSync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8' });
    } catch {
      return '(no se pudo listar)';
    }
  }
  const ps = `Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -lt 49152 } | ForEach-Object { $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)"; if ($proc -and $proc.Name -match '^(node|bun|deno|python|java|php|ruby|dotnet|pnpm|npm)') { $linea = ([string]$proc.CommandLine) -replace '\\s+', ' '; if ($linea.Length -gt 140) { $linea = $linea.Substring(0, 140) }; '{0,6}  pid {1,-6} {2}' -f $_.LocalPort, $_.OwningProcess, $linea } } | Sort-Object -Unique`;
  try {
    return execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || '(ninguno)';
  } catch {
    return '(no se pudo listar)';
  }
}

function cmdEstado() {
  const p = proyectoActual();
  const actual = sesionActual(p);
  const sesiones = todasLasSesiones(p).sort((a, b) => a.inicio.localeCompare(b.inicio));
  const cambios = cambiosSinCommitear(p.arbol);
  console.log(`Bitácora de ${p.proyecto}${estaApagado(p) ? '  (APAGADA)' : ''}\n`);
  if (!sesiones.length) console.log('Sin sesiones registradas.');
  const atribuidos = new Set();
  for (const s of sesiones) {
    const viva = estaViva(s);
    const estado = viva ? 'abierta' : s.fin ? `cerrada ${horaCorta(s.fin.hora)}` : 'murió (sin aviso de cierre)';
    console.log(`[${s.etiqueta}]${s.id === actual?.id ? ' (esta sesión)' : ''} desde ${horaCorta(s.inicio)} · ${estado} · cierre: ${s.cierre ? horaCorta(s.cierre) : 'no'}${s.arbol && claveRuta(s.arbol) !== claveRuta(p.arbol) ? ` · worktree ${s.arbol}` : ''}`);
    for (const a of archivosDe(p, s.id)) atribuidos.add(claveRuta(a.ruta));
    const pendientes = pendientesDe(p, s, sesiones, cambios);
    for (const a of pendientes) console.log(`    sin commitear: ${relativa(p, a.ruta)}${a.compartidoCon.length ? ` (compartido, dueño ${a.duenio})` : ''}`);
    console.log(`    nota: ${archivoNota(p, s.id)}`);
  }
  const sinDuenio = [...cambios].filter(([clave]) => !atribuidos.has(clave));
  if (sinDuenio.length) {
    console.log('\nCambios sin commitear que ninguna sesión anotó (hechos por consola o con el hook caído):');
    for (const [, ruta] of sinDuenio.slice(0, 30)) console.log(`    ${relativa(p, ruta)}`);
    if (sinDuenio.length > 30) console.log(`    ... y ${sinDuenio.length - 30} más`);
  }
  console.log(`\nPuertos escuchando (procesos de desarrollo):\n${puertosAbiertos()}`);
  try {
    const errores = fs.readFileSync(ERRORES, 'utf8').split('\n').filter(Boolean);
    if (errores.length) console.log(`\nEl hook anotó ${errores.length} error(es) en ${ERRORES}; los últimos:\n${errores.slice(-3).join('\n')}`);
  } catch {}
}

function cmdApagar(apagar) {
  const p = proyectoActual();
  const marca = path.join(carpetaProyecto(p), 'APAGADO');
  fs.mkdirSync(carpetaProyecto(p), { recursive: true });
  if (apagar) fs.writeFileSync(marca, `Apagada el ${ahora()}\n`);
  else fs.rmSync(marca, { force: true });
  console.log(`Bitácora ${apagar ? 'APAGADA' : 'prendida'} para ${p.proyecto}.`);
}

// Cierre del día: borra lo de las sesiones cerradas y vacía la lista y la nota de las abiertas.
// Se niega si quedan cambios sin commitear, salvo con --forzar.
function cmdLimpiar(forzar) {
  const p = proyectoActual();
  const cambios = cambiosSinCommitear(p.arbol);
  if (cambios.size && !forzar) {
    console.log(`Hay ${cambios.size} archivo(s) sin commitear. Resolvelos primero, o usá "limpiar --forzar".`);
    process.exit(1);
  }
  for (const s of todasLasSesiones(p)) {
    if (estaViva(s)) {
      fs.rmSync(archivoArchivos(p, s.id), { force: true });
      fs.writeFileSync(archivoNota(p, s.id), `## [${s.etiqueta}] desde las ${horaCorta(ahora())}\n\n`);
      escribirJson(archivoSesion(p, s.id), { ...s, cierre: null, coordinada: false });
    } else {
      borrarSesion(p, s.id);
    }
  }
  console.log('Bitácora limpia.');
}

// ---------------------------------------------------------------------------------------------

const [, , comando, ...resto] = process.argv;
try {
  if (comando === 'hook') hook();
  else if (comando === 'mis-archivos') cmdMisArchivos();
  else if (comando === 'estado') cmdEstado();
  else if (comando === 'cierre-hecho') cmdCierreHecho();
  else if (comando === 'apagar') cmdApagar(true);
  else if (comando === 'prender') cmdApagar(false);
  else if (comando === 'limpiar') cmdLimpiar(resto.includes('--forzar'));
  else console.log('Uso: node bitacora.mjs hook | estado | mis-archivos | cierre-hecho | apagar | prender | limpiar [--forzar]');
} catch (error) {
  anotarError(error);
  if (comando !== 'hook') console.error(error);
}
