#!/bin/bash
# Auto-detect evento en_curso, clean old streams, create new ones

DB_CMD="docker exec genesispro-db psql -U genesispro_user -d genesispro_db -t -A"

# Get evento en_curso
ROW=$($DB_CMD -c "SELECT id, nombre FROM eventos_palenque WHERE estado = 'en_curso' AND deleted_at IS NULL ORDER BY fecha DESC LIMIT 1;")

if [ -z "$ROW" ]; then
  echo "ERROR: No hay evento en curso"
  exit 1
fi

EVENTO_ID=$(echo "$ROW" | cut -d'|' -f1)
EVENTO_NOMBRE=$(echo "$ROW" | cut -d'|' -f2)
SHORT_ID=$(echo "$EVENTO_ID" | cut -c1-8)

# Finalize ALL active streams
$DB_CMD -c "UPDATE streams_evento SET estado = 'finalizado', ended_at = NOW() WHERE estado = 'activo';"

# Delete old streams for this event (will recreate)
$DB_CMD -c "DELETE FROM streams_evento WHERE evento_id = '$EVENTO_ID';"

# Get organizador_id
ORG_ID=$($DB_CMD -c "SELECT organizador_id FROM eventos_palenque WHERE id = '$EVENTO_ID';")

# Create new streams
$DB_CMD -c "INSERT INTO streams_evento (evento_id, usuario_id, stream_key, estado, nombre_camara, es_principal, started_at) VALUES ('$EVENTO_ID', '$ORG_ID', 'anillo_a_$SHORT_ID', 'activo', 'Anillo A', true, NOW());"
$DB_CMD -c "INSERT INTO streams_evento (evento_id, usuario_id, stream_key, estado, nombre_camara, es_principal, started_at) VALUES ('$EVENTO_ID', '$ORG_ID', 'anillo_b_$SHORT_ID', 'activo', 'Anillo B', false, NOW());"

echo "EVENTO_ID=$EVENTO_ID"
echo "EVENTO_NOMBRE=$EVENTO_NOMBRE"
echo "SHORT_ID=$SHORT_ID"
