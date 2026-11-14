# 📋 Próxima prioridad: rediseño elegante de control.html (PC + S24)
> **Fecha:** 2026-11-14
> **Agente / Autor:** Claude (Anthropic)
> **Estado:** PENDIENTE — prioridad #1 para la próxima sesión

---

### 1. 🎯 Solicitud del Usuario
> *"ahorita lo que mas quiero es mejorar el diseño, mejorar tener una vista más elegante de https://genesispro.vip/palenque/control pero adaptada funcionalmente a PC y a S24"*

Pedido justo al final de una sesión ya muy larga (presupuesto de tokens agotándose) — se decidió NO empezarlo a medias y dejarlo como la tarea prioritaria #1 de la siguiente sesión, con todo el contexto necesario documentado aquí para no perder tiempo re-descubriéndolo.

---

### 2. 🔍 Contexto ya disponible (de sesiones previas, no repetir el trabajo de análisis)

**Revisión de diseño/UX ya hecha** (ver análisis completo en la conversación, resumible así): el core del cockpit en escritorio (100vh sin scroll, botones de acción primaria grandes y con atajos de teclado visibles) está bien pensado. Los problemas reales encontrados:
- 4 sistemas de modal distintos coexistiendo (`.cockpit-modal-backdrop`, `.glass-modal-backdrop`, divs inline con z-index hardcodeado, `<dialog>` nativo) — deuda de diseño por capas sucesivas.
- Mezcla de `confirm()` nativo vs `<dialog>` custom — **YA CORREGIDO en sesión de hoy**: se creó `confirmAction(title, message)` reutilizable y se migraron los 10 usos de `confirm()`.
- Toasts de error/éxito ya diferenciados por color (`.toast-error`/`.toast-success`) — **YA CORREGIDO hoy**.
- Colisión de semántica de color rojo (cerrar vs eliminar) — **parcialmente corregido hoy** (3 botones de cerrar cambiados de `.btn red` a `.btn outline`); quedan por revisar otros usos de rojo en el archivo.
- 889 estilos inline dispersos, CSS con reglas duplicadas que se sobreescriben (`.cockpit-modal-backdrop.active` definida dos veces con alineaciones distintas, línea ~784 y ~1570 en el archivo *antes* de los cambios de hoy — verificar líneas actuales).
- Modo móvil funcional pero con `!important` por ID en vez de sistema de breakpoints limpio — confirmado que "funciona" pero no es elegante ni fácil de mantener.

**Lo que el usuario quiere AHORA, específicamente:**
1. **Más elegante visualmente** — no solo funcional, sino que se vea mejor (jerarquía visual, consistencia de modales, limpieza de estilos inline, paleta de color coherente).
2. **Adaptación funcional PC + S24** — Antigravity ya trabajó esto antes hoy mismo (ver bitácora `2026-11-14_antigravity_restauracion-monitores-y-anillo2.md`): restauró los monitores a 190px/16:9 simétricos y quitó un banner que tapaba el Anillo 2. Confirmar que ese trabajo sigue intacto antes de empezar (no debería haberse tocado desde entonces), y construir sobre eso, no deshacerlo.

### 3. 🛑 Restricciones obligatorias (REGLAS_DE_ORO.md — leer completo antes de tocar nada)
- **NUNCA** reducir monitores de video por debajo de 190px/16:9 en PC.
- **NUNCA** colocar elementos flotantes que tapen los controles tácticos del Anillo 2.
- **NUNCA** invertir el orden visual en móvil — video siempre arriba (`order:0`), controles abajo (`order:1`).
- Mantener los atajos de teclado (Espacio, A, C, 1, 2, T, Escape) funcionando idéntico.
- El S24 específicamente: pantalla de ~384-412px de ancho CSS (DPR ~2.6-3), ya hay código pensado para esto (`.mobile-ring-selector`, touch targets 44-68px) — verificar en un viewport real de ese tamaño, no solo en DevTools genérico.

### 4. 🗺️ Enfoque sugerido para la próxima sesión (no vinculante, solo punto de partida)
Dos caminos posibles a decidir con el usuario al empezar:
- **(A) Pulido incremental del HTML actual**: limpiar CSS duplicado/inline, unificar los 4 sistemas de modal en uno, mejorar jerarquía visual — sin cambiar el stack (sigue siendo HTML/JS vainilla). Más rápido, menor riesgo, no requiere staging.
- **(B) Parte de la migración a React ya iniciada hoy** (Fase 0 completada, staging funcionando en `/staging/control` con Basic Auth `cgenesispro`): si el usuario prefiere que el "rediseño elegante" sea YA la versión React de `control.html` (Fase 3 del plan), hay que decidir si se adelanta esa fase o se hace el pulido incremental primero como puente. **Preguntar al usuario esto explícitamente al retomar** — no asumir.

### 5. ✅ Verificación mínima antes de cualquier cambio
- Confirmar visualmente en un viewport de escritorio real Y en un viewport S24 (412×915 CSS px aprox., o usar DevTools device toolbar con "Galaxy S24") que el estado ACTUAL (post-Antigravity) sigue teniendo los monitores correctos y nada tapado — línea base antes de empezar a "mejorar".
