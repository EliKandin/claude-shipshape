# Máquina nueva

Instrucciones **para Claude Code**, para dejar una máquina lista con la infra de shipshape. El usuario
sólo instaló Claude Code y le pidió seguir este archivo.

Reglas para Claude mientras lo sigue:

- **Cada paso primero mira qué hay y sólo instala lo que falta.** Nunca reinstalar ni actualizar algo
  que ya está.
- Si algo instalado es más viejo que lo mínimo, **no lo actualizar solo** (puede romper otros
  proyectos): avisarle al usuario y que decida.
- Contarle al usuario en una línea qué se hizo en cada paso. Al final, un resumen.
- Si un paso falla, frenar ahí y explicar qué pasó.

## 1. Herramientas de la máquina

En Windows con `winget`; en macOS con `brew`; en Linux, el gestor de paquetes de la distro.

| Herramienta | Chequeo | Mínimo | Instalación (Windows) |
|---|---|---|---|
| git | `git --version` | cualquiera | `winget install --id Git.Git -e` |
| Node.js | `node --version` | 18 | `winget install --id OpenJS.NodeJS.LTS -e` |
| CLI de GitHub | `gh --version` | cualquiera | `winget install --id GitHub.cli -e` |
| gitleaks | `gitleaks version` | cualquiera | `winget install --id Gitleaks.Gitleaks -e` |

Después de instalar con `winget`, la consola actual puede no ver los programas nuevos: si un chequeo
sigue fallando, pedirle al usuario que reinicie la sesión de Claude Code y retomar desde este paso.

Las versiones que exige cada proyecto (por ejemplo, otra versión de Node, pnpm o una base de datos)
**no van acá**: están en la sección "Puesta en marcha" del `CLAUDE.md` de cada proyecto.

## 2. GitHub

1. `gh auth status`. Si ya está logueado, seguir.
2. Si no: pedirle al usuario que corra `! gh auth login --web` (el `!` lo corre en la sesión) y que
   autorice en el navegador. Claude no puede hacer ese clic.
3. `gh auth setup-git`, para que git use esa cuenta con los repos privados.

## 3. Plugins

1. `claude plugin marketplace list`: si `shipshape` no está,
   `claude plugin marketplace add EliKandin/claude-shipshape`.
2. `claude plugin list`: instalar los que falten (preguntarle al usuario si quiere todos o algunos):
   - `claude plugin install worklog@shipshape`
   - `claude plugin install backlog@shipshape`
   - `claude plugin install memory-sync@shipshape`
   - `claude plugin install memory@shipshape`

## 4. Memoria (sólo si instaló memory-sync)

1. Preguntarle al usuario cuál es su repo de memorias (el de Elias es `EliKandin/claude-memoria`). Si
   no tiene uno, explicarle cómo se prepara (README de `plugins/memory-sync`) y saltear este paso.
2. Si `~/claude-memoria` no existe, conectarlo con el script del plugin (el atajo `memoria` todavía no
   está en esta sesión):
   `node "<carpeta del plugin memory-sync>/scripts/memoria.mjs" conectar <usuario/repo>`. La carpeta
   del plugin está en `~/.claude/plugins/` (buscar `memory-sync/scripts/memoria.mjs`).
3. Si avisó que respaldó un `CLAUDE.md` global anterior, mostrárselo al usuario para ver si hay algo
   que sumar al del repo.
4. `conectar` termina mostrando los controles de antes de subir. Si dice que **falta gitleaks** o que
   el repo es **PÚBLICO**, resolverlo con el usuario antes de seguir: hasta entonces la memoria de
   esta máquina no se commitea ni se sube.

## 5. Cerrar

Decirle al usuario que **reinicie Claude Code** para que tome los plugins y la memoria global. Desde
ahí, para trabajar en un proyecto: "cloná <usuario/repo> en <carpeta>" y, si hace falta, "dejá el
proyecto listo para trabajar" (sigue la "Puesta en marcha" de su `CLAUDE.md`). La memoria de cada
proyecto se vincula sola al abrir la primera sesión en él.
