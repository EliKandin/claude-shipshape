# parallel-sessions

Plugin de [Claude Code](https://code.claude.com) para trabajar con **varias sesiones a la vez en la
misma carpeta de un repo** (cada una en una parte distinta del sistema), sabiendo qué hace cada una
y sin que se pisen. Es parte de [claude-shipshape](../../README.md).

Con una sola sesión no se nota: sólo anota en silencio qué archivos se editan. Cuando abrís una
segunda, se activa el modo coordinado.

## Instalar

Requisitos: Claude Code, Node.js (18 o más nuevo) y git.

```
claude plugin marketplace add EliKandin/claude-shipshape
claude plugin install parallel-sessions@shipshape
```

Actualizar: `claude plugin update parallel-sessions@shipshape`.

## Qué hace

- **Roles automáticos**: la primera sesión abierta en un repo es la `main`; las que se abren
  mientras está abierta son `paralela-1`, `paralela-2`... Cada una recibe un nombre de sesión
  (`<repo>-main`, `<repo>-paralela-1`) para mandarse mensajes entre sí.
- **Registro automático**: unos hooks anotan qué archivos edita cada sesión. La sesión sólo escribe,
  en su nota, qué hizo y por qué (después de cada commit y de cada decisión grande).
- **Avisos**: al editar un archivo que otra sesión abierta tocó y no commiteó (el "dueño" es la
  primera que lo editó, y es quien lo commitea); cuando otra sesión se abre o se cierra; si se cerró
  sin su cierre o dejando cambios sin commitear; si se cerró la main.
- **Bloqueos** (sólo con otras sesiones abiertas en la misma carpeta): `git add -A/./-u`,
  `commit -a`, `stash`, `reset --hard`, `checkout/restore .`, `clean`, y reescribir entera una
  memoria de Claude (se editan por partes).
- **Deploy**: se bloquea si hay cambios sin commitear de otra sesión, aunque ya esté cerrada.
- **Foco**: cada sesión declara en qué está trabajando (`bitacora foco "..."`). Las demás lo ven
  al abrirse (junto con las carpetas que toca cada una) y cuando cambia, así saben qué zonas están
  ocupadas.
- **Vista completa** (`bitacora ver`): estado, foco, carpetas, pendientes y nota de cada sesión, en
  pantalla y en un `BITACORA.md`. Sirve para preguntarle a cualquier sesión con qué seguir sin
  pisarse, o si un cambio se cruza con lo que hace otra.
- **Traspasos** (`bitacora pasar paralela-2 "..."`): una sesión le pasa una tarea a otra, o a la
  próxima que se abra (`nueva`). La receptora recibe el aviso con la nota de origen y los archivos
  pendientes de la tarea pasan a ser suyos.
- **Cierres**: `/cierre-sesion` en cada paralela (baja sus servidores, commitea lo suyo, completa su
  nota y sus memorias) y `/cierre-dia` en la main (revisa todo, deja las memorias al día, resume el
  día y limpia la bitácora).

Si te olvidás de un cierre no se pierde nada: los cambios quedan en la carpeta, las notas quedan
guardadas y la próxima sesión lo avisa.

## Comandos

Desde la consola de una sesión (Bash), en la carpeta del repo:

| Comando | Qué hace |
|---|---|
| `bitacora ver` | La bitácora completa: foco, notas, carpetas y pendientes de cada sesión |
| `bitacora foco "<texto>"` | Declara en qué está trabajando esta sesión |
| `bitacora pasar <main\|paralela-N\|nueva> "<texto>"` | Pasa una tarea a otra sesión |
| `bitacora inicio` | El día en que arrancó la sesión más vieja de la bitácora (desde ahí cubre `/cierre-dia`, aunque se haga tarde) |
| `bitacora estado` | Sesiones, archivos sin commitear de cada una, cambios sin dueño, puertos de desarrollo abiertos |
| `bitacora mis-archivos` | Los archivos de esta sesión con cambios sin commitear |
| `bitacora limpiar` | Borra los datos del día (lo usa `/cierre-dia`) |

## Cómo funciona por dentro

- `scripts/bitacora.mjs` (Node, sin dependencias) corre como hook en `SessionStart`,
  `UserPromptSubmit`, `PreToolUse`/`PostToolUse` (herramientas de archivos y de consola) y
  `SessionEnd`.
- Los datos van a `~/.claude/bitacora/datos/<repo>/`, fuera de los repos. Cada sesión escribe sólo
  sus propios archivos (registro, lista de archivos, nota), así nunca dos sesiones escriben el mismo
  archivo a la vez.
- Una sesión está "viva" mientras su proceso de Claude Code (`CLAUDE_PID`) exista. El aviso de fin
  no cuenta: Claude Code lo puede disparar sin cerrar el proceso (por ejemplo, al cambiar de sesión
  desde el IDE). Cada proyecto tiene un `eventos.log` con aperturas, avisos de fin, registros y
  borrados, para diagnosticar.
- Si algo falla, el hook deja pasar la acción y anota el error en `~/.claude/bitacora/errores.log`
  (`bitacora estado` lo muestra). Un hook roto nunca frena el trabajo.

## Decisiones de diseño

- **Lo mecánico lo anotan los hooks**: una bitácora escrita a mano por cada sesión queda incompleta.
- **Falla abierta y chequeo cruzado**: los hooks de Claude Code en Windows tienen historial de
  dejar de correr sin avisar después de alguna actualización. Por eso cualquier evento registra la
  sesión (aunque `SessionStart` no haya corrido), el skill `bitacora` le indica a Claude que avise si
  no recibió el aviso de inicio, y `estado` lista los cambios que ninguna sesión anotó.
- **Dueño por archivo, no commit por líneas**: separar las líneas de dos sesiones en un mismo
  archivo falla cuando los cambios están pegados; como el caso es raro, el archivo lo commitea quien
  lo editó primero y las demás coordinan por mensaje.
- **Memorias**: cada sesión actualiza las de su parte (es la que tiene el contexto), sólo con Edit,
  que falla si otra sesión cambió el archivo después de leerlo, en vez de pisarlo.
- **Worktrees**: siguen sirviendo para trabajos largos; la bitácora los trata como el mismo proyecto
  y los bloqueos de git sólo miran sesiones de la misma carpeta.

## Limitaciones

- Las ediciones hechas por consola (sed, scripts, formateadores) no pasan por los hooks: aparecen
  como "sin dueño" en `estado`.
- No sabe qué servidor de desarrollo levantó cada sesión: `/cierre-dia` lista todos los puertos.

## Pruebas

```
node tests/simulacion.mjs
```

Simula varias sesiones sobre un repo temporal y comprueba roles, avisos, bloqueos y comandos.

## Licencia

[MIT](LICENSE) © 2026 Elias Kandin.
