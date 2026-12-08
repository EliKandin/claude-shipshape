#!/usr/bin/env node
// Bitácora de sesiones de Claude Code: el registro del trabajo de cada día en un repo, con una sesión
// o con varias a la vez.
//
// Se usa de dos maneras:
//   - Como hook de Claude Code:  node bitacora.mjs hook   (lee el evento por stdin)
//   - A mano o desde un skill:   bitacora <comando>   (`bitacora` es el atajo de bin/; equivale a
//                                node bitacora.mjs <comando>)
//
// Está en partes: nucleo.mjs (sesiones, archivos, notas, git), registro.mjs (notas, resúmenes y el
// archivo de cada día) y coordinacion.mjs (lo que hace falta cuando hay varias sesiones abiertas a la
// vez). Este archivo reparte los eventos y los comandos, y arma las vistas que usan las dos partes.
//
// Regla de diseño: si algo falla, el script no bloquea nada (sale sin decir nada y anota el error en
// errores.log). Un hook roto nunca debe frenar el trabajo.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  ERRORES, ahora, horaCorta, fechaLocal, fechaValida, claveRuta, todasLasSesiones, estaViva, diaDe, idCorto,
  archivosDe, carpetasDe, anotarArchivo, registrarSesion, sesionProvisoria, sesionesQueCuentan, buscarSesion, actualizarSesion,
  registrarEvento, borrarSesion, archivoVistos, cambiosSinCommitear, leerNota, relativa, responder, contexto,
  proyectoDe, proyectoActual, sesionActual, anotarError,
} from './nucleo.mjs';
import * as coordinacion from './coordinacion.mjs';
import * as registro from './registro.mjs';

// ---------------------------------------------------------------------------------------------
// Hook: punto de entrada de los eventos de Claude Code

function hook() {
  const entrada = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  const evento = entrada.hook_event_name;
  const sid = entrada.session_id;
  const pid = Number(process.env.CLAUDE_PID) || null;
  const p = proyectoDe(entrada.cwd || process.cwd());
  if (!p || !sid) return;

  // Fin de sesión: sólo marcarla (hay 1,5 s de margen). Un /clear no termina la sesión. Si quedó
  // registrada sin ningún mensaje del usuario, se borra: para la bitácora no existió.
  if (evento === 'SessionEnd') {
    if (entrada.reason === 'clear') return;
    const sesion = buscarSesion(todasLasSesiones(p), sid, pid);
    registrarEvento(p, `aviso de fin: ${sesion?.etiqueta || 'sesión sin registro'} (sesión ${sid}, proceso ${pid}, motivo ${entrada.reason})`);
    if (!sesion) return;
    if (!registro.tuvoActividad(p, sesion)) {
      registrarEvento(p, `descartada: ${sesion.etiqueta} (sesión ${sesion.id}), sin ningún mensaje del usuario`);
      return borrarSesion(p, sesion.id);
    }
    actualizarSesion(p, sesion.id, { fin: { motivo: entrada.reason, hora: ahora() } });
    return;
  }

  if (evento === 'SessionStart') {
    registrarEvento(p, `apertura (${entrada.source || '?'}): sesión ${sid}, proceso ${pid}`);
    registro.descartarVacias(p);
  }

  // Después de un /clear el session_id cambia y el proceso no: sólo ahí se busca también por proceso.
  const porProceso = evento === 'SessionStart' && entrada.source === 'clear';
  let sesion = buscarSesion(todasLasSesiones(p), sid, pid, porProceso);
  // Una sesión que recién se abre no se registra hasta el primer mensaje del usuario: recibe los
  // avisos de arranque con el rol que tendría, sin dejar nada escrito. Si se cierra sin escribir, no
  // ocupa el lugar de la main, no abre el modo coordinado ni deja su día sin cerrar.
  if (!sesion && evento === 'SessionStart') {
    return alArrancar(p, sesionProvisoria(p, sid, pid), false, entrada, sesionesQueCuentan(p).filter((s) => estaViva(s)));
  }

  // Cualquier otro evento registra la sesión si hace falta (así funciona aunque SessionStart no haya
  // corrido) y anota la actividad. Fuera del arranque, que haya un evento ya dice que el usuario
  // escribió (las herramientas corren dentro de un turno).
  const conMensaje = evento !== 'SessionStart';
  let nueva = false;
  const alRegistrarse = [];
  if (!sesion || evento === 'SessionStart' || sesion.fin || sesion.pid !== pid) {
    ({ sesion, nueva } = registrarSesion(p, sid, pid, p.arbol, { porProceso, conMensaje }));
    if (nueva && conMensaje && !fs.existsSync(archivoVistos(p, sesion.id))) {
      // Primer mensaje de una sesión nueva: lo que ya existe no es nuevo para ella, y se le confirma el
      // rol (el del arranque era provisorio). Con otras sesiones abiertas, el rol y las reglas llegan
      // en los avisos de coordinación.
      coordinacion.marcarVistos(p, sesion);
      alRegistrarse.push(registro.rolConfirmado(sesion));
    }
  } else if (conMensaje && !sesion.primerMensaje) {
    sesion = actualizarSesion(p, sesion.id, { primerMensaje: ahora() }) || sesion;
  }
  sesion = registro.registrarActividad(p, sesion, entrada);

  const sesiones = sesionesQueCuentan(p, sesion.id);
  const otrasVivas = sesiones.filter((s) => s.id !== sesion.id && estaViva(s));
  const coordinado = otrasVivas.length > 0;
  if (coordinado && !sesion.coordinada) sesion = actualizarSesion(p, sesion.id, { coordinada: true }) || sesion;
  if (coordinado) alRegistrarse.length = 0;

  if (evento === 'SessionStart') return alArrancar(p, sesion, nueva, entrada, otrasVivas);
  if (evento === 'UserPromptSubmit') {
    const avisos = [...alRegistrarse, ...coordinacion.avisosNuevos(p, sesion, sesiones, p.arbol)];
    if (coordinado) avisos.push(...coordinacion.recordarFoco(p, sesion));
    // El nombre de la sesión (para mandarle mensajes) se pone con el rol ya definitivo.
    if (!sesion.titulo && !entrada.session_title) {
      actualizarSesion(p, sesion.id, { titulo: sesion.nombre });
      return responder(evento, { sessionTitle: sesion.nombre, ...(avisos.length ? { additionalContext: `[Bitácora de sesiones]\n${avisos.join('\n')}` } : {}) });
    }
    return contexto(evento, avisos);
  }
  if (evento === 'PreToolUse') {
    const avisos = [...alRegistrarse, ...coordinacion.avisosNuevos(p, sesion, sesiones, p.arbol)];
    const revision = coordinacion.revisarHerramienta(p, sesion, sesiones, otrasVivas, entrada);
    if (revision.negar) return responder('PreToolUse', { permissionDecision: 'deny', permissionDecisionReason: revision.negar });
    avisos.push(...revision.avisos, ...registro.antesDeHerramienta(p, sesion, entrada, coordinacion));
    return contexto(evento, avisos);
  }
  if (evento === 'PostToolUse') {
    const ruta = coordinacion.rutaDe(entrada);
    if (coordinacion.HERRAMIENTAS_DE_ARCHIVO.has(entrada.tool_name) && ruta) anotarArchivo(p, sesion, ruta, entrada.tool_name);
    const avisos = [...alRegistrarse, ...coordinacion.avisosNuevos(p, sesion, sesiones, p.arbol)];
    avisos.push(...registro.despuesDeHerramienta(p, sesion, entrada, coordinacion));
    return contexto(evento, avisos);
  }
}

// Al arrancar (o al retomar después de una compactación o un /clear): quién es la sesión, las reglas
// de las notas y, si hay otras sesiones abiertas, las de la coordinación.
// Una sesión provisoria (todavía sin registrar) no deja nada escrito: lo que ya vio y los traspasos
// que le tocan se resuelven cuando se registra, con su primer mensaje.
function alArrancar(p, sesion, nueva, entrada, otrasVivas) {
  const textos = [];
  if (!otrasVivas.length) {
    registro.limpiarArchivadas(p);
    textos.push(`Bitácora activa: sos la main y la única sesión abierta en este proyecto.${sesion.provisoria ? ' (Se confirma con tu primer mensaje.)' : ''}`);
    if (!sesion.provisoria) coordinacion.marcarVistos(p, sesion);
  } else {
    const lista = otrasVivas.map((s) => coordinacion.describirConFoco(p, s)).join('\n  ');
    textos.push(`Bitácora activa: sos ${coordinacion.describir(sesion)}${sesion.provisoria ? ' (se confirma con tu primer mensaje)' : ''}. Otras sesiones abiertas en este proyecto (evitá sus zonas):\n  ${lista}`, coordinacion.reglasCoordinacion());
    if (!sesion.provisoria) coordinacion.marcarVistos(p, sesion, true);
  }
  textos.push(...registro.avisosAlArrancar(p, sesion));
  if (!sesion.provisoria) textos.push(...coordinacion.recibirTraspasos(p, sesion));
  const extra = { additionalContext: `[Bitácora de sesiones]\n${textos.join('\n')}` };
  // El nombre sirve para que una paralela le pueda escribir a la main por SendMessage. Una sesión
  // provisoria no lo recibe: su rol todavía puede cambiar.
  if (nueva && !entrada.session_title) {
    extra.sessionTitle = sesion.nombre;
    actualizarSesion(p, sesion.id, { titulo: sesion.nombre });
  }
  responder('SessionStart', extra);
}

// ---------------------------------------------------------------------------------------------
// Vistas

// bitacora ver [fecha]: por sesión, su estado, foco, "En curso", carpetas, pendientes, nota y si ya
// tiene resumen. Sin fecha, todas las sesiones que hay en la bitácora, agrupadas por día.
function cmdVer(fecha) {
  const p = proyectoActual();
  if (fecha && !fechaValida(fecha)) return console.log('Uso: bitacora ver [AAAA-MM-DD]');
  const actual = sesionActual(p);
  const todas = todasLasSesiones(p);
  const cambios = cambiosSinCommitear(p.arbol);
  const lineas = [`# Bitácora de ${path.basename(p.proyecto)} (${fechaLocal()} ${horaCorta(ahora())})`, ''];
  let alguna = false;
  for (const [dia, sesiones] of registro.sesionesPorDia(p)) {
    if (fecha && dia !== fecha) continue;
    alguna = true;
    lineas.push(`## ${dia}`, '');
    const nombres = registro.nombresDelDia(sesiones);
    for (const s of sesiones) {
      const info = registro.infoDeSesion(p, s, nombres);
      lineas.push(`### ${info.nombre} (${idCorto(s)})${s.id === actual?.id ? ' (esta sesión)' : ''} · ${horaCorta(s.inicio)}–${info.fin ? horaCorta(info.fin) : '…'} · ${info.estado}${s.archivada ? ' · archivada' : ''}`);
      lineas.push(`- Foco: ${s.foco ? `${s.foco.texto} (desde ${horaCorta(s.foco.hora)})` : 'sin declarar'}`);
      if (s.enCurso) lineas.push(`- En curso: ${s.enCurso.texto} (desde ${horaCorta(s.enCurso.hora)})`);
      const carpetas = carpetasDe(p, s, 12);
      if (carpetas.length) lineas.push(`- Carpetas que tocó: ${carpetas.join(', ')}`);
      const pendientes = coordinacion.pendientesDe(p, s, todas, cambios);
      if (pendientes.length) lineas.push(`- Sin commitear: ${pendientes.map((a) => relativa(p, a.ruta) + (a.duenio !== s.etiqueta ? ` (dueño ${a.duenio})` : '')).join(', ')}`);
      lineas.push(`- Resumen: ${info.resumen ? `sí${info.resumen.desdeTranscript ? ' (desde el transcript)' : ''}${info.resumenViejo ? ', pero viejo: siguió trabajando después de escribirlo' : ''}` : 'todavía no'}`);
      lineas.push('', leerNota(p, s.id) || '_(nota vacía)_', '');
    }
  }
  if (!alguna) lineas.push(fecha ? `Sin sesiones del ${fecha}.` : 'Sin sesiones registradas.');
  const sinRecibir = coordinacion.traspasosSinRecibir(p);
  if (sinRecibir.length) lineas.push('## Traspasos sin recibir', ...sinRecibir, '');
  console.log(lineas.join('\n'));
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

// bitacora estado: las sesiones con su día, archivos sin commitear de cada una, cambios sin dueño,
// puertos de desarrollo abiertos y errores del hook.
function cmdEstado() {
  const p = proyectoActual();
  const actual = sesionActual(p);
  const sesiones = todasLasSesiones(p).filter((s) => registro.tuvoActividad(p, s));
  const cambios = cambiosSinCommitear(p.arbol);
  console.log(`Bitácora de ${p.proyecto}\n`);
  if (!sesiones.length) console.log('Sin sesiones registradas.');
  const atribuidos = new Set();
  for (const s of sesiones) {
    const viva = estaViva(s);
    const estado = viva ? 'abierta' : s.fin ? `cerrada ${horaCorta(s.fin.hora)}` : 'murió (sin aviso de cierre)';
    console.log(
      `[${s.etiqueta}] (${idCorto(s)})${s.id === actual?.id ? ' (esta sesión)' : ''} día ${diaDe(s)} desde ${horaCorta(s.inicio)} · ${estado} · cierre: ${s.cierre ? horaCorta(s.cierre) : 'no'}` +
        `${s.archivada ? ' · archivada' : ''}${s.arbol && claveRuta(s.arbol) !== claveRuta(p.arbol) ? ` · worktree ${s.arbol}` : ''}`,
    );
    for (const a of archivosDe(p, s.id)) atribuidos.add(claveRuta(a.ruta));
    const pendientes = coordinacion.pendientesDe(p, s, sesiones, cambios);
    for (const a of pendientes) console.log(`    sin commitear: ${relativa(p, a.ruta)}${a.compartidoCon.length ? ` (compartido, dueño ${a.duenio})` : ''}`);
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

// bitacora cierre-hecho: marca que esta sesión hizo su /cierre-sesion.
function cmdCierreHecho() {
  const p = proyectoActual();
  const sesion = sesionActual(p);
  if (!sesion) return console.log('Esta sesión no está registrada en la bitácora.');
  actualizarSesion(p, sesion.id, { cierre: ahora() });
  console.log(`[${sesion.etiqueta}] Cierre registrado.`);
}

// ---------------------------------------------------------------------------------------------

const USO = [
  'Uso: bitacora <comando>',
  '  nota "<texto>" | nota --en-curso "<texto>"     anotar en la nota de esta sesión',
  '  resumen [--de <sesión>] [--desde-transcript]  guardar el resumen de una sesión (texto o entrada estándar)',
  '  dias                                          días sin cerrar y sus sesiones',
  '  ver [AAAA-MM-DD]                              la bitácora completa (o la de un día)',
  '  transcript <sesión>                           la conversación de una sesión, condensada',
  '  archivar [AAAA-MM-DD]                         arma resumenes/<fecha>.md (secciones por entrada estándar)',
  '  limpiar [AAAA-MM-DD] [--forzar]               borra los datos de un día pasado ya archivado',
  '  estado | mis-archivos | cierre-hecho | foco "<texto>" | pasar <main|paralela-N|nueva> "<texto>"',
].join('\n');

// Los comandos que muestran o cierran días borran antes las sesiones vacías ya terminadas (por
// ejemplo, una terminal que se cortó sin que corriera el aviso de fin).
const LIMPIAN_VACIAS = new Set(['dias', 'ver', 'estado', 'archivar', 'limpiar']);

const [, , comando, ...resto] = process.argv;
try {
  if (LIMPIAN_VACIAS.has(comando)) registro.descartarVacias(proyectoActual());
  if (comando === 'hook') hook();
  else if (comando === 'nota') registro.cmdNota(resto);
  else if (comando === 'resumen') registro.cmdResumen(resto);
  else if (comando === 'dias') registro.cmdDias();
  else if (comando === 'ver') cmdVer(resto[0]);
  else if (comando === 'transcript') registro.cmdTranscript(resto[0]);
  else if (comando === 'archivar') registro.cmdArchivar(resto.find((a) => !a.startsWith('--')));
  else if (comando === 'limpiar') registro.cmdLimpiar(resto.find((a) => !a.startsWith('--')), resto.includes('--forzar'));
  else if (comando === 'estado') cmdEstado();
  else if (comando === 'mis-archivos') coordinacion.cmdMisArchivos();
  else if (comando === 'cierre-hecho') cmdCierreHecho();
  else if (comando === 'foco') coordinacion.cmdFoco(resto.join(' ').trim());
  else if (comando === 'pasar') coordinacion.cmdPasar(resto[0], resto.slice(1).join(' ').trim());
  else console.log(USO);
} catch (error) {
  // Un hook falla en silencio y deja el error en errores.log (que `estado` muestra); un comando se lo
  // muestra a quien lo corrió, que ya lo ve.
  if (comando === 'hook') anotarError(error);
  else {
    console.error(error.message || error);
    process.exitCode = 1;
  }
}
