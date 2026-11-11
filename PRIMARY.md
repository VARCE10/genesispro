# GenesisPro — Primary Memory

## Resumen ejecutivo

**GenesisPro** es un sistema integral SaaS de gestión genealógica, estadística y operativa para criadores profesionales de aves de combate. Combina una app móvil (React Native/Expo), un backend API (Node.js/Express), streaming en vivo (OvenMediaEngine), un panel de control de eventos (dashboard vanilla JS) y un sistema de suscripciones (Stripe).

**Propósito:** Digitalizar un mercado que opera con papel y Excel — registro de aves, genealogía, combates, salud veterinaria, alimentación, finanzas y transmisión en vivo de eventos (palenques).

**Estado actual:** v1.8.4. Backend desplegado en producción. App móvil funcional con ~24 módulos. Streaming en vivo operativo. Pendiente: testing final, push notifications con sonido custom, y build EAS definitivo para presentación en **Perula, Jalisco — Abril 2026**.

**Fundador:** Carlos Eduardo Valenzuela — ex-gallero con experiencia real (200+ aves, derbys, intercontinentales). Las decisiones de diseño reflejan necesidades vividas, no suposiciones.

---

## Stack tecnológico

### Backend (`backend/`)
| Componente | Tecnología | Versión |
|------------|-----------|---------|
| Runtime | Node.js | >=18.0.0 |
| Framework | Express.js | ^4.18.2 |
| Base de datos | PostgreSQL (raw SQL, sin ORM) | 15-alpine |
| Auth | JWT (access + refresh tokens) | jsonwebtoken ^9.0.2 |
| Hashing | bcryptjs | ^2.4.3 |
| Pagos | Stripe | ^20.4.0 |
| Uploads | Multer → filesystem local | ^1.4.5-lts.1 |
| Validación | express-validator | ^7.0.1 |
| Seguridad | Helmet + CORS + rate-limit | ^7.1.0 |
| Logging | Winston (archivo) + Morgan (HTTP) | ^3.11.0 |
| Error tracking | Sentry | ^9.5.0 |
| Cron | node-cron | ^3.0.3 |
| Email | Nodemailer (vía Resend SMTP) | ^6.9.7 |
| QR | qrcode | ^1.5.3 |
| PDF | PDFKit (pedigree) | ^0.14.0 |
| Compresión | compression | ^1.7.4 |

### Mobile (`mobile-rork/`)
| Componente | Tecnología | Versión |
|------------|-----------|---------|
| Framework | React Native | 0.81.5 |
| SDK | Expo (managed workflow) | ~54.0.27 |
| Navegación | Expo Router (file-based) | ~6.0.17 |
| Lenguaje | TypeScript | ~5.9.2 |
| React | React | 19.1.0 |
| Estado global | Context API (@nkzw/create-context-hook) | — |
| Server state | TanStack React Query | ^5.83.0 |
| Persistencia | AsyncStorage | 2.2.0 |
| Notificaciones | expo-notifications | SDK 54 |
| Cámara | expo-camera | SDK 54 |
| Video | expo-video + expo-av | SDK 54 |
| Ubicación | expo-location | SDK 54 |
| OTA Updates | expo-updates | SDK 54 |
| Iconos | lucide-react-native | ^0.475.0 |
| WebView | react-native-webview | 13.15.0 |

### Infraestructura
| Componente | Tecnología |
|------------|-----------|
| VPS | Contabo Cloud VPS 10 SSD (147.93.181.75) |
| Contenedores | Docker Compose (5 servicios) |
| Reverse Proxy | Nginx + Let's Encrypt (Certbot) |
| Streaming | OvenMediaEngine (RTMP→LLHLS/WebRTC) |
| DNS/CDN | Cloudflare (free plan, tunnel) |
| Email | Resend.com (DKIM+SPF verificado) |
| Pagos | Stripe (modo LIVE, webhooks) |
| Monitoreo | Sentry (proyecto: tonalli/node) |
| WAF | Cloudflare custom rules (5 reglas) |

---

## Arquitectura

```
genesispro/
├── backend/                    # API Node.js + Express
│   ├── Dockerfile              # Multi-stage, usuario non-root (genesispro:1001)
│   ├── package.json            # 17 dependencias producción
│   └── src/
│       ├── app.js              # Entry point: middleware → rutas → cron → listen
│       ├── config/
│       │   ├── database.js     # Pool PostgreSQL (20 conn max, parameterized queries)
│       │   ├── logger.js       # Winston: console + error.log + combined.log
│       │   └── stripe.js       # Planes, precios, helpers
│       ├── controllers/        # 5 controllers (auth, aves, combates, salud, finanzas)
│       ├── routes/             # 24 módulos de rutas API
│       ├── middleware/
│       │   ├── auth.js         # JWT verify, roles (user/empresario/admin)
│       │   ├── errorHandler.js # ApiError class, Sentry, asyncHandler
│       │   ├── planLimits.js   # Enforce límites por plan (aves, fotos, features)
│       │   └── validator.js    # express-validator wrappers
│       ├── cron/
│       │   ├── dataRetention.js    # Limpieza diaria 4AM (trial expirado, soft-deletes)
│       │   ├── healthReminders.js  # Alertas diarias 8AM (vacunas, desparasitaciones)
│       │   └── smartAlerts.js      # Alertas proactivas cada 4h (10 reglas de negocio)
│       ├── migrations/         # SQL secuenciales
│       └── pages/              # HTML server-rendered (términos, privacidad, ayuda)
│
├── mobile-rork/                # App móvil React Native + Expo
│   ├── app/                    # Pantallas (Expo Router, file-based routing)
│   │   ├── _layout.tsx         # Root layout: providers, notificaciones, OTA
│   │   ├── (tabs)/             # Bottom tab navigation (5 tabs)
│   │   │   ├── index.tsx       # Home: dashboard, alertas, stats, evento activo
│   │   │   ├── aves.tsx        # Roster de aves con search/filtros
│   │   │   ├── combates.tsx    # Registro de combates con estadísticas
│   │   │   ├── analytics.tsx   # Dashboard analítico (general/combates/financiero)
│   │   │   └── more.tsx        # Menú de módulos y cuenta
│   │   ├── ave/                # [id].tsx (detalle), new.tsx (crear)
│   │   ├── combate/            # new.tsx (registrar combate)
│   │   ├── salud/              # index, new, [id], formulas
│   │   ├── alimentacion/       # index, new
│   │   ├── palenque/           # index, [id], new, live
│   │   ├── empresario/         # dashboard, broadcast
│   │   └── auth/               # login, register, welcome, forgot-password
│   ├── context/                # 6 Context providers
│   │   ├── AuthContext.tsx     # JWT, login/register, push token auto-register
│   │   ├── AvesContext.tsx     # CRUD aves, paginación, filtros
│   │   ├── CombatesContext.tsx # CRUD combates, stats calculados
│   │   ├── SaludContext.tsx    # Health records (offline-first)
│   │   ├── AlimentacionContext.tsx # Alimentación (offline-first)
│   │   └── EventosContext.tsx  # Calendario unificado (read-only, genera de otros contexts)
│   ├── components/
│   │   ├── aves/AveCard.tsx, GenealogyTree.tsx
│   │   ├── common/GenesisFloatingButton.tsx  # Asistente draggable (680 líneas)
│   │   └── streaming/          # LiveChat, LiveStreamViewer, WebRTCPlayer
│   ├── services/api.ts         # Cliente API singleton (1142 líneas)
│   ├── types/index.ts          # Interfaces TypeScript
│   ├── constants/              # colors.ts, theme.ts
│   └── utils/sounds.ts         # Efectos de sonido WAV (expo-av)
│
├── dashboard/                  # Panel de control de eventos (palenque)
│   └── index.html              # SPA vanilla HTML/CSS/JS (~87KB), glass morphism UI
│
├── database/                   # Migrations SQL (~32 archivos, ~3350 líneas)
│   ├── schema_v2.sql           # Esquema principal
│   ├── functions_v2.sql        # Stored procedures PL/pgSQL
│   └── migration_*.sql         # Migrations secuenciales
│
├── nginx/                      # Configuración Nginx
│   └── active.conf             # 3 server blocks (api, live, root)
│
├── ome/                        # OvenMediaEngine
│   └── Server.xml              # RTMP:1935, LLHLS:3333, WebRTC:3334
│
└── docker-compose.yml          # 5 servicios: db, api, ome, nginx, certbot
```

### Flujo de datos
```
App Móvil ──HTTPS──→ Cloudflare ──→ Nginx ──→ Express API ──→ PostgreSQL
                                       │
Broadcaster ──RTMP──→ OvenMediaEngine ──→ LLHLS/WebRTC ──→ Viewers
                                       │
Dashboard ──HTTPS──→ Nginx (static) ──→ API (fetch)
```

---

## Estado actual

### Módulos completados ✅
- **Autenticación** — JWT con refresh tokens, registro, login, recuperación de contraseña, verificación email
- **Gestión de aves** — CRUD completo, genealogía, pedigree PDF, QR, fotos, marcas de patas/nariz, anillos, composición genética, origen/procedencia
- **Combates** — Registro, estadísticas, ranking, ROI, lesiones
- **Salud veterinaria** — Vacunas, desparasitaciones, tratamientos, consultas, alertas con recordatorio_silenciado
- **Alimentación** — Inventario, registros diarios, dietas, auto-descuento de stock
- **Fórmulas** — CRUD con ingredientes (transaccional)
- **Finanzas** — Transacciones, dashboard, ROI por ave, resumen mensual, categorías
- **Eventos/Palenque** — CRUD eventos, código de acceso, cotejo de peleas, pesaje, resultados, avisos, GPS
- **Derby** — Partidos, puntos, ranking, rondas
- **Streaming en vivo** — OvenMediaEngine (RTMP→LLHLS/WebRTC), broadcast desde app, multi-cámara, calidad por plan
- **Suscripciones Stripe** — Checkout, webhook, portal, planes usuario + empresario (LIVE)
- **Chat en vivo** — Mensajería durante eventos
- **Admin panel** — Dashboard, gestión usuarios, roles
- **Push notifications** — Canales Android (fight-alerts MAX priority), auto-registro de token
- **Comisiones empresario** — Tracking referidos, cálculo mes 1 (20%) + meses 2-12 (3%)
- **Asistente inteligente** — 10 intents de consulta SQL + 10 reglas de alertas proactivas (sin IA externa)
- **Observaciones gallera** — Notas generales por categoría
- **Calendario** — Eventos unificados de combates, salud, nacimientos
- **Seguridad** — WAF Cloudflare (5 reglas), rate limiting triple (Nginx+Express+lockout), Helmet, bot blocking
- **OTA Updates** — expo-updates configurado
- **Offline sync** — Queue de operaciones fallidas, retry automático
- **Share** — Páginas OG para WhatsApp (eventos, resultados)
- **Páginas legales** — Términos, privacidad, ayuda (server-rendered)

### En desarrollo / Código listo, falta deploy 🔄
- **Keyboard avoidance global** — Fix aplicado en 16 archivos ✅ (falta testing)
- **Interfaz empresario separada** — Tabs ocultas según rol ✅ (código listo)
- **Centro de ayuda actualizado** — v1.8.4, nuevas secciones ✅ (código listo)
- **Toggle recordatorio_silenciado** — Switch en detalle salud ✅ (código listo)
- **Evento finalizado = código bloqueado** — Backend + frontend ✅ (código listo)
- **Email verification UI** — Sección en Settings ✅ (código listo)

### Pendientes prioritarios ⏳ (Bloque 1 — Abril/Perula)
- **Sonido custom push notification** — Archivo .wav distintivo para alertas de pelea
- **Deploy backend** — Cambios locales acumulados al VPS
- **Migrations pendientes en prod** — `migration_anillos`, `migration_gallera`, `migration_plan_limits`, `migration_alertas_asistente`
- **Corregir SmartAlerts** — 3 queries con errores (racha combates, aves sin actividad, tratamientos pendientes)
- **Bugs Sentry** — NODE-9 (Stripe customer stale), NODE-2 (calcular_edad_ave), NODE-7 (admin combates query), NODE-6 (deleted_at), NODE-5 (peso INTEGER)
- **Testing completo A4** — Checklist manual pantalla por pantalla
- **Build EAS final** — Solo cuando todo lo anterior verificado (88% créditos usados)

### Bugs conocidos / Situaciones activas 🔴
- **Repo GitHub era PÚBLICO** — Credenciales estuvieron expuestas en historial de git. Credenciales rotadas 2026-03-15. **PENDIENTE: hacer repo privado** (Eduardo debe hacerlo manual)
- **EAS build credits al 88%** — Cada build cuenta, cero margen para fallos
- **3 vulnerabilidades Dependabot** (high) en GitHub — pendientes de resolver
- **SmartAlerts** — 3 de 10 reglas tienen errores de query SQL en producción
- **Contabo panel password expuesto** — Pendiente de cambiar

---

## Decisiones técnicas importantes

### NO cambiar sin análisis previo:

1. **SQL crudo con `pg`, sin ORM** — Decisión deliberada. Queries explícitas, control total, sin magia. 20+ tablas con queries complejas (genealogía, estadísticas, rankings). Migrar a ORM sería reescritura mayor sin valor.

2. **Expo managed workflow** — No ejectar a bare. Simplifica builds, OTA updates, y acceso a APIs nativas. Ejectar solo si surge necesidad imposible de resolver en managed.

3. **Context API para estado global, no Redux/Zustand** — Suficiente para la complejidad actual. 6 contexts bien delimitados. React Query complementa para server state.

4. **OvenMediaEngine para streaming** — RTMP ingest + LLHLS/WebRTC output. Alternativas (Cloudflare Stream, AWS MediaLive) son 10-30x más caras. OME es self-hosted y gratis.

5. **Asistente sin IA externa** — Solo SQL queries + reglas de negocio. Cero costos recurrentes. Decisión explícita de Eduardo.

6. **Stripe para pagos** — Modo LIVE, webhooks configurados, auto-transferencia semanal a BBVA. Stripe NO soporta gambling — si se implementan apuestas, usar Conekta/Kushki.

7. **JavaScript (no TypeScript) en backend** — Decisión de velocidad de desarrollo. El mobile sí usa TypeScript.

8. **Soft deletes** — `deleted_at` timestamp en tablas principales. Los datos de aves nunca se pierden — crítico para genealogía e historial.

9. **Docker Compose para producción** — 5 servicios orquestados. No Kubernetes (overkill para la escala actual).

10. **Cloudflare tunnel** — Expone servicios sin IP pública dedicada. DNS compartido con otros proyectos (Tonalli, Yesswera) — NO tocar records de otros proyectos.

---

## Servicios externos conectados

| Servicio | Propósito | Estado | Notas |
|----------|----------|--------|-------|
| **Stripe** | Pagos y suscripciones | LIVE | Cuenta compartida con Tonalli (productos separados). Webhook activo. Transfers semanales BBVA. |
| **Resend** | Email transaccional | LIVE | Dominio genesispro.vip verificado (DKIM+SPF). Envía: verificación email, password recovery. |
| **Sentry** | Error tracking | LIVE | Org: tonalli, proyecto: node. User Auth Token con scopes project:read, issue:read, event:read. |
| **Cloudflare** | DNS, CDN, WAF, tunnel | LIVE | Zone ID: 7511700baacb6888041bf33a58e711af. Free plan. 5 WAF custom rules activas. |
| **Expo/EAS** | Build & OTA updates | LIVE | Project ID: 7bae4097-6940-4dd2-84cb-40531ee8556f. Credits al 88%. |
| **OvenMediaEngine** | Streaming RTMP/WebRTC/LLHLS | LIVE | Self-hosted en Docker. API token: genesispro_ome_api_2024. |
| **Google Maps** | Ubicación de eventos ("Cómo llegar") | LIVE | API Key configurada en mobile. |
| **PostgreSQL** | Base de datos principal | LIVE | Docker, 32 migrations aplicadas, ~3350 líneas SQL. |

---

## Visión y dirección futura

### Corto plazo — Abril 2026 (Perula)
**Objetivo:** Presentar app funcional ante empresarios que conocen a Eduardo. Primera impresión — si algo falla, se pierde credibilidad. App debe funcionar perfecto en: registro de aves, combates, streaming en vivo, suscripciones.

### Mediano plazo — Mayo-Julio 2026
- **BunnyCDN** para streaming cuando audiencia supere 150 viewers ($0.045/GB LATAM)
- **Agente de monitoreo automático** — Sentry + fixes preprogramados + Claude API para diagnóstico (3 niveles de escalación)
- **Tracking de referidos** activo (código listo)
- **Sistema de comisiones** activo (código listo)
- **Email verification** enforcement

### Largo plazo — 2026-2027
- **Fantasy Gallístico** — Predicciones por pelea con entry tiers ($100-$1000 MXN), bloques de 10 peleas, ranking acumulado. Legal como juego de habilidad (no requiere SEGOB). Diseño completo en `predicciones-fantasy.md`.
- **QR por ave + Kit de impresión** — Impresora térmica Bluetooth ($30-50), etiquetas adhesivas. Modelo razor-blade (ganancia en rollos). Lock-in por QR en jaulas.
- **Reputación verificada de criadores + eShop** — Exclusivo Premium ($999/mes). Resultados verificados por el sistema, no auto-publicados.
- **Video Library** — Grabación automática de peleas, almacenamiento en Backblaze B2 ($5/TB/mes), acceso Premium.
- **Wallet interno** — Conekta o Kushki para transacciones dentro de la app (requiere PLD/KYC).
- **Apuestas** — Requiere licencia SEGOB, procesador non-Stripe, consulta legal. GenesisPro como proveedor de software, no operador.
- **Servidor local portátil** — Ejecutable offline (Express+SQLite) para eventos sin internet. Sync post-evento.
- **Telemetría + IA** — Captura de interacciones → análisis semanal con Claude API → insights automatizados.

### Filosofía de negocio
- Streaming es **gancho**, no producto (incluido en planes, no cobrado)
- El empresario es **canal de ventas** (gana comisiones por suscripciones que genere)
- Competir con **valor agregado** (ecosistema completo), no con precio
- MVP primero, polish después

---

## Patrones y preferencias del desarrollador

### Estilo de código
- **Indentación:** 2 espacios
- **Strings:** Comillas simples en JS/TS
- **Semicolons:** Sí
- **Naming:** camelCase (variables/funciones), PascalCase (componentes), snake_case (columnas SQL)
- **Commits:** En español, descriptivos, con prefijo (`feat:`, `fix:`, `refactor:`)

### Patrones de arquitectura
- **Backend:** MVC ligero — controllers delgados, lógica en queries SQL directas
- **Mobile:** Context API con custom hooks — 1 context por dominio, providers anidados en _layout.tsx
- **API responses:** `{ success: true, data: {} }` o `{ success: false, error: "mensaje" }`
- **Errores:** ApiError class centralizada con factory methods (badRequest, unauthorized, etc.)
- **Auth:** Middleware chain: authenticateJWT → requirePlan → validateRequest → controller
- **Offline:** Try API → fallback AsyncStorage → queue writes para retry

### Convenciones de base de datos
- UUIDs como primary keys (`gen_random_uuid()`)
- Timestamps: `created_at`, `updated_at` con `DEFAULT NOW()`
- Soft delete: `deleted_at` timestamp (no boolean)
- Foreign keys: CASCADE o SET NULL según contexto
- Tabla principal: `usuarios` (no `users`), columna: `password_hash` (no `password`)
- Columnas: `ubicacion` (no lugar), `peso_combate` (no peso_pelea), `plataforma` (no platform), `activo` (no active)

### Preferencias del fundador
- **NO pedir aprobaciones** — Ejecutar directamente commits, push, ediciones
- **NO builds parciales** — Cada build EAS debe ser definitivo y testeado
- **NO IA externa** para el asistente — Solo SQL + reglas de negocio
- **NO EAS builds sin permiso explícito** — Credits limitados
- **Español** para comunicación, terminología técnica en inglés está OK (middleware, endpoint, hook)
- **Pragmatismo** — MVP primero, valor real sobre perfección técnica

---

## Índice de sub-memorias

| Archivo | Tipo | Descripción |
|---------|------|-------------|
| `memory/MEMORY.md` | Índice | Índice maestro de todas las memorias |
| `memory/pendientes-build.md` | project | Lista COMPLETA de pendientes en 4 bloques por prioridad |
| `memory/features.md` | reference | Detalle de cada módulo implementado y su estado |
| `memory/deployment.md` | reference | VPS, Cloudflare, Resend, EAS Build, Streaming, Nginx |
| `memory/business-model.md` | project | Modelo de negocio, planes, comisiones, apuestas |
| `memory/predicciones-fantasy.md` | project | Diseño completo del Fantasy Gallístico |
| `memory/proyecciones-financieras.md` | project | Proyecciones hipotéticas de ingresos |
| `memory/feature_assistant.md` | project | Motor de consultas + alertas proactivas |
| `memory/roadmap_futuro.md` | project | QR aves, kit impresora, features visionarios |
| `memory/credentials_rotated.md` | reference | Credenciales VPS rotadas 2026-03-15 |
| `memory/feedback_no_approvals.md` | feedback | No pedir aprobaciones al ejecutar |
| `memory/feedback_builds.md` | feedback | Nunca builds parciales |
| `ANALISIS_NEGOCIO_GENESISPRO.md` | — | Documento de análisis de negocio (16 secciones) |
| `CLAUDE.md` | — | Configuración de Claude Code para el proyecto |

---

## Notas para el Master

### Crítico antes de cualquier tarea:

1. **La tabla de usuarios se llama `usuarios`**, no `users`. La columna de password es `password_hash`, no `password`. Muchas columnas tienen nombres en español — consultar la sección de DB Schema en `MEMORY.md` antes de escribir SQL.

2. **No correr EAS builds** sin confirmación explícita de Eduardo. Credits al 88%, cada build cuenta.

3. **No tocar DNS de Cloudflare** para otros dominios (Tonalli, Yesswera). Solo genesispro.vip.

4. **Repo era público** — Las credenciales en el historial de git están comprometidas pero ya fueron rotadas. El repo DEBE hacerse privado (pendiente acción manual de Eduardo).

5. **Deploy al VPS** se hace vía `scp` + `docker compose up -d --build api`. No hay git en el VPS. Nginx usa `active.conf` (no production.conf).

6. **Abril 2026 es deadline crítico** — Presentación ante empresarios en Perula, Jalisco. Si algo falla frente a un empresario, se pierde la oportunidad. Priorizar estabilidad sobre features nuevas.

7. **El backend tiene 24 rutas API** con ~150+ endpoints. Antes de crear algo nuevo, verificar que no exista ya.

8. **Stripe está en modo LIVE** — Cuidado con operaciones de test que puedan afectar datos reales de pago.

9. **El asistente NO usa IA externa** — Solo SQL queries scoped por usuario + reglas de negocio. Decisión explícita, no limitación técnica.

10. **Modo offline es crítico** — Target market es México rural con internet intermitente. La app DEBE funcionar sin conexión para operaciones básicas.

11. **SSH al VPS**: `ssh genesispro@147.93.181.75` (NO root — Claude no corre como root). Auto-entra a `/opt/genesispro` via .bashrc. PostgreSQL: `docker exec -it genesispro-db psql -U genesispro_user -d genesispro_db`.

12. **Eduardo no quiere que le pidan aprobaciones** — Ejecutar directamente commits, push, deploy, ediciones. Solo pausar para decisiones de arquitectura o destrucción de datos.

13. **UFW está DESACTIVADO** — No activar sin agregar `ufw allow 22` PRIMERO. Ver incidente 2026-03-22 en `memory/deployment.md`.

14. **Deploy al VPS**: NO hay git en el VPS. Usar `scp` para copiar archivos modificados + `docker compose up -d --build api`. Alternativamente Claude en VPS puede editar directamente en `/opt/genesispro/`.

---

## Sesión 2026-03-22 — Cambios y fixes aplicados

### App móvil (OTA publicados — runtime 1.9.0)

**Fix: Winner animation Anillo B**
- Problema: solo Anillo A mostraba el flash de ganador, Anillo B no.
- Causa: `pulseAnim` solo observaba `pelea_actual`, ignoraba peleas en_curso del Anillo B.
- Fix: `live.tsx` — detecta resultado en cualquier pelea activa (ambos anillos).

**Fix: Sorteo Ronda 2 — Error interno del servidor**
- Dos bugs combinados:
  1. `ronda_asignada` no se reseteaba a NULL al finalizar pelea → sorteo ronda 2 encontraba 0 aves disponibles.
  2. `peleas.peso_rojo/peso_verde` eran NUMERIC(5,2) (máx 999.99) pero aves derby pesan 1500-3000g → overflow.
- Fix backend (`peleas.js`): reset `ronda_asignada = NULL` al finalizar pelea.
- Fix DB (ejecutado en prod): `ALTER TABLE peleas ALTER COLUMN peso_rojo TYPE NUMERIC(7,2)`.
- Deployado al VPS vía `scp`.

**Fix: WebRTC audio sin latencia de 12 segundos**
- Problema: video + audio en mismo `<video>` → Android WebView activa A/V sync buffer → 12s de latencia.
- Fix: `<video muted>` siempre (latencia cero) + audio en `<audio>` separado (sin A/V sync).
- Archivo: `components/streaming/WebRTCPlayer.tsx`.
- Estado: OTA publicado, pendiente confirmación de Eduardo.

**Fix: compartir.tsx crash en APK v1.8.1**
- `expo-sharing` y `react-native-view-shot` no estaban en APK viejo.
- Fix: lazy require + early return con mensaje "Actualiza la app".

**Build EAS v1.9.0**
- APK: https://expo.dev/artifacts/eas/hmfsR8mP1TL43PcFmTofhJ.apk
- versionCode: 2, runtimeVersion: 1.9.0
- Keystore local: `genesispro.jks`, `credentialsSource: "local"` en eas.json

### Infraestructura VPS

**Incidente: SSH bloqueado 2026-03-22**
- Causa: `deploy.sh` ejecutó `ufw enable` con `deny incoming` sin regla SSH activa.
- Resolución: Contabo API → rescue mode (sshKeys: [323337]) → montar `/dev/sda1` → deshabilitar ufw → reiniciar.
- Lección documentada en `memory/deployment.md`.

**Claude en VPS actualizado**
- v2.1.77 → v2.1.81
- Corre como usuario `genesispro` (no root)
- Auto-cd a `/opt/genesispro` via .bashrc
- Suscripción activa

---

*Actualizado: 22 Marzo 2026 | Versión: 1.9.0 | Branch: master*
