---
name: genesispro-safety
description: Protocolo de seguridad financiera, respaldo rápido de PostgreSQL, reglas de liquidación Forma A y verificación de integridad contable en GenesisPro.
---

# GenesisPro — Protocolo de Seguridad y Respaldo

Esta skill rige todas las operaciones que involucren bases de datos, dinero de usuarios, posturas P2P o modificaciones al esquema relacional.

## 1. Respaldo Obligatorio Antes de Cambios Críticos

Antes de aplicar cualquier migración SQL o modificación que toque finanzas o esquemas:
```bash
/opt/genesispro/scripts/backup-db.sh
```
El respaldo se generará comprimido en `/opt/backups/genesispro_YYYYMMDD_HHMMSS.sql.gz`.

## 2. Validación de Integridad Contable

Para verificar que no existan desbalances entre saldos retenidos y órdenes vivas:
```bash
docker exec -i genesispro-db psql -U genesispro_user -d genesispro_db -c "
SELECT u.id, u.folio, u.saldo, u.saldo_retenido,
       COALESCE(SUM(o.monto), 0) AS total_en_ordenes_abiertas
FROM lb_usuarios u
LEFT JOIN lb_ordenes o ON o.usuario_id = u.id AND o.estado = 'abierta'
GROUP BY u.id, u.folio, u.saldo, u.saldo_retenido
HAVING u.saldo_retenido > 0 AND u.saldo_retenido != COALESCE(SUM(o.monto), 0)
LIMIT 10;
"
```

## 3. Principio de Reversión Inmediata (Git Rollback)

Si un cambio reciente en el código introduce un error:
```bash
cd /opt/genesispro
# Ver qué archivos se modificaron
git status --short
# Deshacer cambio en un archivo específico
git checkout -- <archivo>
# Validar sintaxis y reiniciar API
node --check backend/src/routes/liveBetting.js && docker restart genesispro-api
```
