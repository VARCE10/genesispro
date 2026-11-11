-- Push notification acknowledgment tracking
-- Tracks fight notifications that require user confirmation ("ENTERADO")
-- Re-sends at 0, 2, 4 min intervals until ACK'd (max 3 sends)

CREATE TABLE IF NOT EXISTS push_notif_ack (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  evento_id UUID NOT NULL REFERENCES eventos_palenque(id) ON DELETE CASCADE,
  pelea_id UUID REFERENCES peleas(id) ON DELETE SET NULL,
  numero_pelea INT NOT NULL,
  envios INT DEFAULT 1,
  acknowledged BOOLEAN DEFAULT false,
  acknowledged_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_push_ack_usuario_evento ON push_notif_ack(usuario_id, evento_id);
CREATE INDEX IF NOT EXISTS idx_push_ack_pending ON push_notif_ack(acknowledged) WHERE acknowledged = false;
