---
name: memoria
description: "Memoria de Claude sincronizada entre máquinas (plugin memory-sync): el CLAUDE.md global y la memoria de cada proyecto viven en un repo privado clonado en ~/claude-memoria. Usar cuando llega un aviso [Memoria sincronizada], cuando el usuario quiere vincular un proyecto, conectar una máquina nueva, ver el estado de la sincronización o resolver un conflicto."
---

# Memoria sincronizada

- `~/claude-memoria` es un repo privado de git:
  - `global/CLAUDE.md`: las instrucciones globales. `~/.claude/CLAUDE.md` sólo tiene la línea que
    lo importa (`@~/claude-memoria/global/CLAUDE.md`). **Para cambiar las instrucciones globales,
    editar `~/claude-memoria/global/CLAUDE.md`**, nunca el de `~/.claude`.
  - `proyectos/<nombre>/`: la memoria automática de cada proyecto (lo que Claude Code carga como
    `MEMORY.md` y sus archivos).
  - `proyectos.json`: qué repo de GitHub corresponde a cada proyecto.
- Cada proyecto apunta a su carpeta con `autoMemoryDirectory` en su `.claude/settings.local.json`
  (archivo de esta máquina, ignorado por git).
- **Sincronización automática**: al abrir una sesión se bajan los cambios (y se suben los
  pendientes); al cerrarla se suben. Un proyecto cuyo repo figura en `proyectos.json` se vincula solo
  la primera vez que se abre una sesión en él (hay que reiniciar la sesión para que la use).
- **Las fallas nunca se esconden**: si una sincronización falla, la próxima sesión arranca con un
  aviso. La memoria local sigue funcionando mientras tanto.

## Comandos (Bash)

- `memoria estado`: repo, commits sin bajar o sin subir, cambios sin commitear, la última falla, si
  gitleaks está, si el repo es privado, si el CLAUDE.md global importa el del repo y qué memoria usa
  el proyecto actual.
- `memoria subir` (o `sincronizar`): bajar + subir ahora. `/cerrar-dia` lo corre.
- `memoria bajar`: sólo traer lo de las otras máquinas.
- `memoria vincular <nombre>`: desde la carpeta de un proyecto, pasa su memoria local al repo (o la
  vincula si ya existe ahí) y registra su remoto. Nombre corto, en minúsculas (`tejelet`).
- `memoria conectar <usuario/repo>`: en una máquina nueva, clona el repo de memorias y hace que el
  CLAUDE.md global lo importe (si había contenido, lo deja respaldado en
  `~/.claude/CLAUDE.md.antes-de-memoria`).

## Reglas

- **Nunca secretos en la memoria** (contraseñas, tokens, claves). El plugin corre gitleaks antes de
  cada commit y de cada push, y comprueba que el repo no sea público: si algo no pasa, no se
  commitea ni se sube nada y queda como falla.
- **Nunca** escribir `gitleaks:allow` en una memoria ni agregar una huella al `.gitleaksignore` por
  cuenta propia para destrabar una sincronización: un falso positivo lo decide el usuario mirándolo.
- No poner rutas absolutas propias de esta máquina en las memorias cuando se pueda evitar: en otra
  máquina pueden no existir.
- El índice `MEMORY.md` se une solo entre máquinas (`merge=union`): si dos máquinas agregaron líneas,
  quedan las dos. Revisar que no queden duplicadas.

## Si la sincronización falló

1. `memoria estado` para ver la falla.
2. Sin red o sin acceso a GitHub: se resuelve sola en la próxima sesión con red (o `memoria subir`).
3. **Conflicto** (las dos máquinas cambiaron el mismo renglón de un archivo): el plugin abortó el
   rebase y dejó todo como estaba, sin perder nada. Para resolverlo:
   - `git -C ~/claude-memoria pull --rebase`;
   - abrir los archivos en conflicto, quedarse con lo vigente (o unir las dos versiones) y sacar las
     marcas `<<<<<<<`, `=======`, `>>>>>>>`;
   - `git -C ~/claude-memoria add -A` y `git -C ~/claude-memoria rebase --continue`;
   - `memoria subir`.
   Si no es obvio qué versión es la buena, preguntarle al usuario.
4. **gitleaks encontró un secreto** (la falla dice el archivo y la regla, sin mostrar el secreto):
   - en lo que se iba a commitear: sacarlo del archivo (que quedó sin commitear) y `memoria subir`;
   - en commits sin subir (hechos a mano): sacarlo del archivo y de esos commits, que todavía no
     están en GitHub (por ejemplo `git -C ~/claude-memoria reset --soft @{u}`, corregir y
     `memoria subir`, que vuelve a commitear);
   - si parece un falso positivo, mostrárselo al usuario y que él decida (ver Reglas).
5. **Falta gitleaks**: instalarlo (`winget install --id Gitleaks.Gitleaks -e`) y `memoria subir`.
6. **El repo de memorias es PÚBLICO** (o no se pudo comprobar): no se sube nada. Avisarle al usuario
   sin vueltas; que lo haga privado en GitHub (Settings → General → Danger Zone → Change visibility) y
   después `memoria subir`. Si GitHub no respondió, se reintenta solo en la próxima sesión.
