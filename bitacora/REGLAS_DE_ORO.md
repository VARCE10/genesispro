# 👑 REGLAS DE ORO — GENESISPRO PALENQUE & CARRERAS
### *Documento Maestro de Gobernanza y Anti-Regresión para Antigravity, Claude, Codex y Desarrolladores*
> **Última actualización:** 14 de Noviembre de 2026  
> **Ámbito:** Servidor de Producción VPS `/opt/genesispro` (GenesisPRO)  
> **Audiencia obligatoria:** Cualquier Inteligencia Artificial o programador antes de editar una sola línea de código.

---

## 📌 PROPÓSITO
Este documento es la **ley suprema del proyecto**. Define con claridad quirúrgica qué está estrictamente prohibido, qué componentes son intocables sin autorización, y cuáles son las prácticas obligatorias para evitar que las IAs deshagan avances de otras o rompan el ruedo en plena transmisión en vivo.

---

## 🔴 NIVEL 1: PROHIBICIONES ABSOLUTAS (LO QUE NUNCA SE DEBE HACER)

### 1. 💰 Finanzas, Monederos y Liquidación (Cero Tolerancia)
- **NUNCA modificar la fórmula de comisión de la casa:**
  - Aplica exclusivamente la **Forma A: 10% sobre la ganancia neta** del apostador ganador.
  - Al perdedor NUNCA se le cobra comisión. En empate («tablas»), se devuelve el 100% de la postura sin retención.
- **NUNCA alterar la integridad de los saldos de usuario:**
  - El saldo se divide en: `saldo_disponible`, `saldo_retenido` (en posturas abiertas) y `saldo_retiro_pendiente`.
  - Toda mutación financiera DEBE ejecutarse dentro de una transacción SQL atómica (`BEGIN ... COMMIT`) con bloqueo (`FOR UPDATE`).
- **NUNCA exponer credenciales o contraseñas:**
  - Prohibido imprimir en logs, respuestas JSON o código plano: API keys, tokens de WhatsApp, secrets de JWT, claves OME o accesos SSH.

### 2. 📺 Monitores de Streaming y Video de Juez (`dashboard/control.html`)
- **NUNCA reducir ni encoger la altura de los monitores de video:**
  - El monitor del juez requiere visibilidad clara de navajas, tiempo y gallo caído.
  - En PC de escritorio, ambos monitores (Anillo 1 y Anillo 2) deben mantenerse **simétricos a 190px de alto en relación 16:9** (o superior).
  - Queda prohibido aplicar estilos invasivos como `height: 110px`, `130px` o clases globales que colapsen el contenedor.
- **NUNCA colocar elementos flotantes que tapen controles:**
  - Prohibido superponer tarjetas o avisos decorativos (como la caja de *"02 Anillo disponible"*) encima de los botones tácticos de combate del Anillo 2.
- **NUNCA invertir el orden visual en dispositivos móviles:**
  - En móvil, el video DEBE mantenerse siempre arriba y los controles debajo (`order: 0` para video, `order: 1` para panel). El juez nunca debe perder de vista el video al operar.

### 3. 🌐 Aislamiento Estricto de Subdominios (Saldos vs Control)
- **`saldos.genesispro.vip` es de USO EXCLUSIVO de Caja y Contabilidad:**
  - Prohibido mostrar la interfaz de `control.html` en este subdominio.
  - Toda sesión o redirección bajo este subdominio debe ir forzosamente a `/saldos`.
  - El Nginx mantiene una regla de redirección `return 302 /saldos;` para proteger la privacidad de la cabina de transmisiones ante personal de caja.
- **`genesispro.vip` es el dominio principal** para `/palenque/control`, `/palenque/live`, y transmisiones.

### 4. 📱 Notificaciones y Avisos de WhatsApp (Modo TEST)
- **NUNCA disparar mensajes o anuncios de WhatsApp si el evento está en Modo TEST:**
  - Toda función de difusión (`broadcastToWhatsAppGroup`, `sendWhatsAppDirectMessage`, alertas de depósitos simulados) DEBE consultar el flag `modo_test` del evento antes de enviar.
  - Si `modo_test == true`, el mensaje se cancela silenciosamente en el log local. Esto permite probar cámaras, reloj, apuestas de prueba y audios antes de salir en vivo sin alertar a los grupos ni clientes reales.

### 5. 🗄️ Base de Datos y Arquitectura de Código
- **NUNCA ejecutar sentencias destructivas en producción:**
  - Prohibido `DROP TABLE`, `TRUNCATE` o `DROP COLUMN` sin respaldo explícito y autorización del usuario.
  - Siempre usar migraciones aditivas: `ADD COLUMN IF NOT EXISTS`.
- **NUNCA introducir ORMs pesados (Prisma, Sequelize, TypeORM):**
  - El sistema utiliza exclusivamente PostgreSQL nativo con el paquete `pg` y parámetros sanitizados (`$1, $2`).
- **NUNCA hacer cambios en caliente sin validar sintaxis:**
  - Siempre ejecutar `node --check <archivo>` antes de reiniciar contenedores.

### 6. 🚧 Infraestructura compartida — SOLO Claude la toca (Antigravity y Codex: PROHIBIDO)
- **Antigravity y Codex NO deben modificar directamente**: `nginx/active.conf`, `nginx/production.conf`, `docker-compose.yml`, ningún archivo `.env`/`.env.*`, ningún `Dockerfile`, ni ejecutar `docker compose restart/up/recreate` sobre ningún contenedor.
- **Motivo:** el 2026-11-14 estos archivos causaron horas de retraso por problemas no obvios (un bind-mount de archivo único desincronizado que hacía que los cambios NO tomaran efecto real aunque `nginx -t` los validara; un bypass de autenticación por el alias genérico de `/palenque`). Que varios agentes editen esta capa de forma independiente, sin el contexto de esos hallazgos, multiplica el riesgo de repetir el mismo tipo de retraso o de pisarse el trabajo entre sí.
- **Si Antigravity o Codex identifican una necesidad real de cambiar infraestructura** (ej. una ruta nueva de Nginx, una variable de entorno nueva, un volumen nuevo): documéntalo en un archivo de bitácora describiendo QUÉ se necesita y POR QUÉ, y déjaselo a Claude para ejecutarlo. No lo implementes tú mismo aunque sepas cómo.
- Esta regla no aplica a archivos de aplicación normales (`dashboard/*.html`, `backend/src/**/*.js` que no sean config de infraestructura) — ahí Antigravity y Codex siguen operando con la autonomía que ya tienen.

---

## 🟡 NIVEL 2: REGLAS DE ALTO CUIDADO (LO QUE REQUIERE ATENCIÓN ESPECIAL)

### 1. Resiliencia en Variables de Entorno (`.env`)
- Al sanear o mover credenciales a variables de entorno, SIEMPRE deja fallbacks seguros si la variable no estuviera presente.  
  *Ejemplo:* `process.env.OME_API_SECRET || 'genesispro_ome_api_2024'`  
  Eliminar fallbacks sin verificar provoca errores fatales tipo `TypeError: Cannot read properties of undefined` que tumban el contenedor `genesispro-api`.

### 2. Nginx (`nginx/active.conf`) — RELOAD NO BASTA, SE NECESITA RECREAR
- `./nginx/active.conf` se monta como **archivo único** (`:/etc/nginx/conf.d/default.conf`), no como carpeta. Docker enlaza por *inode*, no por ruta. Si una herramienta reemplaza el archivo del host (escribir nuevo + renombrar, en vez de editar verdaderamente en el lugar), el contenedor queda sirviendo una copia huérfana vieja — `nginx -t` y `nginx -s reload` prueban/recargan esa copia vieja sin avisar ningún error, dando una falsa sensación de que el cambio surtió efecto.
- **Tras CUALQUIER edición a `active.conf`, verifica que realmente se aplicó**: `docker compose exec nginx grep -n "<algo de tu cambio>" /etc/nginx/conf.d/default.conf`. Si no aparece, usa `docker compose up -d --force-recreate nginx` (no solo reload) — y antes de eso, avisa al usuario si hay un evento en curso, porque recrear sí corta brevemente conexiones activas de señalización (el video WebRTC ya conectado no se corta, solo nuevas conexiones).
- **Cuidado con `location /palenque { alias /var/www/dashboard; ... }`**: es una regla genérica que expone CUALQUIER archivo que exista dentro de `dashboard/` vía `/palenque/<misma-ruta>`, sin pasar por ninguna protección (`auth_basic`, etc.) que hayas puesto en una ruta exacta distinta para ese mismo archivo. Si agregas una carpeta protegida nueva dentro de `dashboard/` (ej. un staging), agrega también su patrón al bloqueo regex ya existente en la línea ~130/503 (`location ~* "...|/_staging(?:/|$)"`) para que `/palenque/<esa-carpeta>/...` no la exponga sin querer. Ya ocurrió una vez hoy (2026-11-14) con un staging de prueba — ver bitácora de esa fecha.

### 3. Estabilidad de Señal WebRTC (Tolerancia a Jitter)
- En enlaces celulares de transmisión en vivo (como celulares Samsung S24 por 4G/5G con Larix Broadcaster), es normal que existan micro-fluctuaciones de paquetes.
- NUNCA programes listeners de video (`waiting`, `stalled`, `emptied`) que apaguen la señal o muestren errores alarmistas por un retraso de 200 milisegundos.

### 4. Modelo de Doble Anillo Físico Compartido
- Anillo 1 (Principal) y Anillo 2 (Alterno / Alargue) comparten el mismo redondel físico pero tienen:
  - Cámaras de origen independientes (`anillo1` y `anillo2`).
  - Hojas de conteo y cronómetros de combate independientes.
  - Estados independientes (`preparada`, `abierta`, `cerrada`, `en_combate`, `finalizada`).
  - Botones tácticos específicos: `Cambio de Navajas (120s)` y `Levantada (60s)`.

### 5. Respeto al Léxico Tradicional Mexicano
- El software está adaptado para criadores, partidistas y jueces de gallos en México. Conservar los términos técnicos:
  - *Derby, Partido, Hoja de Cotejo, Puntos, Anillo, Ruedo, Gallera, Comodín, Tabla (empate), Parejo, Doy, Agarro, Navaja, Levantada, Solicitud de Retiro, Ficha Oficial*.

---

## 🟢 NIVEL 3: PROTOCOLO OBLIGATORIO PARA TODA IA (CÓMO DEBEN TRABAJAR)

Toda IA (Antigravity, Claude, Codex) o desarrollador que sea convocado a este proyecto debe seguir este ciclo:

```mermaid
flowchart TD
    A["1. Leer bitacora/REGLAS_DE_ORO.md y últimas 3 entradas"] --> B["2. Analizar sin modificar (Solo lectura primero)"]
    B --> C["3. Proponer solución respetando las Reglas de Oro"]
    C --> D["4. Aplicar código con edición mínima y precisa"]
    D --> E["5. Validar sintaxis (node --check) y probar servicios"]
    E --> F["6. OBLIGATORIO: Crear archivo en bitacora/YYYY-MM-DD_agente_tema.md"]
    F --> G["7. Commit en Git y reporte limpio al usuario"]
```

### Formato Obligatorio del Registro en `bitacora/`:
Cada intervención terminada debe generar un archivo con el formato:  
`bitacora/YYYY-MM-DD_<agente>_<nombre-de-la-tarea>.md`

Ese archivo debe contener obligatoriamente:
1. **Título, Fecha y Autor (Antigravity, Claude o Codex)**.
2. **Solicitud exacta del Usuario**.
3. **Diagnóstico / Causa Raíz**.
4. **Archivos y componentes modificados (rutas exactas)**.
5. **El «Por qué» de la decisión**.
6. **Qué se debe CUIDAR / Qué NO se debe tocar a futuro**.
7. **Pruebas y verificación realizada**.

---
*Este documento debe ser consultado y respetado sin excepción en cada nueva sesión de trabajo.*
