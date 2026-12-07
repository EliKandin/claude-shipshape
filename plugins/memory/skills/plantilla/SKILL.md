---
name: plantilla
description: "Cómo se organiza el conocimiento de un proyecto (plugin memory): qué va en el CLAUDE.md del repo, qué en docs/ y qué en la memoria de Claude, y con qué formato. Leerlo antes de escribir o mover conocimiento del proyecto (una decisión, una regla, el estado), al preparar un proyecto nuevo o al auditar."
---

# Plantilla de conocimiento de un proyecto

Regla madre: **lo valioso va versionado en el repo**. La memoria de Claude es local de cada máquina
(o de un repo de memorias) y no es la fuente de verdad del proyecto.

## En el repo

**`CLAUDE.md`**, corto (menos de 200 líneas; idealmente ~100). Se carga en cada sesión.
- Qué es el proyecto, en 2 o 3 líneas.
- **Mapa de los docs**: qué hay en cada uno y **cuándo leerlo** ("antes de tocar X, leé
  `docs/...`").
- **Puesta en marcha**: todo lo necesario para dejar el proyecto listo en una máquina nueva
  (herramientas y versiones, dependencias, base local, variables de entorno sin valores, cómo
  levantarlo). Claude la sigue cuando le piden "dejá el proyecto listo para trabajar".
- Comandos de todos los días y reglas del repo (lo que no se hace, lo que siempre se hace).
- Dónde van los pendientes (si el repo usa el plugin `backlog`: issues).

**`docs/`**, que se lee cuando hace falta:
- `alcance.md`: qué es el sistema, sus módulos o paneles, etapas, principios.
- `paneles/<panel>.md` (o `modulos/<x>.md`): uno por panel o módulo, con lo definido.
- `reglas-generales.md`: lo que vale para todo el sistema.
- `modelo-de-datos.md`, `arquitectura.md`, `seguridad.md`.
- Lo propio del proyecto (por ejemplo `catalogo.md`). Los nombres se adaptan al tipo de proyecto.

**Formato de cada doc:**
- Encabezado con `verificado: AAAA-MM-DD` (lo pone la auditoría, nunca a mano) y `cubre:` (los globs
  del código que describe), para detectar cuándo queda desactualizado.
- Dice **lo vigente**. Cuando algo cambia, se edita en el lugar: git guarda la historia.
- Cada decisión importante con un **"Por qué"** corto y, si hubo, **"Descartado: X, porque Y"**.
- **Nunca** estados con fecha ("al día X") ni pendientes.
- **Se actualiza en el mismo commit** que el código que lo cambia.
- No repite lo que se saca del código (columnas, listas de archivos): apunta al archivo.

**Documentos de consumo**: los que se publican para quien **usa** el proyecto, no para quien lo
desarrolla. Son el `README`, el `CHANGELOG` y todo lo que viaja en el paquete (la lista `files` del
`package.json`), por ejemplo las guías y decisiones de una librería. Quedan **fuera de la
plantilla**: no se mueven a `docs/`, no llevan `verificado` ni `cubre` y no se reescriben con su
formato (pueden ser un registro que sólo crece, si así sirven a quien los lee). El mapa del
`CLAUDE.md` los nombra con cuándo leerlos. Lo único que se les revisa es que no contradigan el código
ni los docs.

## En la memoria (la del proyecto)

- `estado.md`: dónde quedamos y qué sigue. Corto.
- `feedback_*.md`: cómo trabajar con el usuario **en este proyecto**. Lo que vale para todos los
  proyectos va al `CLAUDE.md` global.
- `reference_*.md`: punteros a cosas externas (URLs, servicios).
- El índice `MEMORY.md`, una línea por archivo.
- **Nada** de decisiones del sistema (van a los docs), pendientes (issues) ni historial (git).
- **Excepción, `resumenes/`**: si está el plugin `worklog`, en esa subcarpeta queda un archivo por día
  (`AAAA-MM-DD.md`) con lo que se hizo en cada sesión. No es memoria sino un archivo histórico: no va
  en `MEMORY.md`, no se carga en el contexto, no se audita ni se edita (lo escribe el cierre del día).
  Se lee a pedido, cuando hace falta saber qué pasó un día.

## Por qué

La documentación oficial de Claude Code: la memoria es local de cada máquina y sin historial;
`CLAUDE.md` es para las reglas y la arquitectura del proyecto; "sólo escribir lo que Claude no puede
encontrar leyendo el repo". Las bitácoras de decisiones que sólo crecen obligan a reconstruir qué
sigue vigente: es mejor un doc que se edita en el lugar.
