// Simulación de la bitácora: dispara los eventos de hooks de varias sesiones sobre un repo temporal y
// comprueba avisos, bloqueos, notas, resúmenes, el archivo del día y los comandos.
// Uso: node tests/simulacion.mjs
// Las "sesiones" son procesos dormidos: la bitácora sólo necesita que su PID exista.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/bitacora.mjs', import.meta.url));

// Repo temporal con un commit inicial.
const REPO = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bitacora-prueba-')));
const gitRepo = (...a) => execFileSync('git', ['-C', REPO, ...a], { stdio: 'ignore' });
fs.writeFileSync(path.join(REPO, 'a.txt'), 'hola\n');
gitRepo('init', '-q');
gitRepo('add', 'a.txt');
gitRepo('-c', 'user.name=prueba', '-c', 'user.email=prueba@example.com', 'commit', '-qm', 'inicio');

// Una memoria de mentira, para probar el bloqueo de Write sobre memorias.
const CARPETA_MEMORIA = path.join(os.homedir(), '.claude', 'projects', 'zz-prueba-bitacora');
const MEMORIA = path.join(CARPETA_MEMORIA, 'memory', 'MEMORY.md');
fs.mkdirSync(path.dirname(MEMORIA), { recursive: true });
fs.writeFileSync(MEMORIA, '# prueba\n');
const CLAVE = REPO.replace(/[^A-Za-z0-9]/g, '-');

// Procesos "dormidos" que hacen de sesiones de Claude (sólo importa que su PID exista).
const dormir = () => spawn(process.execPath, ['-e', 'setTimeout(()=>{},600000)'], { stdio: 'ignore' });
const A = dormir();
const B = dormir();

// `entorno`: variables de entorno de más para ese evento.
function hook(pid, sid, evento, extra = {}, entorno = {}) {
  const entrada = JSON.stringify({ session_id: sid, cwd: REPO, hook_event_name: evento, ...extra });
  const salida = execFileSync(process.execPath, [SCRIPT, 'hook'], { input: entrada, env: { ...process.env, CLAUDE_PID: String(pid), ...entorno }, encoding: 'utf8' });
  return salida ? JSON.parse(salida) : null;
}
// Corre un comando de la bitácora como si lo corriera esa sesión. `entrada` = lo que llega por la
// entrada estándar (por ejemplo, el texto de un resumen).
function cliCon(pid, sid, entrada, ...args) {
  try {
    return execFileSync(process.execPath, [SCRIPT, ...args], { cwd: REPO, input: entrada, env: { ...process.env, CLAUDE_PID: String(pid), CLAUDE_CODE_SESSION_ID: sid }, encoding: 'utf8' });
  } catch (error) {
    return String(error.stdout) + String(error.stderr);
  }
}
const cli = (pid, sid, ...args) => cliCon(pid, sid, '', ...args);
const commitear = (archivo) => {
  gitRepo('add', '--', archivo);
  gitRepo('-c', 'user.name=prueba', '-c', 'user.email=prueba@example.com', 'commit', '-qm', `cambio en ${archivo}`);
};
const dos = (n) => String(n).padStart(2, '0');
const fechaLocal = (d) => `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
const HOY = fechaLocal(new Date());
const AYER_D = new Date(Date.now() - 26 * 3600 * 1000);
const AYER = fechaLocal(AYER_D);
const DATOS = path.join(os.homedir(), '.claude', 'bitacora', 'datos', CLAVE);
// Mueve el inicio de una sesión a ayer (para probar días atrasados y sesiones que pasan la medianoche).
function moverAAyer(sid) {
  const carpeta = path.join(DATOS, 'sesiones');
  const archivo = fs.readdirSync(carpeta).map((n) => path.join(carpeta, n)).find((f) => JSON.parse(fs.readFileSync(f, 'utf8')).sids.includes(sid));
  fs.writeFileSync(archivo, JSON.stringify({ ...JSON.parse(fs.readFileSync(archivo, 'utf8')), inicio: AYER_D.toISOString() }));
}
// Carpeta de memoria de mentira (la de autoMemoryDirectory) y la estándar de este repo de prueba.
const MEMORIA_CONFIGURADA = fs.mkdtempSync(path.join(os.tmpdir(), 'bitacora-memoria-'));
const MEMORIA_ESTANDAR = path.join(os.homedir(), '.claude', 'projects', CLAVE, 'memory');
const procesos = [];
const texto = (r) => r?.hookSpecificOutput?.additionalContext || r?.hookSpecificOutput?.permissionDecisionReason || '(nada)';
const decision = (r) => r?.hookSpecificOutput?.permissionDecision || 'permitido';
let fallas = 0;
function esperar(nombre, condicion, detalle) {
  console.log(`${condicion ? 'OK  ' : 'FALLA'} ${nombre}`);
  if (!condicion) {
    fallas++;
    console.log('      ', detalle);
  }
}
const editar = (pid, sid, archivo) => {
  const ruta = path.join(REPO, archivo);
  hook(pid, sid, 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: ruta } });
  fs.appendFileSync(ruta, `cambio de ${sid}\n`);
  return hook(pid, sid, 'PostToolUse', { tool_name: 'Edit', tool_input: { file_path: ruta } });
};
const bash = (pid, sid, command) => hook(pid, sid, 'PreToolUse', { tool_name: 'Bash', tool_input: { command } });

try {
  // 1. Sesión A sola.
  let r = hook(A.pid, 'sid-a', 'SessionStart', { source: 'startup' });
  esperar('A arranca como main sola', texto(r).includes('sos la main y la única'), texto(r));
  esperar('A provisoria: sin nombre de sesión hasta su primer mensaje', !r.hookSpecificOutput.sessionTitle, JSON.stringify(r));
  editar(A.pid, 'sid-a', 'a.txt');
  esperar('Sola: git add -A permitido', decision(bash(A.pid, 'sid-a', 'git add -A')) === 'permitido', '');

  // 2. Llega B.
  r = hook(B.pid, 'sid-b', 'SessionStart', { source: 'startup' });
  esperar('B arranca como paralela-1 con reglas', texto(r).includes('paralela-1') && texto(r).includes('Reglas'), texto(r));
  r = hook(A.pid, 'sid-a', 'UserPromptSubmit', { prompt: 'x' });
  esperar('A recibe el nombre de sesión en su primer mensaje', /-main$/.test(r.hookSpecificOutput.sessionTitle), JSON.stringify(r));
  esperar('B sin mensajes todavía no existe: A no se entera', !texto(r).includes('Se abrió otra sesión'), texto(r));
  r = hook(B.pid, 'sid-b', 'UserPromptSubmit', { prompt: 'x' });
  esperar('B se registra con su primer mensaje: se le confirma el rol y se le pide el foco', texto(r).includes('sos paralela-1') && texto(r).includes('Reglas') && texto(r).includes('Todavía no declaraste tu foco'), texto(r));
  r = hook(A.pid, 'sid-a', 'UserPromptSubmit', { prompt: 'x' });
  esperar('A se entera de B y recibe las reglas', texto(r).includes('Se abrió otra sesión') && texto(r).includes('Reglas'), texto(r));
  r = hook(A.pid, 'sid-a', 'UserPromptSubmit', { prompt: 'x' });
  esperar('A no recibe el aviso dos veces', texto(r) === '(nada)', texto(r));

  // 3. Archivo compartido.
  r = hook(B.pid, 'sid-b', 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: path.join(REPO, 'a.txt') } });
  esperar('B recibe aviso de archivo compartido, dueño main', texto(r).includes('Archivo compartido') && texto(r).includes('Dueño (lo commitea): main'), texto(r));
  editar(B.pid, 'sid-b', 'a.txt');
  fs.writeFileSync(path.join(REPO, 'b.txt'), 'nuevo\n');
  hook(B.pid, 'sid-b', 'PostToolUse', { tool_name: 'Write', tool_input: { file_path: path.join(REPO, 'b.txt') } });

  // 4. Comandos.
  const casos = [
    ['git add -A', 'deny'], ['git add .', 'deny'], ['git -C . add --all', 'deny'], ['git add -u', 'deny'],
    ['git commit -am "x"', 'deny'], ['git stash', 'deny'], ['git stash list', 'permitido'],
    ['git reset --hard HEAD', 'deny'], ['git checkout -- .', 'deny'], ['git restore .', 'deny'], ['git clean -fd', 'deny'], ['git clean -n', 'permitido'],
    ['git add -- b.txt && git commit -m "clean up: a stash . -a"', 'permitido'], ['git commit --amend --no-edit', 'permitido'],
    ['cd x; git status && git log --oneline', 'permitido'], ['pnpm run deploy:prod', 'deny'], ['npx wrangler pages deploy dist', 'deny'],
  ];
  for (const [cmd, esperado] of casos) {
    const d = decision(bash(B.pid, 'sid-b', cmd));
    esperar(`B: ${cmd} → ${esperado}`, d === esperado, d);
  }

  // 5. Memorias.
  r = hook(B.pid, 'sid-b', 'PreToolUse', { tool_name: 'Write', tool_input: { file_path: MEMORIA } });
  esperar('B: Write sobre memoria existente → bloqueado', decision(r) === 'deny', texto(r));
  r = hook(B.pid, 'sid-b', 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: MEMORIA } });
  esperar('B: Edit sobre memoria → permitido', decision(r) === 'permitido', texto(r));

  // 6. Un "commit" que no cambió el HEAD (falló, o no había nada): no se anota nada.
  bash(B.pid, 'sid-b', 'git commit -m "algo"');
  r = hook(B.pid, 'sid-b', 'PostToolUse', { tool_name: 'Bash', tool_input: { command: 'git commit -m "algo"' } });
  esperar('B: un commit que no se hizo no pide nota', !texto(r).includes('Hiciste un commit'), texto(r));

  // 7. mis-archivos.
  let s = cli(B.pid, 'sid-b', 'mis-archivos');
  esperar('mis-archivos de B: b.txt propio y a.txt ajeno (dueño main)', s.includes('b.txt') && /a\.txt\s+\(dueño: main\)/.test(s), s);
  s = cli(A.pid, 'sid-a', 'mis-archivos');
  esperar('mis-archivos de A: a.txt compartido, A es dueña', s.includes('a.txt') && s.includes('sos el dueño') && !s.includes('b.txt'), s);

  // 7b. Foco.
  r = hook(B.pid, 'sid-b', 'UserPromptSubmit', { prompt: 'x' });
  esperar('B sin foco: el recordatorio no se repite antes de media hora', !texto(r).includes('Todavía no declaraste tu foco'), texto(r));
  s = cli(B.pid, 'sid-b', 'foco', 'filtros del panel de envíos');
  esperar('B declara su foco', s.includes('Foco: "filtros del panel de envíos"'), s);
  r = hook(A.pid, 'sid-a', 'UserPromptSubmit', { prompt: 'x' });
  esperar('A se entera del foco de B', texto(r).includes('paralela-1 ahora trabaja en: "filtros del panel de envíos"'), texto(r));
  esperar('A ya recibió el recordatorio antes: no se repite', !texto(r).includes('Todavía no declaraste tu foco'), texto(r));

  // 7c. Traspaso de B a la main: b.txt pasa a ser de A.
  s = cli(B.pid, 'sid-b', 'pasar', 'main', 'terminá b.txt, falta el renglón final');
  esperar('B anota el traspaso con b.txt', s.includes('Traspaso anotado para main') && s.includes('b.txt'), s);
  r = hook(A.pid, 'sid-a', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'git status' } });
  esperar('A recibe el traspaso con b.txt y la nota de B', texto(r).includes('TRASPASO') && texto(r).includes('b.txt') && texto(r).includes('sid-b.md'), texto(r));
  r = hook(A.pid, 'sid-a', 'UserPromptSubmit', { prompt: 'x' });
  esperar('El traspaso no se entrega dos veces', !texto(r).includes('TRASPASO'), texto(r));
  s = cli(A.pid, 'sid-a', 'mis-archivos');
  esperar('b.txt ahora es de A', /b\.txt/.test(s.split('Compartidos')[0]), s);
  s = cli(B.pid, 'sid-b', 'mis-archivos');
  esperar('b.txt ya no es de B (dueño main)', /b\.txt\s+\(dueño: main\)/.test(s), s);

  // 7d. Traspaso a la próxima sesión en la que se escriba.
  s = cli(B.pid, 'sid-b', 'pasar', 'nueva', 'revisar el texto del filtro');
  esperar('B anota un traspaso para la próxima sesión', s.includes('la próxima sesión en la que se escriba'), s);

  // 7e. Vista completa.
  s = cli(A.pid, 'sid-a', 'ver');
  esperar('ver muestra foco, nota con el traspaso y traspasos sin recibir', s.includes('Foco: filtros del panel de envíos') && s.includes('traspaso a main') && s.includes('Traspasos sin recibir') && s.includes('paralela-1 → nueva'), s);

  // 8. B muere sin cierre.
  B.kill();
  await new Promise((ok) => setTimeout(ok, 500));
  r = hook(A.pid, 'sid-a', 'UserPromptSubmit', { prompt: 'x' });
  esperar('A se entera de que B murió sin cierre y con pendientes', texto(r).includes('paralela-1') && texto(r).includes('SIN cierre') && texto(r).includes('b.txt'), texto(r));
  esperar('A sale del modo coordinado', texto(r).includes('se terminó el modo coordinado'), texto(r));
  esperar('A sola otra vez: git add -A permitido', decision(bash(A.pid, 'sid-a', 'git add -A')) === 'permitido', '');

  // 8b. C se abre y se cierra mientras A no usa herramientas.
  const C = dormir();
  r = hook(C.pid, 'sid-c', 'SessionStart', { source: 'startup' });
  esperar('C arranca como paralela-2', texto(r).includes('paralela-2'), texto(r));
  esperar('C ve a la main con su foco', texto(r).includes('main (nombre para mensajes'), texto(r));
  esperar('C sin mensajes no recibe traspasos todavía', !texto(r).includes('TRASPASO'), texto(r));
  r = hook(C.pid, 'sid-c', 'UserPromptSubmit', { prompt: 'x' });
  esperar('C recibe el traspaso para la próxima sesión con su primer mensaje', texto(r).includes('TRASPASO') && texto(r).includes('revisar el texto del filtro'), texto(r));
  editar(C.pid, 'sid-c', 'c.txt');
  hook(C.pid, 'sid-c', 'SessionEnd', { reason: 'prompt_input_exit' });
  C.kill();
  r = hook(A.pid, 'sid-a', 'UserPromptSubmit', { prompt: 'x' });
  esperar('A se entera de que C se abrió y se cerró, con c.txt pendiente', texto(r).includes('paralela-2 se abrió y se cerró') && texto(r).includes('c.txt'), texto(r));
  esperar('A no recibe reglas por una sesión ya cerrada', !texto(r).includes('Reglas'), texto(r));

  // 8c. A sola, pero con cambios sin commitear de sesiones cerradas: el deploy se bloquea.
  r = bash(A.pid, 'sid-a', 'npx wrangler pages deploy dist');
  esperar('A sola: deploy bloqueado por cambios de sesiones cerradas', decision(r) === 'deny' && texto(r).includes('de otra sesión'), texto(r));

  // 8c2. Un aviso de fin con el proceso todavía vivo (pasa al cambiar de sesión desde el IDE): la
  // sesión sigue contando como viva y conserva su registro; la que se abre es paralela.
  const D = dormir();
  hook(A.pid, 'sid-a', 'SessionEnd', { reason: 'other' });
  r = hook(D.pid, 'sid-d', 'SessionStart', { source: 'startup' });
  esperar('Aviso de fin con el proceso vivo: la main sigue siendo main y la nueva es paralela', texto(r).includes('sos paralela-3'), texto(r));
  hook(D.pid, 'sid-d', 'UserPromptSubmit', { prompt: 'x' });
  r = hook(A.pid, 'sid-a', 'UserPromptSubmit', { prompt: 'x' });
  esperar('La main sigue con su registro y se entera de la nueva', texto(r).includes('Se abrió otra sesión') && texto(r).includes('paralela-3'), texto(r));

  // 8d. Se cierra la main (su proceso termina) con una paralela abierta: la paralela se entera, y la
  // próxima sesión es main.
  hook(D.pid, 'sid-d', 'UserPromptSubmit', { prompt: 'x' });
  hook(A.pid, 'sid-a', 'SessionEnd', { reason: 'prompt_input_exit' });
  A.kill();
  await new Promise((ok) => setTimeout(ok, 300));
  r = hook(D.pid, 'sid-d', 'UserPromptSubmit', { prompt: 'x' });
  esperar('La paralela se entera de que se cerró la main', texto(r).includes('La main se cerró'), texto(r));
  const E = dormir();
  r = hook(E.pid, 'sid-e', 'SessionStart', { source: 'startup' });
  esperar('La sesión que se abre después pasa a ser la main', texto(r).includes('sos main'), texto(r));
  hook(E.pid, 'sid-e', 'UserPromptSubmit', { prompt: 'x' });
  D.kill();
  E.kill();

  // 9. Estado.
  s = cli(A.pid, 'sid-a', 'estado');
  esperar('estado lista las sesiones', s.includes('[main]') && s.includes('[paralela-1]') && s.includes('[paralela-2]'), s);

  // 10. F se abre sola. Las sesiones terminadas siguen en la bitácora hasta archivar su día; E pasa a
  // ser de ayer (un día sin cerrar).
  moverAAyer('sid-e');
  const F = dormir();
  procesos.push(F);
  r = hook(F.pid, 'sid-f', 'SessionStart', { source: 'startup' });
  esperar('F sola: es la main y la única', texto(r).includes('sos la main y la única'), texto(r));
  esperar('F sola: recibe las reglas de las notas', texto(r).includes('Notas de la sesión') && texto(r).includes('nota --en-curso'), texto(r));
  esperar('F: avisa del día de ayer sin cerrar', texto(r).includes(`Quedaron días sin cerrar: ${AYER} (1 sesión)`), texto(r));
  s = cli(F.pid, 'sid-f', 'estado');
  esperar('Al abrir una sesión sola no se borra ninguna sesión sin archivar', s.includes('[paralela-1]') && s.includes('(sid-e)'), s);

  // 11. "En curso": se pide en la primera edición del tramo, una sola vez.
  const rutaF = path.join(REPO, 'f.txt');
  r = hook(F.pid, 'sid-f', 'PreToolUse', { tool_name: 'Write', tool_input: { file_path: rutaF } });
  esperar('Primera edición sin "En curso": se pide anotarlo', texto(r).includes('Antes de este cambio'), texto(r));
  fs.writeFileSync(rutaF, 'f\n');
  hook(F.pid, 'sid-f', 'PostToolUse', { tool_name: 'Write', tool_input: { file_path: rutaF } });
  r = hook(F.pid, 'sid-f', 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: rutaF } });
  esperar('El pedido de "En curso" no se repite en el mismo tramo', !texto(r).includes('Antes de este cambio'), texto(r));
  s = cli(F.pid, 'sid-f', 'nota', '--en-curso', 'agregar f.txt para probar');
  esperar('nota --en-curso', s.includes('En curso: "agregar f.txt para probar"'), s);
  r = hook(F.pid, 'sid-f', 'SessionStart', { source: 'compact' });
  esperar('Después de compactar: vuelven las reglas y lo que estaba en curso', texto(r).includes('Notas de la sesión') && texto(r).includes('Tenías anotado en curso: "agregar f.txt'), texto(r));

  // 12. Un commit real: se anota solo, vacía "En curso" y pide la nota.
  bash(F.pid, 'sid-f', 'git add -- f.txt && git commit -m "f"');
  commitear('f.txt');
  r = hook(F.pid, 'sid-f', 'PostToolUse', { tool_name: 'Bash', tool_input: { command: 'git add -- f.txt && git commit -m "f"' } });
  esperar('Commit real con una sola sesión: se pide la nota', texto(r).includes('Hiciste un commit'), texto(r));
  s = cli(F.pid, 'sid-f', 'ver', HOY);
  esperar('El commit quedó en la nota y "En curso" se vació', /commit [0-9a-f]{7}: cambio en f\.txt/.test(s) && !s.includes('- En curso:'), s);
  r = hook(F.pid, 'sid-f', 'PostToolUse', { tool_name: 'Bash', tool_input: { command: 'git commit -m "f"' } });
  esperar('El mismo commit no se anota dos veces', !texto(r).includes('Hiciste un commit'), texto(r));
  r = hook(F.pid, 'sid-f', 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: rutaF } });
  esperar('Después del commit, la próxima edición vuelve a pedir "En curso"', texto(r).includes('Antes de este cambio'), texto(r));

  // 13. Una nota puntual (una decisión, una investigación).
  cli(F.pid, 'sid-f', 'nota', 'decidimos guardar los resúmenes en la memoria');
  s = cli(F.pid, 'sid-f', 'ver', HOY);
  esperar('nota puntual en la nota de la sesión', s.includes('decidimos guardar los resúmenes en la memoria'), s);

  // 14. Transcript condensado: mensajes del usuario y cómo terminó cada turno.
  const TRANSCRIPT = path.join(MEMORIA_CONFIGURADA, 'transcript-f.jsonl');
  const linea = (e) => JSON.stringify({ isSidechain: false, ...e });
  fs.writeFileSync(TRANSCRIPT, [
    linea({ type: 'user', uuid: 'u1', timestamp: '2026-01-01T12:00:00.000Z', origin: { kind: 'human' }, message: { content: 'armá el resumen <system-reminder>secreto del sistema</system-reminder>' } }),
    linea({ type: 'user', uuid: 'u1b', timestamp: '2026-01-01T12:00:01.000Z', origin: { kind: 'human' }, message: { content: 'armá el resumen' } }),
    linea({ type: 'assistant', uuid: 'a1', timestamp: '2026-01-01T12:00:02.000Z', message: { content: [{ type: 'tool_use', name: 'Edit' }] } }),
    linea({ type: 'user', uuid: 'r1', timestamp: '2026-01-01T12:00:03.000Z', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
    linea({ type: 'assistant', uuid: 'a2', timestamp: '2026-01-01T12:00:04.000Z', message: { content: [{ type: 'text', text: 'Listo, quedó armado.' }] } }),
    linea({ type: 'user', uuid: 'c1', timestamp: '2026-01-01T12:10:00.000Z', isCompactSummary: true, message: { content: 'resumen de la compactación' } }),
    linea({ type: 'user', uuid: 'u2', timestamp: '2026-01-01T12:11:00.000Z', origin: { kind: 'human' }, message: { content: [{ type: 'text', text: 'otra cosa' }, { type: 'image' }] } }),
    linea({ type: 'assistant', uuid: 'a3', timestamp: '2026-01-01T12:11:05.000Z', message: { content: [{ type: 'text', text: 'Hecho.' }] } }),
  ].join('\n'));
  hook(F.pid, 'sid-f', 'UserPromptSubmit', { prompt: 'x', transcript_path: TRANSCRIPT });
  s = cli(F.pid, 'sid-f', 'transcript', 'sid-f');
  esperar('transcript: mensaje del usuario, respuesta final y herramientas', s.includes('Usuario: armá el resumen') && s.includes('Claude: Listo, quedó armado.') && s.includes('Edit×1'), s);
  esperar('transcript: sin recordatorios del sistema, con la compactación marcada', !s.includes('secreto del sistema') && s.includes('se compactó') && s.includes('otra cosa [imagen]'), s);
  esperar('transcript: un mensaje reenviado cuenta una vez', s.split('Usuario: armá el resumen').length === 2, s);

  // 15. Días sin cerrar.
  s = cli(F.pid, 'sid-f', 'dias');
  esperar('dias: ayer y hoy sin cerrar', s.includes(`${AYER} · 1 sesión · sin cerrar`) && s.includes(`${HOY} (hoy) ·`), s);
  esperar('dias: las dos mains de hoy se numeran', s.includes('main 1 (sid-a)') && s.includes('main 2 (sid-f)'), s);
  esperar('dias: una sesión de pura charla cuenta y pide resumen', /paralela-3 \(sid-d\).*sin resumen/.test(s), s);

  // 16. Archivar hoy, con autoMemoryDirectory configurado en el proyecto.
  fs.mkdirSync(path.join(REPO, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(REPO, '.claude', 'settings.local.json'), JSON.stringify({ autoMemoryDirectory: MEMORIA_CONFIGURADA }));
  s = cli(F.pid, 'sid-f', 'limpiar', HOY);
  esperar('limpiar se niega si el día no está archivado', s.includes(`Primero: bitacora archivar ${HOY}`), s);
  s = cliCon(F.pid, 'sid-f', '## Resumen del día\nx', 'archivar');
  esperar('archivar se niega si faltan resúmenes', s.includes('Faltan resúmenes de') && s.includes('main 1 (sid-a)') && s.includes('paralela-1') && s.includes('paralela-3'), s);
  cliCon(F.pid, 'sid-f', 'Trabajó en a.txt y b.txt.', 'resumen', '--de', 'sid-a', '--desde-transcript');
  cliCon(F.pid, 'sid-f', '### paralela-1 · filtros\n\nFiltros del panel de envíos.', 'resumen', '--de', 'sid-b', '--desde-transcript');
  cliCon(F.pid, 'sid-f', 'Dejó c.txt sin commitear.', 'resumen', '--de', 'sid-c', '--desde-transcript');
  cliCon(F.pid, 'sid-f', 'Sólo charla.', 'resumen', '--de', 'sid-d', '--desde-transcript');
  s = cliCon(F.pid, 'sid-f', 'Probé el registro del día.', 'resumen');
  esperar('resumen propio', s.includes('Resumen guardado para main (sid-f'), s);
  s = cliCon(F.pid, 'sid-f', '## Otra cosa\nx', 'archivar');
  esperar('archivar rechaza secciones desconocidas', s.includes('Sección desconocida'), s);
  s = cliCon(F.pid, 'sid-f', '## Resumen del día\nSe probó todo.\n\n## Conexiones\nA y F tocaron lo mismo.', 'archivar');
  const archivoHoy = path.join(MEMORIA_CONFIGURADA, 'resumenes', `${HOY}.md`);
  esperar('archivar guarda en la carpeta de autoMemoryDirectory', s.includes('Guardado') && fs.existsSync(archivoHoy) && !s.includes('no tiene autoMemoryDirectory'), s);
  let md = fs.existsSync(archivoHoy) ? fs.readFileSync(archivoHoy, 'utf8') : '';
  esperar('archivo del día: encabezado, resumen y conexiones', md.startsWith(`---\nfecha: ${HOY}\n`) && md.includes('## Resumen del día\n\nSe probó todo.') && md.includes('## Conexiones\n\nA y F tocaron lo mismo.'), md);
  esperar('archivo del día: dos mains numeradas, con su id, la que cerró el día', /### main 1 \(sid-a\) · \d\d:\d\d–\d\d:\d\d · terminó sin cierre/.test(md) && /### main 2 \(sid-f\) · [^\n]* · cerró el día/.test(md), md);
  esperar('archivo del día: resúmenes armados desde el transcript, marcados', md.includes('> Resumen armado por main desde el transcript') && md.includes('Filtros del panel de envíos.'), md);
  esperar('archivo del día: los títulos de un resumen pasan a negrita', md.includes('**paralela-1 · filtros**') && !md.includes('### paralela-1 · filtros'), md);
  esperar('archivo del día: notas completas y la sesión de pura charla', md.includes('**Notas**') && md.includes('decidimos guardar los resúmenes') && md.includes('Sólo charla.') && !md.includes('sin actividad'), md);
  esperar('archivo del día: commits con la sesión que los hizo', md.includes('## Commits del día') && md.includes('cambio en f.txt (main 2)'), md);
  s = cliCon(F.pid, 'sid-f', '## Resumen del día\nOtra vez.', 'archivar', HOY);
  esperar('archivar de nuevo rehace el archivo', s.includes('Rehecho') && fs.readFileSync(archivoHoy, 'utf8').includes('Otra vez.'), s);

  // 17. Limpiar hoy no borra nada (ni con --forzar): el día puede volver a cerrarse y para rearmar su
  // archivo hacen falta todas sus sesiones.
  s = cli(F.pid, 'sid-f', 'limpiar', HOY, '--forzar');
  esperar('limpiar hoy: no borra, avisa que se limpia desde mañana', s.includes('es hoy') && s.includes('desde mañana'), s);
  s = cli(F.pid, 'sid-f', 'estado');
  esperar('Después de limpiar hoy: siguen todas', s.includes('[paralela-1]') && s.includes('(sid-f)') && s.includes('(sid-e)'), s);

  // 18. Después del cierre, editar una memoria (fuera del repo) no es una novedad del día; anotar en
  // la nota sí.
  const memoriaF = path.join(MEMORIA_CONFIGURADA, 'estado.md');
  fs.writeFileSync(memoriaF, 'estado\n');
  hook(F.pid, 'sid-f', 'PostToolUse', { tool_name: 'Edit', tool_input: { file_path: memoriaF } });
  s = cli(F.pid, 'sid-f', 'dias');
  esperar('Editar una memoria después del cierre no deja el día con novedades', s.includes('No hay días sin cerrar') || !s.includes(`${HOY} (hoy)`), s);
  cli(F.pid, 'sid-f', 'nota', 'algo más después del cierre');
  s = cli(F.pid, 'sid-f', 'dias');
  esperar('dias: hoy, cerrado con novedades', s.includes(`${HOY} (hoy) · 5 sesiones · cerrado, con novedades después del cierre`), s);

  // 19. Ayer: una sesión que pasa la medianoche, archivada sin autoMemoryDirectory (carpeta estándar).
  const G = dormir();
  procesos.push(G);
  hook(G.pid, 'sid-g', 'SessionStart', { source: 'startup' });
  hook(G.pid, 'sid-g', 'UserPromptSubmit', { prompt: 'x' });
  moverAAyer('sid-g');
  cli(G.pid, 'sid-g', 'nota', 'sigo después de la medianoche');
  s = cli(G.pid, 'sid-g', 'ver', AYER);
  esperar('Pasada la medianoche, el renglón de la nota lleva la fecha', s.includes(`- ${HOY.slice(8, 10)}/${HOY.slice(5, 7)} `) && s.includes('sigo después de la medianoche'), s);
  fs.rmSync(path.join(REPO, '.claude', 'settings.local.json'));
  editar(G.pid, 'sid-g', 'g.txt');
  cliCon(G.pid, 'sid-g', 'Siguió de noche.', 'resumen');
  cli(G.pid, 'sid-g', 'cierre-hecho');
  cliCon(F.pid, 'sid-f', 'Abrió y miró.', 'resumen', '--de', 'sid-e', '--desde-transcript');
  // Archiva otra sesión (F, de hoy) mientras G, que ya hizo su cierre, sigue abierta.
  s = cliCon(F.pid, 'sid-f', '## Resumen del día\nAyer.', 'archivar', AYER);
  const archivoAyer = path.join(MEMORIA_ESTANDAR, 'resumenes', `${AYER}.md`);
  esperar('Sin autoMemoryDirectory: carpeta estándar y aviso', s.includes('no tiene autoMemoryDirectory') && fs.existsSync(archivoAyer), s);
  md = fs.existsSync(archivoAyer) ? fs.readFileSync(archivoAyer, 'utf8') : '';
  esperar('El archivo de ayer tiene la sesión que pasó la medianoche', md.includes('Siguió de noche.') && /### main \(sid-e\) · /.test(md) && md.includes('Abrió y miró.'), md);
  esperar('Una sesión abierta que ya hizo su cierre no figura como "abierta"', /### paralela-\d+ \(sid-g\) · [^\n]* · hizo su cierre \(seguía abierta\)/.test(md), md);

  // Limpiar un día pasado: se niega por los cambios sin commitear de sus sesiones; con --forzar borra
  // las terminadas y deja la que sigue abierta.
  s = cli(F.pid, 'sid-f', 'limpiar', AYER);
  esperar('limpiar se niega con cambios sin commitear', s.includes('dejaron cambios sin commitear') && s.includes('g.txt'), s);
  s = cli(F.pid, 'sid-f', 'limpiar', AYER, '--forzar');
  esperar('limpiar --forzar borra las terminadas y deja la abierta', s.includes('limpia') && s.includes('sigue abierta'), s);
  s = cli(F.pid, 'sid-f', 'estado');
  esperar('Después de limpiar ayer: se fue la terminada de ayer, quedan las de hoy', !s.includes('(sid-e)') && s.includes('(sid-g)') && s.includes('[paralela-1]'), s);
  fs.rmSync(path.join(REPO, 'g.txt'), { force: true });

  // 20. Limpieza automática: al abrir una sesión sola, se borran las terminadas de días pasados
  // archivados sin novedades; las de hoy se quedan, y también la que siguió trabajando después del cierre.
  F.kill();
  G.kill();
  await new Promise((ok) => setTimeout(ok, 300));
  const H = dormir();
  procesos.push(H);
  hook(H.pid, 'sid-h', 'SessionStart', { source: 'startup' });
  hook(H.pid, 'sid-h', 'UserPromptSubmit', { prompt: 'x' });
  s = cli(H.pid, 'sid-h', 'estado');
  esperar('Limpieza automática: se van las archivadas de ayer, quedan las de hoy', !s.includes('(sid-g)') && s.includes('(sid-f)') && s.includes('[paralela-1]'), s);

  // 21. Segundo cierre del mismo día: el archivo se rearma con todas las sesiones de hoy (las del
  // primer cierre siguen en la bitácora), la que cerró antes sigue figurando así, y las mains siguen
  // la numeración.
  fs.writeFileSync(path.join(REPO, '.claude', 'settings.local.json'), JSON.stringify({ autoMemoryDirectory: MEMORIA_CONFIGURADA }));
  cli(H.pid, 'sid-h', 'nota', 'trabajo de la noche');
  cliCon(H.pid, 'sid-h', 'Trabajó de noche.', 'resumen');
  // F siguió trabajando después de su cierre (paso 18): su resumen quedó viejo y el cierre lo frena.
  // El de H, escrito después de su última nota, está al día.
  s = cliCon(H.pid, 'sid-h', '## Resumen del día\nEl día entero.', 'archivar');
  esperar('Resumen viejo: archivar se niega y dice cuál', s.includes('Resúmenes viejos') && s.includes('main 2 (sid-f)') && !s.includes('sid-h') && !s.includes('Faltan resúmenes'), s);
  s = cli(H.pid, 'sid-h', 'dias');
  esperar('dias: marca el resumen viejo', /main 2 \(sid-f\).*con resumen viejo \(siguió trabajando después\)/.test(s) && !/sid-h.*viejo/.test(s), s);
  s = cli(H.pid, 'sid-h', 'ver', HOY);
  esperar('ver: marca el resumen viejo', s.includes('pero viejo: siguió trabajando después de escribirlo'), s);
  cliCon(H.pid, 'sid-h', 'Probé el registro del día y anotó algo más después del cierre.', 'resumen', '--de', 'sid-f', '--desde-transcript');
  s = cliCon(H.pid, 'sid-h', '## Resumen del día\nEl día entero.', 'archivar');
  md = fs.readFileSync(archivoHoy, 'utf8');
  esperar('Segundo cierre: rehecho con las sesiones del primero y la nueva', s.includes('Rehecho') && !s.includes('se conservaron') && md.includes('Trabajó en a.txt y b.txt.') && md.includes('Trabajó de noche.') && md.includes('anotó algo más después del cierre'), s + md);
  esperar('Segundo cierre: las dos que cerraron el día y tres mains', /### main 2 \(sid-f\) · [^\n]* · cerró el día/.test(md) && /### main 3 \(sid-h\) · [^\n]* · cerró el día/.test(md), md);

  // 22. Archivo del día con sesiones que ya no están en la bitácora (borradas antes de este arreglo, o
  // a mano): rearmarlo las conserva tal cual, con los renglones de sus commits. Una del formato nuevo
  // (con id) y una de un archivo viejo (sin id), y sin duplicar las que siguen.
  for (const carpeta of ['sesiones', 'archivos', 'notas', 'vistos', 'resumenes']) {
    for (const ext of ['json', 'jsonl', 'md']) fs.rmSync(path.join(DATOS, carpeta, `sid-f.${ext}`), { force: true });
  }
  fs.writeFileSync(archivoHoy, fs.readFileSync(archivoHoy, 'utf8').replace('## Sesiones\n', '## Sesiones\n\n### main · 06:00–07:00 · cerró el día\n\nSesión vieja, sin id.\n\n**Notas**\n\n- 06:30 algo\n'));
  s = cliCon(H.pid, 'sid-h', '## Resumen del día\nOtra vuelta.', 'archivar');
  md = fs.readFileSync(archivoHoy, 'utf8');
  esperar('Sesiones que ya no están: se conservan y se avisa', s.includes('se conservaron tal cual 2 sesiones') && md.includes('Sesión vieja, sin id.') && md.includes('anotó algo más después del cierre'), s + md);
  esperar('Sesiones que ya no están: sin duplicar las que siguen', md.split('(sid-a)').length === 2 && md.split('Trabajó de noche.').length === 2, md);
  esperar('Sesiones que ya no están: su commit conserva quién lo hizo', md.includes('cambio en f.txt (main 2)'), md);
  esperar('Sesiones que ya no están: las mains de la bitácora se numeran después', /### main 4 \(sid-h\)/.test(md), md);

  // 23. Sesiones vacías (ningún mensaje del usuario): no existen para la bitácora.
  const quedaAlgo = (sid) => fs.readdirSync(DATOS, { recursive: true }).some((n) => String(n).includes(sid));
  const X = dormir();
  procesos.push(X);
  r = hook(X.pid, 'sid-x', 'SessionStart', { source: 'startup' });
  esperar('Vacía: al abrirse recibe los avisos con su rol', texto(r).includes('sos paralela-') && texto(r).includes('Notas de la sesión'), texto(r));
  esperar('Vacía: abrirla no escribe nada', !quedaAlgo('sid-x'), '');
  r = hook(H.pid, 'sid-h', 'UserPromptSubmit', { prompt: 'x' });
  esperar('Vacía: la main no se entera ni pasa a modo coordinado', !texto(r).includes('Se abrió otra sesión') && !texto(r).includes('Reglas'), texto(r));
  esperar('Vacía: no aparece en estado', !cli(H.pid, 'sid-h', 'estado').includes('(sid-x)'), '');
  hook(X.pid, 'sid-x', 'SessionEnd', { reason: 'prompt_input_exit' });
  X.kill();
  esperar('Vacía: al cerrarse no queda nada', !quedaAlgo('sid-x'), '');
  r = hook(H.pid, 'sid-h', 'UserPromptSubmit', { prompt: 'x' });
  esperar('Vacía: la main no recibe aviso de su cierre', !texto(r).includes('sid-x') && !texto(r).includes('SIN cierre'), texto(r));

  // Registros vacíos de antes de este cambio (se registraban al abrir): uno de ayer cerrado (como el
  // que trabó un día ya archivado) y uno de hoy con el proceso vivo.
  const Z = dormir();
  procesos.push(Z);
  const vacio = (id, inicio, pid, fin) => fs.writeFileSync(path.join(DATOS, 'sesiones', `${id}.json`), JSON.stringify({
    id, sids: [id], inicio, coordinada: false, cierre: null, transcripts: {}, commits: [], rol: 'main', numero: 0, etiqueta: 'main', nombre: 'x-main', pid, arbol: REPO, fin, ultima: inicio,
  }));
  vacio('sid-vieja', AYER_D.toISOString(), 999999, { motivo: 'other', hora: AYER_D.toISOString() });
  vacio('sid-zombi', new Date().toISOString(), Z.pid, null);
  s = cli(H.pid, 'sid-h', 'dias');
  esperar('Registro vacío viejo: no deja el día sin cerrar y se borra', !s.includes(AYER) && !quedaAlgo('sid-vieja'), s);
  esperar('Registro vacío con proceso vivo: no aparece en dias', !s.includes('sid-zomb'), s);
  s = cliCon(H.pid, 'sid-h', '## Resumen del día\nCon una vacía abierta.', 'archivar');
  esperar('Registro vacío con proceso vivo: archivar no le pide resumen ni lo menciona', s.includes('Rehecho') && !fs.readFileSync(archivoHoy, 'utf8').includes('sid-zomb'), s);
  vacio('sid-vieja', AYER_D.toISOString(), 999999, { motivo: 'other', hora: AYER_D.toISOString() });
  const Y = dormir();
  procesos.push(Y);
  H.kill();
  await new Promise((ok) => setTimeout(ok, 300));
  r = hook(Y.pid, 'sid-y', 'SessionStart', { source: 'startup' });
  esperar('Registro vacío viejo: al abrir una sesión se descarta y no avisa día sin cerrar', !texto(r).includes('Quedaron días sin cerrar') && !quedaAlgo('sid-vieja'), texto(r));
  esperar('Registro vacío vivo: no le quita la main a la que se abre', texto(r).includes('sos la main y la única'), texto(r));
  hook(Z.pid, 'sid-zombi', 'SessionEnd', { reason: 'prompt_input_exit' });
  esperar('Registro vacío: al cerrarse se borra', !quedaAlgo('sid-zombi'), '');
  hook(Y.pid, 'sid-y', 'UserPromptSubmit', { prompt: 'sólo una pregunta' });
  hook(Y.pid, 'sid-y', 'SessionEnd', { reason: 'prompt_input_exit' });
  esperar('Una sesión con un mensaje y nada más sí queda', quedaAlgo('sid-y'), '');

  // 24. Rol provisorio y definitivo, nombre de sesión, registros viejos y procesos reusados.
  Y.kill();
  Z.kill();
  await new Promise((ok) => setTimeout(ok, 300));
  const leerRegistro = (id) => JSON.parse(fs.readFileSync(path.join(DATOS, 'sesiones', `${id}.json`), 'utf8'));
  const titulo = (r) => r?.hookSpecificOutput?.sessionTitle || '';
  const [P, Q] = [dormir(), dormir()];
  procesos.push(P, Q);
  hook(P.pid, 'sid-p', 'SessionStart', { source: 'startup' });
  r = hook(Q.pid, 'sid-q', 'SessionStart', { source: 'startup' });
  esperar('Dos provisorias a la vez: las dos serían main', texto(r).includes('sos la main') && texto(r).includes('Se confirma con tu primer mensaje'), texto(r));
  r = hook(P.pid, 'sid-p', 'UserPromptSubmit', { prompt: 'x' });
  esperar('La primera que escribe queda main, con su nombre y el rol confirmado', titulo(r).endsWith('-main') && texto(r).includes('Quedaste registrada en la bitácora: sos la main') && Boolean(leerRegistro('sid-p').primerMensaje), JSON.stringify(r));
  r = hook(Q.pid, 'sid-q', 'UserPromptSubmit', { prompt: 'x' });
  esperar('La segunda queda paralela, con su nombre y las reglas', /-paralela-\d+$/.test(titulo(r)) && texto(r).includes('sos paralela-') && texto(r).includes('Reglas'), JSON.stringify(r));
  r = hook(Q.pid, 'sid-q', 'UserPromptSubmit', { prompt: 'x' });
  esperar('El nombre de sesión se pone una sola vez', !titulo(r), JSON.stringify(r));

  // Provisoria como paralela; la main y la otra se cierran antes de que escriba: queda main y se le avisa.
  const S = dormir();
  procesos.push(S);
  r = hook(S.pid, 'sid-s', 'SessionStart', { source: 'startup' });
  esperar('Provisoria con una main abierta: sería paralela', texto(r).includes('sos paralela-') && texto(r).includes('se confirma con tu primer mensaje'), texto(r));
  P.kill();
  Q.kill();
  await new Promise((ok) => setTimeout(ok, 300));
  r = hook(S.pid, 'sid-s', 'UserPromptSubmit', { prompt: 'x' });
  esperar('Al escribir sola queda main y se le confirma', leerRegistro('sid-s').rol === 'main' && texto(r).includes('sos la main y la única') && titulo(r).endsWith('-main'), JSON.stringify(r));

  // Registro viejo (sin primerMensaje) de una sesión de pura charla que sigue abierta: cuenta.
  const L = dormir();
  procesos.push(L);
  S.kill();
  await new Promise((ok) => setTimeout(ok, 300));
  const hace = (min) => new Date(Date.now() - min * 60000).toISOString();
  fs.writeFileSync(path.join(DATOS, 'sesiones', 'sid-charla.json'), JSON.stringify({
    id: 'sid-charla', sids: ['sid-charla'], inicio: hace(10), ultima: hace(1), coordinada: false, cierre: null, transcripts: {}, commits: [], rol: 'main', numero: 0, etiqueta: 'main', nombre: 'x-main', pid: L.pid, arbol: REPO, fin: null,
  }));
  const T = dormir();
  procesos.push(T);
  r = hook(T.pid, 'sid-t', 'SessionStart', { source: 'startup' });
  esperar('Registro viejo de pura charla y abierto: sigue siendo la main', texto(r).includes('sos paralela-'), texto(r));
  T.kill();

  // Proceso reusado: una terminal nueva con el número de proceso de un registro viejo no lo toma.
  const W = dormir();
  procesos.push(W);
  L.kill();
  await new Promise((ok) => setTimeout(ok, 300));
  fs.writeFileSync(path.join(DATOS, 'sesiones', 'sid-otra.json'), JSON.stringify({
    id: 'sid-otra', sids: ['sid-otra'], inicio: AYER_D.toISOString(), ultima: AYER_D.toISOString(), primerMensaje: AYER_D.toISOString(), coordinada: false, cierre: null, transcripts: {}, commits: [], rol: 'paralela', numero: 9, etiqueta: 'paralela-9', nombre: 'x-paralela-9', pid: W.pid, arbol: REPO, fin: null,
  }));
  r = hook(W.pid, 'sid-w', 'SessionStart', { source: 'startup' });
  esperar('Proceso reusado: la terminal nueva arranca provisoria', texto(r).includes('Se confirma con tu primer mensaje') || texto(r).includes('se confirma con tu primer mensaje'), texto(r));
  hook(W.pid, 'sid-w', 'UserPromptSubmit', { prompt: 'x' });
  esperar('Proceso reusado: queda con su propio registro', fs.existsSync(path.join(DATOS, 'sesiones', 'sid-w.json')) && leerRegistro('sid-otra').sids.length === 1, JSON.stringify(leerRegistro('sid-otra')));
  // Un /clear (session_id nuevo, mismo proceso) sigue en el mismo registro, el más reciente.
  hook(W.pid, 'sid-w2', 'SessionStart', { source: 'clear' });
  esperar('/clear: sigue en el mismo registro', leerRegistro('sid-w').sids.includes('sid-w2') && leerRegistro('sid-otra').sids.length === 1, JSON.stringify(leerRegistro('sid-w')));

  // Traspaso "nueva" con una terminal abierta antes y sin usar: lo recibe cuando se escribe en ella.
  const V = dormir();
  procesos.push(V);
  hook(V.pid, 'sid-v', 'SessionStart', { source: 'startup' });
  await new Promise((ok) => setTimeout(ok, 20));
  cli(W.pid, 'sid-w', 'pasar', 'nueva', 'seguir con la terminal ya abierta');
  r = hook(V.pid, 'sid-v', 'UserPromptSubmit', { prompt: 'x' });
  esperar('Traspaso "nueva": lo recibe una terminal abierta antes al escribir en ella', texto(r).includes('TRASPASO') && texto(r).includes('seguir con la terminal ya abierta'), texto(r));

  // 25. Numeración de paralelas por día: una paralela terminada de ayer que sigue guardada (por
  // ejemplo, con cambios sin commitear) no suma; una de ayer que sigue abierta sí, para no repetir.
  V.kill();
  W.kill();
  await new Promise((ok) => setTimeout(ok, 300));
  const deAyer = (id, numero, pid) => fs.writeFileSync(path.join(DATOS, 'sesiones', `${id}.json`), JSON.stringify({
    id, sids: [id], inicio: AYER_D.toISOString(), ultima: AYER_D.toISOString(), primerMensaje: AYER_D.toISOString(), coordinada: false, cierre: null, transcripts: {}, commits: [], rol: 'paralela', numero, etiqueta: `paralela-${numero}`, nombre: `x-paralela-${numero}`, pid, arbol: REPO, fin: null,
  }));
  deAyer('sid-ayer-muerta', 50, 999999);
  // El número más alto entre las sesiones de hoy que quedaron de los pasos anteriores.
  const maxDeHoy = () => Math.max(0, ...fs.readdirSync(path.join(DATOS, 'sesiones')).map((n) => JSON.parse(fs.readFileSync(path.join(DATOS, 'sesiones', n), 'utf8'))).filter((s) => fechaLocal(new Date(s.inicio)) === HOY).map((s) => s.numero || 0));
  const [M1, M2, M3, VA] = [dormir(), dormir(), dormir(), dormir()];
  procesos.push(M1, M2, M3, VA);
  hook(M1.pid, 'sid-m1', 'SessionStart', { source: 'startup' });
  hook(M1.pid, 'sid-m1', 'UserPromptSubmit', { prompt: 'x' });
  const esperado = maxDeHoy() + 1;
  hook(M2.pid, 'sid-m2', 'SessionStart', { source: 'startup' });
  hook(M2.pid, 'sid-m2', 'UserPromptSubmit', { prompt: 'x' });
  esperar('Numeración: las terminadas de ayer no suman', leerRegistro('sid-m2').rol === 'paralela' && leerRegistro('sid-m2').numero === esperado, JSON.stringify(leerRegistro('sid-m2')));
  deAyer('sid-ayer-viva', 60, VA.pid);
  hook(M3.pid, 'sid-m3', 'SessionStart', { source: 'startup' });
  hook(M3.pid, 'sid-m3', 'UserPromptSubmit', { prompt: 'x' });
  esperar('Numeración: una de ayer que sigue abierta sí cuenta', leerRegistro('sid-m3').numero === 61, JSON.stringify(leerRegistro('sid-m3')));
  // Retomada (--resume) en otro proceso: conserva su número aunque sea de ayer.
  const R = dormir();
  procesos.push(R);
  hook(R.pid, 'sid-ayer-muerta', 'SessionStart', { source: 'resume' });
  hook(R.pid, 'sid-ayer-muerta', 'UserPromptSubmit', { prompt: 'x' });
  esperar('Numeración: una retomada conserva su número', leerRegistro('sid-ayer-muerta').numero === 50, JSON.stringify(leerRegistro('sid-ayer-muerta')));
  // Retomada cuyo número ya tiene hoy otra sesión (M2): recibe otro, no se repite la etiqueta.
  deAyer('sid-ayer-choca', esperado, 999999);
  const R2 = dormir();
  procesos.push(R2);
  hook(R2.pid, 'sid-ayer-choca', 'SessionStart', { source: 'resume' });
  hook(R2.pid, 'sid-ayer-choca', 'UserPromptSubmit', { prompt: 'x' });
  esperar('Numeración: una retomada con el número ocupado hoy recibe otro', leerRegistro('sid-ayer-choca').numero !== esperado && leerRegistro('sid-ayer-choca').rol === 'paralela', JSON.stringify(leerRegistro('sid-ayer-choca')));
  // Un traspaso de ayer a esa etiqueta, sin recibir, no le llega a la paralela de hoy que se llama igual.
  fs.writeFileSync(path.join(DATOS, 'traspasos', 'sid-ayer-muerta.jsonl'), JSON.stringify({ id: 'traspaso-de-ayer', de: 'sid-ayer-muerta', deEtiqueta: 'paralela-50', para: `paralela-${esperado}`, texto: 'tarea de ayer', hora: AYER_D.toISOString(), archivos: [] }) + '\n');
  r = hook(M2.pid, 'sid-m2', 'UserPromptSubmit', { prompt: 'x' });
  esperar('Traspaso de ayer por etiqueta: no le llega a la de hoy con la misma etiqueta', !texto(r).includes('tarea de ayer'), texto(r));

  // 26. Dueño de un archivo por id, no por etiqueta: una main terminada de ayer que editó dueño.txt
  // primero (y lo dejó sin commitear) sigue siendo su dueña aunque hoy la main tenga la misma etiqueta.
  const rutaDuenio = path.join(REPO, 'dueño.txt');
  fs.writeFileSync(path.join(DATOS, 'sesiones', 'sid-main-ayer.json'), JSON.stringify({
    id: 'sid-main-ayer', sids: ['sid-main-ayer'], inicio: AYER_D.toISOString(), ultima: AYER_D.toISOString(), primerMensaje: AYER_D.toISOString(), coordinada: false, cierre: null, transcripts: {}, commits: [], rol: 'main', numero: 0, etiqueta: 'main', nombre: 'x-main', pid: 999999, arbol: REPO, fin: null,
  }));
  fs.writeFileSync(path.join(DATOS, 'archivos', 'sid-main-ayer.jsonl'), JSON.stringify({ hora: AYER_D.toISOString(), ruta: rutaDuenio, herramienta: 'Edit' }) + '\n');
  editar(M1.pid, 'sid-m1', 'dueño.txt');
  s = cli(M1.pid, 'sid-m1', 'mis-archivos');
  esperar('Dueño por id: la main de hoy no se adueña del archivo de la main de ayer', s.includes('cuyo dueño es otra sesión') && !s.includes('git add'), s);

  // 27. Número de proceso reusado: una sesión terminada cuyo número tomó otro programa no "revive"
  // (no abre el modo coordinado ni aparece abierta), porque además del número se compara la hora en
  // que arrancó el proceso.
  const RP = dormir();
  procesos.push(RP);
  hook(RP.pid, 'sid-r', 'SessionStart', { source: 'startup' });
  hook(RP.pid, 'sid-r', 'UserPromptSubmit', { prompt: 'x' });
  const inicioRP = leerRegistro('sid-r').inicioProceso;
  esperar('Al registrarse guarda la hora de arranque de su proceso', Boolean(inicioRP) && inicioRP !== 'desconocido', JSON.stringify(leerRegistro('sid-r')));
  const conProcesoAjeno = (id, inicio) => fs.writeFileSync(path.join(DATOS, 'sesiones', `${id}.json`), JSON.stringify({
    id, sids: [id], inicio, ultima: inicio, primerMensaje: inicio, coordinada: false, cierre: null, transcripts: {}, commits: [], rol: 'paralela', numero: 77, etiqueta: 'paralela-77', nombre: 'x-paralela-77', pid: RP.pid, inicioProceso: '1', arbol: REPO, fin: { motivo: 'other', hora: inicio },
  }));
  conProcesoAjeno('sid-reusada', AYER_D.toISOString());
  s = cli(M1.pid, 'sid-m1', 'estado');
  esperar('Número reusado: la sesión terminada no figura abierta', /\[paralela-77\] \(sid-reus\)[^\n]*· cerrada/.test(s), s);
  esperar('Número reusado: la sesión de ese proceso sí sigue abierta', /\(sid-r\)[^\n]*· abierta/.test(s), s);
  r = hook(M1.pid, 'sid-m1', 'UserPromptSubmit', { prompt: 'x' });
  esperar('Número reusado: no avisa que se abrió otra sesión', !texto(r).includes('paralela-77'), texto(r));
  // Después de un /clear se busca el registro por proceso: no toma uno con el mismo número y otra hora,
  // aunque sea más reciente.
  conProcesoAjeno('sid-reusada-2', new Date().toISOString());
  hook(RP.pid, 'sid-r2', 'SessionStart', { source: 'clear' });
  esperar('/clear con número reusado: sigue en su propio registro', leerRegistro('sid-r').sids.includes('sid-r2') && leerRegistro('sid-reusada-2').sids.length === 1, JSON.stringify(leerRegistro('sid-reusada-2')));

  // La hora del proceso propio sale del archivo que Claude Code mantiene de cada proceso suyo (en
  // Windows, donde se comprobó que usa el mismo formato que la consulta al sistema).
  if (process.platform === 'win32') {
    const U = dormir();
    procesos.push(U);
    const configuracion = fs.mkdtempSync(path.join(os.tmpdir(), 'bitacora-claude-'));
    fs.mkdirSync(path.join(configuracion, 'sessions'));
    fs.writeFileSync(path.join(configuracion, 'sessions', `${U.pid}.json`), JSON.stringify({ pid: U.pid, procStart: '123456' }));
    hook(U.pid, 'sid-u', 'UserPromptSubmit', { prompt: 'x' }, { CLAUDE_CONFIG_DIR: configuracion });
    esperar('Hora propia: la toma del archivo de Claude Code', leerRegistro('sid-u').inicioProceso === '123456', JSON.stringify(leerRegistro('sid-u')));
    fs.rmSync(configuracion, { recursive: true, force: true });
  }
} catch (error) {
  fallas++;
  console.log('ERROR', error.stdout || '', error.stderr || '', error);
} finally {
  A.kill();
  B.kill();
  for (const proceso of procesos) proceso.kill();
  // Limpieza: repo temporal, memorias de mentira y datos de la bitácora de este repo.
  fs.rmSync(REPO, { recursive: true, force: true });
  fs.rmSync(CARPETA_MEMORIA, { recursive: true, force: true });
  fs.rmSync(MEMORIA_CONFIGURADA, { recursive: true, force: true });
  fs.rmSync(path.dirname(MEMORIA_ESTANDAR), { recursive: true, force: true });
  fs.rmSync(DATOS, { recursive: true, force: true });
  process.exitCode = fallas ? 1 : 0;
  console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTodo OK');
}
