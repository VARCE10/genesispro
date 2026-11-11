-- migration_pesos_obligatorios_v2.sql
-- Reemplaza peso_obligatorio (INT) + cantidad_peso_obligatorio (INT)
-- por pesos_obligatorios (JSONB) — array de reglas flexibles
-- Ejemplo: [{"peso": 2300, "cantidad": 1}, {"peso": 2400, "cantidad": 2}]

ALTER TABLE eventos_palenque
  ADD COLUMN IF NOT EXISTS pesos_obligatorios JSONB DEFAULT '[]'::jsonb;

-- Migrar datos existentes (si hay)
UPDATE eventos_palenque
SET pesos_obligatorios = json_build_array(json_build_object('peso', peso_obligatorio, 'cantidad', cantidad_peso_obligatorio))::jsonb
WHERE peso_obligatorio IS NOT NULL AND cantidad_peso_obligatorio > 0;

-- Eliminar columnas viejas
ALTER TABLE eventos_palenque DROP COLUMN IF EXISTS peso_obligatorio;
ALTER TABLE eventos_palenque DROP COLUMN IF EXISTS cantidad_peso_obligatorio;

COMMENT ON COLUMN eventos_palenque.pesos_obligatorios IS 'Array de reglas de peso obligatorio: [{"peso": 2300, "cantidad": 1}, ...]';
