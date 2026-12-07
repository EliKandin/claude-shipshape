#!/usr/bin/env node
// Sincronización de la memoria de Claude Code entre máquinas.
//
// La memoria vive en un repo privado de git clonado en ~/claude-memoria:
//   global/CLAUDE.md          las instrucciones globales (~/.claude/CLAUDE.md sólo lo importa)
//   proyectos/<nombre>/       la memoria automática de cada proyecto
//   proyectos.json            qué repo de GitHub corresponde a cada proyecto
// Cada proyecto apunta a su carpeta con `autoMemoryDirectory` en su .claude/settings.local.json.
//
// Se usa de dos maneras:
//   - Como hook de Claude Code:  node memoria.mjs hook   (al abrir: baja cambios y vincula el
//     proyecto; al cerrar: sube los cambios)
//   - A mano o desde un skill:   memoria <comando>   (estado, subir, bajar, vincular, conectar)
//
// Regla de diseño: una falla de sincronización nunca se esconde. Se anota y la próxima sesión
// arranca avisándola, hasta que una sincronización completa (bajar y subir) salga bien.

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'

// ---------------------------------------------------------------------------------------------
// Rutas

// La carpeta del repo de memorias. CLAUDE_MEMORIA_DIR existe sólo para las pruebas.
const REPO = process.env.CLAUDE_MEMORIA_DIR || path.join(os.homedir(), 'claude-memoria')
// Estado local de esta máquina (fallas pendientes, avisos ya dados): fuera del repo.
const ESTADO = process.env.CLAUDE_MEMORIA_ESTADO || path.join(os.homedir(), '.claude', 'memoria-sync', 'estado.json')
const CLAUDE_MD = process.env.CLAUDE_MEMORIA_CLAUDE_MD || path.join(os.homedir(), '.claude', 'CLAUDE.md')
const PROYECTOS_CLAUDE = process.env.CLAUDE_MEMORIA_PROYECTOS || path.join(os.homedir(), '.claude', 'projects')
const IMPORT_GLOBAL = '@~/claude-memoria/global/CLAUDE.md'

// Cómo se escribe la carpeta de un proyecto en `autoMemoryDirectory`: con ~/ para que cada máquina
// la resuelva contra su propio usuario (una ruta relativa Claude Code la ignora sin avisar).
const rutaConfigurada = (nombre) => `~/claude-memoria/proyectos/${nombre}`
const carpetaProyecto = (nombre) => path.join(REPO, 'proyectos', nombre)

// ---------------------------------------------------------------------------------------------
// Utilidades

const ahora = () => new Date().toISOString()
const maquina = () => os.hostname()

function leerJson(archivo, porDefecto) {
  try {
    return JSON.parse(fs.readFileSync(archivo, 'utf8'))
  } catch {
    return porDefecto
  }
}

function escribirJson(archivo, datos) {
  fs.mkdirSync(path.dirname(archivo), { recursive: true })
  fs.writeFileSync(archivo, JSON.stringify(datos, null, 2) + '\n')
}

// Corre git y devuelve la salida; si falla, tira un error con lo que dijo git.
function git(args, carpeta = REPO, opciones = {}) {
  try {
    return execFileSync('git', ['-C', carpeta, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: opciones.timeout || 20000,
    }).trim()
  } catch (error) {
    const detalle = String(error.stderr || error.stdout || error.message).trim().split('\n').slice(-3).join(' ')
    throw new Error(`git ${args[0]}: ${detalle}`)
  }
}

const hayRepo = () => fs.existsSync(path.join(REPO, '.git'))
const leerEstado = () => leerJson(ESTADO, { falla: null, avisados: [] })
const guardarEstado = (estado) => escribirJson(ESTADO, estado)

// Un remoto de git en forma comparable: "github.com/usuario/repo" en minúsculas, sin protocolo,
// usuario ni ".git".
function normalizarRemoto(url) {
  return String(url)
    .trim()
    .toLowerCase()
    .replace(/^[a-z+]+:\/\//, '')
    .replace(/^[^@/]+@/, '')
    .replace(/:(?!\d)/, '/')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '')
}

// La clave con que Claude Code nombra la carpeta de un proyecto en ~/.claude/projects.
const claveClaude = (raiz) => path.resolve(raiz).replace(/[^A-Za-z0-9]/g, '-')

// ---------------------------------------------------------------------------------------------
// Proyectos

const archivoProyectos = () => path.join(REPO, 'proyectos.json')
const leerProyectos = () => leerJson(archivoProyectos(), {})

// La raíz del proyecto donde corre la sesión: la del repo git, o la carpeta misma si no es un repo.
function raizDelProyecto(carpeta) {
  try {
    return path.resolve(execFileSync('git', ['-C', carpeta, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim())
  } catch {
    return path.resolve(carpeta)
  }
}

function remotoDe(raiz) {
  try {
    return normalizarRemoto(execFileSync('git', ['-C', raiz, 'remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }))
  } catch {
    return null
  }
}

// El nombre de memoria que corresponde a un proyecto, por su remoto de GitHub.
function nombrePorRemoto(raiz) {
  const remoto = remotoDe(raiz)
  if (!remoto) return null
  const proyectos = leerProyectos()
  return Object.keys(proyectos).find((n) => (proyectos[n].remotos || []).map(normalizarRemoto).includes(remoto)) || null
}

const archivoSettingsLocal = (raiz) => path.join(raiz, '.claude', 'settings.local.json')

// A qué carpeta apunta hoy la memoria del proyecto (null si no está configurada).
const memoriaConfigurada = (raiz) => leerJson(archivoSettingsLocal(raiz), {}).autoMemoryDirectory || null

// Escribe `autoMemoryDirectory` en la configuración local del proyecto, conservando el resto, y se
// asegura de que git ignore ese archivo (es de esta máquina: no se commitea nunca).
function configurarMemoria(raiz, nombre) {
  const archivo = archivoSettingsLocal(raiz)
  escribirJson(archivo, { ...leerJson(archivo, {}), autoMemoryDirectory: rutaConfigurada(nombre) })
  if (!fs.existsSync(path.join(raiz, '.git'))) return
  try {
    execFileSync('git', ['-C', raiz, 'check-ignore', '-q', '.claude/settings.local.json'], { stdio: 'ignore', windowsHide: true })
  } catch {
    const exclude = path.join(raiz, '.git', 'info', 'exclude')
    fs.mkdirSync(path.dirname(exclude), { recursive: true })
    fs.appendFileSync(exclude, '\n# Configuración local de Claude Code de esta máquina (la escribe memory-sync).\n.claude/settings.local.json\n')
  }
}

// ---------------------------------------------------------------------------------------------
// Sincronización

// Commitea lo que haya cambiado en el repo de memorias. Devuelve true si hubo commit.
function commitearCambios(motivo) {
  if (!git(['status', '--porcelain'])) return false
  git(['add', '-A'])
  git(['commit', '-q', '-m', `memoria: ${motivo} (${maquina()})`], REPO, { timeout: 60000 })
  return true
}

// Trae lo de las otras máquinas. Si hay cambios locales sin subir, primero los commitea (nunca se
// pisan). Si el rebase falla, lo aborta y deja todo como estaba.
function bajar() {
  commitearCambios('cambios locales antes de bajar')
  try {
    git(['pull', '--rebase', '-q'], REPO, { timeout: 30000 })
  } catch (error) {
    if (fs.existsSync(path.join(REPO, '.git', 'rebase-merge')) || fs.existsSync(path.join(REPO, '.git', 'rebase-apply'))) {
      try {
        git(['rebase', '--abort'])
      } catch {}
    }
    throw error
  }
}

// Sube lo de esta máquina. Si el remoto avanzó mientras tanto, baja primero y reintenta una vez.
function subir() {
  commitearCambios('cambios de la sesión')
  if (!git(['log', '--oneline', '@{u}..HEAD'])) return
  try {
    git(['push', '-q'], REPO, { timeout: 30000 })
  } catch {
    bajar()
    git(['push', '-q'], REPO, { timeout: 30000 })
  }
}

// Corre una operación y deja anotada la falla (o la borra si salió bien) para avisarla después.
function conRegistro(que, operacion) {
  const estado = leerEstado()
  try {
    operacion()
    if (estado.falla) guardarEstado({ ...estado, falla: null })
    return null
  } catch (error) {
    const falla = { que, cuando: ahora(), error: error.message }
    guardarEstado({ ...estado, falla })
    return falla
  }
}

// Una sincronización completa (bajar y subir): es lo único que prueba que anda bien.
const sincronizar = () => conRegistro('sincronizar', () => (bajar(), subir()))

// ---------------------------------------------------------------------------------------------
// Hook

function responder(evento, avisos) {
  if (!avisos.length) return
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: evento, additionalContext: `[Memoria sincronizada]\n${avisos.join('\n')}` } }))
}

function hook() {
  const entrada = JSON.parse(fs.readFileSync(0, 'utf8') || '{}')
  const evento = entrada.hook_event_name
  if (!hayRepo()) return // El plugin está instalado pero la memoria no se conectó en esta máquina.

  if (evento === 'SessionEnd') {
    conRegistro('subir', subir)
    return
  }
  if (evento !== 'SessionStart') return

  const avisos = []
  // Al abrir: una vuelta completa. Si falla, se avisa ahora (no se espera a la próxima).
  const falla = sincronizar()
  if (falla) {
    avisos.push(`La sincronización de la memoria FALLÓ (${falla.error}). Avisale al usuario en una línea; \`memoria estado\` muestra el detalle. La memoria local sigue funcionando.`)
  }

  const raiz = raizDelProyecto(process.env.CLAUDE_PROJECT_DIR || entrada.cwd || process.cwd())
  const configurada = memoriaConfigurada(raiz)
  const nombre = nombrePorRemoto(raiz)
  if (!configurada && nombre) {
    // Proyecto conocido y todavía sin vincular en esta máquina (por ejemplo, recién clonado).
    configurarMemoria(raiz, nombre)
    avisos.push(`Vinculé este proyecto con su memoria sincronizada ("${nombre}"). Claude Code la toma al abrir la sesión: decile al usuario que reinicie la sesión para que la use.`)
  } else if (configurada && configurada.startsWith('~/claude-memoria/') && !fs.existsSync(path.join(REPO, configurada.slice('~/claude-memoria/'.length)))) {
    avisos.push(`La memoria de este proyecto apunta a ${configurada}, que no existe en el repo de memorias. Avisale al usuario.`)
  } else if (!configurada) {
    // Proyecto sin memoria sincronizada: si tiene memoria local con archivos, se ofrece vincularla
    // (una sola vez por proyecto).
    const local = path.join(PROYECTOS_CLAUDE, claveClaude(raiz), 'memory')
    const estado = leerEstado()
    let archivos = []
    try {
      archivos = fs.readdirSync(local).filter((n) => n.endsWith('.md'))
    } catch {}
    if (archivos.length && !estado.avisados.includes(raiz)) {
      avisos.push(`Este proyecto tiene memoria sólo en esta máquina (${archivos.length} archivos). Mencionáselo al usuario: con \`memoria vincular <nombre>\` pasa al repo de memorias y se sincroniza.`)
      guardarEstado({ ...estado, avisados: [...estado.avisados, raiz] })
    }
  }
  responder('SessionStart', avisos)
}

// ---------------------------------------------------------------------------------------------
// Comandos

function exigirRepo() {
  if (hayRepo()) return
  console.log(`No hay repo de memorias en ${REPO}. Para conectarlo: memoria conectar <usuario/repo>`)
  process.exit(1)
}

function cmdEstado() {
  exigirRepo()
  const estado = leerEstado()
  let remoto = ''
  try {
    remoto = git(['remote', 'get-url', 'origin'])
  } catch {}
  console.log(`Repo de memorias: ${REPO}${remoto ? `  (${remoto})` : ''}`)
  try {
    git(['fetch', '-q'], REPO, { timeout: 30000 })
    const [detras, adelante] = git(['rev-list', '--left-right', '--count', '@{u}...HEAD']).split(/\s+/)
    console.log(`Commits sin bajar: ${detras} · sin subir: ${adelante}`)
  } catch (error) {
    console.log(`No se pudo consultar el remoto: ${error.message}`)
  }
  const pendientes = git(['status', '--porcelain'])
  console.log(pendientes ? `Cambios sin commitear:\n${pendientes}` : 'Sin cambios sin commitear.')
  console.log(estado.falla ? `ÚLTIMA FALLA (${estado.falla.que}, ${estado.falla.cuando}): ${estado.falla.error}` : 'Sin fallas pendientes.')
  const global = fs.existsSync(CLAUDE_MD) && fs.readFileSync(CLAUDE_MD, 'utf8').includes(IMPORT_GLOBAL)
  console.log(`CLAUDE.md global: ${global ? 'importa el del repo' : `NO importa el del repo (falta la línea ${IMPORT_GLOBAL})`}`)
  const raiz = raizDelProyecto(process.cwd())
  const configurada = memoriaConfigurada(raiz)
  console.log(`Proyecto actual (${raiz}): ${configurada ? `memoria en ${configurada}` : 'sin memoria sincronizada'}`)
  console.log('\nProyectos del repo:')
  for (const [nombre, datos] of Object.entries(leerProyectos())) {
    console.log(`  ${nombre}: ${(datos.remotos || []).join(', ') || '(sin remoto: se vincula a mano)'}`)
  }
}

function cmdSincronizar(que) {
  exigirRepo()
  const falla = que === 'bajar' ? conRegistro('bajar', bajar) : sincronizar()
  console.log(falla ? `Falló: ${falla.error}` : que === 'bajar' ? 'Memoria al día.' : 'Memoria sincronizada (bajada y subida).')
  if (falla) process.exit(1)
}

// Pasa la memoria de este proyecto al repo (o la vincula si ya existe ahí) y registra su remoto.
function cmdVincular(nombre) {
  exigirRepo()
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(nombre || '')) {
    console.log('Uso: memoria vincular <nombre>   (minúsculas, números y guiones; por ejemplo: tejelet)')
    process.exit(1)
  }
  const raiz = raizDelProyecto(process.cwd())
  const destino = carpetaProyecto(nombre)
  const existia = fs.existsSync(destino) && fs.readdirSync(destino).length > 0
  const local = path.join(PROYECTOS_CLAUDE, claveClaude(raiz), 'memory')
  let copiados = 0
  if (!existia) {
    fs.mkdirSync(destino, { recursive: true })
    // Copia la carpeta entera, subcarpetas incluidas (por ejemplo, resumenes/ con el archivo de cada día).
    let entradas = []
    try {
      entradas = fs.readdirSync(local)
    } catch {}
    for (const entrada of entradas) {
      const origen = path.join(local, entrada)
      fs.cpSync(origen, path.join(destino, entrada), { recursive: true })
      copiados += fs.statSync(origen).isDirectory() ? fs.readdirSync(origen, { recursive: true }).filter((n) => fs.statSync(path.join(origen, n)).isFile()).length : 1
    }
  }
  const proyectos = leerProyectos()
  const remoto = remotoDe(raiz)
  const remotos = new Set(proyectos[nombre]?.remotos || [])
  if (remoto) remotos.add(remoto)
  escribirJson(archivoProyectos(), { ...proyectos, [nombre]: { ...proyectos[nombre], remotos: [...remotos] } })
  configurarMemoria(raiz, nombre)
  commitearCambios(`vincular ${nombre}`)
  const falla = sincronizar()
  console.log(
    existia
      ? `Proyecto vinculado con la memoria existente "${nombre}".`
      : `Memoria "${nombre}" creada en el repo${copiados ? ` con los ${copiados} archivos de la memoria local` : ''}.`,
  )
  if (copiados) console.log(`La copia local vieja quedó en ${local}: borrala cuando confirmes que todo anda.`)
  console.log('Reiniciá la sesión de Claude Code para que use la memoria sincronizada.')
  if (falla) console.log(`Ojo: la sincronización falló (${falla.error}).`)
}

// Conecta esta máquina a un repo de memorias existente: lo clona, activa su hook de secretos y
// hace que el CLAUDE.md global importe el del repo.
function cmdConectar(repo) {
  if (!repo) {
    console.log('Uso: memoria conectar <usuario/repo>   (por ejemplo: EliKandin/claude-memoria)')
    process.exit(1)
  }
  if (!hayRepo()) {
    const url = /^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}.git` : repo
    execFileSync('git', ['clone', '-q', url, REPO], { stdio: 'inherit', windowsHide: true })
    console.log(`Repo clonado en ${REPO}.`)
  } else {
    console.log(`El repo ya estaba en ${REPO}.`)
  }
  if (fs.existsSync(path.join(REPO, '.githooks'))) git(['config', 'core.hooksPath', '.githooks'])

  const actual = fs.existsSync(CLAUDE_MD) ? fs.readFileSync(CLAUDE_MD, 'utf8') : ''
  if (!actual.includes(IMPORT_GLOBAL)) {
    if (actual.trim()) {
      const respaldo = `${CLAUDE_MD}.antes-de-memoria`
      fs.copyFileSync(CLAUDE_MD, respaldo)
      console.log(`El CLAUDE.md global de esta máquina tenía contenido: quedó en ${respaldo} para revisarlo.`)
    }
    fs.mkdirSync(path.dirname(CLAUDE_MD), { recursive: true })
    fs.writeFileSync(CLAUDE_MD, `# Las instrucciones globales viven en el repo de memorias (plugin memory-sync).\n${IMPORT_GLOBAL}\n`)
    console.log('El CLAUDE.md global ahora importa el del repo.')
  }
  console.log('Listo. Cada proyecto se vincula solo al abrir una sesión en él (si su repo figura en proyectos.json).')
}

// ---------------------------------------------------------------------------------------------

const [, , comando, ...resto] = process.argv
try {
  if (comando === 'hook') hook()
  else if (comando === 'estado') cmdEstado()
  else if (comando === 'subir' || comando === 'sincronizar') cmdSincronizar('subir')
  else if (comando === 'bajar') cmdSincronizar('bajar')
  else if (comando === 'vincular') cmdVincular(resto[0])
  else if (comando === 'conectar') cmdConectar(resto[0])
  else console.log('Uso: memoria estado | subir | bajar | vincular <nombre> | conectar <usuario/repo>')
} catch (error) {
  if (comando === 'hook') {
    // Un hook roto no frena la sesión, pero queda anotado para avisarlo.
    try {
      guardarEstado({ ...leerEstado(), falla: { que: 'hook', cuando: ahora(), error: String(error.message || error) } })
    } catch {}
  } else {
    console.error(String(error.message || error))
    process.exit(1)
  }
}
