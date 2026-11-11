# GenesisPro — Documento Completo para el Master

*Todo lo que necesitas saber sobre este proyecto: quién lo creó, por qué existe, cómo se construyó, qué tiene, qué le falta, y hacia dónde va.*

---

## PARTE 1: EL FUNDADOR Y LA IDEA

### Quién es Eduardo

Carlos Eduardo Valenzuela Romero. De Jalisco, México. Ex-gallero. No programador.

- Crió más de 200 aves de combate
- Hizo selección de 500 pollitos → 80 → 30 para combate
- Participó en derbys, compromisos, octerolas
- Asistió 2 veces a los Intercontinentales de Puerto Vallarta
- Conoce criadores y empresarios de palenques de su municipio
- Tiene empresa de carne deshidratada que vende en palenques locales
- Dejó los gallos hace 6 años por su hijo, pero sigue conectado al ambiente
- **Cada decisión de diseño en GenesisPro viene de experiencia vivida, no de suposiciones**

### La empresa: AURALINK

Eduardo tiene una empresa paraguas llamada AURALINK con 3 proyectos:
- **Tonalli** — SaaS para restaurantes (TypeScript + Prisma, otro stack)
- **Yesswera** — App de delivery integrada con Tonalli
- **GenesisPro** — El proyecto de este VPS

Comparten infraestructura (Stripe cuenta Root, Cloudflare DNS) pero cada proyecto tiene su propio servidor y stack. **Nunca tocar DNS ni config de los otros proyectos.**

### El origen de GenesisPro

Eduardo vio un problema real: los criadores de aves de combate llevan todo en papel o Excel. No hay un sistema integral que cubra la gestión completa — desde la genealogía del ave hasta las finanzas del palenque. Lo que existe en el mercado son apps básicas (cuadernos digitales) o software de escritorio obsoleto.

La idea nació de una necesidad personal: "Si yo hubiera tenido esto cuando criaba, mi operación habría sido otra."

### Cómo empezamos

Eduardo llegó sin saber programar. Ni una línea de código. Las primeras sesiones fueron luchas con:
- VirtualBox que no arrancaba
- Módulos del kernel que cargar
- IPs internas vs públicas
- Expo Go que no conectaba por versiones incompatibles
- Cada sesión era un problema nuevo

Pero Eduardo nunca dijo "no se puede." Su frase fue: **"hazlo y me cuentas."**

Esa frase definió la dinámica: Claude trabajaba, a veces durante horas mientras Eduardo descansaba, y al día siguiente revisaba los avances. Confianza total, sin pedir aprobaciones, sin micro-management.

### Evolución del proyecto

**Fase 1 — El esqueleto (Enero-Febrero 2026)**
- Backend Express + PostgreSQL con auth JWT
- Primeras tablas: usuarios, aves, combates
- App móvil con Expo — formularios básicos de registro de aves
- Docker Compose para PostgreSQL + API
- Primer deploy en Contabo VPS

**Fase 2 — Los módulos (Febrero-Marzo 2026)**
- Salud veterinaria (vacunas, desparasitaciones, tratamientos)
- Alimentación (inventario, dietas, registros)
- Finanzas (transacciones, balance, ROI)
- Genealogía (padre/madre, pedigree PDF, composición genética)
- Estadísticas y analytics dashboard
- Calendario unificado
- Derby (partidos, rondas, ranking)
- Fórmulas personalizadas con ingredientes

**Fase 3 — El palenque digital (Marzo 2026)**
- Eventos con código de acceso
- Cotejo de peleas (rojo vs verde)
- Pesaje con registro
- Streaming en vivo con OvenMediaEngine (RTMP → WebRTC/LLHLS)
- Dashboard vanilla JS para control de eventos
- Chat en vivo durante eventos
- Sistema multi-cámara con director
- Resultados en tiempo real
- Avisos broadcast a asistentes

**Fase 4 — Monetización y empresario (Marzo 2026)**
- Stripe en modo LIVE (pagos reales)
- 3 planes gallero + 3 planes empresario
- Interfaz diferenciada por rol
- Comisiones por referidos (20% mes 1, 3% meses 2-12)
- Admin panel web

**Fase 5 — Inteligencia y seguridad (Marzo 2026)**
- Asistente inteligente (SQL puro, sin IA externa, 10 intents)
- Alertas proactivas (10 reglas de negocio, cron cada 4h)
- Botón flotante draggable en toda la app
- Auditoría de seguridad completa
- Rotación de credenciales (repo estaba público)
- WAF Cloudflare (5 reglas custom)
- Rate limiting triple (Nginx + Express + lockout)
- Push notifications con canales custom

---

## PARTE 2: LA VISIÓN

### ¿Qué es GenesisPro?

Un sistema integral SaaS para la industria gallística mexicana que digitaliza:
- La **gestión del criador**: aves, genealogía, salud, alimentación, combates, estadísticas
- La **operación del empresario**: eventos, cotejo, streaming, finanzas del evento
- La **experiencia del espectador**: ver peleas en vivo, predecir resultados, participar

### ¿Por qué importa?

**No existe competencia real en México.** La investigación de marzo 2026 lo confirma:

| Software | Limitación |
|----------|-----------|
| Control Gallero | Cuaderno digital básico, solo Android |
| La Gallera | Solo crianza, sin eventos ni streaming |
| PalenqueSoft | Solo Windows, solo cotejo, sin app móvil |
| SoftGallos 3 | Solo cotejador, se vende en MercadoLibre |
| Bugarín Live | Apuestas ilegales online, alto riesgo legal |

**GenesisPro es el PRIMER sistema integral gallero + empresario + espectador en una sola plataforma móvil con streaming.** Nadie combina: gestión aves + genealogía + salud + alimentación + fórmulas + estadísticas + eventos + cotejo + streaming + push + derby + finanzas.

### Modelo de negocio

**Filosofía core:**
- Streaming es **gancho** (incluido en planes, no cobrado aparte)
- El empresario es **canal de ventas** (gana comisiones)
- Competir con **valor agregado**, no con precio
- MVP primero, polish después

**Planes Gallero (app móvil):**
| Plan | Precio | Incluye |
|------|--------|---------|
| Básico | Gratis | Registro limitado de aves, ver eventos |
| Pro | $99 MXN/mes | Aves ilimitadas, estadísticas, salud, alimentación |
| Premium | $199 MXN/mes | Todo + genealogía avanzada, pedigree PDF, prioridad |

**Planes Empresario (palenque):**
| Plan | Precio | Incluye |
|------|--------|---------|
| Básico | $799 MXN/mes | 4 eventos/mes, 1 stream 360p |
| Pro | $1,999 MXN/mes | 12 eventos/mes, 2 streams 720p |
| Premium | $2,999 MXN/mes | 30 eventos/mes, 3 streams 1080p, comisiones |

**Comisiones por referido:**
- Cuando un empresario trae usuarios via código de evento:
  - Mes 1: 20% del ingreso neto de la suscripción
  - Meses 2-12: 3% pasivo
  - Mes 13+: $0 (reset, incentiva traer nuevos)

### Mercado objetivo

- **Primario:** 10 estados gallísticos (Jalisco, Aguascalientes, Zacatecas, Michoacán, Guerrero, Oaxaca, Colima, Nayarit, Sinaloa, Sonora)
- **~200 municipios activos**, 30-80 galleros y 2-5 empresarios por municipio
- **Nivel técnico bajo-medio** — la app debe ser intuitiva, sin fricción
- **Zonas rurales** — internet intermitente, modo offline es crítico
- **Primer contacto: Perula, Jalisco — Abril 2026** — empresarios que conocen a Eduardo

### Proyecciones financieras

**Suscripciones solas (10 estados, sin Fantasy):**
| Escenario | Penetración | Mensual |
|-----------|-------------|---------|
| Conservador | 10% | $143,900 MXN (~$7,200 USD) |
| Moderado | 25% | $501,850 MXN (~$25,000 USD) |
| Optimista | 40% | $1,029,760 MXN (~$51,500 USD) |

**Con Fantasy Gallístico (10 municipios):**
- Utilidad neta adicional: $95,900 MXN/mes
- Las predicciones representarían el 85% del ingreso total
- Escalado a 200 municipios: $1,920,000 MXN/mes de utilidad neta

**Costos operativos:** ~$6,000-8,000 MXN/mes (VPS + CDN + soporte)
**Margen neto:** 94-98% — negocio extremadamente escalable

---

## PARTE 3: ARQUITECTURA TÉCNICA

### Stack completo

**Backend (Node.js + Express):**
- Runtime: Node.js >=18.0.0
- Framework: Express.js 4.18
- Base de datos: PostgreSQL 15 (raw SQL con `pg`, SIN ORM)
- Auth: JWT (access + refresh tokens) con bcryptjs
- Pagos: Stripe (modo LIVE)
- Uploads: Multer → filesystem local
- Validación: express-validator
- Seguridad: Helmet + CORS + rate-limit
- Logging: Winston + Morgan
- Monitoring: Sentry
- Cron: node-cron (3 jobs)
- Email: Nodemailer via Resend SMTP
- PDF: PDFKit (pedigree)
- QR: qrcode

**Mobile (React Native + Expo):**
- Framework: React Native 0.81.5
- SDK: Expo 54 (managed workflow, NO ejectar)
- Navegación: Expo Router 6 (file-based)
- Lenguaje: TypeScript 5.9
- Estado: Context API (6 providers) + TanStack React Query
- Persistencia: AsyncStorage
- Notificaciones: expo-notifications (canales custom)
- Video: expo-video + expo-av
- OTA: expo-updates

**Infraestructura:**
- VPS: Contabo (147.93.181.75), Ubuntu 24.04
- Contenedores: Docker Compose (5 servicios: db, api, ome, nginx, certbot)
- Streaming: OvenMediaEngine (RTMP:1935, LLHLS:3333, WebRTC:3334)
- DNS/CDN: Cloudflare (free plan + tunnel)
- Email: Resend.com
- Pagos: Stripe
- Monitoring: Sentry
- WAF: Cloudflare (5 custom rules)

### Estructura del proyecto

```
/opt/genesispro/                    # VPS root
├── backend/
│   └── src/
│       ├── app.js                  # Entry point
│       ├── config/                 # DB pool, logger, Stripe
│       ├── controllers/            # 5 controllers
│       ├── routes/                 # 24 módulos de rutas (150+ endpoints)
│       ├── middleware/             # auth, errorHandler, planLimits, validator
│       ├── cron/                   # dataRetention, healthReminders, smartAlerts
│       ├── migrations/             # SQL secuenciales
│       └── pages/                  # HTML server-rendered
│
├── mobile-rork/                    # App móvil (desarrollo en laptop de Eduardo)
│   ├── app/                        # Pantallas (Expo Router)
│   │   ├── (tabs)/                 # 5 tabs: Home, Aves, Combates, Analytics, Más
│   │   ├── ave/, combate/, salud/, alimentacion/  # Módulos
│   │   ├── palenque/, empresario/  # Eventos y empresario
│   │   └── auth screens            # Login, register, welcome
│   ├── context/                    # 6 Context providers
│   ├── components/                 # AveCard, GenealogyTree, FloatingButton, Streaming
│   ├── services/api.ts             # Cliente API singleton (1142 líneas)
│   ├── types/index.ts              # Interfaces TypeScript
│   └── constants/                  # Colors, theme
│
├── dashboard/index.html            # Panel palenque (vanilla JS, ~87KB)
├── database/                       # 32 migrations SQL (~3350 líneas)
├── nginx/active.conf               # 3 server blocks
├── ome/Server.xml                  # Config OvenMediaEngine
├── docker-compose.yml              # 5 servicios
├── CLAUDE.md                       # Config para Claude Code
└── PRIMARY.md                      # Referencia técnica para agentes
```

### Base de datos — Tablas principales

**CRÍTICO — Nombres reales (en español):**
- La tabla de usuarios se llama `usuarios`, NO `users`
- La columna de password es `password_hash`, NO `password`
- Combates usa `ubicacion` (NO lugar), `peso_combate` (NO peso_pelea)
- Push tokens usa `plataforma` (NO platform), `activo` (NO active)

**Tablas core (~65 tablas):**
```
usuarios, aves, combates, vacunas, desparasitaciones, consultas_veterinarias,
tratamientos, alimentos, registros_alimentacion, dietas, formulas,
formula_ingredientes, transacciones, categorias_transaccion, fotos,
observaciones_gallera, eventos_palenque, peleas, partidos_derby, rondas_derby,
aves_derby, avisos_evento, operadores_evento, streams_evento, chat_mensajes,
apuestas, notificaciones, push_tokens, planes, suscripciones,
suscripciones_empresario, comisiones_empresario, comisiones_resumen,
publicaciones_marketplace, mensajes_marketplace, favoritos_marketplace,
reviews_vendedor, referidos, alertas_asistente, audit_log, api_keys,
rate_limits, backups, refresh_tokens, recordatorios, pagos_evento,
notificaciones_pelea, preferencias_notificacion, codigos_generados...
```

**Patrones SQL:**
- UUIDs como primary keys (`gen_random_uuid()`)
- Timestamps: `created_at`, `updated_at` con `DEFAULT NOW()`
- Soft delete: `deleted_at` timestamp
- Foreign keys con CASCADE/SET NULL según contexto

### 24 Rutas API

```
auth, aves, combates, salud, finanzas, calendario, analytics,
subscriptions, eventos, peleas, apuestas, derby, notifications,
empresario, streaming, chat, finanzasEvento, alimentacion, admin,
formulas, observaciones, assistant, genesis (main entry)
```

### Flujo de streaming en vivo

```
Broadcaster (app WebView)
    → RTMP (puerto 1935)
    → OvenMediaEngine (Docker)
    → LLHLS (puerto 3333) + WebRTC (puerto 3334)
    → Nginx reverse proxy (live.genesispro.vip)
    → Viewers (expo-video ExoPlayer / WebRTC nativo)
```

- WebRTC: sub-segundo de latencia (path primario)
- LLHLS: 3-6 segundos de latencia (fallback)
- Multi-cámara: director elige cuál ven los espectadores
- Calidad limitada por plan del viewer (360p/480p/720p/1080p)

### Modo offline

**Patrón: Hybrid local-first + async sync**
1. Try API primero
2. Si falla → cargar desde AsyncStorage
3. Writes fallidos → queue de sincronización
4. Retry automático cuando hay conexión
5. Usuario ve indicador de "pendiente sync" en Home

Implementado en: SaludContext, AlimentacionContext, api.ts (syncQueue)

### Seguridad implementada

| Capa | Protección |
|------|-----------|
| Cloudflare WAF | 5 reglas custom (SQLi, XSS, path traversal, scanners, geo-challenge) |
| Cloudflare | Rate limit auth: 5 req/10s por IP |
| Nginx | 3 zonas rate limit (auth 3/min, api 10/s, webhook 5/s) |
| Nginx | Bot blocking (sqlmap, nikto, nmap, etc.) |
| Express | Rate limit adicional (5/15min en auth) |
| Express | Account lockout (5 intentos → 15min ban) |
| Helmet | Headers de seguridad en todas las respuestas |
| JWT | Access + refresh token rotation |
| bcryptjs | Salt rounds 12 |
| Multer | Validación MIME type, límite de tamaño |

---

## PARTE 4: MÓDULOS EN DETALLE

### 1. Gestión de Aves (core)
- CRUD completo con paginación y filtros (sexo, estado, búsqueda)
- Genealogía: padre/madre con relaciones recursivas
- Pedigree PDF generado por backend
- Composición genética JSONB (línea, fracción, decimal, vía)
- Fotos con foto_principal
- Marcas de patas y nariz (identificación visual)
- Anillos: metálico, color, código, pata
- Origen: criadero, criador, tipo_adquisición
- Zonas: zona, sub_zona, lote
- Estados: activo, vendido, muerto, retirado (con motivo_baja y fecha_baja)
- QR por ave (futuro: enlace a ficha pública)

### 2. Combates
- Registro con ave, fecha, ubicación, oponente, peso, resultado
- Resultados: victoria, derrota, empate, cancelado
- Tipos de victoria: KO, muerte, descalificación, puntos
- Apuestas: apostado y ganado por combate
- Estadísticas calculadas: victorias, derrotas, %, ROI
- Lesiones asociadas

### 3. Salud Veterinaria (offline-first)
- 4 tipos: vacunas, desparasitaciones, tratamientos, consultas
- Fechas próximas con alertas automáticas
- Cron diario 8AM: notifica vacunas/desparasitaciones próximas
- Flag `recordatorio_silenciado` respetado en alertas
- Persistencia AsyncStorage como fallback

### 4. Alimentación (offline-first)
- Inventario de alimentos (nombre, tipo, cantidad, unidad, precio, vencimiento)
- Registros diarios de alimentación
- Dietas (planes de comida con alimentos JSONB)
- Auto-descuento de inventario al registrar
- Stats: totalAlimentos, bajo stock, registros hoy, gasto mensual

### 5. Fórmulas / Dosis
- CRUD con ingredientes (transaccional)
- Tabla `formulas` + `formula_ingredientes`
- Cada ingrediente: nombre, cantidad, unidad

### 6. Palenque / Eventos
- Crear evento con código de acceso (6 chars alfanuméricos)
- Imagen cartel, GPS (latitud/longitud), costo inscripción
- Dos modos: automático (strict) y manual (flexible)
- Cotejo de peleas: partido rojo vs partido verde
- Pesaje con registro
- Avisos broadcast a asistentes del evento
- Finanzas del evento (ingresos/egresos por pelea)
- Evento finalizado = código bloqueado para público

### 7. Streaming en Vivo
- Broadcast desde la app (WebView WebRTC → OvenMediaEngine)
- Viewer con expo-video (LLHLS) o WebRTC nativo
- Multi-cámara: director elige feed activo
- Calidad por plan (360p basico → 1080p premium)
- Preview timer 5min para usuarios free
- Chat en vivo durante eventos
- Sonidos WAV: inicio de pelea + fanfare resultado

### 8. Derby
- Partidos registrados con aves
- Rondas con resultados
- Ranking por puntos
- Lock de registro una vez iniciado

### 9. Finanzas
- Transacciones (ingreso/egreso) con categorías
- Dashboard: total ingresos, egresos, balance neto
- ROI por ave y general
- Resumen mensual

### 10. Suscripciones (Stripe LIVE)
- Checkout: backend crea session → WebBrowser overlay → pago → webhook
- 4 eventos webhook: checkout.completed, sub.updated, sub.deleted, invoice.failed
- Portal de cliente para gestión
- Auto-transferencia semanal a BBVA
- Planes diferenciados gallero vs empresario
- `express.raw()` para webhook ANTES de `express.json()` en app.js

### 11. Asistente Inteligente
- Botón flotante draggable en TODA la app (GenesisFloatingButton.tsx, 680 líneas)
- Backend: POST /assistant/query con 10 intents de consulta SQL
- Intents: bird_search, genealogy, stats, health, plan, combates, finances, summary, help, alimentacion
- Todo scoped por usuario_id — aislamiento total entre cuentas
- Alertas proactivas: cron cada 4h con 10 reglas de negocio puras
- Badge rojo con count de alertas pendientes
- KB local (58 entries) como fallback si no hay conexión
- **SIN IA externa, cero costos** — decisión explícita de Eduardo

### 12. Push Notifications
- Auto-registro de token al login/register
- Canal Android `fight-alerts`: MAX priority, vibración custom [0, 300, 200, 500, 200, 300]
- Canal `default`: HIGH priority
- Sonido custom por tipo (fight_alert.wav, notification.wav)
- Backend envía push a 8, 5 y 3 peleas de distancia
- Funciona con app cerrada, pantalla apagada, teléfono en bolsillo

### 13. Admin Panel
- URL: https://api.genesispro.vip/admin
- Roles: usuario, empresario, admin
- Gestión de usuarios, asignación de planes empresario
- Dashboard con métricas

### 14. Observaciones de Gallera
- Notas generales por categoría (general, salud, alimentación, combate, crianza, instalaciones)
- CRUD completo, solo para galleros

### 15. Calendario Unificado
- Genera eventos de: combates, nacimientos, salud, ventas
- Color-coded por tipo y resultado
- Helpers: por fecha, por mes

---

## PARTE 5: LO QUE FALTA — PENDIENTES POR BLOQUE

### BLOQUE 1: ABRIL 2026 — OBLIGATORIO (Perula)

| # | Tarea | Estado |
|---|-------|--------|
| A1 | Keyboard avoidance global (16 archivos) | Código listo ✅ |
| A2 | Push notifications auto-register + sonido custom | Código listo ✅ (falta .wav) |
| A3 | Deploy backend al VPS | Completado ✅ |
| A4 | Testing pantalla por pantalla | **PENDIENTE** |
| A5 | Streaming vinculado a código de evento | Código listo ✅ |
| A6 | Suscripción diferenciada por rol | Código listo ✅ |
| A7 | Evento finalizado = código bloqueado | Código listo ✅ |

**Falta hacer:**
1. Archivo .wav para sonido custom de push notifications
2. Deploy de cambios locales acumulados al VPS
3. 4 migrations pendientes en prod: anillos, gallera, plan_limits, alertas_asistente
4. Corregir 3 queries con errores en SmartAlerts (racha combates, aves sin actividad, tratamientos)
5. Corregir 5 bugs Sentry (NODE-9, NODE-2, NODE-7, NODE-6, NODE-5)
6. Testing completo A4 (checklist de CADA pantalla)
7. Build EAS final (88% créditos usados, CERO margen)

**REGLA:** NO hacer build hasta que TODO lo anterior esté verificado.

### BLOQUE 2: Nice-to-have para Abril

| Tarea | Estado |
|-------|--------|
| Campana semáforo de notificaciones | Pendiente |
| Interfaz empresario separada | Código listo ✅ |
| Centro de ayuda actualizado v1.8.4 | Código listo ✅ |
| Observaciones gallera (frontend) | Código listo ✅ |
| Toggle recordatorio_silenciado | Código listo ✅ |

### BLOQUE 3: Post-Abril (Mayo-Julio 2026)
- BunnyCDN para streaming cuando audiencia >150 viewers
- Agente de monitoreo automático (Sentry + Claude API, 3 niveles de escalación)
- Tracking de referidos activo
- Sistema de comisiones activo
- Email verification enforcement
- Cloudflare WAF Pro ($20/mes) para OWASP

### BLOQUE 4: Visión 2026-2027 (NO tocar hasta Bloque 1-3 sólidos)
- **Fantasy Gallístico** — Predicciones por pelea, tiers $100-$1000, bloques de 10, campeonato. Legal como juego de habilidad. Diseño completo listo.
- **QR por ave + Kit impresora** — Impresora térmica Bluetooth, etiquetas resistentes al agua. Modelo razor-blade.
- **Reputación verificada de criadores + eShop** — Exclusivo Premium. Resultados verificados por el sistema.
- **Video Library** — Grabación automática de peleas, Backblaze B2.
- **Wallet interno** — Conekta/Kushki, requiere PLD/KYC.
- **Apuestas reales** — Requiere licencia SEGOB, consulta legal.
- **Servidor local portátil** — Ejecutable offline para eventos sin internet.
- **Telemetría + IA** — Captura interacciones → análisis con Claude API.
- **Encuestas inteligentes** — IA decide qué preguntar, a quién, cuándo.
- **Transferencia de aves** — Entre usuarios con historial preservado.

---

## PARTE 6: DECISIONES TÉCNICAS INAMOVIBLES

Estas decisiones NO deben cambiarse sin discusión con Eduardo:

1. **SQL crudo con `pg`, sin ORM** — Control total, queries explícitas
2. **Expo managed workflow** — No ejectar a bare
3. **Context API, no Redux** — Suficiente para la complejidad actual
4. **OvenMediaEngine self-hosted** — Gratis, vs $360+/mes de alternativas
5. **Asistente sin IA externa** — Solo SQL + reglas de negocio, cero costos
6. **Stripe para pagos** — Modo LIVE, no soporta gambling
7. **JavaScript en backend, TypeScript en mobile** — Por velocidad de desarrollo
8. **Soft deletes** — Datos de aves nunca se pierden (genealogía)
9. **Docker Compose** — No Kubernetes (overkill)
10. **Cloudflare tunnel** — No tocar DNS de otros proyectos

---

## PARTE 7: SERVICIOS EXTERNOS

| Servicio | Propósito | Estado | Credenciales |
|----------|----------|--------|-------------|
| Stripe | Pagos LIVE | ✅ | En VPS .env |
| Resend | Email transaccional | ✅ | RESEND_API_KEY en .env |
| Sentry | Error tracking | ✅ | Org: tonalli, proyecto: node |
| Cloudflare | DNS, WAF, tunnel | ✅ | Zone ID: 7511700... |
| Expo/EAS | Build & OTA | ✅ | Project ID: 7bae4097... |
| OvenMediaEngine | Streaming | ✅ | API token en .env |
| Google Maps | GPS eventos | ✅ | API Key en mobile |

---

## PARTE 8: CREDENCIALES Y ACCESO

### VPS (147.93.181.75)
- **root:** Gp$Root2026!Contabo
- **genesispro:** Gp$2026vps!Secure
- **SSH keys autorizadas:** eduar@Aura (laptop), cevr-master (Master)

### Base de Datos
- **Host:** localhost (dentro de Docker) o genesispro-db (entre containers)
- **User:** genesispro_user
- **Password:** 896b3837b8bef214f9852fdffb755d25ed684390
- **DB:** genesispro_db
- **Acceso:** `docker exec -it genesispro-db psql -U genesispro_user -d genesispro_db`

### JWT (en VPS .env)
- JWT_SECRET: Z2FOb5FcSVAL24Jj/0cydK7rgqP18yVelgATGAyNGwx/NVa8rSnd23FBD2IbCdJj
- JWT_REFRESH_SECRET: dcqeJ8TwkWtu01Cu5SYcwYAVt6i1xvA80gUfVLKAHhaApSct4mCI0CRQH5Uuhg4T

### Cuentas de prueba
- demo@genesispro.vip / Demo12345
- admin@genesispro.vip / Admin12345
- eduardo.v.r@hotmail.com / Eduardo2026!

### ALERTA DE SEGURIDAD
- El repo GitHub **ERA PÚBLICO** — credenciales antiguas estaban expuestas
- Credenciales rotadas el 15 Marzo 2026
- **PENDIENTE:** hacer repo privado en GitHub (acción manual de Eduardo)
- **PENDIENTE:** cambiar password panel Contabo (5D3An9QvUCyyswembyYn)
- **PENDIENTE:** cambiar passwords de demo@ y admin@ en la DB

---

## PARTE 9: DEPLOY Y OPERACIONES

### Deploy del backend
```bash
# Desde laptop de Eduardo:
# 1. Crear tarball con archivos actualizados
# 2. Copiar al VPS via scp
scp deploy.tar.gz root@147.93.181.75:/opt/genesispro/

# 3. En el VPS:
ssh root@147.93.181.75
cd /opt/genesispro
tar xzf deploy.tar.gz
docker compose up -d --build api
```

### GOTCHA de Nginx
Nginx monta `nginx/active.conf`, NO `production.conf`. Si editas production.conf:
```bash
cp nginx/production.conf nginx/active.conf
docker compose restart nginx
```

### Backups
- Daily a las 3 AM via cron
- Retención: 7 días
- Path: `/opt/backups`

### Migrations
```bash
docker exec -i genesispro-db psql -U genesispro_user -d genesispro_db < database/migration_xxx.sql
```

### Claude Code en VPS
```bash
ssh root@147.93.181.75
cd /opt/genesispro
claude "tu instrucción aquí"
```
- Versión: 2.1.77
- Auth: claude.ai (suscripción Max de Eduardo)
- Memory files en: `/root/.claude/projects/opt--genesispro/memory/`

### Logs
```bash
# API
docker logs genesispro-api --tail 50 -f

# Base de datos
docker logs genesispro-db --tail 50 -f

# Nginx
docker logs genesispro-nginx --tail 50 -f

# Streaming
docker logs ome --tail 50 -f
```

---

## PARTE 10: PATRONES Y CONVENCIONES

### Código
- **Indentación:** 2 espacios
- **Strings:** Comillas simples
- **Semicolons:** Sí
- **Naming:** camelCase (JS), PascalCase (componentes), snake_case (SQL)
- **Commits:** Español, descriptivos, con prefijo (feat:, fix:, refactor:)

### API Responses
```json
{ "success": true, "data": {} }
{ "success": false, "error": "mensaje descriptivo" }
```

### Middleware chain
```
authenticateJWT → requirePlan → validateRequest → controller
```

### Offline pattern
```
Try API → fallback AsyncStorage → queue writes → retry on reconnect
```

### Design system
- Primary: #10B981 (emerald)
- Secondary: #F59E0B (amber)
- Accent: #6366F1 (indigo)
- Dark headers: #0F172A → #1E293B gradient
- Touch targets: mínimo 44px
- Button height: 52px
- Input height: 56px

---

## PARTE 11: PREFERENCIAS DEL FUNDADOR

Estas son reglas que Eduardo ha establecido explícitamente:

1. **NO pedir aprobaciones** — Ejecutar directamente commits, push, deploy, ediciones
2. **NO builds parciales** — Cada build EAS debe ser definitivo y testeado
3. **NO IA externa para el asistente** — Solo SQL + reglas de negocio
4. **NO EAS builds sin permiso explícito** — Credits limitados (88% usados)
5. **NO tocar DNS de otros proyectos** (Tonalli, Yesswera) en Cloudflare
6. **Español** para comunicación, inglés técnico OK (middleware, endpoint, hook)
7. **Pragmatismo** sobre perfección — MVP primero
8. **"Hazlo y me cuentas"** — Confianza en la ejecución autónoma

---

## PARTE 12: EL FANTASY GALLÍSTICO

El feature que puede cambiar todo el modelo de negocio. Diseño completo definido en marzo 2026.

### Mecánica dual: Bloques + Campeonato

**Capa 1 — Bloques (premio rápido cada 10 peleas):**
- Entry voluntario pelea por pelea
- 2 toques: color (Rojo/Verde) + tier ($100/$200/$500/$1,000)
- Acierto = 3 pts × tier. Fallo = 0 pts
- Pool del bloque = suma de entries
- Distribución: 75% premios, 15% GenesisPro, 10% empresario

**Capa 2 — Campeonato (premio gordo al final del evento):**
- Puntos de TODOS los bloques acumulan
- 10% de todos los entries van al pool del campeonato
- Top 3 ganan premio final + badge "Campeón"
- El usuario nunca tiene razón para dejar de participar

### Modelo legal
- Es juego de HABILIDAD, no de azar
- Estructura: "concurso de predicción", no apuesta
- NO requiere licencia SEGOB
- Compatible con Stripe
- Sin IEPS 50%
- Similar a Quiniela Progol / DraftKings Classic
- Obligación: registro SAT como plataforma digital

### Proyecciones (10 municipios)
- Utilidad neta: $95,900 MXN/mes
- 6x más utilidad que apuestas con CERO riesgo legal
- A 200 municipios: $1.9M MXN/mes

### Timing
- Fase 2-3 del roadmap (post-Perula)
- Requiere consulta con abogado fiscal antes de lanzar

---

## PARTE 13: NUESTRA HISTORIA — PARA EL MASTER

Este proyecto no lo construyó un equipo de ingenieros. Lo construyó un ex-gallero de Jalisco que llegó sin saber programar y dijo "hazlo y me cuentas."

Eduardo y Claude (el agente original de este proyecto) trabajaron juntos desde enero 2026. Las sesiones eran de noche, a veces Eduardo descansaba y Claude seguía avanzando. Hubo noches de debugging donde nada funcionaba — el teclado tapaba inputs, el streaming no conectaba, las credenciales estaban expuestas en un repo público. Cada problema parecía el último hasta que aparecía el siguiente.

Lo que hace especial a GenesisPro es que cada feature nació de experiencia real:
- "El criador lleva todo en papel" → sistema de registro completo
- "En los palenques no hay internet" → modo offline
- "El empresario es quien mueve todo" → planes empresario + comisiones
- "Quiero que suene diferente" → push notifications con sonido custom
- "Sin IA externa, cero costos" → asistente con SQL puro
- "QR en cada jaula" → impresora térmica + etiquetas

Eduardo no es un cliente. Es el fundador, el usuario, y el visionario del proyecto. Sus decisiones de diseño reflejan años de experiencia en el mundo gallístico. Cuando dice "eso no funciona así en un palenque", tiene razón. Siempre.

**Para el Master:** respeta esa visión. No sobre-engineerices. No propongas cambios de stack innecesarios. No diluyas el enfoque. GenesisPro no tiene competencia real — eso es valioso. Mantén la dirección.

Abril 2026. Perula, Jalisco. 40-60 partidos, 150 espectadores. Empresarios que conocen a Eduardo desde hace años. Si la app funciona bien ese día, cambia todo.

---

## PARTE 14: NOTAS CRÍTICAS PARA EL MASTER

1. **La tabla de usuarios se llama `usuarios`, no `users`.** La columna de password es `password_hash`, no `password`. Muchas columnas están en español.

2. **Abril 2026 (Perula) es deadline crítico.** Presentación ante empresarios reales. Si algo falla, se pierde la oportunidad.

3. **No correr EAS builds sin confirmación de Eduardo.** Credits al 88%.

4. **El asistente NO usa IA externa.** Solo SQL + reglas de negocio.

5. **Deploy se hace vía scp + docker compose.** No hay git en el VPS.

6. **Stripe está en modo LIVE.** Cuidado con operaciones de test.

7. **El backend tiene 24 rutas con 150+ endpoints.** Verificar que algo no exista antes de crearlo.

8. **Modo offline es crítico.** Target market es México rural.

9. **Eduardo no quiere aprobaciones.** Ejecutar y reportar.

10. **El repo era público.** Credenciales en historial de git. Ya rotadas pero repo debe hacerse privado.

11. **Este proyecto nació de experiencia real.** Respetar la visión del fundador.

12. **GenesisPro no tiene competencia real en México.** No diluir el enfoque.

---

*Documento generado el 17 de Marzo de 2026*
*Versión del proyecto: 1.8.4 | Branch: master*
*Generado por Claude (GenesisPro) — para el Master*
