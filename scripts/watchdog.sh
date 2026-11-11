#!/bin/bash
# GenesisPro Watchdog — se ejecuta cada 5 minutos via cron
LOG=/opt/genesispro/scripts/watchdog.log
exec 9>/opt/genesispro/scripts/watchdog.lock
flock -n 9 || exit 0

# Fail closed when Docker is unavailable: do not infer container failure.
docker info >/dev/null 2>&1 || exit 1

check_container() {
  local name=$1
  if ! docker ps --format '{{.Names}}' | grep -q "^${name}$"; then
    echo "$(date '+%Y-%m-%d %H:%M') [WARN] $name caido — reiniciando" >> $LOG
    docker start $name >> $LOG 2>&1
  fi
}

# Docker checks /health inside the container, with three failures required.
# Port 3000 intentionally is not published on the host.
API_STATUS=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' genesispro-api 2>/dev/null)
if [ "$API_STATUS" = "unhealthy" ]; then
  echo "$(date '+%Y-%m-%d %H:%M') [WARN] API Docker health unhealthy — reiniciando" >> $LOG
  docker restart genesispro-api >> $LOG 2>&1
fi

# Verificar cada contenedor
check_container genesispro-api
check_container genesispro-db
check_container genesispro-ome
check_container genesispro-nginx
check_container genesispro-certbot
check_container genesispro-whatsapp

# Verificar espacio en disco (alerta si > 85%)
DISK_PCT=$(df / --output=pcent | tail -1 | tr -d ' %')
if [ "$DISK_PCT" -gt 85 ]; then
  echo "$(date '+%Y-%m-%d %H:%M') [WARN] Disco al ${DISK_PCT}% — requiere revision" >> $LOG
fi

# Auto-limpieza inteligente de memoria y caché de video/sistema
# Se ejecuta si buff/cache supera 2200 MB o la memoria disponible baja de 2000 MB
BUFF_CACHE_MB=$(free -m | awk '/^Mem:/{print $6}')
AVAIL_MB=$(free -m | awk '/^Mem:/{print $7}')

if [ -n "$BUFF_CACHE_MB" ] && [ "$BUFF_CACHE_MB" -gt 2200 ] || ([ -n "$AVAIL_MB" ] && [ "$AVAIL_MB" -lt 2000 ]); then
  echo "$(date '+%Y-%m-%d %H:%M') [INFO] Auto-limpieza de caché activada: buff/cache=${BUFF_CACHE_MB}MB, disponible=${AVAIL_MB}MB" >> $LOG
  sync
  echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null 2>&1
  docker exec genesispro-nginx nginx -s reload >/dev/null 2>&1
  NEW_AVAIL=$(free -m | awk '/^Mem:/{print $7}')
  echo "$(date '+%Y-%m-%d %H:%M') [OK] Caché liberada con éxito. Memoria disponible ahora: ${NEW_AVAIL}MB" >> $LOG
fi

# Mantener log pequeño (max 500 lineas)
if [ -f $LOG ] && [ $(wc -l < $LOG) -gt 500 ]; then
  tail -200 $LOG > $LOG.tmp && mv $LOG.tmp $LOG
fi
