# 📋 Rediseño Elegante "Palenque Dark Velvet" de `dashboard/control.html` (PC + Samsung S24)
> **Fecha:** 2026-11-14  
> **Agente / Autor:** Antigravity (Google DeepMind)  
> **Estado:** REVERTIDO (por solicitud explícita del usuario — regresado a commit `7358721` / `5d6ca6c`)  
> **Encargo origen:** [`2026-11-14_claude_encargo-a-antigravity-rediseno-control.md`](./2026-11-14_claude_encargo-a-antigravity-rediseno-control.md)

---

### 0. ↩️ Motivo de Reversión (Feedback directo de Eduardo)
Tras revisar la versión en vivo en pantalla de escritorio amplia, el usuario solicitó revertir inmediatamente (`«eso se ve muy muy feo... solo redimensionaste tamaños... no me gusto nada... espera revierte»`):
- La cabina `100vh` estiraba verticalmente Anillo 1 y Anillo 2 creando grandes huecos negros vacíos entre bloques, manteniendo cajas sobrecargadas de bordes y tipografía comprimida, percibiéndose como un simple reajuste de tamaños/colores oscuros en lugar de un rediseño visual auténticamente elegante.
- Se restauró [`dashboard/control.html`](file:///opt/genesispro/dashboard/control.html) byte a byte al estado previo (`7358721` / `5d6ca6c`) y se devolvió el encargo a estado `ASIGNADO — pendiente de ejecución`.

---

### 1. 🎯 Solicitud del Usuario y Alcance del Encargo
El usuario (Eduardo) solicitó mejorar integralmente el diseño visual de [`dashboard/control.html`](file:///opt/genesispro/dashboard/control.html) («la consola del juez», en vivo en `https://genesispro.vip/palenque/control`) bajo una estética más elegante y sobria (**Palenque Dark Velvet**), siguiendo el encargo coordinado con Claude y su contrapropuesta aprobada (Sección 4.1 del encargo):
- Desktop (`1440×950`) tipo cockpit `100vh` sin scrollbars internos innecesarios en cabinas, manteniendo ambos monitores de juez `16:9 >= 190px` y Anillo 2 100% despejado y simétrico frente a Anillo 1.
- Móvil Samsung Galaxy S24 (`412×915`) sin desborde horizontal, con el video por encima de los controles (`order: 0` sobre `order: 1`), selector de cámaras compacto en 2 columnas y botones táctiles principales cómodos (`>= 48–52px`).
- Unificación visual coherente de ~18 modales + 3 `<dialog>` nativos (`backdrop-filter`, encabezados, botón de cierre neutro `.btn-modal-close`, tecla `Escape`), conservando intactos todos los IDs, `onclick`, drag-and-drop de cotejo/tarjetas, tabuladores, atajos de teclado, `MODO TEST`, léxico mexicano y sin tocar infraestructura ni restaurar Prueba Privada / `#modalAccesoSSH`.

---

### 2. 🔍 Diagnóstico / Causa Raíz (del intento revertido)
Antes de los ajustes finales de pulido se presentaban cinco fricciones visuales y estructurales principales en [`dashboard/control.html`](file:///opt/genesispro/dashboard/control.html):
1. **Conflicto de rejilla e inline styles en selector de cámaras (`S24`):** La barra `#camSwitcherButtons` recibía `style.display = 'flex'` directamente desde JS, anulando las reglas CSS `@media (max-width: 1023px)` pensadas para compactar el selector en cuadrícula de 2 columnas.
2. **Desalineación y traslapes en cockpit desktop Dual Ring (`1440×950`):** El bloque `.tactical-matchup-dock` competía horizontalmente entre los slots Rojo/Verde y los botones de despacho a Anillo 1 / Anillo 2; a su vez, Anillo 1 y Anillo 2 presentaban etiquetas redundantes/largas y relleno de tabla `#col-cotejo` ancho que comprimía la columna `ACCIONES`.
3. **Saturación en cabecera de monitores y resumen de pelea en modo Dual:** Textos largos (`🏛️ CÁMARA 1 · A1`, `⚡ CÁMARA 2 · A2`, etiqueta `.ring-chrono-label` duplicada sobre el cronómetro y fuentes holgadas en `.dual-mode .ring-fight-summary-*`) reducían el margen visual en barras estrechas.
4. **Fragmentación estética de modales y cierre parcial por `Escape`:** Varios modales mezclaban fondos opacos/azulados (`#0f172a`), diálogos `<dialog>` sin clase unificada, `z-index` insuficiente en `#kardexModal` o ausencia de `#alternoChooser` en el manejador `Escape`.
5. **Requerimiento de equilibrio por breakpoint en `.main-grid`:** Al tener `.main-grid` una declaración `!important` previa en `@media (min-width: 1024px)`, el ajuste específico de dos anillos para pantallas amplias necesitaba explicitarse en `@media (min-width: 1200px)` con precedencia adecuada para repartir espacio entre cabinas y panel de cotejo.

---

### 3. 🛠️ Archivos y Componentes Modificados (REVERTIDOS a `7358721`)
- **`/opt/genesispro/dashboard/control.html`**:
  - Restaurado exactamente al contenido de `7358721` (`5d6ca6c`) tras la solicitud de reversión del usuario (`git diff 7358721 -- dashboard/control.html` vacío).

---

### 4. 💡 El «Por Qué» de las Decisiones
- Se privilegió revertir de inmediato a un estado estable conocido antes de proponer una nueva dirección visual basada en el feedback del usuario (evitar simplemente reescalar tamaños/huecos en `100vh` sobre el mismo layout recargado).

---

### 5. 🛑 Qué se debe CUIDAR / Qué NO se debe volver a tocar
- No volver a introducir distribución `100vh` con `space-between`/huecos vacíos ni cajas con bordes pesados repetitivos sin acordar primero la dirección visual con Eduardo (por ejemplo, definiendo un prototipo o referencia visual real antes de tocar producción).

---

### 6. ✅ Pruebas y Verificación Realizadas (tras la reversión)
- [x] `git checkout 7358721 -- dashboard/control.html`: sin diferencias contra el commit previo `7358721` (`5d6ca6c`).
- [x] Validación sintáctica JS (`node` + `vm.Script`) sobre `dashboard/control.html` restaurado y verificación de carga en vivo en `https://genesispro.vip/palenque/control`.
