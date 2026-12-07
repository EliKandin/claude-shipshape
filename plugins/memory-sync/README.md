# memory-sync

Plugin de [Claude Code](https://code.claude.com) que **sincroniza la memoria de Claude entre
máquinas**: el `CLAUDE.md` global y la memoria automática de cada proyecto. Es parte de
[claude-shipshape](../../README.md).

Claude Code guarda la memoria sólo en cada máquina, y el nombre de la carpeta de cada proyecto sale de
su ruta, así que en otra máquina (o en otra carpeta) el proyecto arranca sin memoria. No hay una forma
oficial de sincronizarla.

## Cómo funciona

- La memoria vive en un **repo privado de git** tuyo, clonado en `~/claude-memoria`:
  - `global/CLAUDE.md`: tus instrucciones globales. `~/.claude/CLAUDE.md` sólo lo importa.
  - `proyectos/<nombre>/`: la memoria de cada proyecto, con un nombre que elegís (no la ruta).
  - `proyectos.json`: qué repo de GitHub es cada proyecto.
- Cada proyecto apunta a su carpeta con `autoMemoryDirectory` (`~/claude-memoria/proyectos/<nombre>`)
  en su `.claude/settings.local.json`, que se agrega a `.git/info/exclude` si git no lo ignoraba.
- **Al abrir una sesión** baja los cambios de las otras máquinas y sube los pendientes; si el repo del
  proyecto figura en `proyectos.json` y todavía no está vinculado en esta máquina, lo vincula solo
  (por ejemplo, recién clonado en cualquier carpeta). **Al cerrarla** sube los cambios.
- **Las fallas nunca se esconden**: si una sincronización falla, la próxima sesión arranca avisando.
- El índice `MEMORY.md` se une entre máquinas en vez de dar conflicto (`merge=union`).
- Comando `memoria`: `estado`, `subir`, `bajar`, `vincular <nombre>`, `conectar <usuario/repo>`.

## Preparar el repo de memorias (una vez)

1. Crear un repo **privado** en GitHub (por ejemplo `claude-memoria`) con:
   - `global/CLAUDE.md` (tus instrucciones globales);
   - `proyectos.json` con `{}`;
   - `.gitattributes` con la línea `MEMORY.md merge=union`;
   - `.githooks/pre-commit` que corra gitleaks (no subir secretos).
2. En cada máquina: `memoria conectar <usuario>/claude-memoria`.
3. En cada proyecto con memoria: `memoria vincular <nombre>` (una vez; en las otras máquinas se
   vincula solo).

Requisitos: git y gitleaks. Con la CLI de GitHub logueada (`gh auth login` + `gh auth setup-git`), el
repo privado se clona y se pushea sin pedir nada.

## Qué no sincroniza

`settings.json`, el historial de conversaciones, los datos de otros plugins y las credenciales: son de
cada máquina. Los plugins se instalan en cada máquina desde el marketplace.

## Decisiones (relevadas en cómo lo resuelve la gente)

- **Repo privado de git** con pull al abrir y push al cerrar: el patrón más usado; da historial y
  marca los conflictos en vez de pisar.
- **Nombre propio por proyecto + vinculación por el remoto de GitHub**: resuelve el problema de fondo
  (la carpeta depende de la ruta) sin obligar a usar la misma ruta en todas las máquinas.
- **`~/` en `autoMemoryDirectory`**: una ruta relativa Claude Code la ignora sin avisar.
- **Fallas visibles**: un hook que se traga los errores deja la memoria desincronizada durante semanas
  sin que nadie se entere. Una sincronización completa (bajar y subir) es lo único que prueba que anda.
- **Unión del índice**: un merge de texto normal mete marcas de conflicto en `MEMORY.md` cuando dos
  máquinas agregaron una línea.
- **El CLAUDE.md global por import** (`@~/claude-memoria/global/CLAUDE.md`): verificado que el import
  desde el CLAUDE.md de usuario funciona sin aprobación (desde el de un proyecto, no).

## Pruebas

`node tests/simulacion.mjs`: dos máquinas en carpetas temporales con un remoto local.

## Licencia

[MIT](LICENSE) © 2026 Elias Kandin.
