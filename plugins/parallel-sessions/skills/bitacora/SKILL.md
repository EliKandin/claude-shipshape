---
name: bitacora
description: "Bitácora de sesiones paralelas (plugin instalado). Al arrancar una sesión en un repo git, Claude tiene que recibir un aviso marcado [Bitácora de sesiones]; si NO lo recibió, los hooks no corrieron: avisale al usuario en una línea. Usar también para explicar cómo funciona, o ver el estado (bitacora estado)."
---

# Bitácora de sesiones paralelas

Sistema para trabajar con varias sesiones de Claude Code a la vez en la misma carpeta de un repo.
Unos hooks anotan qué sesiones hay y qué archivos edita cada una; la sesión sólo escribe el "qué y
por qué" en su nota.

## Cómo se comporta

- **Una sola sesión en el repo**: sólo anota en silencio qué archivos se editan. No pide nada.
- **Dos o más abiertas a la vez (modo coordinado)**:
  - La primera es `main`; las demás `paralela-N`. Se asigna solo. Cada una tiene un nombre de sesión
    (`<repo>-main`, `<repo>-paralela-1`) para mandarse mensajes con SendMessage.
  - Avisa al editar un archivo que otra sesión abierta tocó y no commiteó. Dueño = la primera que lo
    editó; ese lo commitea.
  - Bloquea `git add -A/./-u`, `commit -a`, `stash`, `reset --hard`, `checkout/restore .` y `clean`.
  - Bloquea reescribir con Write una memoria existente (`~/.claude/CLAUDE.md`, `memory/*.md`): se
    editan con Edit.
  - Después de cada commit pide 2 a 4 renglones en la nota de la sesión.
  - Avisa cuando otra sesión se abre o se cierra (y si se cerró sin cierre o con pendientes).
- **Deploy, siempre**: se bloquea si hay cambios sin commitear de otra sesión, aunque ya esté
  cerrada; con otras sesiones abiertas, con cualquier cambio sin commitear.
- Pushear y deployar lo hace la main, salvo que el usuario diga otra cosa.
- Al terminar: `/cierre-sesion` en cada paralela y `/cierre-dia` en la main (o en cualquiera, si la
  main ya se cerró).

## Ver qué hace cada sesión y pasar tareas

- **Foco**: cada sesión declara en qué está (`bitacora foco "<texto>"`) y lo actualiza al cambiar de
  tarea. Las demás lo ven al abrirse y cuando cambia.
- **Vista completa**: `bitacora ver` muestra, por sesión, estado, foco, carpetas que tocó, lo que
  tiene sin commitear y su nota (y la guarda en un `BITACORA.md`). Usarla cuando el usuario pregunta
  con qué seguir sin pisarse con las demás, o si un cambio se cruza con el dominio de otra sesión:
  comparar lo propuesto con el foco y las carpetas de cada una.
- **Traspaso**: si el usuario dice que una tarea la sigue otra sesión, la que venía con ella corre
  `bitacora pasar <main|paralela-N|nueva> "<qué sigue, en qué estado quedó y qué falta>"` y completa
  su nota. La receptora recibe el aviso con la nota de origen, y los archivos pendientes de la tarea
  pasan a ser suyos. `nueva` = la próxima sesión que se abra.

## Comandos (con la herramienta Bash, desde la carpeta del repo)

- `bitacora ver`: la vista completa de arriba.
- `bitacora foco "<texto>"`: declara el foco de esta sesión.
- `bitacora pasar <destino> "<texto>"`: traspasa una tarea.
- `bitacora inicio`: el día en que arrancó la sesión más vieja de la bitácora (lo usa `/cierre-dia`).
- `bitacora estado`: sesiones, archivos sin commitear de cada una, cambios sin dueño, puertos de
  desarrollo abiertos y errores del hook.
- `bitacora mis-archivos`: los archivos de esta sesión con cambios sin commitear.
- `bitacora cierre-hecho`: marca el cierre de esta sesión.
- Para no usarla en un repo se apaga el plugin ahí (README de claude-shipshape, "Apagar los plugins
  en un repo").
- `bitacora limpiar [--forzar]`: borra los datos del día (lo usa `/cierre-dia`).

Si `bitacora` no está en el PATH, la ruta completa del script viene en los avisos de la bitácora.
