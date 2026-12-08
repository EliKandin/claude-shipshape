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
//
// Nada sale de la máquina sin control: antes de cada commit y de cada push corre gitleaks sobre lo
// que se va a guardar o subir, y antes de subir comprueba que el repo de memorias no sea público. Si
// algo de eso no se puede hacer (falta gitleaks, no hay respuesta de GitHub), no se commitea ni se
// sube: queda como falla, igual que cualquier otra.

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync, spawnSync } from 'node:child_process'

// ---------------------------------------------------------------------------------------------
// Rutas

// La carpeta del repo de memorias. CLAUDE_MEMORIA_DIR existe sólo para las pruebas.
const REPO = process.env.CLAUDE_MEMORIA_DIR || path.join(os.homedir(), 'claude-memoria')
// Estado local de esta máquina (fallas pendientes, avisos ya dados): fuera del repo.
const ESTADO = process.env.CLAUDE_MEMORIA_ESTADO || path.join(os.homedir(), '.claude', 'memoria-sync', 'estado.json')
const CLAUDE_MD = process.env.CLAUDE_MEMORIA_CLAUDE_MD || path.join(os.homedir(), '.claude', 'CLAUDE.md')
const PROYECTOS_CLAUDE = process.env.CLAUDE_MEMORIA_PROYECTOS || path.join(os.homedir(), '.claude', 'projects')
const IMPORT_GLOBAL = '@~/claude-memoria/global/CLAUDE.md'
// El ejecutable de gitleaks y la API de GitHub. Las variables existen sólo para las pruebas.
const GITLEAKS = process.env.CLAUDE_MEMORIA_GITLEAKS || 'gitleaks'
const API_GITHUB = process.env.CLAUDE_MEMORIA_API_GITHUB || 'https://api.github.com'
// Cuánto vale una comprobación de que el repo es privado antes de volver a preguntarle a GitHub.
const VIGENCIA_PRIVADO_MS = 24 * 60 * 60 * 1000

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
// Controles antes de que algo salga de la máquina

// Busca secretos con gitleaks en lo que está en el índice (sin rango: antes de commitear) o en un
// rango de commits "base..tope" (antes de subir). Si encuentra algo, o si no pudo revisar, tira un
// error: nunca deja pasar sin una revisión que haya terminado bien.
//   - Exit code 7 (el que se le pide) = encontró secretos; 0 = limpio; cualquier otro = falló.
//   - gitleaks sale con 0 aunque el git que corre por debajo falle (por ejemplo, un rango que no
//     existe). Por eso, con el log en nivel "error", cualquier cosa que escriba en stderr cuenta
//     como revisión fallida.
//   - --ignore-gitleaks-allow: un comentario "gitleaks:allow" dentro de una memoria no saltea el
//     control (las memorias las escribe Claude). Un falso positivo se marca a propósito, con su
//     huella, en el .gitleaksignore del repo de memorias.
//   - --redact: el informe no muestra el secreto, así el error se puede anotar y avisar tranquilo.
function controlarSecretos(rango) {
  const args = ['git', ...(rango ? [`--log-opts=${rango}`] : ['--pre-commit', '--staged'])]
  args.push('--no-banner', '--redact', '--ignore-gitleaks-allow', '--log-level', 'error', '--exit-code', '7', '--report-format', 'json', '--report-path', '-', REPO)
  const r = spawnSync(GITLEAKS, args, { encoding: 'utf8', windowsHide: true, timeout: 60000 })
  if (r.error?.code === 'ENOENT') {
    throw new Error('falta gitleaks, que revisa que no se suban secretos: no se commitea ni se sube nada hasta instalarlo (winget install --id Gitleaks.Gitleaks -e)')
  }
  const stderr = String(r.stderr || '').replace(/\x1b\[[0-9;]*m/g, '').trim()
  if (r.status === 0 && !stderr) return
  if (r.status !== 7) {
    const detalle = r.error ? r.error.message : stderr.split('\n').slice(-2).join(' ') || `salió con ${r.status}`
    throw new Error(`gitleaks no pudo revisar (${detalle}): no se commitea ni se sube nada`)
  }
  let hallazgos = []
  try {
    hallazgos = JSON.parse(r.stdout)
  } catch {}
  const donde = [...new Set(hallazgos.map((h) => `${h.File} (${h.RuleID})`))].join(', ') || 'ver con gitleaks'
  throw new Error(
    `gitleaks encontró ${hallazgos.length || 'posibles'} secreto(s) en ${rango ? 'commits sin subir' : 'lo que se iba a commitear'}: ${donde}. ` +
      `No se ${rango ? 'subió' : 'commiteó'} nada. Hay que sacar el secreto del archivo` +
      (rango ? ' y de esos commits locales (todavía no están en GitHub)' : '') +
      '; si parece un falso positivo, lo decide el usuario mirándolo (README de memory-sync)',
  )
}

// El repo de GitHub ("usuario/repo") al que apunta el remoto del repo de memorias, o null si no es
// de GitHub. Se lee la URL tal como está configurada (pushurl si hay una aparte, si no url).
function repoDeGithub() {
  let url = ''
  for (const clave of ['remote.origin.pushurl', 'remote.origin.url']) {
    try {
      url = git(['config', '--get', clave])
    } catch {}
    if (url) break
  }
  const m = normalizarRemoto(url).match(/^github\.com\/([^/]+\/[^/]+)$/)
  return m ? m[1] : null
}

// Pregunta a GitHub, sin credenciales, si el repo se puede ver: un repo privado responde 404 a
// quien no está logueado, uno público responde 200. Es justo la pregunta que importa ("¿lo ve
// cualquiera?") y no depende de que la CLI de GitHub esté instalada ni logueada.
// Devuelve 'privado', 'publico' o tira un error si no se pudo saber.
async function visibilidadEnGithub(repo) {
  let respuesta
  try {
    respuesta = await fetch(`${API_GITHUB}/repos/${repo.split('/').map(encodeURIComponent).join('/')}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'memory-sync' },
      signal: AbortSignal.timeout(10000),
    })
  } catch (error) {
    throw new Error(`no se pudo comprobar en GitHub que el repo de memorias sea privado (${error.cause?.code || error.name}): no se sube nada`)
  }
  if (respuesta.status === 404) return 'privado'
  if (respuesta.status === 200) {
    const datos = await respuesta.json().catch(() => ({}))
    return datos.private === true ? 'privado' : 'publico'
  }
  throw new Error(`no se pudo comprobar en GitHub que el repo de memorias sea privado (respondió ${respuesta.status}): no se sube nada`)
}

// Antes de subir: el repo de memorias no puede ser público. Una comprobación que dio "privado"
// vale 24 horas (se guarda en el estado de esta máquina); un repo que no es de GitHub no se puede
// comprobar y se deja pasar (lo muestra `memoria estado`).
async function exigirPrivado() {
  const repo = repoDeGithub()
  if (!repo) return
  const estado = leerEstado()
  const previa = estado.privado
  if (previa?.repo === repo && Date.now() - Date.parse(previa.cuando) < VIGENCIA_PRIVADO_MS) return
  const visibilidad = await visibilidadEnGithub(repo)
  if (visibilidad === 'publico') {
    guardarEstado({ ...leerEstado(), privado: null })
    throw new Error(`el repo de memorias (github.com/${repo}) es PÚBLICO: no se sube nada hasta que se lo haga privado en GitHub`)
  }
  guardarEstado({ ...leerEstado(), privado: { repo, cuando: ahora() } })
}

// ---------------------------------------------------------------------------------------------
// Sincronización

// Commitea lo que haya cambiado en el repo de memorias, si gitleaks no encuentra secretos en eso.
// Si encuentra (o no pudo revisar), saca todo del índice sin tocar los archivos y tira el error:
// el cambio queda sin commitear, a la vista, para corregirlo. Devuelve true si hubo commit.
function commitearCambios(motivo) {
  if (!git(['status', '--porcelain'])) return false
  git(['add', '-A'])
  try {
    controlarSecretos()
  } catch (error) {
    git(['reset', '-q'])
    throw error
  }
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

// Sube los commits que faltan subir, con los dos controles justo antes del push: que el repo no sea
// público y que ninguno de esos commits tenga secretos (también los que se hayan hecho a mano, por
// ejemplo al resolver un conflicto). El rango va con los hashes exactos, no con "@{u}": si algo no
// existe, git falla acá y no adentro de gitleaks. Y se sube exactamente el commit revisado (no "lo
// que haya en la rama"), por si otro proceso commitea entre la revisión y el push.
// Devuelve false si no había nada que subir.
async function empujar() {
  const rama = git(['symbolic-ref', '--short', 'HEAD'])
  const remoto = git(['config', '--get', `branch.${rama}.remote`])
  const destino = git(['config', '--get', `branch.${rama}.merge`])
  const base = git(['rev-parse', '@{u}'])
  const tope = git(['rev-parse', 'HEAD'])
  if (!git(['rev-list', `${base}..${tope}`])) return false
  await exigirPrivado()
  controlarSecretos(`${base}..${tope}`)
  // Con el destino completo (refs/heads/...), git también actualiza la referencia local del remoto.
  git(['push', '-q', remoto, `${tope}:${destino}`], REPO, { timeout: 30000 })
  return true
}

// Sube lo de esta máquina. Si el remoto avanzó mientras tanto, baja primero y reintenta una vez.
async function subir() {
  commitearCambios('cambios de la sesión')
  try {
    await empujar()
  } catch (error) {
    // Sólo se reintenta si falló el push en sí; un control que no pasó se informa tal cual.
    if (!error.message.startsWith('git push')) throw error
    bajar()
    await empujar()
  }
}

// Corre una operación y deja anotada la falla (o la borra si salió bien) para avisarla después.
async function conRegistro(que, operacion) {
  try {
    await operacion()
    const estado = leerEstado()
    if (estado.falla) guardarEstado({ ...estado, falla: null })
    return null
  } catch (error) {
    const falla = { que, cuando: ahora(), error: error.message }
    guardarEstado({ ...leerEstado(), falla })
    return falla
  }
}

// Una sincronización completa (bajar y subir): es lo único que prueba que anda bien.
const sincronizar = () => conRegistro('sincronizar', async () => (bajar(), await subir()))

// ---------------------------------------------------------------------------------------------
// Hook

function responder(evento, avisos) {
  if (!avisos.length) return
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: evento, additionalContext: `[Memoria sincronizada]\n${avisos.join('\n')}` } }))
}

async function hook() {
  const entrada = JSON.parse(fs.readFileSync(0, 'utf8') || '{}')
  const evento = entrada.hook_event_name
  if (!hayRepo()) return // El plugin está instalado pero la memoria no se conectó en esta máquina.

  if (evento === 'SessionEnd') {
    await conRegistro('subir', subir)
    return
  }
  if (evento !== 'SessionStart') return

  const avisos = []
  // Al abrir: una vuelta completa. Si falla, se avisa ahora (no se espera a la próxima).
  const falla = await sincronizar()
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

// Los dos controles que se hacen antes de subir, en una línea cada uno: si gitleaks está y si el
// repo de memorias es privado (preguntando a GitHub en el momento, sin usar lo guardado).
async function informarControles() {
  const version = spawnSync(GITLEAKS, ['version'], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
  console.log(
    version.status === 0
      ? `Control de secretos: gitleaks ${version.stdout.trim()} (revisa cada commit y cada push).`
      : 'Control de secretos: FALTA gitleaks. No se commitea ni se sube nada hasta instalarlo (winget install --id Gitleaks.Gitleaks -e).',
  )
  const repo = repoDeGithub()
  if (!repo) {
    console.log('Visibilidad del repo: no se puede comprobar (el remoto no es de GitHub). Que sea privado depende de vos.')
    return
  }
  try {
    const visibilidad = await visibilidadEnGithub(repo)
    console.log(
      visibilidad === 'privado'
        ? `Visibilidad del repo: privado (github.com/${repo}).`
        : `Visibilidad del repo: PÚBLICO (github.com/${repo}). No se sube nada hasta que se lo haga privado en GitHub.`,
    )
  } catch (error) {
    console.log(`Visibilidad del repo: ${error.message.replace(/: no se sube nada$/, '')}.`)
  }
}

async function cmdEstado() {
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
  await informarControles()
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

async function cmdSincronizar(que) {
  exigirRepo()
  const falla = que === 'bajar' ? await conRegistro('bajar', bajar) : await sincronizar()
  console.log(falla ? `Falló: ${falla.error}` : que === 'bajar' ? 'Memoria al día.' : 'Memoria sincronizada (bajada y subida).')
  if (falla) process.exit(1)
}

// Pasa la memoria de este proyecto al repo (o la vincula si ya existe ahí) y registra su remoto.
async function cmdVincular(nombre) {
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
  const falla = await sincronizar()
  console.log(
    existia
      ? `Proyecto vinculado con la memoria existente "${nombre}".`
      : `Memoria "${nombre}" creada en el repo${copiados ? ` con los ${copiados} archivos de la memoria local` : ''}.`,
  )
  if (copiados) console.log(`La copia local vieja quedó en ${local}: borrala cuando confirmes que todo anda.`)
  console.log('Reiniciá la sesión de Claude Code para que use la memoria sincronizada.')
  if (falla) console.log(`Ojo: la sincronización falló (${falla.error}).`)
}

// Conecta esta máquina a un repo de memorias existente: lo clona, activa su hook de secretos (si el
// repo trae uno: cubre también los commits hechos a mano), hace que el CLAUDE.md global importe el
// del repo y muestra si los controles de antes de subir van a pasar.
async function cmdConectar(repo) {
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
  await informarControles()
  console.log('Listo. Cada proyecto se vincula solo al abrir una sesión en él (si su repo figura en proyectos.json).')
}

// ---------------------------------------------------------------------------------------------

const [, , comando, ...resto] = process.argv
try {
  if (comando === 'hook') await hook()
  else if (comando === 'estado') await cmdEstado()
  else if (comando === 'subir' || comando === 'sincronizar') await cmdSincronizar('subir')
  else if (comando === 'bajar') await cmdSincronizar('bajar')
  else if (comando === 'vincular') await cmdVincular(resto[0])
  else if (comando === 'conectar') await cmdConectar(resto[0])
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
