# worklog

Plugin de [Claude Code](https://code.claude.com) que lleva **el registro del trabajo de cada día en un
repo**: qué hizo cada sesión, por qué y qué quedó pendiente, en un archivo por día que se guarda en la
memoria del proyecto. Sirve con una sola sesión y con **varias sesiones a la vez en la misma carpeta**
(cada una en una parte distinta del sistema), sabiendo qué hace cada una y sin que se pisen. Es parte
de [claude-shipshape](../../README.md).

(Hasta la versión 1.5 se llamaba `parallel-sessions` y sólo coordinaba sesiones en paralelo.)

## Instalar

Requisitos: Claude Code, Node.js (18 o más nuevo) y git.

```
claude plugin marketplace add EliKandin/claude-shipshape
claude plugin install worklog@shipshape
```

Actualizar: `claude plugin update worklog@shipshape`.

Si tenías `parallel-sessions`: `claude plugin uninstall parallel-sessions@shipshape` y después instalar
`worklog`. Los datos de la bitácora (`~/.claude/bitacora/`) se conservan.

## Qué hace

**Registro del día (siempre):**

- **Notas con hora** por sesión. Los commits se anotan solos; la sesión agrega qué hizo y por qué, y
  lo importante que no es un commit (decisiones, resultados de investigaciones o relevamientos).
- **"En curso"**: antes de empezar un cambio, la sesión anota qué va a hacer (el hook lo pide en la
  primera edición después de cada commit). Si la sesión se compacta o se cierra la terminal, queda
  escrito qué estaba en curso, y al retomarla se le recuerda.
- **Resumen de cada sesión** al cerrarla (`/cerrar-sesion`), con su nota y su propio contexto. Si
  la sesión sigue trabajando después de escribirlo, el resumen queda **viejo**: `bitacora dias` y
  `bitacora ver` lo marcan, y el cierre del día no se arma hasta rehacerlo (así el archivo del día
  nunca cuenta una sesión a medias). Cuenta como trabajo anotar en la nota (también un commit, que se
  anota solo) o editar archivos del repo; editar memorias no.
- **Archivo del día** (`/cerrar-dia [fecha]`, un día por vez): `resumenes/AAAA-MM-DD.md` en la carpeta
  de memoria del proyecto, con el resumen del día, las conexiones entre sesiones, el resumen y las
  notas completas de cada sesión, los commits, los pendientes y los docs que quedaron atrás.
- **Nada se pierde si te olvidás de un cierre**: los datos se borran recién cuando su día quedó
  archivado y terminó. Al abrir una sesión se avisa de los días sin cerrar, y el resumen de una sesión
  que no hizo su cierre se arma desde su transcript (la conversación completa que guarda Claude Code).
- **Una sesión sin mensajes no existe**: si se abre una terminal y se cierra sin escribir nada, no
  queda rastro. No ocupa el lugar de la main, no abre la coordinación, no pide resumen ni deja su día
  sin cerrar. Una sesión de pura charla o investigación (sin commits) sí cuenta.
- **Un día se puede cerrar más de una vez** (por ejemplo, se cerró a la tarde y se siguió
  trabajando): el segundo `/cerrar-dia` rearma el archivo del día con todas sus sesiones, las del
  primer cierre incluidas.

**Coordinación (con dos o más sesiones abiertas a la vez):**

- **Roles automáticos**: la primera sesión abierta en un repo es la `main`; las que se abren mientras
  está abierta son `paralela-1`, `paralela-2`... (la numeración arranca de nuevo cada día). Cada una recibe un nombre de sesión (`<repo>-main`,
  `<repo>-paralela-1`) para mandarse mensajes entre sí.
- **Avisos**: al editar un archivo que otra sesión abierta tocó y no commiteó (el "dueño" es la
  primera que lo editó, y es quien lo commitea); cuando otra sesión se abre o se cierra; si se cerró
  sin su cierre o dejando cambios sin commitear; si se cerró la main.
- **Bloqueos** (sólo con otras sesiones abiertas en la misma carpeta): `git add -A/./-u`,
  `commit -a`, `stash`, `reset --hard`, `checkout/restore .`, `clean`, y reescribir entera una
  memoria de Claude (se editan por partes).
- **Deploy**: se bloquea si hay cambios sin commitear de otra sesión, aunque ya esté cerrada.
- **Foco**: cada sesión declara en qué está trabajando (`bitacora foco "..."`). Las demás lo ven al
  abrirse (junto con las carpetas que toca cada una) y cuando cambia.
- **Traspasos** (`bitacora pasar paralela-2 "..."`): una sesión le pasa una tarea a otra, o a la
  próxima sesión en la que se escriba (`nueva`). La receptora recibe el aviso con la nota de origen y los archivos
  pendientes de la tarea pasan a ser suyos. Un traspaso a `main` o `paralela-N` lo recibe una sesión
  con esa etiqueta del mismo día (o una que ya estaba abierta cuando se hizo).

## El archivo del día

```markdown
---
fecha: 2026-12-07
proyecto: tejelet
cerrado: 2026-12-07 19:40 por main 2
sesiones: 3
---

# 2026-12-07 · tejelet

## Resumen del día          (lo escribe quien cierra el día)
## Conexiones               (lo que une el trabajo de varias sesiones)
## Sesiones
### main 1 (1a2b3c4d) · 09:10–13:40 · terminó sin cierre
> Resumen armado por main desde el transcript (la sesión no hizo su cierre).
(resumen, y abajo **Notas** con cada renglón y su hora)
### paralela-1 (5e6f7a8b) · 10:00–16:15 · terminó con cierre
### main 2 (9c0d1e2f) · 15:05–19:40 · cerró el día
## Commits del día          (con la sesión que hizo cada uno)
## Pendientes               (issues abiertos y cerrados ese día, con backlog)
## Docs que quedaron atrás  (lo que marcó la auditoría rápida, con memory)
```

Va a la carpeta que dice `autoMemoryDirectory` (con `memory-sync`, el repo privado de memorias, así
llega a las otras máquinas) o, si el proyecto no la configura, a la memoria estándar de Claude Code,
sólo en esa máquina. Queda fuera del índice de la memoria (`MEMORY.md`): no se carga en el contexto.

## Comandos

Desde la consola de una sesión (Bash), en la carpeta del repo:

| Comando | Qué hace |
|---|---|
| `bitacora nota "<texto>"` | Agrega un renglón con la hora a la nota de esta sesión |
| `bitacora nota --en-curso "<texto>"` | Anota qué se está por hacer (reemplaza el "En curso" anterior) |
| `bitacora resumen [--de <sesión>] [--desde-transcript]` | Guarda el resumen de una sesión (texto o entrada estándar) |
| `bitacora dias` | Los días sin cerrar, con sus sesiones (id, horas, estado, si tienen resumen) |
| `bitacora ver [AAAA-MM-DD]` | La bitácora completa (o la de un día): foco, "En curso", notas, carpetas y pendientes de cada sesión |
| `bitacora transcript <sesión>` | La conversación de una sesión, condensada (mensajes del usuario y cómo terminó cada turno) |
| `bitacora archivar [AAAA-MM-DD]` | Arma el archivo del día (lo usa `/cerrar-dia`) |
| `bitacora limpiar [AAAA-MM-DD] [--forzar]` | Borra los datos de un día pasado ya archivado (lo usa `/cerrar-dia`; hoy no borra nada) |
| `bitacora foco "<texto>"` | Declara en qué está trabajando esta sesión |
| `bitacora pasar <main\|paralela-N\|nueva> "<texto>"` | Pasa una tarea a otra sesión |
| `bitacora estado` | Sesiones, archivos sin commitear de cada una, cambios sin dueño, puertos de desarrollo abiertos |
| `bitacora mis-archivos` | Los archivos de esta sesión con cambios sin commitear |

## Cómo funciona por dentro

- `scripts/bitacora.mjs` (Node, sin dependencias) corre como hook en `SessionStart`,
  `UserPromptSubmit`, `PreToolUse`/`PostToolUse` (herramientas de archivos y de consola) y
  `SessionEnd`, y es el comando `bitacora`. Está en partes: `nucleo.mjs` (sesiones, archivos que tocó
  cada una, notas, git), `registro.mjs` (notas, resúmenes y el archivo del día) y `coordinacion.mjs`
  (lo que hace falta con varias sesiones abiertas).
- Los datos van a `~/.claude/bitacora/datos/<repo>/`, fuera de los repos. Cada sesión escribe sólo
  sus propios archivos (registro, lista de archivos, nota, resumen), así nunca dos sesiones escriben
  el mismo archivo a la vez.
- Una sesión está "viva" mientras su proceso de Claude Code (`CLAUDE_PID`) exista, y el proceso se
  identifica por su número **más la hora en que arrancó** (guardada al registrar la sesión). El número
  solo no alcanza: Windows lo reusa enseguida, y cualquier programa que reciba el de una sesión ya
  terminada la hacía "revivir" (abría el modo coordinado y avisaba de una sesión que no existía).
  - La hora propia sale del archivo que Claude Code mantiene de cada proceso suyo
    (`~/.claude/sessions/<número>.json`, campo `procStart`), así que registrarse no cuesta nada.
  - La de otra sesión se le pregunta al sistema (PowerShell en Windows, `ps` en el resto), y sólo si
    su número existe. Cuesta ~0,3 s en Windows: se hace una consulta para todas, con una caché de 10 s
    para los eventos seguidos. Con una sola sesión abierta no se consulta nunca.
  - Sin la hora (registros de antes de 3.1.0, o si no se pudo leer) alcanza con el número.

  El aviso de fin no cuenta: Claude Code lo puede disparar sin cerrar el proceso (por ejemplo, al
  cambiar de sesión desde el IDE), y no se dispara si se cierra la terminal. Cada proyecto tiene un
  `eventos.log` con aperturas, avisos de fin, registros, archivos y borrados, para diagnosticar.
- Una sesión se reconoce por su `session_id`. Por proceso (número y hora de arranque), sólo después de
  un `/clear` (cambia el `session_id` y no el proceso).
- Un commit se reconoce porque el HEAD cambió entre antes y después del comando: un `git commit` que
  falla no se anota.
- Si algo falla, el hook deja pasar la acción y anota el error en `~/.claude/bitacora/errores.log`
  (`bitacora estado` lo muestra). Un hook roto nunca frena el trabajo.

## Decisiones de diseño

- **Una sesión se registra con el primer mensaje del usuario**, no al abrirse: el arranque le da los
  avisos con el rol que tendría, sin escribir nada, y el rol definitivo se asigna al registrarla (el
  primer aviso se lo confirma). El nombre de sesión (`<repo>-main`) también se pone con el primer
  mensaje, ya con el rol definitivo. Así una terminal abierta por error y cerrada sin escribir no deja un día "sin cerrar" que nadie puede archivar ni limpiar. Los registros
  vacíos que queden igual (de antes de este cambio, o una sesión que avisó su fin sin escribir) no
  cuentan para la coordinación ni para los días, y se borran al abrir una sesión o al correr `dias`,
  `ver`, `estado`, `archivar` o `limpiar`. Descartado: registrarla al abrir y borrarla al cerrar (si
  la terminal se corta, el aviso de fin no corre y el registro vacío queda igual) y "vacía = sin
  commits" (una sesión de pura charla o investigación sí cuenta).
- **Un traspaso `nueva` lo recibe la próxima sesión en la que se escriba**, aunque la terminal ya
  estuviera abierta (sin usar) antes del traspaso: una sesión empieza a existir con su primer mensaje,
  y si el usuario se va a una terminal abierta, el traspaso le llega ahí. Descartado: sólo terminales
  abiertas después del traspaso (habría que volver a guardar algo al abrir cada terminal).
- **Las etiquetas (`main`, `paralela-N`) valen dentro de un día.** Las paralelas se numeran contando
  sólo las sesiones de hoy y las que siguen abiertas: las de días anteriores que quedan guardadas
  (por cambios sin commitear) no suman. Como entonces una etiqueta se repite entre días, lo que tiene
  que identificar a una sesión usa su id: el dueño de un archivo se compara por id, y un traspaso
  dirigido a una etiqueta sólo lo recibe una sesión de ese día (o una ya abierta en ese momento). Una
  sesión retomada conserva su número, salvo que hoy ya lo tenga otra. Descartado: seguir contando las
  sesiones viejas guardadas (una paralela nueva salía `paralela-2` siendo la única del día).
- **Lo mecánico lo anotan los hooks** (sesiones, archivos, commits); la sesión sólo escribe el qué y
  el porqué. Una bitácora escrita a mano por cada sesión queda incompleta.
- **El detalle no depende de la memoria de Claude**: las notas se escriben en el momento ("En curso"
  antes de cada cambio, qué y por qué después de cada commit), así una compactación o una terminal
  cerrada no las borra. El resumen de cada sesión combina su nota con su contexto (se complementan);
  en los hechos manda la nota. Para una sesión sin cierre, la fuente es su transcript, que Claude Code
  guarda completo aunque la sesión se haya compactado.
- **El archivo del día lo arma el script**, no Claude: así el formato es siempre el mismo y ningún
  dato (horas, notas, commits) depende de lo que Claude recuerde. Claude sólo aporta los textos de
  resumen.
- **Las sesiones de hoy no se borran aunque el día esté archivado** (ni `bitacora limpiar`, ni la
  limpieza al abrir una sesión): el archivo se arma de nuevo entero en cada cierre, así que un segundo
  cierre del mismo día necesita los datos de todas sus sesiones. Se borran desde el día siguiente.
  Además, rearmar el archivo nunca pierde una sesión: si el archivo anterior tiene una que ya no está
  en la bitácora (por ejemplo, de antes de este cambio), se copia tal cual, con quién hizo sus commits.
  Para eso cada sesión lleva su id corto en el título. Descartado: un archivo por cierre (rompe "un
  archivo por día") y agregar el segundo cierre abajo del primero (el día quedaría con dos resúmenes
  y dos listas de commits).
- **En la memoria del proyecto, fuera del índice**: privada, con historial y sincronizada entre
  máquinas cuando hay `memory-sync`. Descartado: el repo del proyecto (hay repos públicos, y los docs
  dicen lo vigente, no lo que pasó cada día) y un repo aparte (otro repo y otra sincronización para
  lo mismo).
- **Un solo plugin para el registro y la coordinación**: las dos partes usan el mismo núcleo
  (sesiones vivas, archivos de cada una), y los hooks de plugins distintos corren a la vez, sin orden.
  Separados, el núcleo estaría duplicado. Por dentro están en archivos distintos.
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
  como "sin dueño" en `estado` y no piden "En curso".
- No sabe qué servidor de desarrollo levantó cada sesión: `/cerrar-dia` lista todos los puertos.
- Claude Code borra los transcripts después de `cleanupPeriodDays` (30 días por defecto): un día que
  quede sin cerrar más que eso pierde esa fuente para las sesiones sin cierre (sus notas siguen).

## Pruebas

```
node tests/simulacion.mjs
```

Simula varias sesiones sobre un repo temporal y comprueba roles, avisos, bloqueos, notas, "En
curso", commits, transcripts, resúmenes, el archivo del día y la limpieza.

## Licencia

[MIT](LICENSE) © 2026 Elias Kandin.
