// Registro del día: lo que queda de cada sesión, haya una sola o varias. Notas con hora (lo que la
// sesión anota y los commits, que se anotan solos), la línea "En curso", el resumen de cada sesión y
// el archivo del día (resumenes/AAAA-MM-DD.md en la carpeta de memoria del proyecto).
//
// Ciclo de vida de los datos: nada se borra hasta que el día queda archivado y terminó. Una sesión
// cerrada sin su cierre, o un día que no se cerró, siguen en la bitácora hasta su /cierre-dia; las de
// hoy siguen aunque el día ya esté archivado, para que un segundo cierre del mismo día lo rearme
// entero.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  ahora, horaCorta, fechaLocal, fechaValida, claveRuta, conBarras, leerJson, escribirJson, git, modificado,
  todasLasSesiones, estaViva, diaDe, idCorto, actualizarSesion, archivosDe, archivoArchivos, archivoNota, archivoSesion,
  archivoResumen, anotarEnNota, leerNota, borrarSesion, cambiosSinCommitear, esCommit, comandoCli,
  proyectoActual, sesionActual, sesionPorRef, registrarEvento, relativa, registroVacio,
} from './nucleo.mjs';

// ---------------------------------------------------------------------------------------------
// Dónde se guarda el archivo del día

// La carpeta de memoria del proyecto: la que diga `autoMemoryDirectory` (en la configuración local del
// proyecto o en la del usuario) o, si no hay, la estándar de Claude Code (~/.claude/projects/<clave>/memory).
export function carpetaMemoria(p) {
  const configuraciones = [
    path.join(p.arbol, '.claude', 'settings.local.json'),
    path.join(p.proyecto, '.claude', 'settings.local.json'),
    path.join(os.homedir(), '.claude', 'settings.json'),
  ];
  for (const archivo of configuraciones) {
    const valor = leerJson(archivo, {})?.autoMemoryDirectory;
    if (typeof valor === 'string' && valor.trim()) {
      const carpeta = valor.trim().replace(/^~(?=$|[\\/])/, os.homedir());
      return { carpeta: path.resolve(carpeta), configurada: true };
    }
  }
  return { carpeta: path.join(os.homedir(), '.claude', 'projects', p.clave, 'memory'), configurada: false };
}

// ---------------------------------------------------------------------------------------------
// Estado de cada sesión dentro de su día

export const resumenDe = (p, id) => leerJson(archivoResumen(p, id));

// Último momento con actividad registrada: el aviso de fin, o lo último que anotó.
function ultimaActividad(p, s) {
  if (s.fin?.hora) return s.fin.hora;
  const marcas = [Date.parse(s.ultima || s.inicio), modificado(archivoNota(p, s.id)), modificado(archivoArchivos(p, s.id))];
  return new Date(Math.max(...marcas.filter(Boolean))).toISOString();
}

// ¿La sesión trabajó después de un momento (en milisegundos)? Anotó en su nota (a mano, o un commit
// que se anotó solo) o editó archivos del repo. Editar memorias (fuera del repo) no cuenta: el
// archivo del día no las registra, y los cierres suelen terminar justamente dejándolas al día.
function trabajoDespuesDe(p, s, desde) {
  if (modificado(archivoNota(p, s.id)) > desde) return true;
  const repo = claveRuta(p.arbol) + '/';
  return archivosDe(p, s.id).some((a) => Date.parse(a.hora) > desde && claveRuta(a.ruta).startsWith(repo));
}

// ¿La sesión siguió trabajando después de que su día quedó archivado? Trabajó o rehízo su resumen.
export function novedadesTrasArchivo(p, s) {
  if (!s.archivada) return false;
  const despues = Date.parse(s.archivada);
  return modificado(archivoResumen(p, s.id)) > despues || trabajoDespuesDe(p, s, despues);
}

// ¿El resumen de la sesión quedó viejo? Pasa cuando siguió trabajando después de escribirlo (por
// ejemplo, hizo su cierre y después siguió): el resumen no cuenta lo último y hay que rehacerlo.
export function resumenViejo(p, s) {
  const resumen = resumenDe(p, s.id);
  return Boolean(resumen) && trabajoDespuesDe(p, s, Date.parse(resumen.hora));
}

const pendienteDeArchivar = (p, s) => !s.archivada || novedadesTrasArchivo(p, s);

function estadoDe(s) {
  if (estaViva(s)) return s.cierre ? 'hizo su cierre (seguía abierta)' : 'abierta';
  return s.cierre ? 'terminó con cierre' : 'terminó sin cierre';
}

// El resumen de una sesión va adentro de su sección del archivo del día: sus títulos (# ...) se pasan
// a negrita para que no aparezcan como secciones o sesiones nuevas.
const sinTitulos = (texto) => texto.replace(/^#{1,6}\s+(.+?)\s*#*\s*$/gm, '**$1**');

// Nombres para mostrar las sesiones de un día: si ese día hubo más de una main (una se cerró y se
// abrió otra), se numeran por orden de inicio: main 1, main 2. mainsPrevias son las mains que ya no
// están en la bitácora pero figuran en el archivo del día: las de la bitácora se numeran después.
function nombresDelDia(sesionesDelDia, mainsPrevias = 0) {
  const mains = sesionesDelDia.filter((s) => s.rol === 'main');
  const nombres = new Map();
  for (const s of sesionesDelDia) {
    nombres.set(s.id, s.rol === 'main' && mains.length + mainsPrevias > 1 ? `main ${mainsPrevias + mains.indexOf(s) + 1}` : s.etiqueta);
  }
  return nombres;
}

// Las sesiones de cada día, de la más vieja a la más nueva, sin las vacías.
function sesionesPorDia(p) {
  const dias = new Map();
  for (const s of todasLasSesiones(p)) {
    if (!tuvoActividad(p, s)) continue;
    const dia = diaDe(s);
    if (!dias.has(dia)) dias.set(dia, []);
    dias.get(dia).push(s);
  }
  return new Map([...dias].sort(([a], [b]) => a.localeCompare(b)));
}

// ¿La sesión existió? Alcanza con un mensaje del usuario (una sesión de pura charla cuenta). Los
// registros anteriores a `primerMensaje` se juzgan por lo que dejaron: nota, archivos, commits, resumen
// o algún mensaje en su transcript.
export function tuvoActividad(p, s) {
  return !registroVacio(p, s) || turnosDe(p, s).length > 0;
}

// Borra las sesiones vacías que ya terminaron (o avisaron su fin): se abrieron y se cerraron sin un
// solo mensaje, así que no hay nada que guardar. Con el aviso de fin alcanza aunque el proceso figure
// vivo: Windows reusa los números de proceso, y si la sesión sigue y escribe, se vuelve a registrar.
export function descartarVacias(p) {
  for (const s of todasLasSesiones(p)) {
    if (s.primerMensaje || (!s.fin && estaViva(s)) || tuvoActividad(p, s)) continue;
    registrarEvento(p, `descartada: ${s.etiqueta} (sesión ${s.id}), sin ningún mensaje del usuario`);
    borrarSesion(p, s.id);
  }
}

// Los días anteriores a hoy que tienen sesiones sin archivar (para avisar al abrir una sesión).
export function diasSinCerrar(p) {
  const hoy = fechaLocal();
  return [...sesionesPorDia(p)]
    .filter(([dia, sesiones]) => dia < hoy && sesiones.some((s) => pendienteDeArchivar(p, s)))
    .map(([dia, sesiones]) => ({ dia, cuantas: sesiones.length }));
}

// ---------------------------------------------------------------------------------------------
// Transcript de una sesión, condensado
//
// Claude Code guarda cada conversación completa en un .jsonl (aunque se haya compactado). Para resumir
// una sesión que no hizo su cierre, se sacan sólo los mensajes del usuario y cómo terminó cada turno.

// Los .jsonl de una sesión: los que avisaron los hooks y, si falta alguno, el lugar estándar.
function transcriptsDe(p, s) {
  const rutas = new Set(Object.values(s.transcripts || {}));
  for (const sid of s.sids) {
    const estandar = path.join(os.homedir(), '.claude', 'projects', p.clave, `${sid}.jsonl`);
    if (fs.existsSync(estandar)) rutas.add(estandar);
  }
  return [...rutas].filter((r) => fs.existsSync(r));
}

// El texto de un mensaje: sin los recordatorios del sistema, con las imágenes marcadas.
function textoDe(contenido) {
  const partes = typeof contenido === 'string' ? [contenido] : (contenido || []).map((b) => (b.type === 'text' ? b.text : b.type === 'image' ? '[imagen]' : ''));
  let texto = partes.join(' ').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ');
  const comando = texto.match(/<command-name>([\s\S]*?)<\/command-name>/);
  if (comando) {
    const args = texto.match(/<command-args>([\s\S]*?)<\/command-args>/);
    texto = `${comando[1].trim()} ${args ? args[1].trim() : ''}`;
  }
  return texto.replace(/\s+/g, ' ').trim();
}

const esResultadoDeHerramienta = (contenido) => Array.isArray(contenido) && contenido.length > 0 && contenido.every((b) => b.type === 'tool_result');

// Los turnos de la sesión: [{ hora, usuario, final, herramientas, compactacion }].
function turnosDe(p, s) {
  const entradas = new Map();
  for (const ruta of transcriptsDe(p, s)) {
    for (const linea of fs.readFileSync(ruta, 'utf8').split('\n')) {
      if (!linea.trim()) continue;
      let e;
      try {
        e = JSON.parse(linea);
      } catch {
        continue;
      }
      if ((e.type === 'user' || e.type === 'assistant') && !e.isSidechain && e.timestamp) entradas.set(e.uuid || `${e.timestamp}-${entradas.size}`, e);
    }
  }
  const turnos = [];
  for (const e of [...entradas.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp))) {
    const contenido = e.message?.content;
    if (e.type === 'user') {
      if (e.isCompactSummary) {
        turnos.push({ hora: e.timestamp, compactacion: true });
        continue;
      }
      if (e.isMeta || esResultadoDeHerramienta(contenido)) continue;
      if (e.origin && e.origin.kind !== 'human') continue;
      const texto = textoDe(contenido);
      if (!texto) continue;
      const anterior = turnos.at(-1);
      // El mismo mensaje dos veces seguidas (reenvío): cuenta una sola vez.
      if (anterior && !anterior.compactacion && anterior.usuario === texto && !anterior.final) continue;
      turnos.push({ hora: e.timestamp, usuario: texto, final: '', herramientas: {} });
    } else {
      const turno = turnos.at(-1);
      if (!turno || turno.compactacion) continue;
      for (const b of contenido || []) {
        if (b.type === 'text' && b.text.trim()) turno.final = b.text.trim();
        if (b.type === 'tool_use') turno.herramientas[b.name] = (turno.herramientas[b.name] || 0) + 1;
      }
    }
  }
  // Un mensaje que no tuvo respuesta porque el usuario lo cortó y mandó otro (o lo corrigió) no aporta:
  // cuenta el que vino después.
  return turnos.filter((t, i) => t.compactacion || t.final || Object.keys(t.herramientas).length || i === turnos.length - 1);
}

const recortar = (texto, maximo) => (texto.length > maximo ? `${texto.slice(0, maximo)}…` : texto);

// ---------------------------------------------------------------------------------------------
// Textos para la sesión

export function reglasRegistro() {
  return [
    `Notas de la sesión (con una sesión o con varias):`,
    `- Antes de empezar un cambio, anotá qué vas a hacer: ${comandoCli('nota --en-curso "<qué y para qué>"')}. Si cambiás de tarea, actualizalo. Así, si la sesión se compacta o se cierra, queda escrito qué estaba en curso.`,
    `- Cada commit se anota solo en tu nota; después agregá en 1 a 3 renglones qué hiciste y por qué: ${comandoCli('nota "<texto>"')}.`,
    `- Anotá también lo importante que no es un commit: decisiones tomadas, resultados de una investigación o un relevamiento (además de su memoria, si corresponde).`,
    `- Al terminar el trabajo de la sesión: /cierre-sesion (escribe tu resumen). El día se cierra con /cierre-dia.`,
  ].join('\n');
}

// Aviso del rol con el que quedó registrada una sesión sola en el proyecto.
export const rolConfirmado = (sesion) =>
  sesion.rol === 'main'
    ? 'Quedaste registrada en la bitácora: sos la main y la única sesión abierta en este proyecto.'
    : `Quedaste registrada en la bitácora como ${sesion.etiqueta}.`;

// Avisos del registro al arrancar una sesión (o al retomarla después de una compactación).
export function avisosAlArrancar(p, sesion) {
  const textos = [reglasRegistro()];
  if (sesion.enCurso) textos.push(`Tenías anotado en curso: "${sesion.enCurso.texto}" (desde las ${horaCorta(sesion.enCurso.hora)}).`);
  const atrasados = diasSinCerrar(p);
  if (atrasados.length) {
    textos.push(
      `Quedaron días sin cerrar: ${atrasados.map((d) => `${d.dia} (${d.cuantas} ${d.cuantas === 1 ? 'sesión' : 'sesiones'})`).join(', ')}. ` +
        `Mencionáselo al usuario en una línea: se cierran con /cierre-dia <fecha>.`,
    );
  }
  return textos;
}

// ---------------------------------------------------------------------------------------------
// Hooks del registro

// En cada evento: guarda dónde está el transcript de la sesión y, como mucho una vez por minuto, la
// hora de su última actividad. Devuelve el registro actualizado.
export function registrarActividad(p, sesion, entrada) {
  const sid = entrada.session_id;
  const transcript = entrada.transcript_path;
  const nuevoTranscript = transcript && sid && sesion.transcripts?.[sid] !== transcript;
  const actualizarHora = !sesion.ultima || Date.now() - Date.parse(sesion.ultima) > 60 * 1000;
  if (!nuevoTranscript && !actualizarHora) return sesion;
  return (
    actualizarSesion(p, sesion.id, (s) => ({
      ...(nuevoTranscript ? { transcripts: { ...(s.transcripts || {}), [sid]: transcript } } : {}),
      ...(actualizarHora ? { ultima: ahora() } : {}),
    })) || sesion
  );
}

// Antes de una herramienta. Edición de un archivo del repo sin nada "En curso": pide anotarlo (una
// vez por tramo entre commits). Commit: guarda el HEAD de antes, para saber después si se hizo.
export function antesDeHerramienta(p, sesion, entrada, herramientas) {
  const avisos = [];
  const ruta = herramientas.rutaDe(entrada);
  if (herramientas.HERRAMIENTAS_DE_ARCHIVO.has(entrada.tool_name) && ruta && claveRuta(ruta).startsWith(claveRuta(p.arbol) + '/')) {
    if (!sesion.enCurso && !sesion.enCursoPedido) {
      actualizarSesion(p, sesion.id, { enCursoPedido: true });
      avisos.push(`Antes de este cambio, anotá qué vas a hacer: ${comandoCli('nota --en-curso "<qué y para qué>"')}. Si la sesión se compacta o se cierra, queda escrito qué estaba en curso.`);
    }
  }
  if (herramientas.HERRAMIENTAS_DE_CONSOLA.has(entrada.tool_name) && esCommit(entrada.tool_input?.command)) {
    let head = null;
    try {
      head = git(p.arbol, 'rev-parse', 'HEAD').trim();
    } catch {}
    actualizarSesion(p, sesion.id, { headAntesDelCommit: head });
  }
  return avisos;
}

// Después de una herramienta. Si un commit se hizo (el HEAD cambió), lo anota en la nota, vacía
// "En curso" y pide agregar qué se hizo y por qué.
export function despuesDeHerramienta(p, sesion, entrada, herramientas) {
  if (!herramientas.HERRAMIENTAS_DE_CONSOLA.has(entrada.tool_name) || !esCommit(entrada.tool_input?.command)) return [];
  let commit;
  try {
    const [hash, corto, asunto] = git(p.arbol, 'log', '-1', '--format=%H%x09%h%x09%s').trim().split('\t');
    commit = { hash, corto, asunto };
  } catch {
    return [];
  }
  // Se relee el registro: el HEAD de antes lo guardó el hook anterior, en otro proceso.
  const registro = leerJson(archivoSesion(p, sesion.id)) || sesion;
  const seHizo = commit.hash && commit.hash !== registro.headAntesDelCommit && !(registro.commits || []).includes(commit.hash);
  if (!seHizo) {
    actualizarSesion(p, sesion.id, { headAntesDelCommit: null });
    return [];
  }
  actualizarSesion(p, sesion.id, (s) => ({ commits: [...(s.commits || []), commit.hash], enCurso: null, enCursoPedido: false, headAntesDelCommit: null }));
  anotarEnNota(p, sesion, `commit ${commit.corto}: ${commit.asunto}`);
  return [`Hiciste un commit (quedó anotado en tu nota): agregá en 1 a 3 renglones qué hiciste y por qué con ${comandoCli('nota "<texto>"')}.`];
}

// Al abrir una sesión sola: borra las sesiones terminadas cuyo día ya terminó y quedó archivado, y
// que no tienen nada nuevo ni cambios sin commitear (todo lo suyo ya está en el archivo del día). Las
// de hoy se quedan: si el día se vuelve a cerrar, el archivo se rearma con ellas.
export function limpiarArchivadas(p) {
  const pendientes = cambiosSinCommitear(p.arbol);
  const hoy = fechaLocal();
  for (const s of todasLasSesiones(p)) {
    if (diaDe(s) >= hoy || estaViva(s) || pendienteDeArchivar(p, s)) continue;
    if (archivosDe(p, s.id).some((a) => pendientes.has(claveRuta(a.ruta)))) continue;
    registrarEvento(p, `borrado: ${s.etiqueta} (día ${diaDe(s)} ya archivado)`);
    borrarSesion(p, s.id);
  }
}

// ---------------------------------------------------------------------------------------------
// Comandos de consola

function exigirSesion(p) {
  const sesion = sesionActual(p);
  if (!sesion) {
    console.log('Esta sesión no está registrada en la bitácora (¿corrió el hook?).');
    process.exit(1);
  }
  return sesion;
}

// Texto que llega por la entrada estándar (vacío si no llega nada).
function leerEntrada() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

// bitacora nota "<texto>"  |  bitacora nota --en-curso "<texto>"
export function cmdNota(args) {
  const p = proyectoActual();
  const sesion = exigirSesion(p);
  const enCurso = args[0] === '--en-curso';
  const texto = (enCurso ? args.slice(1) : args).join(' ').trim();
  if (!texto) return console.log('Uso: bitacora nota "<texto>"  |  bitacora nota --en-curso "<qué vas a hacer y para qué>"');
  if (enCurso) {
    actualizarSesion(p, sesion.id, { enCurso: { texto, hora: ahora() }, enCursoPedido: false });
    anotarEnNota(p, sesion, `en curso: ${texto}`);
    return console.log(`[${sesion.etiqueta}] En curso: "${texto}".`);
  }
  anotarEnNota(p, sesion, texto);
  console.log(`[${sesion.etiqueta}] Anotado.`);
}

// bitacora resumen [--de <sesión>] [--desde-transcript] ["<texto>"]   (o el texto por la entrada estándar)
// Guarda el resumen de una sesión. Sin --de, el de esta sesión (y vacía su "En curso").
export function cmdResumen(args) {
  const p = proyectoActual();
  const actual = sesionActual(p);
  const i = args.indexOf('--de');
  const ref = i >= 0 ? args[i + 1] : null;
  const desdeTranscript = args.includes('--desde-transcript');
  const sueltos = args.filter((a, j) => a !== '--desde-transcript' && j !== i && j !== i + 1);
  const texto = (sueltos.join(' ').trim() || leerEntrada()).trim();
  if (!texto) return console.log('Uso: bitacora resumen [--de <sesión>] [--desde-transcript] "<texto>"   (o el texto por la entrada estándar)');
  const sesion = ref ? sesionPorRef(p, ref) : actual;
  if (!sesion) return console.log(ref ? `No encontré una sesión "${ref}" (los ids salen en bitacora dias).` : 'Esta sesión no está registrada en la bitácora.');
  escribirJson(archivoResumen(p, sesion.id), { texto, hora: ahora(), autor: actual?.etiqueta || null, desdeTranscript });
  if (!ref || sesion.id === actual?.id) actualizarSesion(p, sesion.id, { enCurso: null, enCursoPedido: false });
  console.log(`Resumen guardado para ${sesion.etiqueta} (${idCorto(sesion)}, día ${diaDe(sesion)}).`);
}

// bitacora dias: los días con sesiones sin archivar, y los archivados con novedades después del cierre.
export function cmdDias() {
  const p = proyectoActual();
  const actual = sesionActual(p);
  const hoy = fechaLocal();
  let alguno = false;
  for (const [dia, sesiones] of sesionesPorDia(p)) {
    const sinArchivar = sesiones.filter((s) => !s.archivada);
    const conNovedades = sesiones.filter((s) => s.archivada && novedadesTrasArchivo(p, s));
    if (!sinArchivar.length && !conNovedades.length) continue;
    alguno = true;
    const estado = sinArchivar.length ? 'sin cerrar' : 'cerrado, con novedades después del cierre';
    console.log(`${dia}${dia === hoy ? ' (hoy)' : ''} · ${sesiones.length} ${sesiones.length === 1 ? 'sesión' : 'sesiones'} · ${estado}`);
    const nombres = nombresDelDia(sesiones);
    for (const s of sesiones) {
      const resumen = resumenDe(p, s.id);
      console.log(
        `   ${nombres.get(s.id)} (${idCorto(s)})${s.id === actual?.id ? ' (esta sesión)' : ''} · ${horaCorta(s.inicio)}–${estaViva(s) ? '…' : horaCorta(ultimaActividad(p, s))} · ${estadoDe(s)} · ` +
          (resumen ?`con resumen${resumen.desdeTranscript ? ' (desde el transcript)' : ''}${resumenViejo(p, s) ? ' viejo (siguió trabajando después)' : ''}` : 'sin resumen') +
          (s.archivada ? (novedadesTrasArchivo(p, s) ? ' · con novedades después del cierre' : ' · archivada') : ''),
      );
    }
  }
  if (!alguno) console.log('No hay días sin cerrar.');
}

// bitacora transcript <sesión>: la versión condensada de la conversación de una sesión.
export function cmdTranscript(ref) {
  const p = proyectoActual();
  const sesion = sesionPorRef(p, ref);
  if (!sesion) return console.log(`Uso: bitacora transcript <sesión>   (el id, o su comienzo, sale en bitacora dias)`);
  const turnos = turnosDe(p, sesion);
  if (!transcriptsDe(p, sesion).length) return console.log(`No encontré el transcript de ${sesion.etiqueta} (${idCorto(sesion)}): resumila con su nota (bitacora ver ${diaDe(sesion)}).`);
  console.log(`Transcript condensado de ${sesion.etiqueta} (${idCorto(sesion)}) · día ${diaDe(sesion)} · desde las ${horaCorta(sesion.inicio)}`);
  console.log(`${turnos.filter((t) => !t.compactacion).length} turnos: el mensaje del usuario y cómo terminó cada turno. Al resumir, nunca copiar valores de secretos o credenciales.\n`);
  for (const t of turnos) {
    if (t.compactacion) {
      console.log(`[${horaCorta(t.hora)}] (la sesión se compactó acá)\n`);
      continue;
    }
    const herramientas = Object.entries(t.herramientas).map(([n, c]) => `${n}×${c}`).join(', ');
    console.log(`[${horaCorta(t.hora)}] Usuario: ${recortar(t.usuario, 400)}`);
    console.log(`        Claude: ${t.final ? recortar(t.final.replace(/\s+/g, ' '), 600) : '(sin respuesta de texto)'}${herramientas ? `   [${herramientas}]` : ''}\n`);
  }
}

// Las secciones que Claude le pasa al archivar (por la entrada estándar), por su título.
const SECCIONES = ['Resumen del día', 'Conexiones', 'Pendientes', 'Docs que quedaron atrás'];
function leerSecciones(texto) {
  const secciones = {};
  let actual = null;
  for (const linea of texto.split('\n')) {
    const titulo = linea.match(/^##\s+(.+?)\s*$/);
    if (titulo) {
      actual = titulo[1];
      if (!SECCIONES.includes(actual)) throw new Error(`Sección desconocida: "${actual}". Las que van: ${SECCIONES.join(', ')}.`);
      secciones[actual] = [];
    } else if (actual) {
      secciones[actual].push(linea);
    }
  }
  return Object.fromEntries(Object.entries(secciones).map(([k, v]) => [k, v.join('\n').trim()]).filter(([, v]) => v));
}

const diaSiguiente = (dia) => {
  const d = new Date(`${dia}T12:00:00`);
  d.setDate(d.getDate() + 1);
  return fechaLocal(d.toISOString());
};

// Los commits de un día en todas las ramas locales, con la sesión que los hizo si se sabe. previos
// son los renglones del archivo del día anterior (hash corto → renglón): si la sesión de un commit ya
// no está en la bitácora, se conserva el renglón que la nombraba.
function commitsDelDia(p, dia, sesiones, nombres, previos = new Map()) {
  let salida = '';
  try {
    salida = git(p.proyecto, 'log', '--branches', `--since=${dia}T00:00:00`, `--until=${diaSiguiente(dia)}T00:00:00`, '--reverse', '--format=%H%x09%h%x09%s');
  } catch {
    return [];
  }
  return salida
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [hash, corto, asunto] = l.split('\t');
      const quien = sesiones.find((s) => (s.commits || []).includes(hash));
      if (!quien && previos.has(corto)) return previos.get(corto);
      return `- ${corto} ${asunto}${quien ? ` (${nombres.get(quien.id)})` : ''}`;
    });
}

// Lo que hay que conservar de un archivo del día que ya existía (un cierre anterior del mismo día):
// las secciones de sesiones que ya no están en la bitácora (se copian tal cual, para que rearmar el
// archivo nunca pierda una sesión) y los renglones de sus commits. Cada sesión se reconoce por su id
// corto en el título ("### main (1a2b3c4d) · 09:00–..."); en un archivo viejo sin ids, por su nombre
// y su hora de inicio.
function delCierreAnterior(texto, sesiones) {
  const seccion = (titulo) => {
    const m = texto.match(new RegExp(`^## ${titulo}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm'));
    return m ? m[1] : '';
  };
  const bloques = seccion('Sesiones').split(/^(?=### )/m).filter((b) => b.startsWith('### '));
  const conservadas = [];
  for (const bloque of bloques) {
    const m = bloque.match(/^### (.+?)(?: \(([^()\s]+)\))? · (\d\d:\d\d)/);
    if (!m) continue;
    const [, nombre, id, inicio] = m;
    const sigue = sesiones.some((s) =>
      id ? idCorto(s) === id : horaCorta(s.inicio) === inicio && nombre.startsWith(s.rol === 'main' ? 'main' : s.etiqueta),
    );
    // Las sesiones vacías que anotaban los archivos viejos ("se abrió sin actividad") no se conservan.
    const vacia = bloque.split('\n')[0].includes('se abrió sin actividad');
    if (!sigue && !vacia) conservadas.push({ nombre, texto: bloque.trim() });
  }
  const commits = new Map();
  for (const linea of seccion('Commits del día').split('\n')) {
    const m = linea.match(/^- (\S+) .*\)$/);
    if (m) commits.set(m[1], linea);
  }
  return { conservadas, commits };
}

// bitacora archivar [fecha]: arma resumenes/<fecha>.md en la carpeta de memoria del proyecto. El
// resumen del día y las conexiones (y, si hay, pendientes y docs atrasados) llegan por la entrada
// estándar como secciones "## ..."; todo lo demás sale de los datos de la bitácora.
export function cmdArchivar(fecha) {
  const p = proyectoActual();
  const dia = fecha || fechaLocal();
  if (!fechaValida(dia)) return console.log('Uso: bitacora archivar [AAAA-MM-DD]   (las secciones van por la entrada estándar)');
  const actual = sesionActual(p);
  const sesiones = sesionesPorDia(p).get(dia) || [];
  if (!sesiones.length) {
    console.log(`No hay sesiones del ${dia} en la bitácora.`);
    process.exit(1);
  }
  const { carpeta, configurada } = carpetaMemoria(p);
  const destino = path.join(carpeta, 'resumenes', `${dia}.md`);
  const rehecho = fs.existsSync(destino);
  const anterior = rehecho ? delCierreAnterior(fs.readFileSync(destino, 'utf8'), sesiones) : { conservadas: [], commits: new Map() };
  const nombres = nombresDelDia(sesiones, anterior.conservadas.filter((b) => b.nombre.startsWith('main')).length);
  const sinResumen = sesiones.filter((s) => !resumenDe(p, s.id));
  const viejos = sesiones.filter((s) => resumenViejo(p, s));
  if (sinResumen.length || viejos.length) {
    const lista = (ss) => ss.map((s) => `${nombres.get(s.id)} (${idCorto(s)})`).join(', ');
    if (sinResumen.length) console.log(`Faltan resúmenes de: ${lista(sinResumen)}.`);
    if (viejos.length) console.log(`Resúmenes viejos (la sesión siguió trabajando después de escribirlo; hay que rehacerlo con lo último): ${lista(viejos)}.`);
    console.log('Cada sesión lo escribe en su /cierre-sesion; el de una sesión sin cierre se arma con bitacora transcript <sesión> + su nota y se guarda con bitacora resumen --de <sesión> --desde-transcript.');
    process.exit(1);
  }
  const secciones = leerSecciones(leerEntrada());
  if (!secciones['Resumen del día']) {
    console.log('Falta la sección "## Resumen del día" en la entrada estándar.');
    process.exit(1);
  }

  const proyecto = path.basename(p.proyecto);
  const quien = actual ? nombres.get(actual.id) || actual.etiqueta : 'consola';
  const md = [
    '---',
    `fecha: ${dia}`,
    `proyecto: ${proyecto}`,
    `cerrado: ${fechaLocal()} ${horaCorta(ahora())} por ${quien}`,
    `sesiones: ${sesiones.length + anterior.conservadas.length}`,
    '---',
    '',
    `# ${dia} · ${proyecto}`,
    '',
    '## Resumen del día',
    '',
    secciones['Resumen del día'],
    '',
  ];
  if (secciones['Conexiones']) md.push('## Conexiones', '', secciones['Conexiones'], '');
  md.push('## Sesiones', '');
  for (const bloque of anterior.conservadas) md.push(bloque.texto, '');
  for (const s of sesiones) {
    const nombre = `${nombres.get(s.id)} (${idCorto(s)})`;
    const estado = s.id === actual?.id || (s.cerroElDia && !estaViva(s)) ? 'cerró el día' : estadoDe(s);
    const fin = estaViva(s) && s.id !== actual?.id ? '…' : horaCorta(s.id === actual?.id ? ahora() : ultimaActividad(p, s));
    const resumen = resumenDe(p, s.id);
    md.push(`### ${nombre} · ${horaCorta(s.inicio)}–${fin} · ${estado}`, '');
    if (resumen.desdeTranscript) md.push(`> Resumen armado por ${resumen.autor || 'otra sesión'} desde el transcript (la sesión no hizo su cierre).`, '');
    md.push(sinTitulos(resumen.texto.trim()), '', '**Notas**', '', leerNota(p, s.id) || '_(sin notas)_', '');
  }
  const commits = commitsDelDia(p, dia, sesiones, nombres, anterior.commits);
  md.push('## Commits del día', '', commits.length ? commits.join('\n') : '_(ninguno)_', '');
  if (secciones['Pendientes']) md.push('## Pendientes', '', secciones['Pendientes'], '');
  if (secciones['Docs que quedaron atrás']) md.push('## Docs que quedaron atrás', '', secciones['Docs que quedaron atrás'], '');

  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.writeFileSync(destino, md.join('\n').replace(/\n{3,}/g, '\n\n'));
  const marca = ahora();
  for (const s of sesiones) actualizarSesion(p, s.id, { archivada: marca });
  // La que cierra el día lo deja marcado, para que un cierre posterior del mismo día la siga mostrando así.
  if (actual && sesiones.some((s) => s.id === actual.id)) actualizarSesion(p, actual.id, { cerroElDia: true });
  registrarEvento(p, `archivado el ${dia} (${sesiones.length} sesiones) en ${destino}`);
  console.log(`${rehecho ? 'Rehecho' : 'Guardado'}: ${conBarras(destino)}`);
  if (anterior.conservadas.length) {
    console.log(`Del cierre anterior se conservaron tal cual ${anterior.conservadas.length} ${anterior.conservadas.length === 1 ? 'sesión que ya no está' : 'sesiones que ya no están'} en la bitácora: ${anterior.conservadas.map((b) => b.nombre).join(', ')}.`);
  }
  if (!configurada) {
    console.log('El proyecto no tiene autoMemoryDirectory: quedó en la memoria local de esta máquina, sin sincronizar (con memory-sync, `memoria vincular <nombre>` lo pasa al repo de memorias).');
  }
  console.log(`Siguiente: bitacora limpiar ${dia}`);
}

// bitacora limpiar [fecha] [--forzar]: borra los datos de las sesiones de ese día, ya archivado. Las
// que siguen abiertas se conservan (se borran solas cuando terminan). Se niega si el día no está
// archivado, o si sus sesiones dejaron cambios sin commitear (salvo --forzar). Hoy no borra nada: el
// día puede volver a cerrarse, y para rearmar su archivo hacen falta todas sus sesiones; se limpia
// solo al abrir una sesión un día posterior.
export function cmdLimpiar(fecha, forzar) {
  const p = proyectoActual();
  const dia = fecha || fechaLocal();
  if (!fechaValida(dia)) return console.log('Uso: bitacora limpiar [AAAA-MM-DD] [--forzar]');
  const sesiones = sesionesPorDia(p).get(dia) || [];
  if (!sesiones.length) return console.log(`No hay datos del ${dia} en la bitácora.`);
  const sinArchivar = sesiones.filter((s) => pendienteDeArchivar(p, s));
  if (sinArchivar.length) {
    console.log(`El ${dia} tiene sesiones sin archivar o con novedades después del archivo (${sinArchivar.map((s) => `${s.etiqueta} ${idCorto(s)}`).join(', ')}). Primero: bitacora archivar ${dia}.`);
    process.exit(1);
  }
  if (dia >= fechaLocal()) {
    return console.log(`El ${dia} es hoy: sus datos se quedan por si el día se vuelve a cerrar, y se limpian solos al abrir una sesión desde mañana.`);
  }
  const cambios = cambiosSinCommitear(p.arbol);
  const pendientes = [...new Set(sesiones.flatMap((s) => archivosDe(p, s.id)).filter((a) => cambios.has(claveRuta(a.ruta))).map((a) => relativa(p, a.ruta)))];
  if (pendientes.length && !forzar) {
    console.log(`Las sesiones del ${dia} dejaron cambios sin commitear: ${pendientes.join(', ')}. Resolvelos primero, o usá "limpiar ${dia} --forzar".`);
    process.exit(1);
  }
  let borradas = 0;
  for (const s of sesiones) {
    if (estaViva(s)) continue;
    borrarSesion(p, s.id);
    borradas++;
  }
  registrarEvento(p, `limpieza del ${dia}: ${borradas} sesiones borradas`);
  const abiertas = sesiones.length - borradas;
  console.log(`Bitácora del ${dia} limpia (${borradas} ${borradas === 1 ? 'sesión borrada' : 'sesiones borradas'}${abiertas ? `; ${abiertas} sigue${abiertas === 1 ? '' : 'n'} abierta${abiertas === 1 ? '' : 's'} y se borra${abiertas === 1 ? '' : 'n'} sola${abiertas === 1 ? '' : 's'} al terminar` : ''}).`);
}

// Para la vista completa: estado, nombre del día, resumen y "En curso" de cada sesión.
export const infoDeSesion = (p, s, nombres) => ({
  nombre: nombres.get(s.id),
  estado: estadoDe(s),
  resumen: resumenDe(p, s.id),
  resumenViejo: resumenViejo(p, s),
  fin: estaViva(s) ? null : ultimaActividad(p, s),
});
export { sesionesPorDia, nombresDelDia };
