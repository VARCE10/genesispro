-- Caja libre de evento: ingresos/egresos no estructurados
CREATE TABLE IF NOT EXISTS caja_evento (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  evento_id UUID NOT NULL REFERENCES eventos_palenque(id) ON DELETE CASCADE,
  tipo VARCHAR(10) NOT NULL CHECK (tipo IN ('ingreso', 'egreso')),
  concepto VARCHAR(200) NOT NULL,
  monto NUMERIC(10,2) NOT NULL CHECK (monto > 0),
  creado_por UUID REFERENCES usuarios(id),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_caja_evento_evento ON caja_evento(evento_id);
