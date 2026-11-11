-- migration_peso_obligatorio.sql
-- Agrega configuración de peso obligatorio a eventos derby
-- Permite al organizador exigir que X aves por partido pesen exactamente Y gramos

ALTER TABLE eventos_palenque
  ADD COLUMN IF NOT EXISTS peso_obligatorio INT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS cantidad_peso_obligatorio INT DEFAULT 0;

COMMENT ON COLUMN eventos_palenque.peso_obligatorio IS 'Peso exacto requerido en gramos (ej: 2300)';
COMMENT ON COLUMN eventos_palenque.cantidad_peso_obligatorio IS 'Cuántas aves por partido deben tener el peso obligatorio (0=ninguna, 1-3)';
