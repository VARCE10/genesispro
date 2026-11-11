#!/bin/bash
# GenesisPro DB Backup Script
BACKUP_DIR=/opt/backups
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
BACKUP_FILE=$BACKUP_DIR/genesispro_$TIMESTAMP.sql.gz

# Create backup
docker exec genesispro-db pg_dump -U genesispro_user genesispro_db | gzip > $BACKUP_FILE

# Keep only last 7 days of backups
find $BACKUP_DIR -name 'genesispro_*.sql.gz' -mtime +7 -delete

echo "Backup created: $BACKUP_FILE ($(du -h $BACKUP_FILE | cut -f1))"
