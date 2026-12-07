---
name: auditar
description: "Audita el conocimiento de un proyecto (su CLAUDE.md, sus docs/ y su memoria, más el CLAUDE.md global) contra el código y lo que pasó: corrige solo lo que quedó viejo, informa antes lo que llama la atención y pide decisión en lo que no se puede resolver solo. Usar cuando el usuario pide auditar, revisar la memoria o los docs, \"ver si está todo al día\", o cuando llega el recordatorio [Auditoría de memoria y docs]."
---

# Auditar memoria y docs

La plantilla que se audita está en el skill `plantilla`. Leerlo primero si no está en contexto.

## 1. El informe mecánico

Si `auditoria revisar` dice que la auditoría está **apagada** en el proyecto, el proyecto tiene su
propio sistema de docs: no se audita con este skill. Decirlo y parar (se prende con `auditoria
prender`, sólo si el usuario lo pide).

Desde la carpeta del proyecto (Bash):

```bash
auditoria revisar
```

Muestra los hallazgos que se pueden comprobar sin criterio (rutas, comandos, el mapa de docs, el
índice de la memoria, tamaños, fechas de verificación, código que cambió desde que se verificó cada
doc) y lo que **no pudo revisar**. Lo que no pudo revisar se menciona en el resumen final: nunca se
da por revisado.

## 2. La revisión con criterio

Leer **entero** cada archivo auditado: el `CLAUDE.md` del proyecto, cada doc de `docs/`, cada
memoria del proyecto y el `CLAUDE.md` global. Lo que más se escapa no aparece buscando una palabra.
Para cada afirmación concreta (cómo funciona algo, qué se decidió, qué existe), **verificarla en el
código** cuando se pueda (leer el archivo, buscar con grep, mirar el historial con `git log`).

Buscar, además de lo del informe:
- afirmaciones que ya no son ciertas;
- contradicciones entre docs, memoria y `CLAUDE.md` global;
- cosas en el lugar equivocado (una decisión del sistema en la memoria va al doc; algo que vale para
  todos los proyectos va al global; un pendiente va a un issue si el repo usa `backlog`);
- duplicados; estados con fecha o pendientes en los docs (la plantilla no los permite);
- en los **documentos de consumo** (ver `plantilla`): sólo contradicciones con el código o los docs.
  Su formato no se audita y nunca se corrigen solos: lo que se encuentre es categoría 2;
- en los docs con hallazgos `codigo-cambio`: leer el diff (`git log -p --since=<verificado> --
  <globs de cubre>`) y ver si el doc sigue diciendo la verdad.

Cada hallazgo se marca **VERIFICADO** (se comprobó en el código o el historial) o **POSIBLE** (no se
pudo comprobar). Un POSIBLE nunca se corrige solo.

## 3. Clasificar cada hallazgo

| Categoría | Qué es | Qué se hace |
|---|---|---|
| **1. Automática** | Algo que **quedó viejo**: el texto ya no coincide con la realidad y la corrección es obvia. Incluye ambigüedades simples que vienen de eso, y editar, unificar duplicados o mover contenido (rutas incompletas, un nombre que una migración cambió a propósito, sacar un "estado al día X", mover una decisión de la memoria a su doc) | Se corrige **ahora** y se informa después |
| **2. Llama la atención** | Algo que **sugiere un problema más allá del texto**: el código hace otra cosa de la que se había decidido, una regla decidida que el código no cumple, una decisión que parece haberse perdido | Se **investiga** (código + historial de commits: ¿fue a propósito?) y se **informa antes**, con lo encontrado y la propuesta: corregir el doc si fue intencional, o anotar un issue para revisar el código si parece un error. **No se toca nada** hasta que el usuario lo vea |
| **3. Decisión del usuario** | Algo que **no se puede resolver sin elegir**: dos criterios opuestos, una regla que quizás ya no aplica | Se explica el problema con alternativas y una recomendación |

Lo que NO decide la categoría: si el arreglo edita, mueve o une contenido (eso puede ser categoría
1). Un doc y un código que no coinciden **sin saber cuál está mal** nunca son categoría 1: corregir
el doc podría tapar un bug (es categoría 2).

## 4. Aplicar la categoría 1

- Corregir de raíz, siguiendo la plantilla. Si un arreglo cambia algo de lo que habla otro archivo,
  actualizar ese también.
- Los docs revisados enteros quedan marcados como verificados, con su `cubre` (los globs del código
  que describen; si el doc es transversal, los globs de las partes del código que más toca):
  `auditoria marcar docs/x.md --cubre "apps/api/src/x/**,apps/gestion/src/x/**"`.
  Las memorias revisadas: `auditoria marcar <ruta de la memoria>`.
  Sólo se marca lo que **se revisó de verdad** en esta auditoría.
- En el repo: **un commit propio** con sólo los archivos de la auditoría ("Auditoría de docs: …").
  Si hay sesiones paralelas, agregar los archivos por nombre. **No se pushea** sin que el usuario lo
  pida.
- La memoria se sube sola (`memoria subir` si está `memory-sync`).

## 5. Informar

Un resumen corto, en este orden:
1. **Categoría 1, ya aplicado**: qué se corrigió (una línea por cambio) y el commit.
2. **Categoría 2, a revisar**: cada hallazgo con lo encontrado y la propuesta. Esperar el OK antes
   de aplicar cualquier cosa de acá; las propuestas de issue se crean con su OK.
3. **Categoría 3, a decidir**: cada uno con alternativas y recomendación.
4. Lo que no se pudo revisar.

Al terminar (aunque queden puntos de las categorías 2 y 3 abiertos): `auditoria registrar`, que anota
la fecha de esta auditoría para el recordatorio semanal.

Para skills, reglas y comandos de Claude Code, recomendar además `/doctor prompt-audit` (el oficial,
que no revisa memoria ni docs).
