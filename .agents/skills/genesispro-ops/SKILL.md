---
name: genesispro-ops
description: Procedimientos operativos estándar, monitoreo de contenedores Docker, verificación de streams OvenMediaEngine (OME), comprobación de salud de la API y consultas PostgreSQL en GenesisPro.
---

# GenesisPro — Operaciones y Diagnóstico

Esta skill contiene los comandos autorizados y las secuencias de verificación operativa para la plataforma GenesisPro.

## 1. Verificación Rápida de Salud

```bash
# Estado de todos los contenedores de GenesisPro
docker ps --filter "name=genesispro" --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"

# Comprobar respuesta de la API Node.js
curl -k -I -H "Host: api.genesispro.vip" https://127.0.0.1/health

# Comprobar rutas principales de Palenque y Carreras
curl -k -I -H "Host: genesispro.vip" https://127.0.0.1/palenque/live
curl -k -I -H "Host: genesispro.vip" https://127.0.0.1/palenque/control
curl -k -I -H "Host: genesispro.vip" https://127.0.0.1/carreras/live
curl -k -I -H "Host: genesispro.vip" https://127.0.0.1/carreras/control
```

## 2. Logs en Tiempo Real

```bash
# Logs de la API (últimas 50 líneas)
docker logs genesispro-api --tail 50

# Logs del servidor de streaming WebRTC (OvenMediaEngine)
docker logs genesispro-ome --tail 50

# Logs de seguridad y accesos Nginx
docker logs genesispro-nginx --tail 50

# Logs del bot de WhatsApp
docker logs genesispro-whatsapp --tail 50
```

## 3. Acceso a Base de Datos PostgreSQL

```bash
# Conectar y ejecutar consulta directa en genesispro_db
docker exec -i genesispro-db psql -U genesispro_user -d genesispro_db -c "SELECT COUNT(*) FROM lb_usuarios;"

# Inspeccionar el estado de la pelea activa actual
docker exec -i genesispro-db psql -U genesispro_user -d genesispro_db -c "SELECT id, numero_pelea, estado, anillo_ruedo, cronometro_estado, tiempo_segundos FROM lb_peleas WHERE estado IN ('abierta','cerrada','en_combate') ORDER BY id DESC LIMIT 5;"

# Inspeccionar evento activo
docker exec -i genesispro-db psql -U genesispro_user -d genesispro_db -c "SELECT id, codigo, nombre, modo_dos_anillos, principal_dos_camaras FROM lb_eventos ORDER BY id DESC LIMIT 1;"
```

## 4. Reinicio Seguro de Servicios

Antes de reiniciar `genesispro-api`, SIEMPRE validar la sintaxis:
```bash
node --check /opt/genesispro/backend/src/routes/liveBetting.js
node --check /opt/genesispro/backend/src/routes/liveHorsesRoutes.js
node --check /opt/genesispro/backend/src/app.js

# Si todo sale en código 0:
docker restart genesispro-api
```
