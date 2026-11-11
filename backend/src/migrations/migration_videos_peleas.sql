-- Migration: videos_peleas — grabacion automatica de peleas
-- Fecha: 2026-05-05

CREATE TABLE IF NOT EXISTS videos_peleas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pelea_id UUID NOT NULL REFERENCES peleas(id) ON DELETE CASCADE,
  evento_id UUID NOT NULL REFERENCES eventos_palenque(id) ON DELETE CASCADE,
  numero_pelea INTEGER NOT NULL,
  partido_rojo_nombre VARCHAR(100),
  partido_verde_nombre VARCHAR(100),
  resultado VARCHAR(20),
  duracion_segundos INTEGER,
  archivo_local VARCHAR(500),
  archivo_remoto VARCHAR(500),
  stream_key VARCHAR(100),
  tamano_bytes BIGINT,
  estado VARCHAR(20) DEFAULT 'grabando' CHECK (estado IN ('grabando', 'listo', 'transferido', 'error')),
  transferido_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_videos_peleas_evento ON videos_peleas(evento_id);
CREATE INDEX IF NOT EXISTS idx_videos_peleas_pelea ON videos_peleas(pelea_id);
