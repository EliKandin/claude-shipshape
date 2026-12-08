# claude-shipshape

*Shipshape*: todo en orden, prolijo, listo para zarpar.

Infra de trabajo para [Claude Code](https://code.claude.com): plugins para registrar el trabajo de
cada día (con una sesión o con varias a la vez), llevar los pendientes de cada proyecto, tener la
misma memoria en todas tus máquinas y mantener el conocimiento de cada proyecto ordenado y al día.

**¿Máquina nueva?** Instalá Claude Code, abrilo y decile: *"Seguí las instrucciones de
https://github.com/EliKandin/claude-shipshape/blob/main/MAQUINA-NUEVA.md"*.

| Plugin | Qué hace |
|---|---|
| [`worklog`](plugins/worklog/README.md) | Bitácora de sesiones: el registro del trabajo de cada día en un repo (notas con hora, commits, "en curso" y un resumen por día guardado en la memoria del proyecto), con una sesión o con varias a la vez en la misma carpeta sin pisarse (foco, traspasos, avisos de archivos compartidos, bloqueo de comandos de git que arrastran trabajo ajeno). Cierres de sesión y de día. |
| [`backlog`](plugins/backlog/README.md) | Pendientes en GitHub Issues: etiquetas estándar, resumen priorizado con el avance de cada módulo y reglas para anotar y cerrar lo que surge. |
| [`memory-sync`](plugins/memory-sync/README.md) | Memoria sincronizada entre máquinas: el `CLAUDE.md` global y la memoria de cada proyecto en un repo privado de git, con pull al abrir sesión, push al cerrar, vinculación automática de cada proyecto, control de secretos (gitleaks) y de que el repo no sea público antes de subir, y fallas siempre visibles. |
| [`memory`](plugins/memory/README.md) | Plantilla de conocimiento de cada proyecto (`CLAUDE.md` + `docs/` en el repo, la memoria sólo para el estado) y su auditoría: un script para lo mecánico y Claude para lo que necesita criterio; corrige solo lo que quedó viejo, informa antes lo que llama la atención y pide decisión en lo demás. |

Cada plugin se instala por separado.

## Instalar

Requisitos: Claude Code, Node.js (18 o más nuevo) y git. Para `backlog`, también la CLI de GitHub
(`gh`) logueada.

```
claude plugin marketplace add EliKandin/claude-shipshape
claude plugin install worklog@shipshape
claude plugin install backlog@shipshape
claude plugin install memory-sync@shipshape
claude plugin install memory@shipshape
```

También se le puede pedir a Claude: "instalá los plugins de EliKandin/claude-shipshape".

Actualizar: `claude plugin marketplace update shipshape` y después
`claude plugin update <plugin>@shipshape`, o activar la actualización automática del marketplace en
`/plugin` → Marketplaces.

## Apagar los plugins en un repo

Se instalan para toda la máquina. Para no usar uno en un repo, desde la carpeta de ese repo:

```
claude plugin disable <plugin>@shipshape --scope project
```

`--scope project` lo guarda en `.claude/settings.json` del repo (va en git y vale en todas las
máquinas); `--scope local`, sólo en esta máquina (`.claude/settings.local.json`). Se vuelve a prender
con `claude plugin enable <plugin>@shipshape --scope project`. También se puede desde `/plugin`.

Todos de una (`--all` de Claude Code no sirve acá: apaga en toda la máquina):

```
claude plugin disable worklog@shipshape --scope project
claude plugin disable backlog@shipshape --scope project
claude plugin disable memory@shipshape --scope project
claude plugin disable memory-sync@shipshape --scope project
```

`memory-sync` conviene dejarlo prendido aunque se apaguen los demás: sin él, una sesión en ese repo
arranca sin bajar la memoria que se cambió desde otra máquina.

## Desarrollo

- Cada plugin vive en `plugins/<nombre>/`, con su `README.md`.
- Pruebas: `node plugins/<nombre>/tests/simulacion.mjs` (worklog, memory-sync y memory).
- Validar antes de publicar: `claude plugin validate .` y `claude plugin validate plugins/<nombre>`.
- Para publicar un cambio: subir `version` en el `plugin.json` del plugin, commitear y pushear.

## Licencia

[MIT](LICENSE) © 2026 Elias Kandin. Cada plugin lleva su copia de la licencia, porque al instalarlo
se copia sólo su carpeta.
