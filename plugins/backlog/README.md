# backlog

Plugin de [Claude Code](https://code.claude.com) para llevar **todo lo pendiente de un proyecto en
GitHub Issues**: el roadmap (módulos con sus tramos como sub-issues), funciones, mejoras, bugs, deuda
técnica, lo que falta antes de producción y lo que espera al cliente. Es parte de
[claude-shipshape](../../README.md).

## Instalar

Requisitos: Claude Code, Node.js (18 o más nuevo) y la CLI de GitHub (`gh`) logueada.

```
claude plugin marketplace add EliKandin/claude-shipshape
claude plugin install backlog@shipshape
```

En cada repo donde se quiera usar: `pendientes preparar` (crea las etiquetas). Con `--limpiar` además
borra las etiquetas que trae GitHub por defecto y que nadie usa.

## Qué trae

- **Etiquetas estándar** (11):
  - tipo: `modulo` · `funcion` · `mejora` · `bug` · `deuda`
  - prioridad: `alta` · `media` · `baja`
  - marcas: `go-live` · `etapa-2` · `cliente`

  El área (panel, módulo) va en el título del issue: "Presupuestos · PDF con fotos".
- **`pendientes ver`**: resumen de lo abierto por prioridad, con el avance de cada módulo
  ("Ventas (2/6 tramos; sigue #10)"). `--hoy` muestra lo que se abrió y se cerró en el día; `--dia AAAA-MM-DD`, lo
  de ese día (el cierre del día cierra un día por vez).
- **Skill `pendientes`**: las reglas para Claude. Anota como issue lo que surge y no se hace en el
  momento, lo cierra con `fixes #N` en el commit, arma los módulos con sub-issues, repasa los
  pendientes al arrancar un tramo y al cerrar el día.

Un repo "usa el sistema" si tiene las etiquetas `modulo` y `go-live`. En los demás (por ejemplo, el
repo de un equipo que usa los issues a su manera), el plugin no hace nada.

## Por qué issues y no un archivo de pendientes

Una lista de pendientes en un archivo o una memoria se desordena: mezcla el estado actual, el backlog
y el historial; lo hecho no se borra porque nadie se acuerda; y con varias sesiones todas escriben el
mismo archivo. Con issues, cada pendiente es independiente, se cierra solo desde el commit que lo
resuelve, se filtra por prioridad y se ve desde la web o el celular.

## Licencia

[MIT](LICENSE) © 2026 Elias Kandin.
