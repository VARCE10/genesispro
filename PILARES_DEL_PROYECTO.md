# 🏛️ PILARES_DEL_PROYECTO.md — Los 7 Pilares de GenesisPro Palenque Live

> Este documento detalla la filosofía de diseño, las especificaciones técnicas y los fundamentos de negocio sobre los que está construida la plataforma **GenesisPro**.

---

## 🏛️ PILAR 1: Streaming WebRTC de Ultra Baja Latencia (~140ms) y Multicámara

### 1. El Desafío de la Latencia en Apuestas en Vivo
En un palenque real, los gallos pelean a una velocidad vertiginosa; las navajas cortan en milisegundos y las posturas se cantan a gritos antes de cerrar puertas. Un streaming tradicional (HLS o DASH con 6 a 15 segundos de retraso) es **completamente inútil** para apostar en vivo porque los apostadores en el palenque tendrían ventaja sobre los remotos (*sportsbook front-running*).

### 2. La Solución: OvenMediaEngine (OME) + WebRTC
GenesisPro implementa una arquitectura WebRTC nativa de sub-segundo:
* **Ingesta**: Los celulares de los camarógrafos en el redondel transmiten utilizando el protocolo **SRT (Secure Reliable Transport)** hacia el puerto UDP `9999` del servidor, ofreciendo corrección de errores por paquetes perdidos y baja sobrecarga.
* **Transcodificación / Empaquetado**: OME (`genesispro-ome`) procesa el flujo en memoria sin transcodificación pesada de video (passthrough H.264/Opus), manteniendo el retardo por debajo de los 140 milisegundos.
* **Entrega**: El reproductor en el navegador del apostador y en la mesa del juez negocia un canal WebRTC mediante WebSocket signaling (`wss://live.genesispro.vip/ws/live/*`).

### 3. Nombramiento de Señales y Soporte Multicámara
* **Anillo 1 (Principal)**: Identificador `anillo1` (`default/live/anillo1`).
* **Anillo 2 (Multiruedo / Alargue)**: Identificador `anillo2` (`default/live/anillo2`).
* **PiP Inteligente en el Cliente**: En [live.html](file:///opt/genesispro/dashboard/live.html), si ambas cámaras transmiten simultáneamente, el apostador dispone de Picture-in-Picture (PiP) para alternar cuál anillo ve en pantalla completa en 1 clic.

### 4. Parámetros Críticos de Ingesta SRT en Larix Broadcaster
* **Latencia SRT (`Latency: 200ms`)**: Define la ventana de colchón ARQ (Automatic Repeat reQuest). Si se pierden paquetes por radioenlace (red celular 4G/5G de palenque o saturación Wi-Fi), el protocolo SRT los retransmite en <200ms sin congelar la imagen ni superar el umbral humano de apuestas en vivo. En redes de fibra directa en el redondel se puede afinar a `120ms`.
* **Contraseña (`Passphrase: VACÍO / EN BLANCO`)**: OME enruta y valida la señal exclusivamente a través del parámetro `streamid` (`default/live/anillo1` o `anillo2`). No tiene capa de encriptación por contraseña previa configurada; ingresar cualquier valor en `Passphrase` provoca el rechazo inmediato del handshake (`SRT_ECONNREJ`).

---

## 🏛️ PILAR 2: Motor de Apuestas P2P (Peer-to-Peer) y Liquidación "Forma A"

### 1. Modelo P2P (Bolsa de Apuestas)
En GenesisPro los apostadores no juegan "contra la casa" (como en un casino o sportsbook convencional), sino que **juegan unos contra otros**:
* Un apostador rojo busca a un apostador verde.
* La casa no corre riesgo de desbalance financiero ni quiebra; actúa como árbitro imparcial y custodio de la garantía.

### 2. Tipos de Momio Oficiales del Palenque Mexicano
1. **Parejo ($1 a $1)**: El ganador cobra el 100% de lo apostado por su contraparte (menos comisión).
2. **Doy 80**: El apostador arriesga $1,000 para ganar $800.
3. **Agarro 80**: El apostador arriesga $800 para ganar $1,000.
El motor de calce empareja automáticamente las posturas complementarias:
$$\text{Doy 80 (Rojo)} \longleftrightarrow \text{Agarro 80 (Verde)}$$

### 3. La Regla de Oro: Liquidación Forma A
* **Comisión de la Casa**: Exactamente el **10.00%** retenido **únicamente sobre la ganancia neta** del folio ganador.
* **Fórmula de Cobro**:
  $$\text{Pago Ganador} = \text{Monto Apostado} + (\text{Premio Bruto} \times 0.90)$$
  $$\text{Comisión Casa} = \text{Premio Bruto} \times 0.10$$
* **Empate (Tabla)**: Los gallos hacen tabla (tiempo agotado o sin combate). **Reembolso automático del 100%** de los saldos retenidos. La casa cobra **$0.00**.
* **Pelea Cancelada/Anulada**: Falla técnica, corte de luz o incidente en el redondel. **Reembolso automático del 100%**. La casa cobra **$0.00**.

---

## 🏛️ PILAR 3: Multiruedo y Ruedo Tradicional (El Switch Maestro)

### 1. La Realidad Física de los Palenques
En las ferias y palenques de México conviven dos realidades:
* **Palenque Tradicional (1 Anillo)**: Un redondel central con una sola pelea a la vez.
* **Palenque Multiruedo (2 Anillos)**: Ruedo principal (3/4) para peleas estelares y anillo secundario (1/4) para cambio de navaja o alargues de tiempo, corriendo dos peleas simultáneas para agilizar el derby.

### 2. El Switch Maestro en la Mesa de Control
Ubicado en [control.html](file:///opt/genesispro/dashboard/control.html):
* `[ 🏟️ 1 Anillo (Tradicional) ]`: Mantiene una pantalla despejada con 1 monitor de retorno.
* `[ ⚡ 2 Anillos (Multiruedo) ]`: Ajusta el dashboard en **dos cabinas simétricas e independientes** una al lado de la otra, cada una con su propio video, cronómetro y botones de resultado.

### 3. Preservación del Combate en Traspasos
Cuando una pelea se mueve de Anillo 1 a Anillo 2 (`POST /admin/peleas/:id/mover-anillo`):
* **El tiempo del cronómetro no se resetea ni se pausa**.
* Si las apuestas estaban abiertas, se cierran automáticamente (se canta ¡PUERTAS!) para amarrar la jugada.
* El Anillo 1 queda libre de inmediato para cargar el siguiente cotejo del programa.

---

## 🏛️ PILAR 4: Seguridad Anti-Piratería y Sesión Única por Folio

### 1. El Problema de la Retransmisión Pirata
Un usuario malintencionado compra acceso con un Folio y retransmite la señal en grupos de Facebook o WhatsApp, o comparte su usuario con 50 amigos para que vean la señal gratis sin aportar al pozo del palenque.

### 2. Las Tres Barreras de Defensa de GenesisPro
1. **Tokenización Criptográfica de Señal (Single-Use Nonces)**:
   * Cada conexión WebRTC requiere un nonce emitido por el backend con expiración de 25 segundos (`/stream-token`). El enlace no puede compartirse públicamente.
2. **Marca de Agua Forense Individual (Dynamic Watermarking)**:
   * Sobre el lienzo del video se dibuja de forma discreta y en movimiento aleatorio el `#Folio` del usuario registrado. Si alguien graba la pantalla, su folio queda grabado de forma indeleble.
3. **Sesión Única Estricta por Folio con Expulsión Concurrente**:
   * Si el Folio `35801` inicia sesión en su teléfono mientras tenía la computadora encendida:
     1. El backend invalida el token previo en base de datos.
     2. Se emite por WebSocket el evento `session_kicked`.
     3. La pantalla de la computadora se bloquea de inmediato desplegando el modal `#sessionKickedModal`.
     4. La señal de video se congela al instante.

---

## 🏛️ PILAR 5: Mesa del Juez, Cotejo Inteligente y Reversión de Sentencias

### 1. Hoja de Cotejo Masiva y Flexible
* **Carga Masiva con Visión Artificial (IA)**: El operador sube una foto de la libreta del juez o de la hoja impresa, y el backend extrae automáticamente los partidos, pesos y número de pelea.
* **Carga por Excel y Texto**: Importación directa de listas de cotejo.
* **Saltar Orden**: Si un partido tiene sus gallos retrasándose en el ennavajado, el juez puede alterar el orden o subir una pelea específica sin romper el correlativo general.

### 2. Candados Operativos de Integridad
* **Prohibido Iniciar Combate con Apuestas Abiertas**: El botón `▶ Iniciar` del cronómetro se bloquea hasta cantar ¡PUERTAS!.
* **Prohibido Abrir Apuestas en Pelea en Combate**: Una vez que el cronómetro corrió (`tiempo > 0`), queda prohibido reabrir posturas.

### 3. Reversión Auditada de Sentencias
Si un juez comete un error al declarar ganador o surge una reclamación reglamentaria:
* El botón `[ ⚠️ Corregir Sentencia ]` en [control.html](file:///opt/genesispro/dashboard/control.html):
  1. Revierte los premios acreditados a los ganadores (restituyendo sus saldos anteriores).
  2. Reintegra el saldo retenido a todos los apostadores.
  3. Descuenta los puntos otorgados en la tabla del Derby.
  4. Devuelve la pelea a estado `cerrada` en el ruedo para permitir dictar el fallo correcto.

---

## 🏛️ PILAR 6: Ventana de Caja BBVA, Contabilidad Inmutable y Kardex por Folio

### 1. Ventana de Operaciones Financieras
Para evitar fraudes durante el evento:
* **Fase 1: Recepción de Depósitos**: Ventana abierta para recargas vía SPEI a la cuenta BBVA.
* **Hora Límite de Depósitos**: Cumplida la hora fijada, los depósitos se cierran automáticamente.
* **Fase 2: Cierre de Transmisión y Retiros 24 Horas**: Finalizado el evento, se habilitan las solicitudes de retiro con plazo de transferencia de hasta 24 horas hábiles vía SPEI.

### 2. Libro Contable Inmutable (`lb_transacciones`)
Cada movimiento de saldo (recarga, postura cazada, cobro de premio, comisión de casa, reembolso de tabla o retiro) genera un registro inmutable con:
* `saldo_anterior`
* `monto` (positivo o negativo)
* `saldo_nuevo`
* `referencia`
El modal `#kardexModal` permite auditar el historial de cualquier folio al 100%.

---

## 🏛️ PILAR 7: Infraestructura Cloud, Dockerización, Red y Topología de Servidores

```
[ Camarógrafo iPhone / Android ]
        │  (SRT UDP 9999 / RTMP TCP 1935)
        ▼
[ Host VPS 147.93.181.75 ]
        │
        ├── [ genesispro-nginx ] (Puertos 80, 443, 8443) ── SSL Let's Encrypt / Cloudflare
        │         ├── /palenque/live    ──> /opt/genesispro/dashboard/live.html
        │         ├── /palenque/control ──> /opt/genesispro/dashboard/control.html
        │         ├── /api/v1/*         ──> genesispro-api:3000
        │         └── /ws/live/*        ──> genesispro-ome:3333/3334 (WebSocket Signaling)
        │
        ├── [ genesispro-api ] (Node.js 24 Express)
        │         ├── Autenticación de operadores: cookie segura y permisos por rol
        │         ├── WebSocket Server P2P (/ws)
        │         └── Conexión pg Pool ──> genesispro-db:5432
        │
        ├── [ genesispro-ome ] (OvenMediaEngine)
        │         ├── Ingesta SRT: 9999 UDP
        │         ├── Ingesta RTMP: 1935 TCP
        │         └── Salida WebRTC: 3333/3334 TCP, 4000-4005 UDP
        │
        └── [ genesispro-db ] (PostgreSQL 15 Alpine)
                  └── Base de datos genesispro_db
```


## Seguridad operativa actual

La clave antigua de administración no autoriza operaciones. Caja requiere sesión de operador y aplica controles por rol, reautenticación y trazabilidad; ver SEGURIDAD_Y_AVANCES.md y SEGURIDAD_CAJA.md. La configuración actual de Larix sin passphrase se conserva hasta coordinar el cambio de ingesta; el streamid identifica la cámara y no equivale a una contraseña secreta.
