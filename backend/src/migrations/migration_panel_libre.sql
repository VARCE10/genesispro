-- migration_panel_libre.sql
-- Agrega modo "Panel Libre" a eventos_palenque.
-- Cuando esta activo, el backend NO avanza pelea_actual automaticamente
-- al registrar resultado. Util cuando el organizador necesita navegar
-- libremente entre peleas sin que el sistema asuma el siguiente paso.
--
-- Aprendizaje Perula 2026-04-02: con saltos de orden reales, el
-- auto-advance causa mas confusion que ayuda.

ALTER TABLE eventos_palenque
  ADD COLUMN IF NOT EXISTS panel_libre BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN eventos_palenque.panel_libre IS
  'Si true, el organizador controla pelea_actual manualmente — no hay auto-advance al registrar resultado';
