#!/usr/bin/env node
// Auditoría mecánica del conocimiento de un proyecto: su CLAUDE.md, sus docs/ y su memoria.
//
// Revisa sólo lo que se puede comprobar sin criterio (rutas, comandos, el mapa de docs, el índice de
// la memoria, tamaños, fechas de verificación y qué código cambió desde entonces). Lo que necesita
// criterio lo revisa Claude con el skill /auditar, partiendo de este informe.
//
// Comandos (desde la carpeta del proyecto):
//   auditoria revisar [--rapido] [--json]   informe de hallazgos (--rapido: sólo los docs cuyo código
//                                           cambió hoy, para el cierre del día)
//   auditoria marcar <archivo>... [--cubre "glob,glob"]   anota `verificado: <hoy>` (y `cubre`) en el
//                                           encabezado de cada archivo, después de revisarlo
//   auditoria registrar                     anota que hoy se hizo una auditoría completa
//   auditoria preparar                      crea CLAUDE.md y docs/ con la plantilla (no pisa nada)
//   auditoria apagar | prender              saca o vuelve a poner un proyecto en la plantilla (apagado:
//                                           sin recordatorio ni revisión, para un repo con sistema propio)
//   auditoria hook                          (lo usa Claude Code) recordatorio semanal al abrir sesión

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'

const DIAS_RECORDATORIO = 7
const DIAS_MEMORIA_VIEJA = 30
const MAX_LINEAS_CLAUDE = 200
const MAX_LINEAS_INDICE = 200
const MAX_BYTES_INDICE = 25 * 1024
// Estado de esta máquina (qué recordatorios ya se dieron hoy).
const ESTADO = process.env.AUDITORIA_ESTADO || path.join(os.homedir(), '.claude', 'memory-plugin', 'estado.json')

// ---------------------------------------------------------------------------------------------
// Utilidades

const hoy = () => new Date().toLocaleDateString('sv-SE') // AAAA-MM-DD en la zona de la máquina
const expandir = (ruta) => (ruta.startsWith('~/') || ruta === '~' ? path.join(os.homedir(), ruta.slice(2)) : ruta)
const aBarras = (ruta) => ruta.replace(/\\/g, '/')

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

function git(raiz, ...args) {
  return execFileSync('git', ['-C', raiz, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim()
}

// La raíz del proyecto: la del repo git, o la carpeta misma.
function raizDelProyecto(carpeta) {
  try {
    return path.resolve(git(carpeta, 'rev-parse', '--show-toplevel'))
  } catch {
    return path.resolve(carpeta)
  }
}

// Dónde está la memoria del proyecto: la que configura `autoMemoryDirectory` (memory-sync) o la de
// siempre de Claude Code (~/.claude/projects/<clave>/memory).
function carpetaMemoria(raiz) {
  const configurada = leerJson(path.join(raiz, '.claude', 'settings.local.json'), {}).autoMemoryDirectory
  if (configurada) return path.resolve(expandir(configurada))
  const base = process.env.AUDITORIA_PROYECTOS_CLAUDE || path.join(os.homedir(), '.claude', 'projects')
  return path.join(base, path.resolve(raiz).replace(/[^A-Za-z0-9]/g, '-'), 'memory')
}

// El CLAUDE.md global de verdad: si el de ~/.claude sólo importa otro (memory-sync), el importado.
function claudeGlobal() {
  const propio = process.env.AUDITORIA_CLAUDE_GLOBAL || path.join(os.homedir(), '.claude', 'CLAUDE.md')
  try {
    const texto = fs.readFileSync(propio, 'utf8')
    const importado = texto.match(/^@(\S+)\s*$/m)
    if (importado && texto.replace(/^#.*$/gm, '').trim() === importado[0]) return path.resolve(expandir(importado[1]))
  } catch {}
  return propio
}

// Separa el encabezado (frontmatter YAML simple: clave: valor, y listas con "- ") del cuerpo.
function leerEncabezado(texto) {
  const m = texto.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!m) return { datos: {}, tiene: false, cuerpo: texto, lineasEncabezado: 0 }
  const datos = {}
  let clave = null
  for (const linea of m[1].split(/\r?\n/)) {
    const par = linea.match(/^([\w-]+):\s*(.*)$/)
    if (par) {
      clave = par[1]
      datos[clave] = par[2] === '' ? [] : par[2].replace(/^["']|["']$/g, '')
    } else if (clave && /^\s*-\s+/.test(linea) && Array.isArray(datos[clave])) {
      datos[clave].push(linea.replace(/^\s*-\s+/, '').replace(/^["']|["']$/g, ''))
    }
  }
  return { datos, tiene: true, cuerpo: texto.slice(m[0].length), lineasEncabezado: m[0].split('\n').length - 1 }
}

const fechaValida = (valor) => typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valor) && !Number.isNaN(Date.parse(valor))
const diasDesde = (fecha) => Math.floor((Date.parse(hoy()) - Date.parse(fecha)) / 86400000)

function listarMd(carpeta) {
  const resultado = []
  if (!fs.existsSync(carpeta)) return resultado
  for (const entrada of fs.readdirSync(carpeta, { withFileTypes: true })) {
    const ruta = path.join(carpeta, entrada.name)
    if (entrada.isDirectory()) resultado.push(...listarMd(ruta))
    else if (entrada.name.endsWith('.md')) resultado.push(ruta)
  }
  return resultado
}

// ---------------------------------------------------------------------------------------------
// Referencias dentro de un texto: rutas y comandos entre comillas invertidas

// Rutas mencionadas: `apps/api/src/x.ts`, `docs/alcance.md`, `~/claude-memoria/...`. Se saltean URLs,
// globs, placeholders (<nombre>) y cosas que no parecen rutas.
function rutasMencionadas(texto) {
  const rutas = []
  texto.split('\n').forEach((linea, i) => {
    for (const m of linea.matchAll(/`([^`\s]+)`/g)) {
      const valor = m[1].replace(/[),.;:]+$/, '')
      if (/^[a-z]+:\/\//i.test(valor) || /[*?<>{}$|]/.test(valor) || valor.startsWith('@') || valor.startsWith('-')) continue
      // Una ruta: absoluta o con ~, o con al menos una barra en el medio y terminada en extensión o en
      // barra. Una sola palabra con barra final (`espera/`) suele ser un concepto, no una carpeta.
      const conBarraInterna = /[^/]\/[^/]/.test(valor)
      const pareceRuta = /^(~\/|\.{1,2}\/|[A-Za-z]:[\\/])/.test(valor) || (conBarraInterna && /^[\w.@~-]/.test(valor) && !/^\w+\/\w+$/.test(valor) && /\.\w{1,5}$|\/$/.test(valor))
      if (pareceRuta) rutas.push({ ruta: valor, linea: i + 1 })
    }
  })
  return rutas
}

// Comandos mencionados que corren un script: `pnpm x`, `pnpm --filter pkg x`, `npm run x`.
function comandosMencionados(texto) {
  const comandos = []
  texto.split('\n').forEach((linea, i) => {
    for (const m of linea.matchAll(/`((?:pnpm|npm)\s[^`]+)`/g)) {
      const partes = m[1].trim().split(/\s+/)
      let paquete = null
      let j = 1
      if (partes[j] === '--filter' || partes[j] === '-F') {
        paquete = partes[j + 1]
        j += 2
      }
      if (partes[0] === 'npm') {
        if (partes[j] !== 'run') continue
        j++
      } else if (partes[j] === 'run') j++
      const script = partes[j]
      if (!script || script.startsWith('-') || /[<>]/.test(script)) continue
      comandos.push({ comando: m[1], paquete, script, linea: i + 1 })
    }
  })
  return comandos
}

// Los scripts de cada package.json del repo (raíz y paquetes del workspace), por nombre de paquete.
function scriptsDelRepo(raiz) {
  const porPaquete = new Map()
  const visitar = (carpeta, profundidad) => {
    if (profundidad > 3) return
    const pkg = leerJson(path.join(carpeta, 'package.json'), null)
    if (pkg) porPaquete.set(carpeta === raiz ? '(raíz)' : pkg.name || carpeta, new Set(Object.keys(pkg.scripts || {})))
    let entradas = []
    try {
      entradas = fs.readdirSync(carpeta, { withFileTypes: true })
    } catch {}
    for (const e of entradas) {
      if (e.isDirectory() && !['node_modules', '.git', 'dist'].includes(e.name) && !e.name.startsWith('.')) visitar(path.join(carpeta, e.name), profundidad + 1)
    }
  }
  visitar(raiz, 0)
  return porPaquete
}

// Comandos propios de pnpm/npm que no son scripts del package.json.
const NATIVOS = new Set(['install', 'i', 'add', 'remove', 'update', 'exec', 'dlx', 'import', 'audit', 'outdated', 'list', 'ls', 'why', 'publish', 'pack', 'link', 'store', 'init', 'create', 'ci', 'version', 'config', 'prune', 'rebuild', 'deploy', 'setup', 'env', 'test', 'start'])

// ---------------------------------------------------------------------------------------------
// Revisión

function revisar({ rapido = false } = {}) {
  const raiz = raizDelProyecto(process.cwd())
  const hallazgos = []
  const sinRevisar = []
  const agregar = (h) => hallazgos.push({ id: hallazgos.length + 1, ...h })
  const relativa = (ruta) => aBarras(path.relative(raiz, ruta)) || '.'
  const esGit = fs.existsSync(path.join(raiz, '.git'))
  const scripts = scriptsDelRepo(raiz)
  // Los archivos del repo (los que git conoce, más los nuevos sin ignorar), para resolver rutas
  // abreviadas. Se calcula una sola vez y sólo si hace falta.
  let listaArchivos = null
  const archivosDelRepo = () => {
    if (listaArchivos) return listaArchivos
    try {
      listaArchivos = git(raiz, 'ls-files', '--cached', '--others', '--exclude-standard').split('\n').filter(Boolean)
    } catch {
      listaArchivos = []
    }
    return listaArchivos
  }

  // Chequea las rutas y comandos mencionados en un archivo. `base` = desde dónde se resuelven las
  // rutas relativas (la raíz del repo; para la memoria, también la raíz del proyecto).
  const revisarReferencias = (archivo, texto) => {
    for (const { ruta, linea } of rutasMencionadas(texto)) {
      // Una ruta relativa puede ser del repo, del archivo que la menciona o de la carpeta del usuario
      // (el CLAUDE.md global habla de `Desktop/Sistemas/...`).
      // (Y la carpeta que contiene al proyecto: la memoria habla de `SistTejelet/mockup/`.)
      const candidatas = /^(~|[A-Za-z]:)/.test(ruta)
        ? [path.resolve(expandir(ruta.replace(/\\/g, '/')))]
        : [path.join(raiz, ruta), path.join(path.dirname(archivo), ruta), path.join(os.homedir(), ruta), path.join(path.dirname(raiz), ruta)]
      if (candidatas.some((c) => fs.existsSync(c))) continue
      // Si no existe tal cual pero hay un único archivo del repo que termina así, es una ruta
      // abreviada (`comun/errores-pg.ts`): se informa con la ruta completa.
      const coinciden = /^(~|[A-Za-z]:)/.test(ruta) ? [] : archivosDelRepo().filter((a) => a === aBarras(ruta).replace(/\/$/, '') || a.endsWith('/' + aBarras(ruta).replace(/\/$/, '')) || (ruta.endsWith('/') && a.includes('/' + aBarras(ruta))))
      if (coinciden.length === 1 || (ruta.endsWith('/') && coinciden.length)) {
        const completa = ruta.endsWith('/') ? coinciden[0].slice(0, coinciden[0].indexOf(aBarras(ruta)) + ruta.length) : coinciden[0]
        agregar({ tipo: 'ruta-incompleta', archivo: relativa(archivo), linea, detalle: `\`${ruta}\` es \`${completa}\`.` })
      } else {
        agregar({ tipo: 'ruta-inexistente', archivo: relativa(archivo), linea, detalle: `Menciona \`${ruta}\`, que no existe${coinciden.length > 1 ? ` (hay ${coinciden.length} archivos que terminan así: ambigua)` : ''}.` })
      }
    }
    for (const { comando, paquete, script, linea } of comandosMencionados(texto)) {
      if (!paquete && NATIVOS.has(script)) continue
      const enPaquete = paquete ? scripts.get(paquete) : scripts.get('(raíz)')
      // Sin --filter, el comando puede correrse desde la carpeta de un paquete: vale si algún paquete
      // tiene ese script.
      const enAlguno = [...scripts.values()].some((s) => s.has(script))
      if (paquete && !enPaquete) {
        agregar({ tipo: 'comando-inexistente', archivo: relativa(archivo), linea, detalle: `\`${comando}\`: no hay un paquete "${paquete}" en el repo.` })
      } else if (enPaquete && !enPaquete.has(script) && (paquete || !enAlguno)) {
        agregar({ tipo: 'comando-inexistente', archivo: relativa(archivo), linea, detalle: `\`${comando}\`: el script "${script}" no existe en ${paquete || 'ningún package.json del repo'}.` })
      }
    }
  }

  // --- CLAUDE.md del proyecto
  const claudeMd = path.join(raiz, 'CLAUDE.md')
  const docs = listarMd(path.join(raiz, 'docs'))
  if (!fs.existsSync(claudeMd)) {
    agregar({ tipo: 'falta-claude-md', archivo: 'CLAUDE.md', detalle: 'El proyecto no tiene CLAUDE.md (se crea con `auditoria preparar`).' })
  } else if (!rapido) {
    const texto = fs.readFileSync(claudeMd, 'utf8')
    const lineas = texto.split('\n').length
    if (lineas > MAX_LINEAS_CLAUDE) agregar({ tipo: 'claude-md-largo', archivo: 'CLAUDE.md', detalle: `Tiene ${lineas} líneas (la guía oficial pide menos de ${MAX_LINEAS_CLAUDE}).` })
    if (!/puesta en marcha/i.test(texto)) agregar({ tipo: 'falta-puesta-en-marcha', archivo: 'CLAUDE.md', detalle: 'No tiene la sección "Puesta en marcha" (cómo dejar el proyecto listo en una máquina nueva).' })
    // El mapa: cada doc tiene que estar mencionado (por su ruta, o por su nombre si el mapa usa un
    // patrón como `docs/paneles/<panel>.md`).
    for (const doc of docs) {
      const rel = relativa(doc)
      const nombre = path.basename(doc, '.md')
      const patron = `${aBarras(path.relative(raiz, path.dirname(doc)))}/<`
      if (!texto.includes(rel) && !(texto.includes(patron) && texto.includes(nombre))) {
        agregar({ tipo: 'doc-fuera-del-mapa', archivo: 'CLAUDE.md', detalle: `El mapa de docs no menciona \`${rel}\`.` })
      }
    }
    revisarReferencias(claudeMd, texto)
  }

  // --- docs/
  for (const doc of docs) {
    const texto = fs.readFileSync(doc, 'utf8')
    const { datos, tiene } = leerEncabezado(texto)
    const rel = relativa(doc)
    const cubre = Array.isArray(datos.cubre) ? datos.cubre : datos.cubre ? String(datos.cubre).split(',').map((s) => s.trim()) : []
    if (!rapido) {
      if (!tiene || !datos.verificado) {
        agregar({ tipo: 'sin-verificar', archivo: rel, detalle: 'No tiene `verificado` en el encabezado: nunca se auditó.' })
      } else if (!fechaValida(datos.verificado)) {
        agregar({ tipo: 'fecha-invalida', archivo: rel, detalle: `\`verificado: ${datos.verificado}\` no es una fecha AAAA-MM-DD.` })
      }
      if (!cubre.length) agregar({ tipo: 'sin-cubre', archivo: rel, detalle: 'No dice qué código describe (`cubre`): no se puede detectar cuándo queda desactualizado.' })
      revisarReferencias(doc, texto)
      // Reglas de la plantilla: nada de estados con fecha ni pendientes en los docs.
      texto.split('\n').forEach((linea, i) => {
        // TODO/FIXME en mayúsculas (la palabra "todo" es castellano común); el resto sin importar
        // mayúsculas.
        if (/\b(TODO|FIXME)\b/.test(linea) || /estado al \d|al d[ií]a \d|\bhoy\b.*\b\d{4}-\d{2}-\d{2}\b/i.test(linea)) {
          agregar({ tipo: 'regla-plantilla', archivo: rel, linea: i + 1, detalle: `Parece un estado con fecha o un pendiente: "${linea.trim().slice(0, 100)}".` })
        }
      })
    }
    // Código que cambió desde la verificación (o, en el modo rápido, hoy) y el doc no se tocó.
    if (cubre.length && esGit) {
      // Desde cuándo mirar: la verificación (revisión completa), o en el modo rápido el último
      // momento entre el inicio de hoy y el último cambio del doc (lo que cambió después del doc).
      let desde = null
      let docConCambiosSinCommitear = false
      if (rapido) {
        docConCambiosSinCommitear = Boolean(git(raiz, 'status', '--porcelain', '--', rel))
        const ultimoDoc = git(raiz, 'log', '-1', '--format=%cI', '--', rel)
        const inicioHoy = `${hoy()}T00:00:00`
        desde = ultimoDoc && Date.parse(ultimoDoc) > Date.parse(inicioHoy) ? ultimoDoc : inicioHoy
      } else if (fechaValida(datos.verificado)) {
        desde = `${datos.verificado}T00:00:00`
      }
      if (desde) {
        try {
          const cambios = git(raiz, 'log', `--since=${desde}`, '--name-only', '--format=', '--', ...cubre).split('\n').filter(Boolean)
          // Los cambios sin commitear del código cuentan como posteriores, salvo que el doc también
          // tenga cambios sin commitear (se está actualizando a la par).
          const pendientes = docConCambiosSinCommitear ? [] : git(raiz, 'status', '--porcelain', '--', ...cubre).split('\n').filter(Boolean).map((l) => l.slice(3))
          const archivos = [...new Set([...cambios, ...pendientes])].filter((a) => !a.endsWith('.md'))
          if (archivos.length && !(rapido && docConCambiosSinCommitear && !cambios.length)) {
            agregar({
              tipo: 'codigo-cambio',
              archivo: rel,
              detalle: `${archivos.length} archivo(s) de su código cambiaron desde ${rapido ? 'hoy' : `la verificación (${desde})`}: ${archivos.slice(0, 8).join(', ')}${archivos.length > 8 ? '…' : ''}.`,
            })
          }
        } catch (error) {
          sinRevisar.push(`${rel}: no se pudo consultar git para \`cubre\` (${String(error.message).slice(0, 80)}).`)
        }
      }
    }
  }
  if (!esGit) sinRevisar.push('El proyecto no es un repo git: no se puede saber qué código cambió.')

  // --- Memoria del proyecto
  if (!rapido) {
    const memoria = carpetaMemoria(raiz)
    const indice = path.join(memoria, 'MEMORY.md')
    if (!fs.existsSync(memoria)) {
      sinRevisar.push(`La memoria del proyecto no existe (${aBarras(memoria)}).`)
    } else {
      const archivos = fs.readdirSync(memoria).filter((n) => n.endsWith('.md') && n !== 'MEMORY.md')
      const textoIndice = fs.existsSync(indice) ? fs.readFileSync(indice, 'utf8') : null
      if (textoIndice === null) {
        agregar({ tipo: 'memoria-sin-indice', archivo: 'MEMORY.md (memoria)', detalle: 'La memoria no tiene índice.' })
      } else {
        const lineas = textoIndice.split('\n').length
        const bytes = Buffer.byteLength(textoIndice)
        if (lineas > MAX_LINEAS_INDICE || bytes > MAX_BYTES_INDICE) agregar({ tipo: 'indice-grande', archivo: 'MEMORY.md (memoria)', detalle: `${lineas} líneas / ${bytes} bytes: Claude Code sólo carga las primeras ${MAX_LINEAS_INDICE} líneas o ${MAX_BYTES_INDICE / 1024} KB.` })
        for (const n of archivos) if (!textoIndice.includes(`](${n})`)) agregar({ tipo: 'memoria-fuera-del-indice', archivo: `${n} (memoria)`, detalle: 'No está en el índice MEMORY.md: Claude no sabe que existe.' })
        for (const m of textoIndice.matchAll(/\]\(([^)]+\.md)\)/g)) {
          if (!fs.existsSync(path.join(memoria, m[1]))) agregar({ tipo: 'indice-link-roto', archivo: 'MEMORY.md (memoria)', detalle: `El índice apunta a \`${m[1]}\`, que no existe.` })
        }
        revisarReferencias(indice, textoIndice)
      }
      for (const n of archivos) {
        const ruta = path.join(memoria, n)
        const texto = fs.readFileSync(ruta, 'utf8')
        const { datos } = leerEncabezado(texto)
        if (!datos.name || !datos.description) agregar({ tipo: 'memoria-sin-encabezado', archivo: `${n} (memoria)`, detalle: 'Le falta `name` o `description` en el encabezado.' })
        const fecha = fechaValida(datos.verificado) ? datos.verificado : null
        if (!fecha) agregar({ tipo: 'sin-verificar', archivo: `${n} (memoria)`, detalle: 'No tiene `verificado`: nunca se auditó.' })
        else if (diasDesde(fecha) > DIAS_MEMORIA_VIEJA) agregar({ tipo: 'memoria-vieja', archivo: `${n} (memoria)`, detalle: `Verificada hace ${diasDesde(fecha)} días.` })
        revisarReferencias(ruta, texto)
      }
    }

    // --- CLAUDE.md global (rutas que menciona)
    const global = claudeGlobal()
    if (fs.existsSync(global)) revisarReferencias(global, fs.readFileSync(global, 'utf8'))
    else sinRevisar.push('No se encontró el CLAUDE.md global.')
  }

  // Las rutas del CLAUDE.md global se muestran con su nombre, no relativas al proyecto.
  for (const h of hallazgos) if (h.archivo.startsWith('..')) h.archivo = aBarras(h.archivo).replace(/^(\.\.\/)+/, '…/')
  return { proyecto: raiz, memoria: carpetaMemoria(raiz), fecha: hoy(), rapido, hallazgos, sinRevisar }
}

function mostrar(informe) {
  const { hallazgos, sinRevisar } = informe
  console.log(`Auditoría ${informe.rapido ? 'rápida ' : ''}de ${informe.proyecto} (${informe.fecha})`)
  console.log(`Memoria: ${aBarras(informe.memoria)}\n`)
  if (!hallazgos.length) console.log('Sin hallazgos mecánicos.')
  const porTipo = new Map()
  for (const h of hallazgos) porTipo.set(h.tipo, [...(porTipo.get(h.tipo) || []), h])
  for (const [tipo, lista] of porTipo) {
    console.log(`## ${tipo} (${lista.length})`)
    for (const h of lista) console.log(`  [${h.id}] ${h.archivo}${h.linea ? `:${h.linea}` : ''} — ${h.detalle}`)
    console.log('')
  }
  if (sinRevisar.length) {
    console.log('## No se pudo revisar')
    for (const s of sinRevisar) console.log(`  - ${s}`)
  }
}

// ---------------------------------------------------------------------------------------------
// Marcar como verificado

// Escribe `verificado: <hoy>` (y opcionalmente `cubre`) en el encabezado, conservando el resto.
function marcar(archivos, cubre) {
  for (const archivo of archivos) {
    const ruta = path.resolve(archivo)
    let texto = fs.readFileSync(ruta, 'utf8')
    const { datos, tiene, cuerpo } = leerEncabezado(texto)
    const lineas = []
    if (tiene) {
      const bloque = texto.match(/^---\r?\n([\s\S]*?)\r?\n---/)[1].split(/\r?\n/)
      let saltear = false
      for (const linea of bloque) {
        if (/^verificado:/.test(linea)) continue
        if (cubre && /^cubre:/.test(linea)) {
          saltear = true
          continue
        }
        if (saltear && /^\s*-\s+/.test(linea)) continue
        saltear = false
        lineas.push(linea)
      }
    }
    lineas.push(`verificado: ${hoy()}`)
    const listaCubre = cubre ? cubre.split(',').map((s) => s.trim()).filter(Boolean) : null
    if (listaCubre) lineas.push('cubre:', ...listaCubre.map((g) => `  - "${g}"`))
    else if (!tiene && !datos.cubre) {
      // Un doc nuevo sin cubre queda marcado igual; la auditoría avisa que falta.
    }
    texto = `---\n${lineas.join('\n')}\n---\n${tiene ? cuerpo.replace(/^\r?\n/, '\n') : `\n${cuerpo}`}`
    fs.writeFileSync(ruta, texto)
    console.log(`marcado: ${aBarras(archivo)} (verificado ${hoy()}${listaCubre ? `, cubre ${listaCubre.length}` : ''})`)
  }
}

// La fecha de la última auditoría completa vive en la memoria del proyecto (viaja entre máquinas).
const archivoUltima = (raiz) => path.join(carpetaMemoria(raiz), 'auditoria.json')

// Un proyecto apagado tiene su propio sistema de docs: el plugin no lo revisa ni le recuerda nada.
// La marca vive en el mismo archivo, así que también viaja entre máquinas.
const estaApagada = (raiz) => leerJson(archivoUltima(raiz), {}).apagada === true

function apagar(apagada) {
  const raiz = raizDelProyecto(process.cwd())
  const datos = leerJson(archivoUltima(raiz), {})
  if (apagada) datos.apagada = true
  else delete datos.apagada
  escribirJson(archivoUltima(raiz), datos)
  console.log(apagada ? 'Auditoría apagada en este proyecto (sin recordatorio ni revisión).' : 'Auditoría prendida en este proyecto.')
}

function registrar() {
  const raiz = raizDelProyecto(process.cwd())
  escribirJson(archivoUltima(raiz), { ...leerJson(archivoUltima(raiz), {}), ultima: hoy() })
  console.log(`Auditoría registrada: ${hoy()}.`)
}

// ---------------------------------------------------------------------------------------------
// Preparar un proyecto con la plantilla

const PLANTILLA_CLAUDE = (nombre) => `# ${nombre}

<!-- Qué es el proyecto, en 2 o 3 líneas. -->

## Mapa de los docs (leer el que corresponda ANTES de tocar esa parte)

| Doc | Cuándo leerlo |
|---|---|
| \`docs/alcance.md\` | Para ubicarse: qué es, módulos, etapas, principios |
| \`docs/reglas-generales.md\` | Antes de cualquier cosa que se repite en todo el sistema |
| \`docs/arquitectura.md\` | Stack, patrones, entornos, CI/CD, tests |
| \`docs/seguridad.md\` | Antes de tocar auth, permisos, datos sensibles, secretos o infra |

Los docs dicen **lo vigente**. Cuando una decisión cambia, el doc se edita en el lugar **en el mismo
commit** que el código. Cada decisión lleva su porqué y lo descartado. Nunca estados con fecha ni
pendientes en los docs.

## Puesta en marcha

<!-- Todo lo necesario para dejar el proyecto listo en una máquina nueva: herramientas y versiones,
dependencias, base de datos local, variables de entorno (sin valores), cómo levantarlo. -->

## Comandos

<!-- Los comandos de todos los días: levantar, tests, migraciones. -->

## Reglas del repo

<!-- Lo que no se hace y lo que siempre se hace en este repo. -->
`

const PLANTILLA_DOC = (titulo, para) => `---
verificado: ${hoy()}
cubre:
---

# ${titulo}

<!-- ${para} Dice lo vigente; cada decisión con su porqué y "Descartado: X, porque Y". -->
`

const DOCS_BASE = [
  ['alcance.md', 'Alcance', 'Qué es el sistema, sus módulos o paneles, etapas y principios.'],
  ['reglas-generales.md', 'Reglas generales', 'Las reglas que valen para todo el sistema.'],
  ['arquitectura.md', 'Arquitectura', 'Stack, patrones, entornos, CI/CD, tests, con su porqué.'],
  ['seguridad.md', 'Seguridad', 'Reglas y decisiones de seguridad, y cómo está implementado.'],
]

function preparar() {
  const raiz = raizDelProyecto(process.cwd())
  const creados = []
  const claudeMd = path.join(raiz, 'CLAUDE.md')
  if (!fs.existsSync(claudeMd)) {
    fs.writeFileSync(claudeMd, PLANTILLA_CLAUDE(path.basename(raiz)))
    creados.push('CLAUDE.md')
  }
  fs.mkdirSync(path.join(raiz, 'docs'), { recursive: true })
  for (const [archivo, titulo, para] of DOCS_BASE) {
    const ruta = path.join(raiz, 'docs', archivo)
    if (fs.existsSync(ruta)) continue
    fs.writeFileSync(ruta, PLANTILLA_DOC(titulo, para))
    creados.push(`docs/${archivo}`)
  }
  console.log(creados.length ? `Creados: ${creados.join(', ')}. No se pisó nada existente.` : 'Ya estaba todo: no se creó nada.')
}

// ---------------------------------------------------------------------------------------------
// Hook: recordatorio semanal

function hook() {
  const entrada = JSON.parse(fs.readFileSync(0, 'utf8') || '{}')
  if (entrada.hook_event_name !== 'SessionStart') return
  const raiz = raizDelProyecto(process.env.CLAUDE_PROJECT_DIR || entrada.cwd || process.cwd())
  // Sólo en proyectos que usan la plantilla (tienen CLAUDE.md o docs/).
  if (!fs.existsSync(path.join(raiz, 'CLAUDE.md')) && !fs.existsSync(path.join(raiz, 'docs'))) return
  if (estaApagada(raiz)) return
  const ultima = leerJson(archivoUltima(raiz), {}).ultima
  const dias = fechaValida(ultima) ? diasDesde(ultima) : null
  if (dias !== null && dias < DIAS_RECORDATORIO) return
  // Una vez por día y por proyecto.
  const estado = leerJson(ESTADO, {})
  if (estado[raiz] === hoy()) return
  escribirJson(ESTADO, { ...estado, [raiz]: hoy() })
  const cuando = dias === null ? 'nunca se hizo una auditoría' : `pasaron ${dias} días desde la última auditoría`
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: `[Auditoría de memoria y docs]\nEn este proyecto ${cuando}. Mencionáselo al usuario en una línea: se corre con /auditar.`,
      },
    }),
  )
}

// ---------------------------------------------------------------------------------------------

const [, , comando, ...resto] = process.argv
try {
  if (comando === 'revisar' && estaApagada(raizDelProyecto(process.cwd()))) {
    console.log('Auditoría apagada en este proyecto (tiene su propio sistema de docs): no se revisa. Se prende con `auditoria prender`.')
  } else if (comando === 'revisar') {
    const informe = revisar({ rapido: resto.includes('--rapido') })
    if (resto.includes('--json')) console.log(JSON.stringify(informe, null, 2))
    else mostrar(informe)
  } else if (comando === 'marcar') {
    const i = resto.indexOf('--cubre')
    const cubre = i >= 0 ? resto[i + 1] : null
    const archivos = i >= 0 ? resto.filter((_, j) => j !== i && j !== i + 1) : resto
    if (!archivos.length) throw new Error('Uso: auditoria marcar <archivo>... [--cubre "glob,glob"]')
    marcar(archivos, cubre)
  } else if (comando === 'registrar') registrar()
  else if (comando === 'preparar') preparar()
  else if (comando === 'hook') hook()
  else if (comando === 'apagar') apagar(true)
  else if (comando === 'prender') apagar(false)
  else console.log('Uso: auditoria revisar [--rapido] [--json] | marcar <archivo>... [--cubre "glob,glob"] | registrar | preparar | apagar | prender')
} catch (error) {
  if (comando === 'hook') process.exit(0) // Un hook roto no frena la sesión.
  console.error(String(error.message || error))
  process.exit(1)
}
