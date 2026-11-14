# 🤖 AGENTS.md — Guía Maestra de Contexto para Asistentes IA y Desarrolladores (Codex / Claude / Cursor)

> **PROPÓSITO DE ESTE ARCHIVO**:  
> Este documento contiene el 100% del contexto operativo, técnico, arquitectónico y de negocio del sistema **GenesisPro Palenque Live**. Ha sido diseñado para que cualquier modelo de IA (OpenAI Codex, Claude, etc.) o ingeniero de software que se conecte a este servidor VPS pueda operar, modificar, extender y resolver problemas inmediatamente sin requerir inducción previa ni perder contexto.

---

> ### 👑 PROTOCOLO DE BITÁCORA Y REGLAS DE ORO (OBLIGATORIO PARA TODA IA)
>
> 1. **Lectura obligatoria previa:** Consulta y memoriza `/opt/genesispro/bitacora/REGLAS_DE_ORO.md`.
> 2. **Revisión de bitácora:** Lee las últimas entradas en `/opt/genesispro/bitacora/` para conocer el estado y no revertir ajustes de otros agentes.
> 3. **Registro obligatorio al finalizar:** Al terminar cualquier tarea, debes crear un archivo:
>    `/opt/genesispro/bitacora/YYYY-MM-DD_<agente>_<tema>.md`
>    siguiendo la plantilla de `/opt/genesispro/bitacora/README.md`.

---

> ### 🛑 PROTOCOLO OBLIGATORIO DE CONTENCIÓN Y SUPERVISIÓN PARA CODEX
>
> 1. **Cero Cambios Radicales sin Autorización**: Queda estrictamente prohibido refactorizar arquitecturas, renombrar rutas core o alterar flujos consolidados sin presentar un plan previo y recibir aprobación explícita del usuario o de Antigravity.
> 2. **Candado de Dinero y Finanzas (Regla de Oro #1)**: Prohibido modificar cualquier código de retención de saldos, liquidación de apuestas, comisiones Forma A (10% sobre ganancia neta) o esquemas de base de datos financiera sin revisión y validación previa.
> 3. **Aislamiento en Ramas Git**: NUNCA trabajes directamente en la rama `main`. Toda modificación experimental o correctiva debe iniciarse en una rama separada (`git checkout -b codex/<nombre-tarea>`).
> 4. **No Destructividad**: Prohibido borrar archivos, tablas ni endpoints existentes sin confirmación expresa.
> 5. **Consultas SQL Nativas**: Prohibido introducir ORMs (Prisma, Sequelize, etc.). Mantener consultas SQL directas y parametrizadas (`$1, $2`) con `pg`.
> 6. **Supervisión**: Antes de aplicar cambios a producción o reiniciar servicios, el plan y el diff deben ser revisados y aprobados por el usuario o Antigravity.

---

> ### ⚠️ REGLAS ANTI-REGRESIÓN Y LECCIONES APRENDIDAS (CONTENCIÓN CLAUDE / CODEX)
>
> A raíz de intervenciones previas que causaron fallas en producción, queda terminantemente PROHIBIDO cometer las siguientes acciones:
>
> 1. **Visualización de Streaming (Monitor de Juez en `control.html`)**:
>    - **Prohibido encoger el monitor**: NUNCA aplicar alturas forzadas reducidas (`height: 110px`, `160px`, `190px`) a `.judge-monitor-wrap`. El juez de ruedo necesita un área amplia (aspect-ratio 16:9, min-height: 220px+) para vigilar navajas, gallo caído y tiempos de conteo.
>    - **Prohibido invertir orden en móvil**: NUNCA aplicar `order: 1` a `.judge-return-monitor-card` ni mandar el monitor abajo del panel de mandos en pantallas pequeñas. El video DEBE estar siempre en la parte superior.
>    - **Prohibido ocultar badges tácticos**: NUNCA ocultar `#activeStateBadge` ni `#anillo1FightBadge` con `display: none !important`. Los badges informan el estado de la pelea en curso directamente sobre la imagen.
>
> 2. **Reproducción WebRTC y Señal en Vivo**:
>    - **Prohibido bloquear el ocultamiento del placeholder**: En `markJudgeVideoLive`, NUNCA abortar con `return` basándose en `videoWidth == 0` o `video.paused`. El placeholder negro DEBE ocultarse de inmediato (`display: 'none'`) en cuanto se reciba el track o se conecte la sesión WebRTC.
>    - **Prohibido listeners que maten la señal por micro-jitter**: NUNCA apagar la señal (`setControlSignal(false)`) ante eventos `waiting`, `stalled` o `emptied`. En conexiones celulares y enlaces de streaming en vivo de baja latencia, esos eventos son fluctuaciones normales de paquetes y no representan caída de la señal.
>
> 3. **Aislamiento Estricto de Subdominios (Saldos vs Control)**:
>    - **Saldos es exclusivo de Caja**: `saldos.genesispro.vip` y `caja.genesispro.vip` son dominios dedicados a la consola de Caja y Monederos (`/saldos`).
>    - **Prohibido redirigir a `control.html` desde saldos**: En `acceso.html` y en Nginx, bajo los subdominios de saldos, TODO inicio de sesión o redirección DEBE ir a `/saldos`, sin importar si el usuario tiene rol `juez` o `admin`.
>    - Nginx debe mantener un redirect forzoso (`return 302 /saldos;`) si alguien intenta abrir `/palenque/control` desde el subdominio de saldos.
>
> 4. **Resiliencia en Variables de Entorno y Fallbacks**:
>    - **Prohibido eliminar fallbacks funcionales**: Al sanear o mover credenciales a variables de entorno (como `OME_API_SECRET`), SIEMPRE conservar fallbacks seguros: `process.env.OME_API_SECRET || process.env.OME_API_TOKEN || 'genesispro_ome_api_2024'`. Eliminar fallbacks rompe servicios como `Buffer.from(undefined)` arrojando `TypeError` fatales en producción.
>    - Nunca asumir que todas las variables están presentes en `.env` sin validación previa.
>
> 5. **Diseño Dark Executive Premium en Caja**:
>    - La interfaz de Caja y Monederos (`caja.html`) sigue el estándar Dark Executive (`#111c2e`, tipografía monoespaciada `JetBrains Mono` en montos y folios, badges con glifo `◈`, y monederos por color temático). Prohibido degradar a formularios genéricos.

---

## 1. Resumen Ejecutivo del Proyecto

* **Nombre**: GenesisPro Palenque Live & P2P Betting System.
* **Misión**: Plataforma de streaming de video en vivo de ultra baja latencia (~140ms vía WebRTC) combinada con una casa de apuestas P2P (Peer-to-Peer) especializada en palenques tradicionales y derbys de gallos en México, operando bajo el modelo de comisión **Forma A** (10% sobre ganancia neta).
* **Entornos Principales**:
  * **Pantalla del Apostador**: `https://genesispro.vip/palenque/live` (código en `/opt/genesispro/dashboard/live.html`).
  * **Consola de Control del Juez / Administrador**: `https://genesispro.vip/palenque/control` (código en `/opt/genesispro/dashboard/control.html`).
  * **Backend API**: Node.js / Express en `/opt/genesispro/backend/src/routes/liveBetting.js`.
  * **Motor de Streaming**: OvenMediaEngine (OME) en contenedor Docker `genesispro-ome`.

---

## 2. Mapa del Repositorio y Rutas Críticas

```
/opt/genesispro/
├── backend/
│   ├── src/
│   │   ├── app.js                         # Servidor Express principal (monta /api/v1/live-betting en línea 445)
│   │   ├── routes/
│   │   │   └── liveBetting.js             # MOTOR COMPLETO: 4,400+ líneas con toda la lógica de palenque, P2P y OME
│   │   ├── config/
│   │   │   └── database.js                # Conexión pg Pool a PostgreSQL (genesispro_db)
│   │   └── middleware/
│   └── .env                               # Variables de entorno backend (JWT_SECRET, DB_USER, etc.)
│
├── dashboard/
│   ├── live.html                          # Frontend completo del apostador (HTML5 + CSS + JS Vanilla + WebRTC OME)
│   ├── control.html                       # Frontend completo del juez/admin (HTML5 + CSS + JS Vanilla + Doble WebRTC)
│   └── test_*.js / snap_*.js              # Scripts de automatización y verificación con CDP Chrome headless
│
├── nginx/
│   ├── production.conf                    # Configuración Nginx de producción para SSL y reverse proxy
│   ├── active.conf                        # Configuración activa en vivo montada en el contenedor genesispro-nginx
│   └── live-streaming.conf                # Configuración específica para WebSocket WebRTC y streaming OME
│
├── AGENTS.md                              # Este documento (Contexto maestro para IA / Codex)
├── CODEX.md                               # Enlace simbólico o copia idéntica de este archivo
├── PILARES_DEL_PROYECTO.md                # Los 7 pilares arquitectónicos y de negocio detallados
├── MANUAL_OPERATIVO.md                    # Manual de uso para el Juez, Administrador y Cajero
└── docker-compose.yml                     # Orquestación de contenedores del VPS
```

---

## 3. Infraestructura, Docker y Puertos del VPS

* **Servidor**: Host Ubuntu 24.04 LTS en IP `147.93.181.75`.
* **Usuario de trabajo**: `genesispro` (con permisos sudoers).
* **Contenedores Docker Activos**:
  1. `genesispro-api`: Node.js 24 Express Backend.
     * Escucha internamente en el puerto `3000`.
     * Comando para reiniciar tras editar código: `docker restart genesispro-api`
     * Logs en vivo: `docker logs -f --tail 100 genesispro-api`
  2. `genesispro-ome`: OvenMediaEngine (Media Server de Ultra Baja Latencia).
     * Ingesta SRT: Puerto UDP `9999` (usado por cámaras Larix Broadcaster).
     * Ingesta RTMP: Puerto TCP `1935` (usado por OBS o Larix fallback).
     * Reproducción WebRTC: Puertos TCP/UDP `3333`, `3334`, `4000-4005`, `9999-10050`.
     * API OME: `127.0.0.1:8081`.
     * Logs: `docker logs -f --tail 100 genesispro-ome`
  3. `genesispro-nginx`: Reverse Proxy y Terminador SSL.
     * Puertos: `80`, `443`, `8443`.
     * Certificados SSL emitidos por Let's Encrypt / Cloudflare.
     * Configuración en `/opt/genesispro/nginx/`.
  4. `genesispro-db`: PostgreSQL 15 Alpine.
     * Base de datos: `genesispro_db`
     * Usuario: `genesispro_user`
     * Contraseña: en `/opt/genesispro/.env`
     * Puerto: `127.0.0.1:5432`
  5. `genesispro-code`: Code-Server (VSCode web en puerto interno `8080`).

---

## 4. Claves de Streaming Oficiales y Configuración Larix SRT

> [!IMPORTANT]
> **NUNCA USES `test`**. Las claves de stream activas en todo el sistema son:
> * **Cámara Anillo 1 (Principal)**:
>   * Clave: `default/live/anillo1` (o abreviada `anillo1`).
>   * SRT URL: `srt://live.genesispro.vip:9999?streamid=default/live/anillo1`
>   * RTMP URL: `rtmp://live.genesispro.vip:1935/live/anillo1`
> * **Cámara Anillo 2 (Multiruedo / Alargue)**:
>   * Clave: `default/live/anillo2` (o abreviada `anillo2`).
>   * SRT URL: `srt://live.genesispro.vip:9999?streamid=default/live/anillo2`
>   * RTMP URL: `rtmp://live.genesispro.vip:1935/live/anillo2`

### Parámetros Exactos de Conexión SRT en Larix Broadcaster (iOS / Android):
| Parámetro | Valor Exacto | Justificación Técnica |
|---|---|---|
| **Mode (Modo)** | `Caller` | Larix inicia la conexión UDP hacia el servidor OME. |
| **URL** | `srt://live.genesispro.vip:9999?streamid=default/live/anillo1` (o `anillo2`) | Ingesta SRT en puerto UDP 9999. |
| **Latency (Latencia ms)** | **`200`** ms (estándar) / `120` ms (fibra) | Ventana ARQ para recuperar paquetes UDP perdidos en 4G/5G y Wi-Fi de palenque sin retrasar apuestas. |
| **Passphrase (Contraseña)** | **DEJAR TOTALMENTE VACÍO / EN BLANCO** | OME no usa contraseña previa; valida por `streamid`. Poner texto causará rechazo de conexión (`SRT_ECONNREJ`). |
| **pbkeylen** | Vacío o `0` | Sin longitud de clave de cifrado. |
| **Stream ID** | `default/live/anillo1` (o `anillo2`) | Opcional si ya está en el query string de la URL. |
| **Keyframe Interval** | `1 segundo` (GOP 30 frames a 30fps) | Reduce la espera del primer cuadro; no garantiza un arranque en 150 ms. |

---

## 5. Reglas de Negocio Inmutables

1. **Liquidación Forma A (Comisión Palenque)**:
   * La casa cobra estrictamente el **10% de comisión** sobre la **utilidad neta ganadora**.
   * Ejemplo: Si un apostador mete $1,000 a Parejo y gana, cobra sus $1,000 apostados + $900 netos de premio ($100 de comisión a la casa).
   * **Empate (Tabla) o Pelea Anulada/Cancelada**: Reembolso automático del 100% a ambos lados. La casa cobra $0.00 de comisión.
2. **Candado Estricto de Apuestas en Combate**:
   * En `POST /admin/peleas/:id/abrir`: Si la pelea ya tiene `tiempo_segundos > 0`, `cronometro_estado === 'corriendo'` o `estado === 'en_combate'`, el backend rechaza con `400 Bad Request`.
   * **Razón**: Evita que se abran apuestas cuando los gallos ya están soltados en el ruedo.
3. **Bloqueo de Cronómetro con Apuestas Abiertas**:
   * No se puede iniciar el cronómetro si la pelea tiene `estado === 'abierta'`. El juez debe cantar ¡PUERTAS! (`POST /admin/peleas/:id/cerrar`) antes de arrancar el tiempo.
4. **Preservación de Estado en Traspaso de Anillo**:
   * Al mover una pelea de Anillo 1 a Anillo 2 (`POST /admin/peleas/:id/mover-anillo`), el cronómetro mantiene su tiempo transcurrido exacto y su estado (`corriendo` o `detenido`). Si las apuestas estaban abiertas, el sistema las cierra de inmediato.
5. **Sesión Única Estricta por Folio (Anti-Retransmisión)**:
   * Cada usuario tiene 1 solo `session_token` activo.
   * Si un usuario inicia sesión en un segundo equipo (ej. celular), el anterior queda automáticamente invalidado en DB y recibe el evento WebSocket `session_kicked`, desplegando el modal `#sessionKickedModal`.
6. **Autenticación de operadores**:
   * Iniciar sesión en `/palenque/acceso` con usuario o folio y contraseña.
   * Sesión de operador mediante cookie HttpOnly, Secure, SameSite Strict (8 horas), independiente del acceso del apostador.
   * Caja y estados de cuenta: `/palenque/caja`; se requiere rol `admin` o `cajero`.
   * El alta inicial se genera localmente mediante `backend/src/scripts/createOperatorInvite.cjs` (un solo uso, 30 minutos). No guardar el enlace ni contraseñas en documentación pública.
   * Las cabeceras y parámetros de clave administrativa antiguos ya no autorizan operaciones.
   * Operación y alcance de la auditoría: ver `CAJA_Y_MONEDEROS.md`.

---

## 6. Esquema de Base de Datos (PostgreSQL `genesispro_db`)

Todas las tablas de palenque tienen el prefijo `lb_`:
* `lb_eventos`: Configuración del evento activo (código, nombre, comisiones, cuentas bancarias BBVA, horas límite, claves de stream, `modo_dos_anillos`, `pelea_anillo1_id`, `pelea_anillo2_id`).
* `lb_partidos`: Partidos/equipos del Derby (nombre, estado, puntos acumulados, comodines).
* `lb_peleas`: Ficha de cada pelea cotejada (partidos rojo y verde, pesos, estado `programada|preparada|abierta|cerrada|en_combate|finalizada`, `anillo_ruedo` 1 o 2, `tiempo_segundos`, `cronometro_estado`, ganador).
* `lb_usuarios`: Apostadores registrados con su `#Folio` único, saldo disponible, saldo retenido y saldo en retiro 24h.
* `lb_ordenes`: Posturas individuales colocadas en el libro de apuestas (rojo o verde, momio `parejo|doy80|agarro80`, monto, estado `esperando|cazada|cancelada`).
* `lb_cazadas`: Apuestas amarradas P2P entre dos folios contrarios con folio rojo y folio verde emparejados.
* `lb_solicitudes`: Solicitudes de recarga BBVA o de retiro de saldo en 24h.
* `lb_transacciones`: Libro contable inmutable con saldo anterior, monto y saldo nuevo para auditoría de cada centavo.

---

## 7. Comandos Frecuentes para Asistentes y Desarrolladores

```bash
# Reiniciar API tras modificar backend/src/routes/liveBetting.js:
docker restart genesispro-api

# Ver logs de la API en tiempo real:
docker logs -f --tail 100 genesispro-api

# Inspeccionar estado de los contenedores:
docker ps

# Entrar a la base de datos PostgreSQL:
docker exec -it genesispro-db psql -U genesispro_user -d genesispro_db

# Probar estado público de la API vía curl:
curl -s -k -H "Host: api.genesispro.vip" https://127.0.0.1/api/v1/live-betting/state | jq .

# Los endpoints administrativos requieren sesión de operador en el navegador.
# Abrir https://genesispro.vip/palenque/acceso y luego /palenque/caja o /palenque/control.

# Ejecutar capturas visuales automatizadas con Chrome Headless CDP:
NODE_PATH=/opt/genesispro/backend/node_modules node /tmp/snap_control.js
```

---

## 8. Convenciones de Desarrollo

1. **NO uses ORMs**: Todo el backend utiliza consultas SQL nativas parametrizadas (`$1`, `$2`) con `pg`. Mantenlo así por rendimiento, claridad y transacciones ACID.
2. **Frontends autocontenidos**: `live.html` y `control.html` son aplicaciones web de una sola página (SPA) en JavaScript puro y CSS Vanilla sin compiladores pesados ni dependencias externas frágiles.
3. **No hardcodear secretos**: Siempre utiliza las constantes de entorno o variables maestras documentadas.
4. **Respuestas JSON estandarizadas**: Todas las respuestas del API deben responder `{ success: true, data: ..., mensaje: ... }` o `{ success: false, error: { code: "...", message: "..." } }`.


## Moderación de acceso de apostadores

Caja incluye suspensión y reactivación exclusivas de administración, con motivo, confirmación e historial. El acceso se administra por separado de los saldos; no se confiscan fondos ni se alteran liquidaciones pendientes. Operación y alcance: [MODERACION_DE_CUENTAS.md](MODERACION_DE_CUENTAS.md).


## Auditoría de seguridad y supervisión de Caja

Ver [SEGURIDAD_Y_AVANCES.md](SEGURIDAD_Y_AVANCES.md) y [SEGURIDAD_CAJA.md](SEGURIDAD_CAJA.md). Los cambios sensibles requieren contraseña reciente. Comprobantes siempre privados. Respaldo cifrado cada seis horas; copia manual externa verificada en Drive, automatización pendiente de autorización propia del servidor. No publicar claves de recuperación ni credenciales.


## 9. Acceso Rápido SSH (Termux, Laptop y TMUX)

La guía detallada de conexión directa `ssh genesispro`, configuración en Termux / Laptop y sesiones persistentes con TMUX para ejecutar Codex se encuentra en [ACCESO_SSH.md](ACCESO_SSH.md).

