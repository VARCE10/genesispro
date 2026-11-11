-- Operadores de camara: usuarios temporales para multi-camera streaming
-- El empresario crea operadores con nombre + codigo unico por evento
-- El operador usa el codigo para autenticarse y transmitir como camara secundaria

CREATE TABLE IF NOT EXISTS operadores_camara (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  evento_id UUID NOT NULL REFERENCES eventos_palenque(id) ON DELETE CASCADE,
  nombre VARCHAR(100) NOT NULL,
  codigo VARCHAR(6) NOT NULL,
  activo BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  ultimo_acceso TIMESTAMPTZ NULL,
  UNIQUE(evento_id, codigo)
);

CREATE INDEX IF NOT EXISTS idx_operadores_camara_evento
  ON operadores_camara (evento_id, activo) WHERE activo = true;
