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
- **Nada sale sin control** (lo hace el plugin mismo, no depende de cómo esté armado el repo):
  - antes de cada commit, gitleaks revisa lo que se va a commitear; si encuentra un secreto, no se
    commitea: el archivo queda como estaba, sin commitear, y la falla dice cuál es (sin mostrar el
    secreto);
  - antes de cada push, gitleaks revisa los commits que se van a subir (también los hechos a mano,
    por ejemplo al resolver un conflicto), y se comprueba que el repo de memorias **no sea público**;
  - si falta gitleaks o no se puede comprobar el repo, no se commitea ni se sube nada: queda como
    falla hasta que se resuelva.
- El índice `MEMORY.md` se une entre máquinas en vez de dar conflicto (`merge=union`).
- Comando `memoria`: `estado`, `subir`, `bajar`, `vincular <nombre>`, `conectar <usuario/repo>`.
  `estado` y `conectar` muestran también si gitleaks está y si el repo es privado.

## Preparar el repo de memorias (una vez)

1. Crear un repo **privado** en GitHub (por ejemplo `claude-memoria`) con:
   - `global/CLAUDE.md` (tus instrucciones globales);
   - `proyectos.json` con `{}`;
   - `.gitattributes` con la línea `MEMORY.md merge=union`;
   - opcional: `.githooks/pre-commit` que corra gitleaks, para que también lo revise un commit hecho
     a mano con git (`memoria conectar` lo activa si está). Lo que hace el plugin no depende de él.
2. En cada máquina: `memoria conectar <usuario>/claude-memoria`.
3. En cada proyecto con memoria: `memoria vincular <nombre>` (una vez; en las otras máquinas se
   vincula solo).

Requisitos: git y **gitleaks** (sin él no se sincroniza nada). Con la CLI de GitHub logueada
(`gh auth login` + `gh auth setup-git`), el repo privado se clona y se pushea sin pedir nada.

Un falso positivo de gitleaks se marca a propósito, después de mirarlo: una línea
`<archivo>:<regla>:<línea>` (por ejemplo `proyectos/x/estado.md:generic-api-key:12`) en el
`.gitleaksignore` del repo de memorias, que vale tanto al commitear como al subir. Un comentario
`gitleaks:allow` dentro de una memoria no sirve: el plugin lo ignora.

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
- **El control de secretos lo corre el plugin**, no sólo un hook del repo: el plugin commitea y
  pushea solo, sin que nadie mire, así que el control no puede depender de que en esa máquina el hook
  esté activo y gitleaks instalado. Se revisa en los dos momentos: al commitear (el secreto queda en
  el archivo, fácil de sacar) y al subir (que es cuando de verdad sale de la máquina, y cubre los
  commits hechos a mano). Si no se puede revisar, no pasa nada: el control falla cerrado.
  Detalles que importan: gitleaks sale con 0 aunque el git que corre por debajo falle, así que una
  corrida que escribe errores cuenta como fallida; y el rango de commits va con los hashes exactos, y
  se sube justo el commit revisado.
  Descartado: una lista de tipos de archivo permitidos en vez de `git add -A` (gitleaks revisa el
  contenido de cualquier archivo, que es lo que importa; la lista sería un control más débil al lado).
- **Que el repo no sea público, preguntándole a GitHub sin credenciales**: un repo privado responde
  404 a quien no está logueado y uno público, 200
  ([docs de la API](https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api#404-not-found-for-an-existing-resource)).
  Es justo la pregunta que importa ("¿lo ve cualquiera?") y no depende de que la CLI `gh` esté
  instalada ni logueada. Se pregunta antes de subir, y un "privado" vale 24 horas (la API sin
  credenciales permite 60 consultas por hora). Si GitHub no responde, no se sube. Un remoto que no es
  de GitHub no se puede comprobar: `memoria estado` lo dice.
- **El CLAUDE.md global por import** (`@~/claude-memoria/global/CLAUDE.md`): verificado que el import
  desde el CLAUDE.md de usuario funciona sin aprobación (desde el de un proyecto, no).

## Pruebas

`node tests/simulacion.mjs`: dos máquinas en carpetas temporales con un remoto local.

## Licencia

[MIT](LICENSE) © 2026 Elias Kandin.
