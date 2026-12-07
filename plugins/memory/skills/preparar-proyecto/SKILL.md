---
name: preparar-proyecto
description: "Prepara un proyecto con la plantilla de conocimiento (plugin memory): crea el CLAUDE.md y los docs/ base, completa la Puesta en marcha y pasa a docs lo que haya en la memoria. Usar cuando el usuario pide preparar, ordenar o migrar el conocimiento de un proyecto, o arrancar uno nuevo con la plantilla."
---

# Preparar un proyecto

1. Leer el skill `plantilla` (las reglas) y relevar el proyecto: qué es, su stack, cómo se levanta,
   qué hay hoy en su `CLAUDE.md`, en `docs/` o documentos sueltos (README, DESARROLLO, DECISIONES) y en
   su memoria.
2. `auditoria preparar` desde la carpeta del proyecto: crea `CLAUDE.md` y los docs base que falten.
   **No pisa nada**: si ya hay un `CLAUDE.md` o documentos propios, se adaptan a mano en vez de
   duplicarlos. Antes, separar los **documentos de consumo** (ver `plantilla`: README, CHANGELOG, lo
   que está en `files` del `package.json`): esos no se tocan, sólo se suman al mapa. Ante la duda de
   si un documento es de consumo, preguntar.
3. Completar, verificando cada dato en el código:
   - el `CLAUDE.md` (qué es, mapa de docs, Puesta en marcha, comandos, reglas);
   - los docs con lo que ya está decidido. Si el conocimiento vive en la memoria, se **reescribe**
     como doc (no se copia): lo vigente, con su porqué y lo descartado, sin historial ni estados
     viejos;
   - la memoria queda sólo con el estado, el feedback y las referencias.
4. Mostrarle al usuario el resultado antes de commitear (es un cambio grande del proyecto). Commit
   propio. Después, `/auditar` para marcar los docs como verificados con su `cubre`.
