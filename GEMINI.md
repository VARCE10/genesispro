# 🤖 GEMINI.md — Memoria Maestra y Reglas de Desarrollo para GenesisPro

> **DOCUMENTO DE REGLAS PERMANENTES PARA ANTIGRAVITY / ASISTENTES IA**  
> Este archivo define el contexto operativo, las 4 fracciones moleculares del sistema, la arquitectura técnica y las **Reglas de Oro Inmutables** de GenesisPro. Siempre debe respetarse en cada sesión de trabajo.

---

## 🏛️ 1. Las 4 Fracciones Moleculares de GenesisPro

GenesisPro no es un solo script; es un ecosistema de alta disponibilidad compuesto por 4 áreas bien delimitadas:

```
┌────────────────────────────────────────────────────────────────────────┐
│                        GENESISPRO ECOSISTEMA                           │
├────────────────────┬───────────────────┬───────────────────────────────┤
│ 1. CORE & FINANZAS │ 2. APP CRIADERO   │ 3. PALENQUE (GALLOS)          │
│ • Monedero Unif.   │ • Aves y Salud    │ • WebRTC Sub-150ms            │
│ • SPEI / BBVA / P2P│ • Genealogía      │ • P2P (Parejo / Doy / Agarro) │
│ • PostgreSQL / OME │ • SaaS / Stripe   │ • Cockpit Juez / Multiruedo   │
│ • Nginx / Docker   │ • PWA / Android   │ • Bot de Apuestas WhatsApp    │
├────────────────────┴───────────────────┴───────────────────────────────┤
│ 4. CARRERAS (CABALLOS)                                                 │
│ • Carril / Parejeras P2P (Forma A 10%)                                 │
│ • Cuadras, Caballos, Jinetes, Distancia (Varas / Yardas)               │
│ • Photo-Finish HD / Telemetría y Cronometraje de Precisión             │
└────────────────────────────────────────────────────────────────────────┘
```

### 1.1 Core, Infraestructura y Monedero Unificado
* **Monedero Único (`lb_usuarios`):** Cada apostador se identifica con su `#Folio` único. El saldo disponible se comparte entre Palenque y Carreras.
* **Libro Contable Inmutable (`lb_transacciones`):** Todo movimiento de dinero (recarga, postura amarrada, cobro de premio, comisión, reembolso, retiro) genera un registro auditado con `saldo_anterior`, `monto` y `saldo_nuevo`.
* **Cajero y Retiros (`/palenque/caja`):** Validación de recargas SPEI BBVA y dispersión de retiros con ventana operativa de 24 horas.

### 1.2 La App (Gestión de Criadero y Gallera)
* **Gestión Zootécnica:** Inventario de ejemplares, peso, anillado, placas (`/api/v1/aves`), vacunación y salud (`/api/v1/salud`), nutrición y fórmulas (`/api/v1/alimentacion`).
* **Genealogía y Semillas:** Árbol genealógico y líneas de sangre (`/api/v1/semillas`, `/api/v1/genesis`).
* **SaaS y Asistente:** Cobro de membresías Stripe (`/api/v1/subscriptions`) y asistente conversacional avícola (`/api/v1/assistant`).

### 1.3 Palenque (Peleas de Gallos en Vivo)
* **Motor en Tiempo Real:** [`backend/src/routes/liveBetting.js`](file:///opt/genesispro/backend/src/routes/liveBetting.js).
* **Streaming WebRTC:** Señal a ~140ms vía OvenMediaEngine (`genesispro-ome`). Ingesta por SRT puerto UDP `9999`.
* **Apostador (`/palenque/live`):** Video en vivo, libro de apuestas P2P en tiempo real, chat, modo PiP y split-screen dinámico.
* **Mesa de Control (`/palenque/control`):** Consola para el Juez con cronómetro, cambio de navajas (2m), levantada por observación y switch maestro Multiruedo (Anillo Principal y Alterno).
* **WhatsApp Bot (`whatsapp-bot/`):** Consulta de saldos y apuestas vía mensajería instantánea.

### 1.4 Carreras (Carriles y Parejeras de Caballos)
* **Motor Ecuestre:** [`backend/src/routes/liveHorsesRoutes.js`](file:///opt/genesispro/backend/src/routes/liveHorsesRoutes.js) montado en `/api/v1/carreras`.
* **Mecánica:** Cuadras, Caballos, Jinetes, distancias en varas/yardas, libro de órdenes P2P Forma A y Photo-Finish auditado en `/carreras/live` y `/carreras/control`.

---

## 🔒 2. Las 7 Reglas de Oro Inmutables (Seguridad y Finanzas)

1. **Liquidación "Forma A" (10% sobre ganancia neta):**
   * La casa cobra estrictamente el **10.00% de comisión** sobre la **utilidad neta** del folio ganador.
   * Fórmula: $\text{Premio Neto} = \text{Monto Apostado} + (\text{Ganancia Bruta} \times 0.90)$.
   * **Empates (Tablas) o Peleas/Carreras Canceladas:** Reembolso automático del **100%**. La casa cobra **$0.00**.
2. **Candado Estricto de Apuestas en Combate:**
   * Prohibido abrir apuestas si la pelea o carrera tiene `tiempo_segundos > 0`, `cronometro_estado === 'corriendo'` o `estado === 'en_combate'`.
3. **Bloqueo del Cronómetro con Apuestas Abiertas:**
   * No se puede iniciar el cronómetro si el evento tiene apuestas abiertas (`estado === 'abierta'`). Primero se debe cantar ¡PUERTAS! (Cerrar Apuestas).
4. **Preservación del Combate en Traspaso de Anillo:**
   * Al mover una pelea de Anillo 1 (Principal) a Anillo 2 (Alterno), el tiempo transcurrido exacto del combate se mantiene. Si había apuestas abiertas, se cierran automáticamente.
5. **Sesión Única Estricta por Folio (Anti-Retransmisión Pirata):**
   * Un usuario solo puede tener un `session_token` activo. Si inicia sesión en un segundo dispositivo, la sesión anterior recibe `session_kicked` y el video se congela inmediatamente.
   * Marca de agua forense dinámica con el `#Folio` sobre el video.
6. **Cero ORMs — Solo SQL Puro Parametrizado:**
   * Todas las consultas en PostgreSQL deben ser nativas con el driver `pg` usando parámetros `$1, $2` dentro de transacciones ACID (`BEGIN ... COMMIT / ROLLBACK`) con bloqueos `FOR UPDATE` donde haya dinero involucrado.
7. **Preservación de Secretos y Backups:**
   * NUNCA hardcodear contraseñas, tokens de API ni variables maestras en archivos públicos o commits.
   * Siempre verificar que los archivos `.env`, `.mcp.json`, `auth_info/` y backups estén ignorados por Git.

---

## 🐳 3. Mapa de Contenedores y Puertos (VPS 147.93.181.75)

| Contenedor | Imagen / Servicio | Puertos / Protocolos | Función Principal |
|---|---|---|---|
| `genesispro-nginx` | Nginx Alpine | `80/tcp`, `443/tcp`, `8443/tcp` | Proxy inverso SSL, WebSockets y protección de URLs |
| `genesispro-api` | Node.js 24 Alpine | `3000/tcp` (interno) | Backend Express, APIs y WebSocket Server |
| `genesispro-ome` | OvenMediaEngine | `9999/udp` (SRT), `1935/tcp` (RTMP), `3333-3334/tcp` (WebRTC) | Servidor de streaming ultra baja latencia (~140ms) |
| `genesispro-db` | PostgreSQL 15 Alpine | `127.0.0.1:5432/tcp` | Base de datos relacional `genesispro_db` |
| `genesispro-whatsapp` | Node.js (Baileys) | `4000/tcp` (interno) | Bot de WhatsApp para apuestas y consultas |
| `genesispro-code` | Code-Server | `8080/tcp` (interno) | Entorno de desarrollo web interno |

---

## 🎥 4. Parámetros Oficiales de Transmisión (Larix Broadcaster)

* **Anillo 1 (Principal):** `srt://live.genesispro.vip:9999?streamid=default/live/anillo1`
* **Anillo 2 (Alterno / Multiruedo):** `srt://live.genesispro.vip:9999?streamid=default/live/anillo2`
* **Modo:** `Caller` (Larix llama al VPS).
* **Latencia SRT:** `200ms` (estándar 4G/5G) ó `120ms` (fibra dedicada).
* **Passphrase:** **TOTALMENTE VACÍA / EN BLANCO** (OME valida por `streamid`).
* **Keyframe Interval:** `1 segundo` (GOP 30 a 30fps).

---

## ⚙️ 5. Flujo Operativo y Buenas Prácticas para Antigravity

Cada vez que se trabaje en el código de GenesisPro, seguir esta secuencia:
1. **Validación previa:** Verificar sintaxis JavaScript antes de reiniciar servicios:
   ```bash
   node --check backend/src/routes/liveBetting.js
   ```
2. **Reinicio de la API:**
   ```bash
   docker restart genesispro-api
   ```
3. **Comprobación de salud:**
   ```bash
   docker ps --filter "name=genesispro-api" --format "{{.Names}}: {{.Status}}"
   curl -k -I -H "Host: api.genesispro.vip" https://127.0.0.1/health
   ```
4. **Respaldo rápido de Base de Datos:**
   ```bash
   /opt/genesispro/scripts/backup-db.sh
   ```
5. **Idioma:** Todas las explicaciones, mensajes y comentarios de código deben ser en **español**, de forma profesional y concisa.
