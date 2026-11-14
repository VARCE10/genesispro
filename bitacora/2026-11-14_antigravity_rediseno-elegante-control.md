# 📋 Rediseño Elegante "Palenque Dark Velvet" de `dashboard/control.html` (PC + Samsung S24)
> **Fecha:** 2026-11-14  
> **Agente / Autor:** Antigravity (Google DeepMind)  
> **Estado:** COMPLETADO (pendiente de revisión final por Claude)  
> **Encargo origen:** [`2026-11-14_claude_encargo-a-antigravity-rediseno-control.md`](./2026-11-14_claude_encargo-a-antigravity-rediseno-control.md)

---

### 1. 🎯 Solicitud del Usuario y Alcance del Encargo
El usuario (Eduardo) solicitó mejorar integralmente el diseño visual de [`dashboard/control.html`](file:///opt/genesispro/dashboard/control.html) («la consola del juez», en vivo en `https://genesispro.vip/palenque/control`) bajo una estética más elegante y sobria (**Palenque Dark Velvet**), siguiendo el encargo coordinado con Claude y su contrapropuesta aprobada (Sección 4.1 del encargo):
- Desktop (`1440×950`) tipo cockpit `100vh` sin scrollbars internos innecesarios en cabinas, manteniendo ambos monitores de juez `16:9 >= 190px` y Anillo 2 100% despejado y simétrico frente a Anillo 1.
- Móvil Samsung Galaxy S24 (`412×915`) sin desborde horizontal, con el video por encima de los controles (`order: 0` sobre `order: 1`), selector de cámaras compacto en 2 columnas y botones táctiles principales cómodos (`>= 48–52px`).
- Unificación visual coherente de ~18 modales + 3 `<dialog>` nativos (`backdrop-filter`, encabezados, botón de cierre neutro `.btn-modal-close`, tecla `Escape`), conservando intactos todos los IDs, `onclick`, drag-and-drop de cotejo/tarjetas, tabuladores, atajos de teclado, `MODO TEST`, léxico mexicano y sin tocar infraestructura ni restaurar Prueba Privada / `#modalAccesoSSH`.

---

### 2. 🔍 Diagnóstico / Causa Raíz
Antes de los ajustes finales de pulido se presentaban cinco fricciones visuales y estructurales principales en [`dashboard/control.html`](file:///opt/genesispro/dashboard/control.html):
1. **Conflicto de rejilla e inline styles en selector de cámaras (`S24`):** La barra `#camSwitcherButtons` recibía `style.display = 'flex'` directamente desde JS, anulando las reglas CSS `@media (max-width: 1023px)` pensadas para compactar el selector en cuadrícula de 2 columnas.
2. **Desalineación y traslapes en cockpit desktop Dual Ring (`1440×950`):** El bloque `.tactical-matchup-dock` competía horizontalmente entre los slots Rojo/Verde y los botones de despacho a Anillo 1 / Anillo 2; a su vez, Anillo 1 y Anillo 2 presentaban etiquetas redundantes/largas y relleno de tabla `#col-cotejo` ancho que comprimía la columna `ACCIONES`.
3. **Saturación en cabecera de monitores y resumen de pelea en modo Dual:** Textos largos (`🏛️ CÁMARA 1 · A1`, `⚡ CÁMARA 2 · A2`, etiqueta `.ring-chrono-label` duplicada sobre el cronómetro y fuentes holgadas en `.dual-mode .ring-fight-summary-*`) reducían el margen visual en barras estrechas.
4. **Fragmentación estética de modales y cierre parcial por `Escape`:** Varios modales mezclaban fondos opacos/azulados (`#0f172a`), diálogos `<dialog>` sin clase unificada, `z-index` insuficiente en `#kardexModal` o ausencia de `#alternoChooser` en el manejador `Escape`.
5. **Requerimiento de equilibrio por breakpoint en `.main-grid`:** Al tener `.main-grid` una declaración `!important` previa en `@media (min-width: 1024px)`, el ajuste específico de dos anillos para pantallas amplias necesitaba explicitarse en `@media (min-width: 1200px)` con precedencia adecuada para repartir espacio entre cabinas y panel de cotejo.

---

### 3. 🛠️ Archivos y Componentes Modificados
Único archivo de aplicación modificado (cero cambios en infraestructura, Nginx, Docker o `.env`):
- **`/opt/genesispro/dashboard/control.html`**:
  - **Tema consolidado `<style id="palenque-dark-velvet-theme">` (línea ~14 y bloque CSS `544–1995`):**
    - Paleta dark velvet unificada (superficies carbón/vino/esmeralda/oro sobrio, eliminación de tonos azul marino `#0f172a`).
    - `.header-derby-select` acotado (`max-width: clamp(175px, 19vw, 255px)`) con el botón de engrane alineado en la misma fila.
    - Cockpit desktop `@media (min-width: 1024px)` y `@media (min-width: 1200px)` (`body:not(.device-mobile).has-dual-rings .main-grid { grid-template-columns: minmax(0, 1.66fr) minmax(380px, 0.92fr) !important; }`).
    - `.tactical-matchup-dock` reorganizado en `grid-template-columns: 1fr` (líneas `1792`, `1993`, `2704`) para renderizar `[Rojo | VS | Verde]` limpiamente encima de `[Abrir apuestas + Pasar a Anillo 1 / 2]` sin solapes.
    - Compactación de tabla `#col-cotejo` (`padding: 6px 5px; font-size: 11.5px`) para evitar recorte horizontal de `ACCIONES`, ajuste de `.judge-monitor-header`, ocultamiento de `.ring-chrono-label` en `.dual-mode` y compactación en `.dual-mode .ring-fight-summary-*`.
    - Ajustes responsivos `@media (max-width: 1023px)` para S24 (`412×915`): header/nav compactos, selector de cámara en 2 columnas sobre una fila, video `order: 0` sobre controles `order: 1`, y altura táctil amplia en `.btn-judge-big` / `.btn-win-*`.
  - **Markup HTML y Modales (`1845–3225`, `8778–8809`):**
    - Etiquetas acortadas y simétricas en monitores y banners de Anillo 1 / Anillo 2 (`🏛️ CÁM 1 · A1` en línea `2494`, `⚡ CÁM 2 · A2` en línea `2627`, `🏛️ ANILLO 1 · PRINCIPAL`, `⚡ ANILLO 2 · ALARGUE`, `📺 Cintillo`, `📺 OCULTO`, `➡️ Alterno`) y eliminación de emoji duplicado en `⚡ Cargar Cotejo Masivo (Foto IA / Excel)`.
    - Unificación de backdrops oscuros con desenfoque, títulos con `min-width: 0; overflow-wrap: anywhere;` en `.cockpit-modal-title, .unified-modal-title`, botón neutro `.btn-modal-close` (`white-space: nowrap; flex-shrink: 0`), `#kardexModal` elevado a `z-index: 320` con cierre al hacer clic fuera (`línea 3202`), y 3 `<dialog class="velvet-dialog">` (`#operatorReauthDialog`, `#corregirSentenciaDialog`, `#actionConfirmDialog`, líneas `8778–8809`).
  - **JavaScript de interfaz (`6260–6310`, `7371–7378`, `8675–8764`):**
    - Liberación de estilo en línea en `#camSwitcherButtons` (`camSwitcherBtns.style.display = modo2 ? '' : 'none'` cerca de línea `6260`) para permitir que el grid móvil de 2 columnas surta efecto sin conflictos.
    - Alineación de textos dinámicos en Ring 1 y Ring 2 (`📺 VISIBLE`, `📺 OCULTO`, `➡️ Alterno`, `🟢 ABRIR APUESTAS`, estado Navaja en Anillo 2).
    - Ampliación de cierre por `Escape` incluyendo `#alternoChooser` junto a `.glass-modal-backdrop.active`, `.cockpit-modal-backdrop.active`, `#modalCotejoMasivo`, `#modalCartelQR`, `#kardexModal`, `#modalEditarPelea`, `#lateralDrawer` y modales privados (`7371–7378`, `8675–8705`), preservando intacta la exclusión en `input` / `textarea` / `select` / `isContentEditable` y los atajos `Space`, `A`, `C`, `1`, `2`, `T` (`8707–8763`).

---

### 4. 💡 El «Por Qué» de las Decisiones
- **Conservar clases dinámicas y variables CSS existentes:** Evita regresiones en lógica de estado en vivo (`renderAnillo2`, cronómetros independientes, WebRTC de ambas cámaras) mientras eleva la jerarquía visual de botones críticos, badges y tarjetas.
- **Uso de `''` en lugar de `'flex'` sobre `#camSwitcherButtons`:** Permite que la hoja de estilos controle `display: flex` en escritorio y `display: grid` (2 columnas) en `@media (max-width: 1023px)` sin duplicar detección de viewport en JS.
- **Unificación visual de modales sin reescribir su DOM interno ni librerías:** Garantiza que formularios críticos (Cotejo Masivo IA/Excel, Edición de Pelea, Kardex, Monitor Flotante, Balances Privados y reautenticación de operador) funcionen con cero cambios de handlers ni pérdida de eventos.

---

### 5. 🛑 Qué se debe CUIDAR / Qué NO se debe volver a tocar
- **NO volver a asignar `style.display = 'flex'` por JS en `#camSwitcherButtons`:** Rompería el layout de 2 columnas en teléfonos Samsung S24 (`<= 1023px`).
- **NO reducir la altura de los monitores de video debajo de `190px` en relación `16:9`** ni colocar tarjetas encima del Anillo 2 en desktop.
- **NO quitar `.has-dual-rings` / `!important` en `@media (min-width: 1200px)` sin revisar `@media (min-width: 1024px)`**, ya que la regla base de `.main-grid` usa `!important`.
- **NO modificar la exclusión de inputs (`8707–8711`) en `initCockpitHotkeys()`**, ni reintroducir vistas/modales retirados (`Prueba Privada`, `#modalAccesoSSH`), ni alterar fórmulas de liquidación/apuestas o archivos de infraestructura (`nginx/*`, `docker-compose.yml`, `.env*`, `Dockerfile`).

---

### 6. ✅ Pruebas y Verificación Realizadas (tras la última edición)
- [x] **Verificación de ausencias y atajos por búsqueda (`grep_search` en `/opt/genesispro/dashboard/control.html`):**
  - `Prueba Privada`: 0 coincidencias.
  - `modalAccesoSSH`: 0 coincidencias.
  - `initCockpitHotkeys()` (`8675–8764`): atajos `Escape`, `Space`, `A`, `C`, `1`, `2`, `T` y guardas sobre `input` / `textarea` / `select` / `isContentEditable` confirmados intactos.
- [x] **Validación sintáctica JS (`node` + `vm.Script`):**
  - `Parsed inline scripts: 1` sin errores de sintaxis en el `<script>` embebido de `dashboard/control.html`.
- [x] **Auditoría visual y de layout automatizada en Chromium headless sobre producción (`https://genesispro.vip/palenque/control`) sin errores (`pageErrors: []`, `consoleErrors: []`):**
  - **Desktop `1440×950` (2 Anillos):** `scrollW: 1440 / innerW: 1440` (cero desborde), `headerH: 65`, `gearSameRowAsSelect: true`, `cabinasNoHorizScroll: true`, `cabinasNoVertScroll: true` (`sw: 889, cw: 889, sh: 723, ch: 723`), `tacticalNoOverlap: true` (`slotSizes.vB: 457`, `dispT: 465`), monitores `v1: {w:355, h:200, ratio:1.78}` y `v2: {w:355, h:200, ratio:1.78}`, bases simétricas `a1Bottom: 937` / `a2Bottom: 937`, `modoTestVisible: true`.
  - **Desktop `1440×950` (1 Anillo):** `scrollW: 1440 / innerW: 1440`, `v1: {w:422, h:238, ratio:1.78}`, `a1Bottom: 937`, `tacticalNoOverlap: true`.
  - **Modales + teclado (`Escape`):** `escClosedEventos: true`, `escClosedMonitor: true`, `mEditVisible: true`, `editCloseBtnH: 26`, `editClosedByEsc: true`.
  - **Móvil Galaxy S24 (`412×915`):** `isMobileBody: true`, `scrollW: 412 / innerW: 412`, `noHorizOverflow: true`, `headerH: 75`, `camButtons2ColSameRow: true`, `v1Top: 459`, `v1H: 214`, `v1Bottom: 673`, `v1VisibleAboveFold: true`, `c1Top: 680`, `videoAboveControls: true`, `openBtnH: 81`, `winBtnH: 58`, `winTablaH: 52`.
  - Inspección visual directa de capturas generadas después del último cambio (2 anillos desktop, 1 anillo desktop, modal editar pelea y vista móvil S24) confirmando alineación simétrica, ausencia de traslapes y columna `ACCIONES` completa en Cotejo.
