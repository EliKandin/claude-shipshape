// Simulación de la bitácora: dispara los eventos de hooks de varias sesiones sobre un repo temporal y
// comprueba avisos, bloqueos y comandos. Uso: node tests/simulacion.mjs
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

function hook(pid, sid, evento, extra = {}) {
  const entrada = JSON.stringify({ session_id: sid, cwd: REPO, hook_event_name: evento, ...extra });
  const salida = execFileSync(process.execPath, [SCRIPT, 'hook'], { input: entrada, env: { ...process.env, CLAUDE_PID: String(pid) }, encoding: 'utf8' });
  return salida ? JSON.parse(salida) : null;
}
function cli(pid, sid, ...args) {
  try {
    return execFileSync(process.execPath, [SCRIPT, ...args], { cwd: REPO, env: { ...process.env, CLAUDE_PID: String(pid), CLAUDE_CODE_SESSION_ID: sid }, encoding: 'utf8' });
  } catch (error) {
    return String(error.stdout) + String(error.stderr);
  }
}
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
  esperar('A recibe nombre de sesión', /-main$/.test(r.hookSpecificOutput.sessionTitle), JSON.stringify(r));
  editar(A.pid, 'sid-a', 'a.txt');
  esperar('Sola: git add -A permitido', decision(bash(A.pid, 'sid-a', 'git add -A')) === 'permitido', '');

  // 2. Llega B.
  r = hook(B.pid, 'sid-b', 'SessionStart', { source: 'startup' });
  esperar('B arranca como paralela-1 con reglas', texto(r).includes('paralela-1') && texto(r).includes('Reglas'), texto(r));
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

  // 6. Commit pide nota.
  r = hook(B.pid, 'sid-b', 'PostToolUse', { tool_name: 'Bash', tool_input: { command: 'git commit -m "algo"' } });
  esperar('B: después del commit se le pide la nota', texto(r).includes('Hiciste un commit'), texto(r));

  // 7. mis-archivos.
  let s = cli(B.pid, 'sid-b', 'mis-archivos');
  esperar('mis-archivos de B: b.txt propio y a.txt ajeno (dueño main)', s.includes('b.txt') && /a\.txt\s+\(dueño: main\)/.test(s), s);
  s = cli(A.pid, 'sid-a', 'mis-archivos');
  esperar('mis-archivos de A: a.txt compartido, A es dueña', s.includes('a.txt') && s.includes('sos el dueño') && !s.includes('b.txt'), s);

  // 7b. Foco.
  r = hook(B.pid, 'sid-b', 'UserPromptSubmit', { prompt: 'x' });
  esperar('B sin foco: se le recuerda declararlo', texto(r).includes('Todavía no declaraste tu foco'), texto(r));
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

  // 7d. Traspaso a la próxima sesión que se abra.
  s = cli(B.pid, 'sid-b', 'pasar', 'nueva', 'revisar el texto del filtro');
  esperar('B anota un traspaso para la próxima sesión', s.includes('la próxima sesión que se abra'), s);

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
  esperar('C recibe el traspaso para la próxima sesión', texto(r).includes('TRASPASO') && texto(r).includes('revisar el texto del filtro'), texto(r));
  esperar('C ve a la main con su foco', texto(r).includes('main (nombre para mensajes'), texto(r));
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
  D.kill();
  E.kill();

  // 9. Estado y limpieza.
  s = cli(A.pid, 'sid-a', 'estado');
  esperar('estado lista las sesiones', s.includes('[main]') && s.includes('[paralela-1]') && s.includes('[paralela-2]'), s);
  // inicio: el día de la sesión más vieja (un cierre atrasado cubre desde ese día).
  const dos = (n) => String(n).padStart(2, '0');
  const fechaLocal = (d) => `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
  s = cli(A.pid, 'sid-a', 'inicio').trim();
  esperar('inicio: con sesiones de hoy, es hoy', s === fechaLocal(new Date()), s);
  const carpetaSesiones = path.join(os.homedir(), '.claude', 'bitacora', 'datos', CLAVE, 'sesiones');
  const archivoA = fs.readdirSync(carpetaSesiones).map((n) => path.join(carpetaSesiones, n)).find((f) => fs.readFileSync(f, 'utf8').includes('sid-a'));
  const ayer = new Date(Date.now() - 26 * 3600 * 1000);
  fs.writeFileSync(archivoA, JSON.stringify({ ...JSON.parse(fs.readFileSync(archivoA, 'utf8')), inicio: ayer.toISOString() }));
  s = cli(A.pid, 'sid-a', 'inicio').trim();
  esperar('inicio: con una sesión de ayer sin cerrar, es ayer', s === fechaLocal(ayer), s);
  s = cli(A.pid, 'sid-a', 'limpiar');
  esperar('limpiar se niega con cambios sin commitear', s.includes('sin commitear'), s);
} catch (error) {
  fallas++;
  console.log('ERROR', error.stdout || '', error.stderr || '', error);
} finally {
  A.kill();
  B.kill();
  // Limpieza: repo temporal, memoria de mentira y datos de la bitácora de este repo.
  fs.rmSync(REPO, { recursive: true, force: true });
  fs.rmSync(CARPETA_MEMORIA, { recursive: true, force: true });
  fs.rmSync(path.join(os.homedir(), '.claude', 'bitacora', 'datos', CLAVE), { recursive: true, force: true });
  process.exitCode = fallas ? 1 : 0;
  console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTodo OK');
}
