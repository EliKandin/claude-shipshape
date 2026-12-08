---
name: bitacora
description: "Bitácora de sesiones (plugin worklog instalado): el registro del trabajo de cada día en un repo, con una sesión o con varias a la vez. Al arrancar una sesión en un repo git, Claude tiene que recibir un aviso marcado [Bitácora de sesiones]; si NO lo recibió, los hooks no corrieron: avisale al usuario en una línea. Usar también para explicar cómo funciona, anotar algo en la nota de la sesión o ver el estado (bitacora estado, bitacora dias)."
---

# Bitácora de sesiones

Registro del trabajo de cada día en un repo. Unos hooks anotan qué sesiones hay, qué archivos edita
cada una y sus commits; la sesión escribe en su nota el "qué y por qué". Al cerrar el día, todo queda
en un archivo por día en la memoria del proyecto: `resumenes/AAAA-MM-DD.md`.

## Notas (siempre, con una sesión o con varias)

- **Antes de empezar un cambio**: `bitacora nota --en-curso "<qué vas a hacer y para qué>"`. El hook lo
  pide en la primera edición después de cada commit. Si la sesión se compacta o se cierra, queda
  escrito qué estaba en curso.
- **Cada commit se anota solo**; después, agregar en 1 a 3 renglones qué se hizo y por qué:
  `bitacora nota "<texto>"`.
- **Lo importante que no es un commit**: decisiones tomadas, resultados de una investigación o un
  relevamiento: `bitacora nota "<texto>"` (además de su memoria, si corresponde).
- Al terminar: `/cierre-sesion` (escribe el resumen de la sesión). El día se cierra con `/cierre-dia`.

## Varias sesiones a la vez (modo coordinado)

- La primera es `main`; las demás `paralela-N`. Se asigna solo. Cada una tiene un nombre de sesión
  (`<repo>-main`, `<repo>-paralela-1`) para mandarse mensajes con SendMessage.
- Avisa al editar un archivo que otra sesión abierta tocó y no commiteó. Dueño = la primera que lo
  editó; ese lo commitea.
- Bloquea `git add -A/./-u`, `commit -a`, `stash`, `reset --hard`, `checkout/restore .` y `clean`.
- Bloquea reescribir con Write una memoria existente (`~/.claude/CLAUDE.md`, `memory/*.md`): se
  editan con Edit.
- Avisa cuando otra sesión se abre o se cierra (y si se cerró sin cierre o con pendientes).
- **Foco**: cada sesión declara en qué está (`bitacora foco "<texto>"`) y lo actualiza al cambiar de
  tarea. Las demás lo ven al abrirse y cuando cambia.
- **Traspaso**: si el usuario dice que una tarea la sigue otra sesión, la que venía con ella corre
  `bitacora pasar <main|paralela-N|nueva> "<qué sigue, en qué estado quedó y qué falta>"`. La receptora
  recibe el aviso con la nota de origen, y los archivos pendientes de la tarea pasan a ser suyos.
  `nueva` = la próxima sesión en la que el usuario escriba (aunque ya estuviera abierta).
- **Deploy, siempre**: se bloquea si hay cambios sin commitear de otra sesión, aunque ya esté
  cerrada; con otras sesiones abiertas, con cualquier cambio sin commitear.
- Pushear y deployar lo hace la main, salvo que el usuario diga otra cosa.

## Qué pasa con los datos

- Nada se borra hasta que el día queda archivado y terminó (las sesiones de hoy se quedan aunque el
  día ya esté cerrado: un segundo `/cierre-dia` rearma el archivo con todas). Si una sesión se cierra sin `/cierre-sesion`, o el
  día no se cierra, todo sigue en la bitácora: al abrir otra sesión se avisa de los días sin cerrar, y
  el `/cierre-dia` de ese día arma el resumen de esas sesiones desde su transcript.
- Una sesión se registra con el primer mensaje del usuario: una que se abrió y se cerró sin ningún
  mensaje no existe para la bitácora (no se le pide resumen ni deja su día sin cerrar).
- Una sesión pertenece al día en que arrancó. Si un día hubo dos mains (se cerró una y se abrió
  otra), en el archivo del día aparecen como `main 1` y `main 2`.
- El archivo del día va a la carpeta de memoria del proyecto (la de `autoMemoryDirectory`, o la
  estándar de Claude Code), en `resumenes/`. No se carga en el contexto: es un archivo histórico.

## Comandos (con la herramienta Bash, desde la carpeta del repo)

- `bitacora nota "<texto>"` / `bitacora nota --en-curso "<texto>"`: anotar en la nota de esta sesión.
- `bitacora resumen [--de <sesión>] [--desde-transcript]`: guardar el resumen de una sesión (texto por
  la entrada estándar). Lo usan `/cierre-sesion` y `/cierre-dia`.
- `bitacora dias`: los días sin cerrar, con sus sesiones (id, horas, estado, si tienen resumen).
- `bitacora ver [AAAA-MM-DD]`: la vista completa (estado, foco, "En curso", carpetas, pendientes y
  nota de cada sesión). Usarla cuando el usuario pregunta con qué seguir sin pisarse con las demás, o
  si un cambio se cruza con el dominio de otra sesión.
- `bitacora transcript <sesión>`: la conversación de una sesión, condensada.
- `bitacora archivar [AAAA-MM-DD]` / `bitacora limpiar [AAAA-MM-DD] [--forzar]`: los usa `/cierre-dia`.
- `bitacora estado`: sesiones, archivos sin commitear de cada una, cambios sin dueño, puertos de
  desarrollo abiertos y errores del hook.
- `bitacora mis-archivos`, `bitacora foco "<texto>"`, `bitacora pasar <destino> "<texto>"`,
  `bitacora cierre-hecho`.
- Para no usarla en un repo se apaga el plugin ahí (README de claude-shipshape, "Apagar los plugins
  en un repo").

Si `bitacora` no está en el PATH, la ruta completa del script viene en los avisos de la bitácora.
