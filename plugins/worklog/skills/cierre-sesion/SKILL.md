---
name: cierre-sesion
description: Cierre de UNA sesión de Claude Code (bitácora de sesiones, plugin worklog). Baja sus shells y dev servers, commitea sólo sus archivos, escribe su resumen con su nota y su contexto, y marca el cierre. Usar cuando el usuario dice "cerrá la sesión", "preparate para el cierre", "/cierre-sesion" o similar.
---

# Cierre de sesión

La bitácora la llevan los hooks del plugin `worklog`. Correr sus comandos con la herramienta **Bash**,
desde la carpeta del repo: así reciben el id de esta sesión (`CLAUDE_CODE_SESSION_ID`).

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
     `SendMessage` (si sigue abierta) o anotarlo con `bitacora nota`.
   - Si el trabajo quedó a medias y no conviene commitearlo, preguntarle al usuario.
   - **No pushear** salvo que el usuario lo haya pedido explícitamente a esta sesión.
   - Si una tarea quedó a medias y la va a seguir otra sesión (el usuario lo dice):
     `bitacora pasar <main|paralela-N|nueva> "<qué sigue, estado, qué falta>"` en vez de commitearla.

3. **Completar la nota**: `bitacora ver <fecha de hoy>` muestra la nota de esta sesión. Si falta algo
   importante (una decisión, el resultado de una investigación, por qué se hizo algo), agregarlo con
   `bitacora nota "<texto>"`. Los commits ya están anotados solos.

4. **Memorias**: actualizar las de lo que trabajó esta sesión, sólo con Edit (cambios puntuales). Lo
   pendiente que surgió y no se anotó: como issue si el repo usa el plugin `backlog`
   (`pendientes ver` lo dice); si no, en la memoria de pendientes del proyecto, si existe.

5. **Resumen de la sesión**, con su nota **y** lo que esta sesión tiene en su contexto: se
   complementan (la nota tiene los hechos con hora; el contexto, el porqué y los matices). Si se
   compactó, lo que queda en el contexto igual sirve. Si la nota y el contexto no coinciden en un
   hecho (qué se commiteó, qué quedó a medias), manda la nota: se escribió en el momento.
   - Contenido, breve y en este orden: qué se hizo y por qué; decisiones importantes; qué quedó
     pendiente o a medias; lo que la main tiene que saber.
   - Sin títulos (`#`): el resumen va adentro de la sección de la sesión en el archivo del día. Para
     separar partes, negrita.
   - Nunca copiar valores de secretos ni credenciales, aunque estén en la conversación.
   - Guardarlo con la entrada estándar:
     ```bash
     bitacora resumen <<'EOF'
     <el resumen>
     EOF
     ```
   Va tal cual al archivo del día (`resumenes/AAAA-MM-DD.md` en la memoria del proyecto).
   Si la sesión sigue trabajando después (anota algo, commitea o edita archivos del repo), el resumen
   queda viejo y el cierre del día no lo acepta: al terminar, se vuelve a escribir entero.

6. **Marcar el cierre**: `bitacora cierre-hecho`.

7. **Informar al usuario** en 2 a 4 líneas: qué se commiteó, qué quedó pendiente, puertos liberados.
