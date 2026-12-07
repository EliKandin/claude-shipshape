---
name: cierre-sesion
description: Cierre de UNA sesión de Claude Code que trabajó en paralelo con otras sobre el mismo repo (bitácora de sesiones). Baja sus shells y dev servers, commitea sólo sus archivos, completa su nota y sus memorias, y marca el cierre. Usar cuando el usuario dice "cerrá la sesión", "preparate para el cierre", "/cierre-sesion" o similar.
---

# Cierre de sesión (bitácora de sesiones paralelas)

La bitácora la llevan los hooks del plugin `parallel-sessions`.
Correr sus comandos con la herramienta **Bash**, desde la carpeta del repo: así reciben el id de esta
sesión (`CLAUDE_CODE_SESSION_ID`).

```bash
bitacora <comando>
```

## Pasos

1. **Bajar lo que levantó esta sesión**: tareas en segundo plano, dev servers, watchers. Después
   verificar en el momento que sus puertos quedaron libres (en Windows: `Get-NetTCPConnection
   -LocalPort N -State Listen` + la línea de comando del PID) y matar los huérfanos propios. Nunca
   matar procesos que levantó otra sesión o el usuario.

2. **Commitear lo propio pendiente**: `bitacora mis-archivos`.
   - Agregar por nombre los archivos que lista como propios (`git add -- <archivos>`) y commitear con
     un mensaje normal del proyecto. Nunca `git add -A` / `.` / `commit -a`.
   - Los compartidos cuyo dueño es otra sesión: no commitearlos; avisarle a la dueña por
     `SendMessage` (si sigue abierta) o anotarlo en la nota para la main.
   - Si el trabajo quedó a medias y no conviene commitearlo, preguntarle al usuario.
   - **No pushear** salvo que el usuario lo haya pedido explícitamente a esta sesión.

   - Si una tarea quedó a medias y la va a seguir otra sesión (el usuario lo dice):
     `bitacora pasar <main|paralela-N|nueva> "<qué sigue, estado, qué falta>"` en vez de commitearla.

3. **Completar la nota de la sesión** (la ruta la muestra `estado`, o vino en el aviso de la
   bitácora). Breve, en este orden: qué se hizo y por qué; commits (hash + una línea); qué quedó
   pendiente o a medias; decisiones que la main tiene que conocer. Si ya se fue anotando durante el
   día, sólo completar lo que falte.

4. **Memorias**: actualizar las memorias de lo que trabajó esta sesión, sólo con Edit (cambios
   puntuales). Lo pendiente que surgió y no se anotó: como issue si el repo usa el plugin `backlog`
   (`pendientes ver` lo dice); si no, en la memoria de pendientes del proyecto, si existe.

5. **Marcar el cierre**: `bitacora cierre-hecho`.

6. **Informar al usuario** en 2 a 4 líneas: qué se commiteó, qué quedó pendiente, puertos liberados.
