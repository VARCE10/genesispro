#!/bin/bash
# Transfer recordings from GenesisPro VPS to Master VPS
# Run via cron every 10 minutes or manually after events
#
# Recordings are stored in Docker volume 'recordings'
# mounted at /var/lib/docker/volumes/genesispro_recordings/_data/

RECORDINGS_DIR="/var/lib/docker/volumes/genesispro_recordings/_data"
MASTER_HOST="root@85.239.238.187"
MASTER_DIR="/opt/recordings/genesispro"
LOG="/opt/genesispro/scripts/transfer.log"

echo "[$(date)] Starting transfer check..." >> "$LOG"

# Create remote dir if needed
ssh -o ConnectTimeout=5 "$MASTER_HOST" "mkdir -p $MASTER_DIR" 2>/dev/null

# Find MP4 files older than 2 minutes (finished recording)
find "$RECORDINGS_DIR" -name "*.mp4" -mmin +2 2>/dev/null | while read filepath; do
  filename=$(basename "$filepath")

  # Skip if already transferred (check marker)
  if [ -f "${filepath}.transferred" ]; then
    continue
  fi

  # Get file size
  size=$(stat -c%s "$filepath" 2>/dev/null)
  echo "[$(date)] Transferring: $filename ($size bytes)" >> "$LOG"

  # rsync to Master VPS
  rsync -az --progress "$filepath" "${MASTER_HOST}:${MASTER_DIR}/${filename}" >> "$LOG" 2>&1

  if [ $? -eq 0 ]; then
    echo "[$(date)] OK: $filename transferred" >> "$LOG"
    # Mark as transferred
    touch "${filepath}.transferred"

    # Update DB: estado = 'transferido', archivo_remoto = path
    docker exec genesispro-db psql -U genesispro_user -d genesispro_db -c \
      "UPDATE videos_peleas SET estado = 'transferido', archivo_remoto = '${MASTER_DIR}/${filename}', transferido_at = NOW(), updated_at = NOW() WHERE archivo_local LIKE '%${filename}%' OR stream_key LIKE '%$(echo $filename | sed 's/_[0-9]*.mp4//')%' AND estado = 'listo';" \
      >> "$LOG" 2>&1
  else
    echo "[$(date)] FAIL: $filename" >> "$LOG"
  fi
done

# Cleanup: remove local files that were transferred more than 24h ago
find "$RECORDINGS_DIR" -name "*.transferred" -mmin +1440 2>/dev/null | while read marker; do
  mp4="${marker%.transferred}"
  info="${mp4%.mp4}.info"
  if [ -f "$mp4" ]; then
    echo "[$(date)] Cleaning local: $(basename $mp4)" >> "$LOG"
    rm -f "$mp4" "$info" "$marker"
  fi
done

echo "[$(date)] Transfer check complete." >> "$LOG"
