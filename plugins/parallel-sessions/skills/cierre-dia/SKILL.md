---
name: cierre-dia
description: Cierre del día desde la sesión MAIN (o cualquiera, si la main ya se cerró) cuando se trabajó con sesiones paralelas (bitácora de sesiones). Revisa que no queden sesiones sin cierre, puertos abiertos ni cambios sin commitear, relee las notas de todas las sesiones, deja las memorias al día, resume el día y limpia la bitácora. Usar cuando el usuario dice "cierre del día", "cerramos el día", "/cierre-dia" o similar.
---

# Cierre del día (bitácora de sesiones paralelas)

Lo hace la sesión **main**, o cualquier sesión si la main ya se cerró. Comandos de la bitácora con la herramienta **Bash**, desde la carpeta
del repo:

```bash
bitacora <comando>
```

## Pasos

0. **Desde cuándo**: `bitacora inicio` da el día (AAAA-MM-DD) en que arrancó la sesión más vieja
   que quedó en la bitácora. Es hoy, salvo que el cierre se haga tarde: entonces cubre desde ese día
   (decírselo al usuario). Abajo, **DIA** es esa fecha.

1. **Estado**: `bitacora estado`. Muestra cada sesión (abierta,
   cerrada o muerta, y si hizo su cierre), sus archivos sin commitear, los cambios que ninguna sesión
   anotó, los puertos de procesos de desarrollo y los errores del hook.
   - Si hay **paralelas abiertas sin cierre**: decirle al usuario cuáles y esperar a que las cierre
     (o que diga que se siga igual). Se les puede pedir el cierre por `SendMessage`.
   - Si el hook anotó **errores**, mencionarlo: puede haber sesiones que no quedaron registradas.

2. **Puertos**: ningún dev server debería seguir escuchando. Los huérfanos de sesiones ya cerradas
   se matan (verificar la línea de comando del PID antes). Si alguno parece del usuario, preguntar.

3. **Cambios sin commitear**:
   - De sesiones muertas o cerradas sin cierre: revisarlos (`git diff -- <archivo>`) con la nota de
     esa sesión y proponerle al usuario commitearlos o descartarlos (descartar = papelera o
     confirmación explícita).
   - **Sin dueño** (hechos por consola o con el hook caído): preguntar.
   - Los propios de la main: commitearlos normalmente.

4. **Leer la bitácora completa** (`bitacora ver`: foco, notas y traspasos de cada sesión) y el
   `git log --since="DIA 00:00"` (el `00:00` hace falta: con la fecha sola, git toma esa fecha a la
   hora actual y se pierde lo de la mañana). Los traspasos sin recibir se mencionan en el resumen.

5. **Memorias**: cada sesión ya actualizó las de su parte. Acá sólo:
   - revisar que el índice (`MEMORY.md`) tenga una línea por cada memoria nueva y nada duplicado;
   - dejar al día el "dónde quedamos y qué sigue" del proyecto con lo que dicen las notas. Lo
     pendiente que aparezca en las notas y no esté anotado: como issue si el repo usa el plugin
     `backlog`; si no, en la memoria de pendientes del proyecto (quitando lo hecho);
   - corregir contradicciones entre memorias si las notas las muestran.
   Sólo con Edit, cambios puntuales.

6. **Docs al día**: si el plugin `memory` está instalado, `auditoria revisar --rapido --desde DIA`:
   lista los docs cuyo código cambió desde ese día y no se actualizaron. Si los hay, actualizarlos (o, si no es obvio
   qué cambiar, mencionarlo en el resumen para el próximo `/auditar`).

7. **Pendientes**: si el plugin `backlog` está instalado y el repo lo usa, `pendientes ver --desde DIA`
   (issues abiertos y cerrados desde ese día) y sumarlo al resumen.

8. **Resumen del día** para el usuario: qué se hizo por sesión (1 o 2 líneas cada una), commits,
   qué quedó pendiente para mañana. Push o deploy: sólo si el usuario lo pide.

9. **Limpiar**: `bitacora limpiar` (se niega si quedan cambios
   sin commitear; `--forzar` sólo con el OK del usuario).

10. **Memoria**: si el plugin `memory-sync` está instalado, `memoria subir` para que las memorias
   actualizadas hoy lleguen a las otras máquinas. Si falla, decirlo.
