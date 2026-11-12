# Misión Codex: Rediseño Dark Executive y Optimización S24 de la Mesa de Control de Carril (`dashboard/carril/control.html`)

Codex, siguiendo con rigor el protocolo inmutable de `CODEX.md` y las directivas de GenesisPro, vas a trabajar en la rama ya creada:
`codex/redesign-carril-control`

---

## CONTEXTO DE OPERACIÓN
- **Módulo**: Carreras parejeras de caballos (Carril).
- **Archivo a Modificar**: `dashboard/carril/control.html`.
- **Dispositivo Primario**: Samsung Galaxy S24 táctil. La transmisión corre en segundo plano desde el celular o antena en meta, y el juez opera la carrera desde la pantalla de su teléfono.

---

## REGLAS TÉCNICAS OBLIGATORIAS (INTOCABLES)
1. **Preservar el 100% de los `id` de elementos DOM**:
   - `#ctrlCarreraNum`, `#ctrlCarreraNombre`, `#ctrlDistancia`, `#ctrlVentaja`, `#ctrlEventoNombre`
   - `#ctrlBadgeEstado`, `#ctrlCronometro`
   - `#btnCamAngleMeta`, `#btnCamAnglePartideros`, `#judgeLiveBadge`, `#judgeLiveDot`, `#judgeLiveText`, `#judgeLatencyText`, `#btnJudgeAudio`, `#judgeAudioIcon`
   - `#judgeVideoWrap`, `#judgeVideo`, `#judgeVideoPoster`, `#judgePosterMsg`, `#hudJudgeCamTag`
   - `#c1CuadraTxt`, `#c1NombreTxt`, `#c1JineteTxt`, `#c1ColorTxt`, `#c1MontoBolsa`
   - `#c2CuadraTxt`, `#c2NombreTxt`, `#c2JineteTxt`, `#c2ColorTxt`, `#c2MontoBolsa`
   - `#tabBtnApuestas`, `#badgeCazadasCount`, `#tabBtnCarreras`, `#tabBtnCuadras`
   - Modales: `#modalFotoFinish`, `#modalLiquidar`, `#modalNuevaCarrera`, `#modalNuevaCuadra`, `#modalNuevoCaballo`, `#modalOperatorAuth`, `#modalLarix`, `#modalZoomQR`.
   - Elementos de WebSocket y conteo: `#wsBadge`, `#wsDot`, `#wsText`, `#viewersCount`.
2. **Prohibido tocar lógica de base de datos, liquidación Forma A (10%) ni alterar endpoints backend**.
3. **Frontend autocontenido en Vanilla JS y Tailwind/CSS limpio**.

---

## TAREAS QUIRÚRGICAS A REALIZAR EN `dashboard/carril/control.html`

### 1. Cabecera Ejecutiva Sobria (`<header>`)
- Convierte la cabecera en una barra ejecutiva limpia alineada con el estándar de Palenque:
  - **Izquierda**: Logo GenesisPro Carril + Identificador `CARRIL CONTROL` + Estado de la carrera activa (`#ctrlCarreraNum`, `#ctrlCarreraNombre`).
  - **Centro**: Live Ticker sutil WebRTC (`#wsBadge`, `#judgeLiveBadge`, `#viewersCount`).
  - **Derecha**: Acciones rápidas esenciales:
    1. `📺 Ver /carril/live` (enlace al apostador).
    2. `🔄 Sincronizar` (recarga de datos).
    3. `⚙️ Ajustes / Larix` (abre el modal de Larix o menú).

### 2. Video Monitor con Botón Colapsable `↕ Video`
- En la barra superior del monitor (`#judgeVideoWrap`):
  - Añade un botón sutil `↕ Video` con la función `toggleMonitorCollapseCarril()`:
    Al activarse, oculta temporalmente el elemento de video dejando visible la barra de estatus y latencia.
    Esto permite al juez en su Galaxy S24 tener la secuencia operativa (`¡ARRANCAN!`, `FOTO-FINISH`, `LIQUIDAR`) al 100% en la pantalla de su celular sin tener que deslizar.
  - Al pulsar `↕ Video` nuevamente, el video regresa instantáneamente.

### 3. Cronómetro de Carrera Deportivo (`#ctrlCronometro`)
- Aplica tipografía mono (`JetBrains Mono`, Consolas o monospace) con tamaño de fuente grande y color ámbar brillante/cian.
- Asegura que cuando inicie la carrera, el contador `00:00.00` sea nítido y de alta legibilidad a pleno sol.

### 4. Secuencia Operativa de Pista Táctil (Ergonomía S24)
- Optimiza los 5 botones de pista para el pulgar (mínimo 44px de altura, feedback táctil al presionar):
  - `🟡 1. A PARTIDEROS` (`ejecutarPasoPista('partideros')`)
  - `🟢 2. ABRIR APUESTAS` (`ejecutarPasoPista('abrir')`)
  - `🚩 3. ¡ARRANCAN!` (`ejecutarArrancan()`): Botón central destacado, gradiente rojo fuego de alta visibilidad, pulso sutil y texto claro "Cierre sub-50ms · Reembolsos automáticos · Inicia Cronómetro".
  - `📸 4. FOTO-FINISH` (`abrirModalFotoFinish()`)
  - `🏆 5. LIQUIDAR` (`abrirModalLiquidar()`)

### 5. Tarjetas de Enfrentamiento (Caballo 1 vs Caballo 2)
- Tarjetas con alto contraste táctil:
  - Caballo 1: Amarillo/Oro con `#c1CuadraTxt`, `#c1NombreTxt`, `#c1JineteTxt`, `#c1ColorTxt`, `#c1MontoBolsa`.
  - VS en el centro.
  - Caballo 2: Azul/Cian con `#c2CuadraTxt`, `#c2NombreTxt`, `#c2JineteTxt`, `#c2ColorTxt`, `#c2MontoBolsa`.

---

## ENTREGABLES
1. Presenta el diff de cambios.
2. Aplica las mejoras directamente en `dashboard/carril/control.html`.
3. Valida que no haya errores de sintaxis en los scripts con `node -e`.
