---
name: bitacora
description: "Bitácora de sesiones paralelas (plugin instalado). Al arrancar una sesión en un repo git, Claude tiene que recibir un aviso marcado [Bitácora de sesiones]; si NO lo recibió, los hooks no corrieron: avisale al usuario en una línea. Usar también para explicar cómo funciona, ver el estado (bitacora estado), apagarla o prenderla en un repo."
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

## Comandos (con la herramienta Bash, desde la carpeta del repo)

- `bitacora estado`: sesiones, archivos sin commitear de cada una, cambios sin dueño, puertos de
  desarrollo abiertos y errores del hook.
- `bitacora mis-archivos`: los archivos de esta sesión con cambios sin commitear.
- `bitacora cierre-hecho`: marca el cierre de esta sesión.
- `bitacora apagar` / `bitacora prender`: apaga o prende la bitácora en ese repo.
- `bitacora limpiar [--forzar]`: borra los datos del día (lo usa `/cierre-dia`).

Si `bitacora` no está en el PATH, la ruta completa del script viene en los avisos de la bitácora.
