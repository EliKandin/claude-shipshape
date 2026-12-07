---
name: pendientes
description: "Pendientes del proyecto en GitHub Issues (plugin backlog). Usar cuando surge algo que no se va a hacer en el momento (anotarlo como issue), al arrancar un tramo o módulo (ver los pendientes de esa área), cuando el usuario pregunta qué hay pendiente o qué sigue, al cerrar el día, y para preparar un repo nuevo. Sólo en repos que usan el sistema: `pendientes ver` lo dice."
---

# Pendientes en GitHub Issues

Todo lo pendiente del proyecto vive en los issues del repo, no en archivos ni en memorias: el
roadmap (módulos con sus tramos), funciones, mejoras, bugs, deuda técnica, lo que falta antes de
producción y lo que espera al cliente. Las memorias guardan sólo "dónde quedamos y qué sigue".

Comandos (Bash, desde la carpeta del repo; usan `gh`):

- `pendientes ver`: resumen de lo abierto por prioridad, con el avance de cada módulo. Si dice que el
  repo no usa el sistema, no aplicar nada de esto ahí.
- `pendientes ver --hoy`: lo abierto y cerrado hoy; `--desde AAAA-MM-DD`: desde ese día.
- `pendientes preparar [--limpiar]`: crea las etiquetas estándar en un repo (sólo si el usuario
  quiere empezar a usar el sistema ahí).

## Etiquetas

- **Tipo**: `modulo` (panel o módulo nuevo entero, por tramos) · `funcion` (funcionalidad nueva
  dentro de algo que existe) · `mejora` (ajuste a algo que funciona) · `bug` · `deuda` (técnica:
  funciona, pero quedó provisorio o mejorable por dentro; no se nota desde afuera).
- **Prioridad**: `alta` · `media` · `baja`. Los módulos y lo de go-live no llevan.
- **Marcas**: `go-live` (antes de la salida a producción) · `etapa-2` (después de la primera salida;
  sin la etiqueta = etapa 1) · `cliente` (espera algo del cliente).
- **El área va en el título**, como prefijo: "Presupuestos · PDF con fotos", "Ventas · tramo 1: …".

## Reglas

- **Surge algo que no se hace ahora** → crear el issue en el momento, sin cortar lo que se está
  haciendo: `gh issue create --title "<Área> · <qué>" --body "<2 a 4 renglones de contexto>"
  --label <tipo> --label <prioridad>`. Avisar al usuario en una línea: "anotado en #N".
- **Al resolverlo**, el commit dice `fixes #N` (se cierra solo al llegar a la rama principal). Si deja
  de tener sentido: `gh issue close N --reason "not planned" --comment "<por qué>"`.
- **Módulo nuevo** → un issue `modulo` y un sub-issue por tramo:
  `gh api --method POST repos/<owner>/<repo>/issues/<módulo>/sub_issues -F sub_issue_id=<id>`
  (el id interno: `gh api repos/<owner>/<repo>/issues/<tramo> --jq .id`).
- **Al arrancar un tramo o módulo**: revisar los issues abiertos de esa área y sumarlos a la propuesta
  del tramo si corresponde.
- **Al cerrar el día**: `pendientes ver --desde <día de bitacora inicio>` (o `--hoy` sin bitácora) y
  mencionarlo en el resumen.
- Las decisiones se guardan donde se guardaban (memorias del proyecto, propuestas de tramo); el issue
  sólo dice qué es y en qué estado está.
- Nunca anotar pendientes en memorias.
