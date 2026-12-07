// Simulación de la auditoría mecánica sobre un repo temporal: rutas, comandos, mapa de docs, reglas
// de la plantilla, código que cambió desde la verificación, índice de la memoria, marcar, registrar,
// el recordatorio semanal y preparar. Uso: node tests/simulacion.mjs
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('../scripts/auditoria.mjs', import.meta.url))
const BASE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'auditoria-prueba-')))
const REPO = path.join(BASE, 'proyecto')
const MEMORIA = path.join(BASE, 'memoria')
const env = {
  ...process.env,
  AUDITORIA_ESTADO: path.join(BASE, 'estado.json'),
  AUDITORIA_CLAUDE_GLOBAL: path.join(BASE, 'CLAUDE-global.md'),
  GIT_AUTHOR_NAME: 'prueba', GIT_AUTHOR_EMAIL: 'p@example.com', GIT_COMMITTER_NAME: 'prueba', GIT_COMMITTER_EMAIL: 'p@example.com',
}
const escribir = (rel, texto) => {
  const ruta = path.join(REPO, rel)
  fs.mkdirSync(path.dirname(ruta), { recursive: true })
  fs.writeFileSync(ruta, texto)
}
const git = (...args) => execFileSync('git', ['-C', REPO, ...args], { env, stdio: 'ignore' })
const correr = (...args) => {
  try {
    return execFileSync(process.execPath, [SCRIPT, ...args], { cwd: REPO, env, encoding: 'utf8' })
  } catch (error) {
    return String(error.stdout) + String(error.stderr)
  }
}
const hook = () => {
  const salida = execFileSync(process.execPath, [SCRIPT, 'hook'], { cwd: REPO, env, input: JSON.stringify({ hook_event_name: 'SessionStart', cwd: REPO }), encoding: 'utf8' })
  return salida ? JSON.parse(salida).hookSpecificOutput.additionalContext : '(nada)'
}
const hallazgos = () => JSON.parse(correr('revisar', '--json')).hallazgos
const hay = (lista, tipo, texto = '') => lista.some((h) => h.tipo === tipo && (h.archivo + h.detalle).includes(texto))

let fallas = 0
function esperar(nombre, condicion, detalle) {
  console.log(`${condicion ? 'OK  ' : 'FALLA'} ${nombre}`)
  if (!condicion) {
    fallas++
    console.log('      ', typeof detalle === 'string' ? detalle : JSON.stringify(detalle, null, 1).slice(0, 1500))
  }
}

try {
  // Repo de prueba: un paquete con scripts, código, CLAUDE.md, docs y una memoria aparte.
  fs.mkdirSync(REPO, { recursive: true })
  git('init', '-q')
  escribir('package.json', JSON.stringify({ name: 'raiz', scripts: { 'dev:api': 'x' } }))
  escribir('apps/api/package.json', JSON.stringify({ name: '@p/api', scripts: { test: 'x', migrar: 'x' } }))
  escribir('apps/api/src/comun/errores.ts', '// errores\n')
  escribir('apps/api/src/ventas/servicio.ts', '// ventas\n')
  escribir('apps/api/src/otro/errores.ts', '// otro con el mismo nombre\n')
  escribir('CLAUDE.md', '# P\n\n| `docs/alcance.md` | x |\n\nComandos: `pnpm dev:api`, `pnpm --filter @p/api test`, `pnpm --filter @p/api seed`, `pnpm --filter @p/web dev`.\n')
  escribir('docs/alcance.md', '# Alcance\n\nVer `apps/api/src/ventas/servicio.ts` y `comun/errores.ts` y `src/nada/inexistente.ts`.\nTodo se hace en el back.\nTODO: completar.\nEstado al 24/11: listo.\n')
  escribir('docs/paneles/ventas.md', '---\nverificado: 2000-01-01\ncubre:\n  - "apps/api/src/ventas/**"\n---\n\n# Ventas\n\nTambién `errores.ts` sin carpeta.\n')
  fs.mkdirSync(MEMORIA, { recursive: true })
  fs.writeFileSync(path.join(MEMORIA, 'MEMORY.md'), '- [Estado](estado.md) — x\n- [Viejo](borrado.md) — y\n')
  fs.writeFileSync(path.join(MEMORIA, 'estado.md'), '---\nname: estado\ndescription: x\nverificado: 2000-01-01\n---\n\nVer `docs/alcance.md`.\n')
  fs.writeFileSync(path.join(MEMORIA, 'suelta.md'), '---\nname: suelta\n---\n\nNada.\n')
  escribir('.claude/settings.local.json', JSON.stringify({ autoMemoryDirectory: MEMORIA }))
  fs.writeFileSync(env.AUDITORIA_CLAUDE_GLOBAL, '# Global\n\nVer `~/esta-ruta-no-existe/nada.md`.\n')
  git('add', '-A')
  // El primer commit, viejo: así "lo que cambió hoy" se distingue de lo que ya estaba.
  execFileSync('git', ['-C', REPO, 'commit', '-q', '-m', 'inicio'], { env: { ...env, GIT_AUTHOR_DATE: '2020-01-02T12:00:00', GIT_COMMITTER_DATE: '2020-01-02T12:00:00' }, stdio: 'ignore' })
  // Un cambio de código posterior a la verificación de ventas (2000-01-01), también viejo.
  escribir('apps/api/src/ventas/servicio.ts', '// ventas v2\n')
  git('add', '-A')
  execFileSync('git', ['-C', REPO, 'commit', '-q', '-m', 'ventas v2'], { env: { ...env, GIT_AUTHOR_DATE: '2020-01-03T12:00:00', GIT_COMMITTER_DATE: '2020-01-03T12:00:00' }, stdio: 'ignore' })

  // 1. Revisión completa.
  let h = hallazgos()
  esperar('Falta la Puesta en marcha', hay(h, 'falta-puesta-en-marcha'), h)
  esperar('Doc fuera del mapa: paneles/ventas', hay(h, 'doc-fuera-del-mapa', 'docs/paneles/ventas.md'), h)
  esperar('Doc mencionado en el mapa no se marca', !hay(h, 'doc-fuera-del-mapa', 'alcance'), h)
  esperar('Comando existente no se marca', !hay(h, 'comando-inexistente', 'dev:api') && !hay(h, 'comando-inexistente', 'test'), h)
  esperar('Script inexistente en un paquete', hay(h, 'comando-inexistente', 'seed'), h)
  esperar('Paquete inexistente', hay(h, 'comando-inexistente', '@p/web'), h)
  esperar('Ruta existente no se marca', !hay(h, 'ruta-inexistente', 'ventas/servicio.ts'), h)
  esperar('Ruta abreviada con una sola coincidencia: incompleta con la completa', hay(h, 'ruta-incompleta', 'apps/api/src/comun/errores.ts'), h)
  esperar('Ruta inexistente', hay(h, 'ruta-inexistente', 'src/nada/inexistente.ts'), h)
  esperar('"todo" en minúscula no es un pendiente; TODO sí', hay(h, 'regla-plantilla', 'TODO: completar') && !hay(h, 'regla-plantilla', 'Todo se hace'), h)
  esperar('Estado con fecha', hay(h, 'regla-plantilla', 'Estado al 24/11'), h)
  esperar('Doc sin verificar y sin cubre', hay(h, 'sin-verificar', 'alcance') && hay(h, 'sin-cubre', 'alcance'), h)
  esperar('Código que cambió desde la verificación', hay(h, 'codigo-cambio', 'ventas/servicio.ts'), h)
  esperar('Memoria fuera del índice', hay(h, 'memoria-fuera-del-indice', 'suelta.md'), h)
  esperar('Link roto en el índice', hay(h, 'indice-link-roto', 'borrado.md'), h)
  esperar('Memoria sin encabezado completo', hay(h, 'memoria-sin-encabezado', 'suelta.md'), h)
  esperar('Memoria vieja', hay(h, 'memoria-vieja', 'estado.md'), h)
  esperar('Ruta inexistente en el CLAUDE.md global', hay(h, 'ruta-inexistente', 'esta-ruta-no-existe'), h)

  // 2. Marcar: verificado de hoy y cubre, conservando el resto del encabezado y el cuerpo.
  correr('marcar', 'docs/alcance.md', '--cubre', 'apps/api/src/**')
  correr('marcar', 'docs/paneles/ventas.md')
  correr('marcar', path.join(MEMORIA, 'estado.md'))
  const alcance = fs.readFileSync(path.join(REPO, 'docs/alcance.md'), 'utf8')
  const ventas = fs.readFileSync(path.join(REPO, 'docs/paneles/ventas.md'), 'utf8')
  const estado = fs.readFileSync(path.join(MEMORIA, 'estado.md'), 'utf8')
  const fecha = new Date().toLocaleDateString('sv-SE')
  esperar('Marcar agrega encabezado con verificado y cubre', alcance.startsWith(`---\nverificado: ${fecha}\ncubre:\n  - "apps/api/src/**"\n---`) && alcance.includes('# Alcance'), alcance)
  esperar('Marcar sin --cubre conserva el cubre existente', ventas.includes(`verificado: ${fecha}`) && ventas.includes('"apps/api/src/ventas/**"') && !ventas.includes('2000-01-01'), ventas)
  esperar('Marcar una memoria conserva name y description', estado.includes('name: estado') && estado.includes('description: x') && estado.includes(`verificado: ${fecha}`), estado)
  git('add', '-A')
  git('commit', '-q', '-m', 'auditoría')
  h = hallazgos()
  esperar('Después de marcar: ventas ya no avisa código cambiado (se verificó hoy)', !hay(h, 'codigo-cambio', 'ventas'), h)

  // 3. Modo rápido: sólo docs cuyo código cambió hoy y el doc no se tocó.
  escribir('apps/api/src/ventas/servicio.ts', '// ventas cambiadas\n')
  let r = correr('revisar', '--rapido')
  esperar('Rápido: avisa el doc cuyo código cambió hoy', r.includes('codigo-cambio') && r.includes('docs/paneles/ventas.md'), r)
  esperar('Rápido: no muestra los otros chequeos', !r.includes('regla-plantilla') && !r.includes('memoria-'), r)
  escribir('docs/paneles/ventas.md', ventas + '\nActualizado.\n')
  r = correr('revisar', '--rapido')
  esperar('Rápido: si el doc también se tocó hoy, no avisa', !r.includes('docs/paneles/ventas.md'), r)

  // 3b. Cierre atrasado: --desde mira desde esa fecha, no sólo hoy.
  const haceDias = (n) => new Date(Date.now() - n * 86400000)
  const commitDel = (dia, archivo) => {
    const fechaGit = dia.toISOString()
    const envFecha = { ...env, GIT_AUTHOR_DATE: fechaGit, GIT_COMMITTER_DATE: fechaGit }
    execFileSync('git', ['-C', REPO, 'add', archivo], { env: envFecha, stdio: 'ignore' })
    execFileSync('git', ['-C', REPO, 'commit', '-q', '-m', archivo, '--', archivo], { env: envFecha, stdio: 'ignore' })
  }
  escribir('docs/paneles/stock.md', '---\nverificado: 2000-01-01\ncubre:\n  - "apps/api/src/stock/**"\n---\n\n# Stock\n')
  commitDel(haceDias(3), 'docs/paneles/stock.md')
  escribir('apps/api/src/stock/servicio.ts', '// stock\n')
  commitDel(haceDias(2), 'apps/api/src/stock/servicio.ts')
  r = correr('revisar', '--rapido')
  esperar('Rápido sin --desde: lo de anteayer no cuenta', !r.includes('docs/paneles/stock.md'), r)
  const diaDesde = haceDias(3).toLocaleDateString('sv-SE')
  r = correr('revisar', '--rapido', '--desde', diaDesde)
  esperar('Rápido con --desde: avisa el código que cambió desde esa fecha', r.includes('docs/paneles/stock.md') && r.includes(`el ${diaDesde}`), r)

  // 4. Recordatorio semanal: sin auditoría registrada avisa una vez por día; registrada, no.
  r = hook()
  esperar('Recordatorio: nunca se auditó', r.includes('nunca se hizo una auditoría'), r)
  r = hook()
  esperar('Recordatorio: una sola vez por día', r === '(nada)', r)
  correr('registrar')
  fs.rmSync(env.AUDITORIA_ESTADO, { force: true })
  r = hook()
  esperar('Recordatorio: auditoría reciente, no avisa', r === '(nada)', r)
  esperar('La fecha de la auditoría queda en la memoria del proyecto', fs.existsSync(path.join(MEMORIA, 'auditoria.json')), '')

  // 5. Preparar no pisa lo existente.
  const antes = fs.readFileSync(path.join(REPO, 'CLAUDE.md'), 'utf8')
  r = correr('preparar')
  esperar('Preparar crea los docs que faltan', fs.existsSync(path.join(REPO, 'docs/seguridad.md')) && r.includes('docs/seguridad.md'), r)
  esperar('Preparar no pisa el CLAUDE.md ni los docs existentes', fs.readFileSync(path.join(REPO, 'CLAUDE.md'), 'utf8') === antes && !r.includes('docs/alcance.md'), r)
} catch (error) {
  fallas++
  console.log('ERROR', error)
} finally {
  fs.rmSync(BASE, { recursive: true, force: true })
  console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTodo OK')
  process.exitCode = fallas ? 1 : 0
}
