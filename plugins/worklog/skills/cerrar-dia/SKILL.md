---
name: cerrar-dia
description: Cierre de UN día de trabajo en un repo (bitácora de sesiones, plugin worklog), desde la sesión MAIN o cualquiera si la main ya se cerró. Revisa sesiones sin cierre, puertos y cambios sin commitear, completa los resúmenes que falten (desde el transcript si hace falta), deja las memorias al día, guarda el archivo del día en la memoria del proyecto (resumenes/AAAA-MM-DD.md) y limpia la bitácora de ese día. Acepta una fecha (AAAA-MM-DD); sin fecha, hoy. Usar cuando el usuario dice "cierre del día", "cerramos el día", "/cerrar-dia" o similar.
---

# Cierre del día

Lo hace la sesión **main**, o cualquier sesión si la main ya se cerró. Se cierra **un día por vez**.
Comandos de la bitácora con la herramienta **Bash**, desde la carpeta del repo:

```bash
bitacora <comando>
```

## Pasos

0. **Qué día**: el que pasó el usuario (`/cerrar-dia 2026-12-05`); sin fecha, hoy. Abajo, **DIA** es
   esa fecha. Una sesión pertenece al día en que arrancó, aunque haya pasado la medianoche.

1. **Días sin cerrar**: `bitacora dias`. Si hay otros días sin cerrar además de DIA, avisarle al
   usuario cuáles y preguntarle si quiere ir en orden (cerrar primero el más viejo). No es
   obligatorio: si dice que no, se sigue con DIA. Si DIA no aparece, no hay nada sin cerrar de ese
   día: decirlo y terminar.

2. **Estado**: `bitacora estado`. Muestra cada sesión (con su día, si está abierta, cerrada o muerta, y
   si hizo su cierre), sus archivos sin commitear, los cambios que ninguna sesión anotó, los puertos
   de procesos de desarrollo y los errores del hook.
   - Si hay **paralelas de DIA abiertas sin cierre**: decirle al usuario cuáles y esperar a que las
     cierre (o que diga que se siga igual). Se les puede pedir el cierre por `SendMessage`.
   - Si el hook anotó **errores**, mencionarlo: puede haber sesiones que no quedaron registradas.

3. **Puertos**: ningún dev server debería seguir escuchando. Los huérfanos de sesiones ya cerradas
   se matan (verificar la línea de comando del PID antes). Si alguno parece del usuario, preguntar.

4. **Cambios sin commitear**:
   - De sesiones muertas o cerradas sin cierre: revisarlos (`git diff -- <archivo>`) con la nota de
     esa sesión y proponerle al usuario commitearlos o descartarlos (descartar = papelera o
     confirmación explícita).
   - **Sin dueño** (hechos por consola o con el hook caído): preguntar.
   - Los propios de esta sesión: commitearlos normalmente.

5. **Leer el día**: `bitacora ver DIA` (foco, "En curso", notas y si tiene resumen cada sesión) y
   `git log --branches --since="DIA 00:00" --until="<DIA + 1> 00:00"` (con la hora: con la fecha
   sola, git la toma a la hora actual). Los traspasos sin recibir se mencionan en el resumen.

6. **Resúmenes que falten o estén viejos** (las sesiones de DIA que `bitacora dias` muestra "sin
   resumen" o "con resumen viejo": siguieron trabajando después de escribirlo, y el resumen no cuenta
   lo último). Uno viejo se rehace entero, con lo que ya decía más lo nuevo:
   - **Esta sesión**: su resumen se escribe **al final, en el paso 10**, para que cuente también lo
     que haga en los pasos 7 a 9 (si edita o commitea docs después de escribirlo, quedaría viejo).
   - **Otra sesión todavía abierta**: pedirle por `SendMessage` que haga `/cerrar-sesion`.
   - **Una sesión que terminó sin su cierre**: `bitacora transcript <id>` (su conversación condensada:
     cada mensaje del usuario y cómo terminó cada turno) junto con su nota. Con eso, escribir su
     resumen y guardarlo marcado:
     ```bash
     bitacora resumen --de <id> --desde-transcript <<'EOF'
     <el resumen>
     EOF
     ```
   - Formato de cada resumen: qué se hizo y por qué; decisiones importantes; qué quedó pendiente o a
     medias. Sin títulos (`#`; para separar partes, negrita). Nunca copiar valores de secretos ni
     credenciales, aunque estén en la conversación.

7. **Memorias**: cada sesión ya actualizó las de su parte. Acá sólo:
   - revisar que el índice (`MEMORY.md`) tenga una línea por cada memoria nueva y nada duplicado;
   - dejar al día el "dónde quedamos y qué sigue" del proyecto con lo que dicen las notas y los
     resúmenes. Lo pendiente que aparezca y no esté anotado: como issue si el repo usa el plugin
     `backlog`; si no, en la memoria de pendientes del proyecto (quitando lo hecho);
   - corregir contradicciones entre memorias si las notas las muestran.
   Sólo con Edit, cambios puntuales.

8. **Docs al día**: si el plugin `memory` está instalado, `auditoria revisar --rapido --desde DIA`:
   lista los docs cuyo código cambió desde ese día y no se actualizaron (para un día pasado incluye lo
   que cambió después: lo que importa es que hoy estén al día). Si los hay, actualizarlos; si no es
   obvio qué cambiar, van a la sección "Docs que quedaron atrás" para el próximo `/auditar`.

9. **Pendientes**: si el plugin `backlog` está instalado y el repo lo usa, `pendientes ver --dia DIA`
   (issues abiertos y cerrados ese día).

10. **Archivar el día**: primero, el resumen de esta sesión con su nota y su contexto (igual que el
    paso 5 de `/cerrar-sesion`), guardado con `bitacora resumen`. Después, `bitacora archivar DIA`,
    con las secciones por la entrada estándar. Los
    resúmenes de cada sesión, sus notas y los commits los pone el script **tal cual**: no se
    reescriben acá.
    **Si el día ya se había cerrado** (existe `resumenes/DIA.md` en la carpeta de memoria del
    proyecto), leerlo antes: el script lo rearma entero, así que las secciones que se le pasan cubren
    **el día completo**: el resumen del día suma lo del cierre anterior y lo nuevo, y no se pierden las
    conexiones, pendientes ni docs atrasados que seguían vigentes. Las sesiones del cierre anterior las
    pone el script (si alguna ya no está en la bitácora, la copia tal cual y lo avisa).
    ```bash
    bitacora archivar DIA <<'EOF'
    ## Resumen del día
    <3 a 6 líneas: qué se hizo en el día, en conjunto>

    ## Conexiones
    <lo que une el trabajo de varias sesiones, o información importante que falta en sus resúmenes>

    ## Pendientes
    <lo del paso 9>

    ## Docs que quedaron atrás
    <lo del paso 8 que no se arregló>
    EOF
    ```
    Las secciones sin contenido se omiten (sólo "Resumen del día" es obligatoria). Si el comando avisa
    que el proyecto no tiene `autoMemoryDirectory`, decirlo en el informe: el archivo quedó sólo en
    esta máquina (`memoria vincular <nombre>` lo pasa al repo de memorias).

11. **Limpiar**: `bitacora limpiar DIA` (se niega si las sesiones de ese día dejaron cambios sin
    commitear; `--forzar` sólo con el OK del usuario). Si DIA es hoy no borra nada: los datos se
    quedan por si el día se vuelve a cerrar y se limpian solos desde mañana.

12. **Memoria sincronizada**: si el plugin `memory-sync` está instalado, `memoria subir` (sube las
    memorias y el archivo del día a las otras máquinas). Si falla, decirlo.

13. **Informe al usuario**: dónde quedó el archivo del día, el resumen del día en pocas líneas, qué
    quedó pendiente para mañana y los otros días sin cerrar, si los hay. Push o deploy: sólo si el
    usuario lo pide.
