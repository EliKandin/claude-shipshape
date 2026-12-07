// Simulación de memory-sync con dos "máquinas" en carpetas temporales y un remoto local (repo bare).
// Comprueba conectar, vincular, la vinculación automática, la unión del índice, los conflictos y
// que las fallas se avisen. Uso: node tests/simulacion.mjs
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('../scripts/memoria.mjs', import.meta.url))
const BASE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'memoria-prueba-')))
const sh = (carpeta, ...args) => execFileSync('git', ['-C', carpeta, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const identidad = ['-c', 'user.name=prueba', '-c', 'user.email=prueba@example.com']

// El remoto: un repo bare con un primer commit (índice que se une, proyectos.json vacío).
const REMOTO = path.join(BASE, 'remoto.git')
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', REMOTO])
const SEMILLA = path.join(BASE, 'semilla')
execFileSync('git', ['clone', '-q', REMOTO, SEMILLA], { stdio: 'ignore' })
fs.mkdirSync(path.join(SEMILLA, 'global'), { recursive: true })
fs.writeFileSync(path.join(SEMILLA, 'global', 'CLAUDE.md'), '# Global\n')
fs.writeFileSync(path.join(SEMILLA, 'proyectos.json'), '{}\n')
fs.writeFileSync(path.join(SEMILLA, '.gitattributes'), 'MEMORY.md merge=union\n')
sh(SEMILLA, 'add', '-A')
sh(SEMILLA, ...identidad, 'commit', '-q', '-m', 'inicio')
sh(SEMILLA, 'push', '-q', '-u', 'origin', 'main')

// Una "máquina": su clon del repo de memorias, su estado, su CLAUDE.md global y su ~/.claude/projects.
function maquina(nombre) {
  const raiz = path.join(BASE, nombre)
  fs.mkdirSync(raiz, { recursive: true })
  return {
    raiz,
    env: {
      ...process.env,
      CLAUDE_MEMORIA_DIR: path.join(raiz, 'claude-memoria'),
      CLAUDE_MEMORIA_ESTADO: path.join(raiz, 'estado.json'),
      CLAUDE_MEMORIA_CLAUDE_MD: path.join(raiz, 'CLAUDE.md'),
      CLAUDE_MEMORIA_PROYECTOS: path.join(raiz, 'projects'),
      GIT_AUTHOR_NAME: nombre, GIT_AUTHOR_EMAIL: 'p@example.com', GIT_COMMITTER_NAME: nombre, GIT_COMMITTER_EMAIL: 'p@example.com',
      // Sin el ignore global de git de la máquina real (Claude Code puede crearlo): cada "máquina"
      // de la prueba arranca sin nada ignorado.
      XDG_CONFIG_HOME: path.join(raiz, 'config'),
    },
  }
}
const A = maquina('A')
const B = maquina('B')
const memoria = (m, carpeta, ...args) => {
  try {
    return execFileSync(process.execPath, [SCRIPT, ...args], { cwd: carpeta, env: m.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    return String(error.stdout) + String(error.stderr)
  }
}
const hook = (m, carpeta, evento) => {
  const salida = execFileSync(process.execPath, [SCRIPT, 'hook'], { cwd: carpeta, env: m.env, input: JSON.stringify({ hook_event_name: evento, cwd: carpeta }), encoding: 'utf8' })
  return salida ? JSON.parse(salida).hookSpecificOutput.additionalContext : '(nada)'
}
// Un proyecto clonado en la máquina, con remoto de GitHub de mentira.
function proyecto(m, carpeta) {
  const raiz = path.join(m.raiz, carpeta)
  fs.mkdirSync(raiz, { recursive: true })
  sh(raiz, 'init', '-q')
  sh(raiz, 'remote', 'add', 'origin', 'https://github.com/EliKandin/tejelet.git')
  return raiz
}
const clave = (raiz) => path.resolve(raiz).replace(/[^A-Za-z0-9]/g, '-')

let fallas = 0
function esperar(nombre, condicion, detalle) {
  console.log(`${condicion ? 'OK  ' : 'FALLA'} ${nombre}`)
  if (!condicion) {
    fallas++
    console.log('      ', detalle)
  }
}

try {
  // 1. Conectar las dos máquinas. A tenía un CLAUDE.md global propio: queda respaldado.
  fs.writeFileSync(A.env.CLAUDE_MEMORIA_CLAUDE_MD, '# mis instrucciones viejas\n')
  let s = memoria(A, A.raiz, 'conectar', REMOTO)
  esperar('A conecta y respalda su CLAUDE.md global', s.includes('Repo clonado') && fs.existsSync(A.env.CLAUDE_MEMORIA_CLAUDE_MD + '.antes-de-memoria'), s)
  esperar('El CLAUDE.md global de A importa el del repo', fs.readFileSync(A.env.CLAUDE_MEMORIA_CLAUDE_MD, 'utf8').includes('@~/claude-memoria/global/CLAUDE.md'), '')
  memoria(B, B.raiz, 'conectar', REMOTO)

  // 2. A vincula su proyecto, que tenía memoria local.
  const pa = proyecto(A, 'Sistemas/SistTejelet')
  const memoriaLocal = path.join(A.env.CLAUDE_MEMORIA_PROYECTOS, clave(pa), 'memory')
  fs.mkdirSync(memoriaLocal, { recursive: true })
  fs.writeFileSync(path.join(memoriaLocal, 'MEMORY.md'), '- [Estado](estado.md) — dónde quedamos.\n')
  fs.writeFileSync(path.join(memoriaLocal, 'estado.md'), 'Quedamos en el tramo 1.\n')
  // Una subcarpeta (el archivo de cada día que deja el cierre del día) también se copia.
  fs.mkdirSync(path.join(memoriaLocal, 'resumenes'))
  fs.writeFileSync(path.join(memoriaLocal, 'resumenes', '2026-01-01.md'), '# 2026-01-01\n')
  let r = hook(A, pa, 'SessionStart')
  esperar('A sin vincular: se ofrece vincular la memoria local', r.includes('memoria vincular'), r)
  s = memoria(A, pa, 'vincular', 'tejelet')
  esperar('A vincula: copia los 3 archivos, subcarpetas incluidas', s.includes('con los 3 archivos') && fs.existsSync(path.join(A.raiz, 'claude-memoria', 'proyectos', 'tejelet', 'resumenes', '2026-01-01.md')), s)
  const settingsA = JSON.parse(fs.readFileSync(path.join(pa, '.claude', 'settings.local.json'), 'utf8'))
  esperar('A: autoMemoryDirectory con ~/', settingsA.autoMemoryDirectory === '~/claude-memoria/proyectos/tejelet', JSON.stringify(settingsA))
  esperar('A: settings.local.json queda ignorado por git', fs.readFileSync(path.join(pa, '.git', 'info', 'exclude'), 'utf8').includes('.claude/settings.local.json'), '')
  esperar('proyectos.json tiene el remoto normalizado', sh(SEMILLA, 'pull', '-q') === '' && JSON.parse(fs.readFileSync(path.join(SEMILLA, 'proyectos.json'), 'utf8')).tejelet.remotos[0] === 'github.com/elikandin/tejelet', fs.readFileSync(path.join(SEMILLA, 'proyectos.json'), 'utf8'))

  // 3. B clona el mismo proyecto en OTRA carpeta: al abrir sesión se vincula solo.
  const pb = proyecto(B, 'Desktop/otra-carpeta/tejelet')
  r = hook(B, pb, 'SessionStart')
  esperar('B se vincula sola por el remoto', r.includes('Vinculé este proyecto') && fs.existsSync(path.join(pb, '.claude', 'settings.local.json')), r)
  esperar('B bajó la memoria de A', fs.existsSync(path.join(B.env.CLAUDE_MEMORIA_DIR, 'proyectos', 'tejelet', 'estado.md')), '')
  r = hook(B, pb, 'SessionStart')
  esperar('B ya vinculada: no avisa de nuevo', r === '(nada)', r)

  // 4. Las dos agregan una línea distinta al índice: la unión no da conflicto.
  const indice = (m) => path.join(m.env.CLAUDE_MEMORIA_DIR, 'proyectos', 'tejelet', 'MEMORY.md')
  fs.appendFileSync(indice(A), '- [Uno](uno.md) — de la máquina A.\n')
  fs.appendFileSync(indice(B), '- [Dos](dos.md) — de la máquina B.\n')
  hook(A, pa, 'SessionEnd')
  hook(B, pb, 'SessionEnd')
  r = hook(A, pa, 'SessionStart')
  const final = fs.readFileSync(indice(A), 'utf8')
  esperar('Índice unido: tiene las líneas de A y de B, sin marcas de conflicto', final.includes('de la máquina A') && final.includes('de la máquina B') && !final.includes('<<<<'), final)
  esperar('Sin fallas después de la unión', r === '(nada)', r)

  // 5. Las dos cambian el MISMO renglón de un archivo común: conflicto real.
  hook(B, pb, 'SessionStart')
  const estado = (m) => path.join(m.env.CLAUDE_MEMORIA_DIR, 'proyectos', 'tejelet', 'estado.md')
  fs.writeFileSync(estado(A), 'Quedamos en el tramo 2 (A).\n')
  fs.writeFileSync(estado(B), 'Quedamos en el tramo 3 (B).\n')
  hook(A, pa, 'SessionEnd')
  hook(B, pb, 'SessionEnd')
  r = hook(B, pb, 'SessionStart')
  esperar('Conflicto: B avisa que la sincronización falló', r.includes('FALLÓ'), r)
  esperar('Conflicto: el repo de B no queda a medio rebase', !fs.existsSync(path.join(B.env.CLAUDE_MEMORIA_DIR, '.git', 'rebase-merge')), '')
  esperar('Conflicto: el cambio de B no se perdió', fs.readFileSync(estado(B), 'utf8').includes('(B)'), fs.readFileSync(estado(B), 'utf8'))
  s = memoria(B, pb, 'estado')
  esperar('estado muestra la falla y 1 commit sin subir', s.includes('ÚLTIMA FALLA') && s.includes('sin subir: 1'), s)

  // 6. Remoto caído: se avisa; al volver, una sincronización completa borra la falla.
  fs.renameSync(REMOTO, REMOTO + '.caido')
  fs.appendFileSync(indice(A), '- [Tres](tres.md) — sin red.\n')
  hook(A, pa, 'SessionEnd')
  r = hook(A, pa, 'SessionStart')
  esperar('Sin remoto: A avisa la falla', r.includes('FALLÓ'), r)
  fs.renameSync(REMOTO + '.caido', REMOTO)
  r = hook(A, pa, 'SessionStart')
  esperar('Remoto de vuelta: sincroniza y no avisa', r === '(nada)' && JSON.parse(fs.readFileSync(A.env.CLAUDE_MEMORIA_ESTADO, 'utf8')).falla === null, r)

  // 7. Sin repo conectado, el hook no hace nada.
  const C = maquina('C')
  r = hook(C, pa, 'SessionStart')
  esperar('Máquina sin conectar: el hook no hace nada', r === '(nada)', r)
} catch (error) {
  fallas++
  console.log('ERROR', error)
} finally {
  fs.rmSync(BASE, { recursive: true, force: true })
  console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTodo OK')
  process.exitCode = fallas ? 1 : 0
}
