// Simulación de memory-sync con varias "máquinas" en carpetas temporales y un remoto local (repo
// bare). Comprueba conectar, vincular, la vinculación automática, la unión del índice, los
// conflictos, que las fallas se avisen, el control de secretos (con gitleaks de verdad: tiene que
// estar instalado) y la comprobación de que el repo no sea público (con un GitHub de mentira).
// Uso: node tests/simulacion.mjs
import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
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
let servidor = null // el GitHub de mentira del paso 11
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

  // 8. Un secreto en una memoria: no se commitea ni se sube, y el archivo queda como estaba.
  // (El token se arma al correr, para que este archivo no tenga nada con forma de secreto.)
  const token = () => 'ghp_' + crypto.randomBytes(18).toString('hex')
  const repoA = A.env.CLAUDE_MEMORIA_DIR
  // Si el remoto tiene un texto en algún archivo (se mira desde la semilla, recién actualizada).
  const remotoTiene = (texto) => {
    sh(SEMILLA, 'pull', '-q')
    try {
      return sh(SEMILLA, 'grep', '-F', '-c', texto, 'HEAD', '--', '.').length > 0
    } catch {
      return false // git grep sale con 1 cuando no encuentra nada
    }
  }
  const secreto = token()
  const conSecreto = path.join(repoA, 'proyectos', 'tejelet', 'acceso.md')
  fs.writeFileSync(conSecreto, `El token de la API es ${secreto}\n`)
  hook(A, pa, 'SessionEnd')
  let estadoA = JSON.parse(fs.readFileSync(A.env.CLAUDE_MEMORIA_ESTADO, 'utf8'))
  esperar('Secreto: la falla lo dice, con el archivo y sin mostrar el secreto', /gitleaks encontró 1 secreto/.test(estadoA.falla?.error) && estadoA.falla.error.includes('acceso.md') && !estadoA.falla.error.includes(secreto), JSON.stringify(estadoA.falla))
  esperar('Secreto: no se commiteó y quedó fuera del índice', sh(repoA, 'status', '--porcelain') === '?? proyectos/tejelet/acceso.md', sh(repoA, 'status', '--porcelain'))
  esperar('Secreto: no llegó al remoto', !remotoTiene(secreto.slice(0, 12)), '')
  // "gitleaks:allow" escrito en la memoria no saltea el control.
  fs.writeFileSync(conSecreto, `El token de la API es ${secreto} gitleaks:allow\n`)
  hook(A, pa, 'SessionEnd')
  estadoA = JSON.parse(fs.readFileSync(A.env.CLAUDE_MEMORIA_ESTADO, 'utf8'))
  esperar('Secreto con "gitleaks:allow": igual se frena', /gitleaks encontró/.test(estadoA.falla?.error) && sh(repoA, 'status', '--porcelain').startsWith('??'), JSON.stringify(estadoA.falla))
  // Al sacar el secreto, la próxima sincronización sube todo y borra la falla.
  fs.writeFileSync(conSecreto, 'El token de la API está en el gestor de contraseñas.\n')
  r = hook(A, pa, 'SessionStart')
  esperar('Sin el secreto: sincroniza y no avisa', r === '(nada)' && remotoTiene('gestor de contrase'), r)

  // 9. Un secreto en un commit hecho a mano (como al resolver un conflicto): el push se frena.
  const secreto2 = token()
  fs.writeFileSync(path.join(repoA, 'proyectos', 'tejelet', 'manual.md'), `clave ${secreto2}\n`)
  sh(repoA, 'add', '-A')
  sh(repoA, ...identidad, 'commit', '-q', '--no-verify', '-m', 'a mano')
  s = memoria(A, pa, 'subir')
  esperar('Commit a mano con secreto: no se sube', s.includes('commits sin subir') && s.includes('manual.md') && !remotoTiene(secreto2.slice(0, 12)), s)
  sh(repoA, 'reset', '-q', '--hard', '@{u}')

  // 10. Sin gitleaks: no se commitea ni se sube, y se avisa qué falta.
  const sinGitleaks = { ...A, env: { ...A.env, CLAUDE_MEMORIA_GITLEAKS: path.join(BASE, 'no-existe', 'gitleaks') } }
  fs.appendFileSync(indice(A), '- [Cuatro](cuatro.md) — sin gitleaks.\n')
  r = hook(sinGitleaks, pa, 'SessionStart')
  esperar('Sin gitleaks: avisa la falla y no commitea', r.includes('falta gitleaks') && sh(repoA, 'status', '--porcelain').includes('MEMORY.md'), r)
  s = memoria(sinGitleaks, pa, 'estado')
  esperar('Sin gitleaks: estado lo muestra', s.includes('FALTA gitleaks'), s)
  r = hook(A, pa, 'SessionStart')
  esperar('Con gitleaks de vuelta: sincroniza', r === '(nada)', r)

  // 11. Repo de GitHub: antes de subir se comprueba que no sea público. Un GitHub de mentira (otro
  // proceso) responde según un archivo; git manda la URL de GitHub al remoto local (insteadOf).
  const modo = path.join(BASE, 'github-modo.txt')
  const puerto = path.join(BASE, 'github-puerto.txt')
  fs.writeFileSync(modo, 'privado')
  servidor = spawn(process.execPath, ['-e', `
    const fs = require('fs')
    const s = require('http').createServer((req, res) => {
      const m = fs.readFileSync(${JSON.stringify(modo)}, 'utf8').trim()
      fs.appendFileSync(${JSON.stringify(modo)} + '.log', req.url + '\\n')
      if (m === 'privado') { res.writeHead(404); return res.end('{}') }
      if (m === 'publico') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"private":false}') }
      res.writeHead(503); res.end()
    })
    s.listen(0, '127.0.0.1', () => fs.writeFileSync(${JSON.stringify(puerto)}, String(s.address().port)))
  `], { stdio: 'ignore' })
  const espera = new Int32Array(new SharedArrayBuffer(4))
  for (let i = 0; i < 100 && !fs.existsSync(puerto); i++) Atomics.wait(espera, 0, 0, 50)
  const D = maquina('D')
  D.env = {
    ...D.env,
    CLAUDE_MEMORIA_API_GITHUB: `http://127.0.0.1:${fs.readFileSync(puerto, 'utf8')}`,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${REMOTO.replace(/\\/g, '/')}.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/prueba/memorias.git',
  }
  s = memoria(D, D.raiz, 'conectar', 'prueba/memorias')
  esperar('GitHub: conectar dice que es privado', s.includes('Repo clonado') && s.includes('Visibilidad del repo: privado (github.com/prueba/memorias)'), s)
  const pd = proyecto(D, 'tejelet')
  hook(D, pd, 'SessionStart')
  const indiceD = path.join(D.env.CLAUDE_MEMORIA_DIR, 'proyectos', 'tejelet', 'MEMORY.md')
  fs.writeFileSync(modo, 'publico')
  fs.appendFileSync(indiceD, '- [Cinco](cinco.md) — desde D, repo público.\n')
  r = hook(D, pd, 'SessionEnd')
  let estadoD = JSON.parse(fs.readFileSync(D.env.CLAUDE_MEMORIA_ESTADO, 'utf8'))
  esperar('GitHub público: no se sube y la falla lo dice', estadoD.falla?.error.includes('es PÚBLICO') && !remotoTiene('repo público'), JSON.stringify(estadoD.falla))
  esperar('GitHub público: preguntó por el repo correcto', fs.readFileSync(modo + '.log', 'utf8').includes('/repos/prueba/memorias'), fs.readFileSync(modo + '.log', 'utf8'))
  s = memoria(D, pd, 'estado')
  esperar('GitHub público: estado lo muestra', s.includes('Visibilidad del repo: PÚBLICO'), s)
  fs.writeFileSync(modo, 'caido')
  r = hook(D, pd, 'SessionStart')
  esperar('GitHub sin respuesta: no se sube y avisa', r.includes('no se pudo comprobar') && !remotoTiene('repo público'), r)
  fs.writeFileSync(modo, 'privado')
  r = hook(D, pd, 'SessionStart')
  estadoD = JSON.parse(fs.readFileSync(D.env.CLAUDE_MEMORIA_ESTADO, 'utf8'))
  esperar('GitHub privado: sube y guarda la comprobación', r === '(nada)' && remotoTiene('repo público') && estadoD.privado?.repo === 'prueba/memorias', r)
  // Con la comprobación vigente (24 h) no se vuelve a preguntar en cada subida.
  const consultas = fs.readFileSync(modo + '.log', 'utf8').split('\n').length
  fs.appendFileSync(indiceD, '- [Seis](seis.md) — desde D.\n')
  hook(D, pd, 'SessionEnd')
  esperar('GitHub: la comprobación vigente no vuelve a preguntar', fs.readFileSync(modo + '.log', 'utf8').split('\n').length === consultas && remotoTiene('desde D.'), '')
} catch (error) {
  fallas++
  console.log('ERROR', error)
} finally {
  servidor?.kill()
  fs.rmSync(BASE, { recursive: true, force: true })
  console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTodo OK')
  process.exitCode = fallas ? 1 : 0
}
