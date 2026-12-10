// Coordinación entre sesiones: lo que hace falta cuando hay dos o más sesiones abiertas a la vez en
// el mismo repo ("modo coordinado"). Avisos de archivos compartidos y de sesiones que se abren o se
// cierran, bloqueo de comandos de git que arrastran o borran trabajo ajeno y del deploy con cambios
// de otras sesiones, dueño de cada archivo, foco y traspasos de tareas.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {
  ahora, claveRuta, conBarras, leerJson, escribirJson, todasLasSesiones, estaViva, archivosDe, carpetasDe,
  archivoArchivos, archivoNota, archivoVistos, carpetaTraspasos, cambiosSinCommitear, invocacionesDeGit,
  anotarEnNota, actualizarSesion, relativa, comandoCli, proyectoActual, sesionActual, horaCorta, diaDe, fechaLocal,
} from './nucleo.mjs';

// ---------------------------------------------------------------------------------------------
// Comandos peligrosos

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
  // También la memoria sincronizada entre máquinas: ~/claude-memoria.
  const sincronizada = claveRuta(path.join(os.homedir(), 'claude-memoria'));
  return (
    clave === `${base}/claude.md` ||
    (clave.startsWith(`${base}/projects/`) && clave.includes('/memory/') && clave.endsWith('.md')) ||
    (clave.startsWith(`${sincronizada}/`) && clave.endsWith('.md'))
  );
}

// ---------------------------------------------------------------------------------------------
// Dueño de cada archivo

// Dueño de un archivo: si la tarea se traspasó, quien la recibió (el último traspaso que lo incluye);
// si no, la sesión que lo editó primero (entre las que lo tienen en su lista).
function duenioDe(p, ruta, sesiones) {
  const clave = claveRuta(ruta);
  const traspaso = todosLosTraspasos(p)
    .filter((t) => t.receptor && t.archivos.some((r) => claveRuta(r) === clave))
    .at(-1);
  const receptor = traspaso && sesiones.find((s) => s.id === traspaso.receptor);
  if (receptor) return receptor;
  let duenio = null;
  for (const s of sesiones) {
    const primera = archivosDe(p, s.id).find((a) => claveRuta(a.ruta) === clave);
    if (primera && (!duenio || primera.hora < duenio.hora)) duenio = { sesion: s, hora: primera.hora };
  }
  return duenio?.sesion || null;
}

// Archivos de una sesión que siguen con cambios sin commitear, con su dueño si son compartidos.
// El dueño va con su id (`duenioId`, para comparar) y su etiqueta (`duenio`, para mostrar): las
// etiquetas se repiten entre días, el id no.
export function pendientesDe(p, sesion, sesiones, cambios) {
  const vistos = new Map();
  for (const a of archivosDe(p, sesion.id)) {
    const clave = claveRuta(a.ruta);
    if (!cambios.has(clave) || vistos.has(clave)) continue;
    const otras = sesiones.filter((s) => s.id !== sesion.id && archivosDe(p, s.id).some((b) => claveRuta(b.ruta) === clave));
    const duenio = otras.length ? duenioDe(p, a.ruta, [sesion, ...otras]) : sesion;
    vistos.set(clave, { ruta: a.ruta, compartidoCon: otras.map((s) => s.etiqueta), duenio: duenio?.etiqueta, duenioId: duenio?.id });
  }
  return [...vistos.values()];
}

// ---------------------------------------------------------------------------------------------
// Textos para la sesión

export const describir = (s) => `${s.etiqueta} (nombre para mensajes: ${s.nombre})`;

// Una sesión con su foco y las carpetas que está tocando: para saber qué zonas están ocupadas.
export function describirConFoco(p, s) {
  const carpetas = carpetasDe(p, s);
  return (
    `${describir(s)} — foco: ${s.foco ? `"${s.foco.texto}"` : 'sin declarar'}` +
    (carpetas.length ? `; toca: ${carpetas.join(', ')}` : '')
  );
}

export function reglasCoordinacion() {
  return [
    `Reglas mientras haya otras sesiones abiertas en este proyecto:`,
    `- Commiteá sólo tus archivos: ${comandoCli('mis-archivos')} te los lista; agregalos por nombre (git add -- <archivos>). Están bloqueados git add -A/./-u, commit -a, stash, reset --hard, checkout/restore . y clean.`,
    `- Un archivo que tocaron dos sesiones lo commitea su dueño (la primera que lo editó). Si no sos el dueño, coordiná con él por SendMessage antes de commitear.`,
    `- Declará en qué estás trabajando con ${comandoCli('foco "<en qué estás>"')}, y actualizalo cuando cambies de tarea. Las demás sesiones lo ven.`,
    `- Para ver qué hace cada sesión (foco, notas, carpetas que toca): ${comandoCli('ver')}. Usalo antes de proponer algo que pueda cruzarse con otra sesión, o cuando el usuario pregunte con qué seguir.`,
    `- Si el usuario dice que una tarea tuya la sigue otra sesión: ${comandoCli('pasar <main|paralela-N|nueva> "<qué sigue, en qué estado quedó y qué falta>"')}. Sus archivos pasan a ser de quien la recibe.`,
    `- Memorias: actualizá las de lo que trabajaste, sólo con Edit (reescribir una memoria existente con Write está bloqueado).`,
    `- Pushear y deployar lo hace la main, salvo que el usuario diga otra cosa. Nunca deployar con cambios sin commitear en la carpeta.`,
  ].join('\n');
}

// ---------------------------------------------------------------------------------------------
// Traspasos: una sesión le pasa una tarea a otra (o a la próxima que se abra)
//
// Quien pasa la tarea escribe el traspaso en SU archivo (traspasos/<id>.jsonl). Quien la recibe la
// "reclama" creando traspasos/entregados/<id del traspaso> en exclusiva: así, aunque dos sesiones lo
// vean a la vez, sólo una se la queda.

export function todosLosTraspasos(p) {
  const lista = [];
  let nombres = [];
  try {
    nombres = fs.readdirSync(carpetaTraspasos(p)).filter((n) => n.endsWith('.jsonl'));
  } catch {
    return lista;
  }
  for (const n of nombres) {
    for (const linea of fs.readFileSync(path.join(carpetaTraspasos(p), n), 'utf8').split('\n')) {
      if (!linea) continue;
      const t = JSON.parse(linea);
      try {
        t.receptor = fs.readFileSync(path.join(carpetaTraspasos(p), 'entregados', t.id), 'utf8').trim();
      } catch {
        t.receptor = null;
      }
      lista.push(t);
    }
  }
  return lista.sort((a, b) => a.hora.localeCompare(b.hora));
}

// Entrega a esta sesión los traspasos dirigidos a ella que nadie reclamó todavía.
export function recibirTraspasos(p, sesion) {
  const avisos = [];
  for (const t of todosLosTraspasos(p)) {
    if (t.receptor || t.de === sesion.id) continue;
    // "nueva": una sesión registrada después del traspaso (se registra con su primer mensaje).
    // Una etiqueta (main, paralela-N) sólo vale dentro de un día: lo recibe la sesión con esa etiqueta
    // si es del día del traspaso o si ya existía cuando se hizo (una que pasó la medianoche).
    const esParaMi =
      t.para === 'nueva'
        ? sesion.inicio > t.hora
        : t.para === sesion.etiqueta && (diaDe(sesion) === fechaLocal(t.hora) || sesion.inicio < t.hora);
    if (!esParaMi) continue;
    try {
      fs.mkdirSync(path.join(carpetaTraspasos(p), 'entregados'), { recursive: true });
      fs.writeFileSync(path.join(carpetaTraspasos(p), 'entregados', t.id), sesion.id, { flag: 'wx' });
    } catch {
      continue; // Otra sesión la reclamó primero.
    }
    // Los archivos de la tarea pasan a la lista de esta sesión (así los ve en mis-archivos).
    fs.mkdirSync(path.dirname(archivoArchivos(p, sesion.id)), { recursive: true });
    for (const ruta of t.archivos) {
      fs.appendFileSync(archivoArchivos(p, sesion.id), JSON.stringify({ hora: ahora(), ruta, herramienta: 'traspaso' }) + '\n');
    }
    anotarEnNota(p, sesion, `recibí de ${t.deEtiqueta}: ${t.texto}`);
    const notaDeOrigen = fs.existsSync(archivoNota(p, t.de)) ? ` Leé su nota antes de seguir: ${conBarras(archivoNota(p, t.de))}.` : '';
    avisos.push(
      `TRASPASO: ${t.deEtiqueta} te pasó esta tarea: "${t.texto}". ` +
        (t.archivos.length ? `Archivos (ahora son tuyos para commitear): ${t.archivos.map((r) => relativa(p, r)).join(', ')}. ` : '') +
        `${notaDeOrigen} Contale al usuario en una línea que la recibiste.`,
    );
  }
  return avisos;
}

// ---------------------------------------------------------------------------------------------
// Avisos de lo que pasó con las otras sesiones

// Compara las otras sesiones con lo que esta sesión ya sabía y arma los avisos de lo que cambió.
export function avisosNuevos(p, sesion, sesiones, arbol) {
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
    const foco = s.foco?.texto || null;
    if (!antes && viva) avisos.push(`Se abrió otra sesión en este proyecto: ${describirConFoco(p, s)}.`);
    else if (antes && viva && foco && foco !== antes.foco) avisos.push(`${s.etiqueta} ahora trabaja en: "${foco}".`);
    if (terminadas.includes(s)) {
      const suyos = archivosDe(p, s.id).filter((a) => pendientes?.has(claveRuta(a.ruta)));
      const sinCommit = [...new Set(suyos.map((a) => relativa(p, a.ruta)))];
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
    vistos.sesiones[s.id] = { viva, foco };
  }
  avisos.push(...recibirTraspasos(p, sesion));

  // Si se fue la main y quedan paralelas, no se promueve a nadie (cambiarían sus reglas a mitad de
  // trabajo): sólo se avisa. La próxima sesión que se abra será la main.
  const seFueLaMain = terminadas.some((s) => s.rol === 'main') && !sesiones.some((s) => s.rol === 'main' && estaViva(s));
  if (seFueLaMain && sesion.rol !== 'main') {
    avisos.push('La main se cerró y no hay otra main abierta. Seguí con tu trabajo; push y deploy sólo si el usuario lo pide. Si hace falta, cualquier sesión puede hacer el /cierre-dia.');
  }

  const hayOtras = sesiones.some((s) => s.id !== sesion.id && estaViva(s));
  if (hayOtras && !vistos.reglasDadas) {
    avisos.push(`Ahora hay sesiones en paralelo: sos ${describir(sesion)}.\n${reglasCoordinacion()}`);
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

// Al arrancar, lo que ya existe no es "nuevo" para esta sesión.
export function marcarVistos(p, sesion, reglasDadas = false) {
  const vistos = { sesiones: {}, reglasDadas };
  for (const s of todasLasSesiones(p)) if (s.id !== sesion.id) vistos.sesiones[s.id] = { viva: estaViva(s), foco: s.foco?.texto || null };
  escribirJson(archivoVistos(p, sesion.id), vistos);
}

// Con otras sesiones abiertas, el foco hace falta para que las demás sepan qué zona está ocupada.
// Se recuerda como mucho cada 30 minutos mientras no se declare.
export function recordarFoco(p, sesion) {
  if (sesion.foco) return [];
  const vistos = leerJson(archivoVistos(p, sesion.id), {});
  if (vistos.focoRecordado && Date.now() - Date.parse(vistos.focoRecordado) < 30 * 60 * 1000) return [];
  escribirJson(archivoVistos(p, sesion.id), { ...vistos, focoRecordado: ahora() });
  return [`Todavía no declaraste tu foco: cuando sepas en qué vas a trabajar, corré ${comandoCli('foco "<en qué estás>"')}.`];
}

// ---------------------------------------------------------------------------------------------
// Antes de cada herramienta: bloqueos y avisos de archivos compartidos.
// Devuelve { negar: motivo } para bloquear la herramienta, o { avisos: [...] }.

export const HERRAMIENTAS_DE_ARCHIVO = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export const HERRAMIENTAS_DE_CONSOLA = new Set(['Bash', 'PowerShell']);
export const rutaDe = (entrada) => entrada.tool_input?.file_path || entrada.tool_input?.notebook_path;

export function revisarHerramienta(p, sesion, sesiones, otrasVivas, entrada) {
  const herramienta = entrada.tool_name;
  const avisos = [];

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
      return { negar: `Bloqueado por la bitácora: hay cambios sin commitear ${ajenos.length ? 'de otra sesión' : 'en la carpeta'} (${lista}) y un deploy los subiría. Resolvelos (o /cierre-dia) y deployá con la carpeta limpia.` };
    }
  }

  if (!otrasVivas.length) return { avisos };

  if (HERRAMIENTAS_DE_ARCHIVO.has(herramienta)) {
    const ruta = rutaDe(entrada);
    if (!ruta) return { avisos };
    if (herramienta === 'Write' && esMemoria(ruta) && fs.existsSync(ruta)) {
      return { negar: 'Hay otras sesiones abiertas: una memoria que ya existe se edita con Edit (cambios puntuales), no se reescribe entera con Write, para no pisar lo que haya escrito otra sesión.' };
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
    return { avisos };
  }

  if (HERRAMIENTAS_DE_CONSOLA.has(herramienta)) {
    const comando = String(entrada.tool_input?.command || '');
    const mismoArbol = otrasVivas.filter((s) => claveRuta(s.arbol || p.arbol) === claveRuta(p.arbol));
    if (mismoArbol.length) {
      const prohibido = comandoProhibido(comando);
      if (prohibido) {
        return {
          negar:
            `Bloqueado por la bitácora: ${prohibido.que} afecta los cambios de las otras sesiones abiertas en esta carpeta (${mismoArbol.map((s) => s.etiqueta).join(', ')}). ` +
            `Para commitear, agregá tus archivos por nombre: ${comandoCli('mis-archivos')} te los lista.`,
        };
      }
    }
  }
  return { avisos };
}

// ---------------------------------------------------------------------------------------------
// Comandos de consola

export function cmdMisArchivos() {
  const p = proyectoActual();
  const sesion = sesionActual(p);
  if (!sesion) return console.log('Esta sesión no está registrada en la bitácora (¿corrió el hook?). Revisá git status a mano.');
  const pendientes = pendientesDe(p, sesion, todasLasSesiones(p), cambiosSinCommitear(p.arbol));
  if (!pendientes.length) return console.log(`[${sesion.etiqueta}] No tenés archivos con cambios sin commitear.`);
  const propios = pendientes.filter((a) => a.duenioId === sesion.id);
  const ajenos = pendientes.filter((a) => a.duenioId !== sesion.id);
  console.log(`[${sesion.etiqueta}] Tus archivos con cambios sin commitear:`);
  for (const a of propios) console.log(`  ${relativa(p, a.ruta)}${a.compartidoCon.length ? `   (compartido con ${a.compartidoCon.join(', ')}; sos el dueño, incluye sus cambios)` : ''}`);
  if (ajenos.length) {
    console.log('Compartidos cuyo dueño es otra sesión (no los commitees vos; coordiná por mensaje):');
    for (const a of ajenos) console.log(`  ${relativa(p, a.ruta)}   (dueño: ${a.duenio})`);
  }
  if (propios.length) console.log(`\nPara agregarlos:  git add -- ${propios.map((a) => `"${relativa(p, a.ruta)}"`).join(' ')}`);
  console.log('(Los archivos fuera del repo, como las memorias, no se commitean.)');
}

// Declara en qué está trabajando esta sesión: lo ven las demás y queda en su nota.
export function cmdFoco(texto) {
  const p = proyectoActual();
  const sesion = sesionActual(p);
  if (!sesion) return console.log('Esta sesión no está registrada en la bitácora.');
  if (!texto) return console.log(`[${sesion.etiqueta}] Foco actual: ${sesion.foco ? `"${sesion.foco.texto}"` : 'sin declarar'}. Para cambiarlo: bitacora foco "<en qué estás>"`);
  actualizarSesion(p, sesion.id, { foco: { texto, hora: ahora() } });
  anotarEnNota(p, sesion, `foco: ${texto}`);
  console.log(`[${sesion.etiqueta}] Foco: "${texto}".`);
}

// Pasa una tarea de esta sesión a otra (main, paralela-N) o a la próxima sesión en la que se escriba (nueva).
// Los archivos de esta sesión con cambios sin commitear viajan con la tarea.
export function cmdPasar(destino, texto) {
  const p = proyectoActual();
  const sesion = sesionActual(p);
  if (!sesion) return console.log('Esta sesión no está registrada en la bitácora.');
  if (!/^(main|paralela-\d+|nueva)$/.test(destino || '') || !texto) {
    return console.log('Uso: bitacora pasar <main|paralela-N|nueva> "<qué sigue, en qué estado quedó y qué falta>"');
  }
  if (destino === sesion.etiqueta) return console.log('No podés pasarte una tarea a vos misma.');
  const sesiones = todasLasSesiones(p);
  const archivos = pendientesDe(p, sesion, sesiones, cambiosSinCommitear(p.arbol))
    .filter((a) => a.duenioId === sesion.id)
    .map((a) => a.ruta);
  const traspaso = { id: crypto.randomUUID(), de: sesion.id, deEtiqueta: sesion.etiqueta, para: destino, texto, hora: ahora(), archivos };
  fs.mkdirSync(carpetaTraspasos(p), { recursive: true });
  fs.appendFileSync(path.join(carpetaTraspasos(p), `${sesion.id}.jsonl`), JSON.stringify(traspaso) + '\n');
  anotarEnNota(p, sesion, `traspaso a ${destino}: ${texto}${archivos.length ? ` (archivos: ${archivos.map((r) => relativa(p, r)).join(', ')})` : ''}`);
  const abierta = destino !== 'nueva' && sesiones.some((s) => s.etiqueta === destino && estaViva(s));
  console.log(
    `[${sesion.etiqueta}] Traspaso anotado para ${destino}` +
      (destino === 'nueva' ? ': lo recibe la próxima sesión en la que se escriba.' : abierta ? ': lo recibe en su próxima acción.' : ` (todavía no hay una sesión ${destino} abierta: lo recibe cuando exista).`) +
      (archivos.length ? `\nArchivos que pasan con la tarea: ${archivos.map((r) => relativa(p, r)).join(', ')}` : '') +
      `\nSi a tu nota le falta el estado de la tarea, agregalo con bitacora nota "<texto>".`,
  );
}

// Los traspasos que nadie recibió todavía, como renglones para mostrar.
export function traspasosSinRecibir(p) {
  return todosLosTraspasos(p)
    .filter((t) => !t.receptor)
    .map((t) => `- ${t.deEtiqueta} → ${t.para} (${horaCorta(t.hora)}): ${t.texto}`);
}
