# Misión Codex: Rediseño Visual Ejecutivo y Optimización S24 de la Mesa de Control (`dashboard/control.html`)

Codex, respetando rigurosamente el protocolo de `CODEX.md` y las reglas inmutables de GenesisPro, vas a trabajar en la rama ya activa:
`codex/redesign-control-panel`

---

## CONTEXTO DE OPERACIÓN Y DISPOSITIVO DEL USUARIO
- **Dispositivo Primario**: Samsung Galaxy S24 (pantalla táctil móvil de alta resolución).
- **Flujo de Trabajo Real**: El usuario transmite la señal en segundo plano desde el mismo celular (vía Larix Broadcaster o WebRTC) y opera la Mesa de Control en primer plano desde la misma pantalla.
- **Laptop**: A un costado como soporte, pero la Mesa debe ser **100% operable y ergonómica con un solo pulgar desde el celular**.

---

## PROBLEMAS DETECTADOS EN LA INTERFAZ ACTUAL
1. **Header saturado y botones repetidos**:
   - Hay 9 botones en fila en la cabecera con estilos en línea caóticos (`Balances`, `Red VIP`, `Caja`, `Larix`, `WhatsApp IA`, `Derbis`, `Cartel QR`, etc.).
   - "Balances" aparece repetido en el header, dos veces en el menú lateral (Drawer) y en accesos rápidos.
   - En móvil (S24), esta cabecera empuja los controles de combate hacia abajo y obliga a hacer scroll incómodo.
2. **Cronómetro y Botones de Fallo**:
   - Los botones de abrir/cerrar apuestas y declarar ganador (`GANÓ ROJO`, `GANÓ VERDE`, `TABLAS`) carecen de una jerarquía visual moderna y elegante tipo "Dark Executive".
3. **Monitor de Retorno**:
   - En el celular, el monitor de video ocupa espacio vertical valioso cuando el usuario está físicamente frente al ruedo. Debe contar con un botón sutil `↕ Video` para colapsar/expandir el video y dejar los controles de combate a la altura natural del pulgar.

---

## REGLAS TÉCNICAS OBLIGATORIAS (INTOCABLES)
1. **Preservar el 100% de los `id` de elementos DOM**:
   - `headerDerbySelector`, `headerDerbyBadgeWrap`, `headerLiveTicker`, `headerActions`, `btnDrawerTrigger`.
   - `kpiViewers`, `deviceIndicator`, `cockpitNavBar`.
   - `btnModo1Anillo`, `btnModo2Anillos`, `btnPrincipal2Cam`, `mobileRingSelector`.
   - `camSwitcherBar`, `camSwitcherButtons`, `btnCamAnillo1`, `btnCamAnillo2`.
   - `ruedoCabinasWrap`, `ruedoCabina1`, `ruedoCabina2`.
   - `judgePlayer`, `judgeVideoPlaceholder`, `judgeVideoStatusText`, `judgeStreamLatencyBadge`.
   - `judgePlayer2`, `judgeVideoPlaceholder2`, `judgeVideoStatusText2`, `judgeStreamLatencyBadge2`.
   - `btnMonitorApuestasA1`, `badgeMonitorCountA1`, `btnMonitorApuestasA2`, `badgeMonitorCountA2`.
   - `cabina1CamAngleSelector`, `cabina2CamAngleSelector`.
   - `btnJudgeAudioMute`, `btnJudgeAudioMute2`.
   - `anillo1Banner`, `anillo1FightBadge`, `anillo1CintilloBadge`, `btnToggleCintillo1`.
   - `activeFightTitle`, `activeFightCazadasSummary`, `activeStateBadge`, `derbyStateBadge`, `derbyQuickActionWrap`.
   - `chronoTime1`, `chronoBadge1`, `btnChronoStart1`, `btnNavaja1`.
   - `activeRojoName`, `activeRojoPts`, `activeRojoBook`.
   - `activeVerdeName`, `activeVerdePts`, `activeVerdeBook`.
   - `btnJudgeOpen`, `btnJudgeClose`.
   - `btnWinRojo`, `btnWinVerde`, `btnWinTabla`.
   - `btnMoverPeleaA2`, `btnCambioNavaja1`.
   - `anillo2Container`, `anillo2Body`, `anillo2StateBadge`, `anillo2CintilloBadge`, `btnToggleCintillo2`.
   - Todos los modales: `modalBalancesPrivados`, `modalRedVip`, `modalGestionEventos`, `modalLarix`, `modalWhatsAppBot`, `modalCartelQR`, `modalCaja`, `modalContabilidad`.
2. **Prohibido tocar lógica financiera de Forma A (10%) ni alterar endpoints backend**.
3. **Frontend autocontenido en Vanilla JS y CSS limpio**.

---

## TAREAS QUIRÚRGICAS A REALIZAR EN `dashboard/control.html`

### 1. Limpieza y Modernización del Header (`<header>`)
- Convierte el header en una barra ejecutiva sobria:
  - **Izquierda**: Logo GenesisPro + Marca `GENESISPRO CONTROL` + Selector de Derby `#headerDerbySelector` limpio con botón `⚙️` para gestionar.
  - **Centro**: Live Ticker sutil (`LIVE WebRTC ~140ms` + espectadores). En pantallas móviles (<=640px) se oculta o compacta para no saturar.
  - **Derecha**: Mantén `#headerActions` con solo 3 botones ejecutivos:
    1. `📺 Ver /live` (enlace al apostador).
    2. `🔄 Sincronizar` (`loadDashboard()`).
    3. `⚙️ Ajustes / Herramientas` (`openLateralDrawer()`).
  - Las herramientas secundarias (`Balances`, `Red VIP`, `Larix`, `Caja`, `WhatsApp`, `Cartel QR`) se retiran del header visible y se agrupan ordenadamente en el menú lateral Drawer (`#lateralDrawer`).
  - *(Para máxima seguridad con scripts legados, mantén un contenedor oculto `style="display:none;"` con los botones anteriores para que ningún selector falle).*

### 2. Depuración del Menú Lateral (Drawer `#lateralDrawer`)
- Elimina los elementos duplicados (como el bloque `drawer-compact-access` que repite Balances y Acciones rápidas).
- Organiza los accesos en 3 grupos claros:
  - **Finanzas y Caja**: Balances confidenciales, Red VIP/Custodia, Caja y monederos, Registro contable y CSV.
  - **Derby y Operación**: Gestión de derbis, Ficha técnica/Reglas, Cartel y QR.
  - **Streaming y Servidor**: Larix Broadcaster, WhatsApp IA, Acceso VPS/SSH, Pantalla del público.

### 3. Rediseño de la Mesa de Combate (`#sec-ruedo`)
- **Marco de Video 16:9 con Botón Colapsar**:
  - Contenedor con borde fino oscuro y controles sutiles en la barra superior del monitor (`🔇 Audio`, `🔄 Rec`, `📡 Larix`).
  - Agrega un botón `↕ Video` que ejecute una función `toggleMonitorCollapse(1)`: al activarse, oculta temporalmente el recuadro `<video>` dejando solo la barra de estado. Esto permite al usuario en su S24 tener los controles de combate al 100% de la pantalla sin scroll mientras ve la pelea físicamente.
- **Cronómetro Digital Deportivo (`.ring-chrono`)**:
  - Tipografía digital mono grande (`JetBrains Mono` o monospace) con tono cian brillante para `#chronoTime1`.
  - Botones táctiles de mínimo 42px de altura: `▶ Iniciar` (verde esmeralda), `⏸️ Pausar` (ámbar), `🔄 00:00` (rojo tenue) y `➡️ Alterno / Navaja`.
- **Enfrentamiento Rojo vs Verde (`.ring-matchup`)**:
  - Tarjeta roja con borde rubí y nombre `#activeRojoName`, puntos `#activeRojoPts` y libro `#activeRojoBook`.
  - Tarjeta verde con borde esmeralda y nombre `#activeVerdeName`, puntos `#activeVerdePts` y libro `#activeVerdeBook`.
- **Gatillos de Apuestas (`.judge-controls-grid`)**:
  - `#btnJudgeOpen`: Verde esmeralda de alto contraste (`🟢 ABRIR APUESTAS`).
  - `#btnJudgeClose`: Ámbar/naranja de alta visibilidad (`🔴 CERRAR APUESTAS`).
- **Botones de Declarar Ganador (`.winner-buttons-grid`)**:
  - `#btnWinRojo`: Rojo vibrante táctil grande (`🔴 GANÓ ROJO`).
  - `#btnWinVerde`: Verde vibrante táctil grande (`🟢 GANÓ VERDE`).
  - `#btnWinTabla`: Botón metálico dorado elegante que abarca el ancho inferior (`⚖️ TABLAS`).
- **Anillo 2 (`#ruedoCabina2`)**:
  - Aplica la misma simetría y calidad visual en Anillo 2 para cuando se active el modo dual.

### 4. Estilos CSS Dark Executive
- Paleta moderna: Fondo base `#060913`, tarjetas `#0f1626` con bordes sutiles `rgba(255,255,255,0.08)` y sombras suaves.
- Media queries optimizadas para móvil (<= 640px) garantizando que ningún botón se solape y el tamaño de toque sea cómodo para el Galaxy S24.

---

## ENTREGABLES REQUERIDOS
1. Presenta el desglose del plan y el diff de cambios.
2. Ejecuta los cambios en `dashboard/control.html`.
3. Valida la sintaxis JS con `node -e` o verificación sin errores de consola.
