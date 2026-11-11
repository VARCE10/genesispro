-- migration_corretaje.sql
-- Agrega porcentaje de corretaje configurable por evento
-- Conceptos válidos en pagos_evento: inscripcion, pelea_ganada, pelea_perdida,
--   premio, gasto, corretaje, comodin, otro

ALTER TABLE eventos_palenque
  ADD COLUMN IF NOT EXISTS porcentaje_corretaje INTEGER DEFAULT 10;
