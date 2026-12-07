# memory

Plugin de [Claude Code](https://code.claude.com) para **organizar el conocimiento de cada proyecto y
mantenerlo al día**. Es parte de [claude-shipshape](../../README.md).

## La plantilla

- **En el repo** (versionado): un `CLAUDE.md` corto con el mapa de los docs, la "Puesta en marcha",
  los comandos y las reglas; y `docs/` con el alcance, un doc por panel o módulo, las reglas
  generales, el modelo de datos, la arquitectura y la seguridad. Cada doc dice lo vigente, con su
  porqué y lo descartado, y se actualiza en el mismo commit que el código.
- **Documentos de consumo** (fuera de la plantilla): los que se publican para quien usa el proyecto
  (README, CHANGELOG, lo que viaja en el paquete). No se mueven ni se reformatean; el mapa los nombra
  y la auditoría sólo busca contradicciones.
- **En la memoria de Claude**: sólo el estado ("dónde quedamos"), cómo trabajar con el usuario en ese
  proyecto y punteros externos.

El detalle está en el skill `plantilla`. Por qué: la memoria de Claude Code es local de cada máquina y
sin historial; lo valioso tiene que estar versionado.

## La auditoría

Revisa el `CLAUDE.md`, los `docs/` y la memoria de un proyecto (y el `CLAUDE.md` global) contra el
código y lo que pasó, en dos capas:

1. **Un script** (`auditoria revisar`, sin costo): rutas y comandos mencionados que no existen o están
   abreviados, el mapa de docs, el índice de la memoria, tamaños, reglas de la plantilla, fechas de
   verificación y **qué código cambió desde que se verificó cada doc**. Dice también lo que no pudo
   revisar.
2. **Claude, con el skill `/auditar`**: parte de ese informe, lee todo y verifica contra el código lo
   que necesita criterio.

Cada hallazgo cae en una de tres categorías:

| | Qué es | Qué se hace |
|---|---|---|
| **1. Automática** | Algo que quedó viejo y la corrección es obvia (aunque haya que editar, unificar o mover contenido) | Se corrige y se informa después, en un commit propio |
| **2. Llama la atención** | Algo que sugiere un problema más allá del texto: el código hace otra cosa de la que se decidió, una regla que no se cumple, una decisión perdida | Se investiga (código e historial) y se informa **antes**, con una propuesta. No se toca nada sin OK |
| **3. Decisión del usuario** | Algo que no se puede resolver sin elegir | Se explica con alternativas y una recomendación |

Cada doc lleva en su encabezado `verificado` (la fecha de la última auditoría que lo revisó) y
`cubre` (los globs del código que describe).

**Cuándo corre**: a pedido (`/auditar`); un recordatorio al abrir sesión si pasó una semana desde la
última; y, si está `parallel-sessions`, una revisión rápida en `/cierre-dia` de los docs cuyo código
cambió hoy.

## Comandos

`auditoria revisar [--rapido] [--json]` · `auditoria marcar <archivo>... [--cubre "glob,glob"]` ·
`auditoria registrar` · `auditoria preparar` (crea `CLAUDE.md` y `docs/` base sin pisar nada; el
skill `preparar-proyecto` guía el resto) · `auditoria apagar` / `auditoria prender`.

**Apagar** es para un proyecto que tiene su propio sistema de docs y no usa la plantilla: sin
recordatorio y `revisar` no revisa. La marca vive en la memoria del proyecto (`auditoria.json`), así
que vale en todas las máquinas.

## Decisiones (relevadas en cómo lo resuelve la gente)

- **Dos capas**: un script para lo mecánico y un LLM para lo que necesita criterio. Las auditorías
  sólo con LLM no son estables (dos corridas del `/doctor prompt-audit` oficial sobre el mismo archivo
  dan resultados distintos).
- **Fecha de verificación + el código que cambió desde entonces**: una fecha sola se puede
  actualizar sin revisar nada; cruzada con los cambios del código, avisa cuándo un doc quedó atrás.
- **No es `/doctor prompt-audit`**: ese revisa `CLAUDE.md`, reglas y skills, pero no la memoria ni los
  docs. Son complementarios.
- **Las fallas no se esconden**: el informe dice lo que no pudo revisar.

## Pruebas

`node tests/simulacion.mjs`: un repo temporal con casos de cada chequeo.

## Licencia

[MIT](LICENSE) © 2026 Elias Kandin.
