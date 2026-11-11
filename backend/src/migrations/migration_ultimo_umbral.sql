-- migration_ultimo_umbral.sql
-- Agrega seguimiento de último umbral de notificación enviado por pelea.
--
-- Motivación: la función notifyUpcomingFighters notifica a galleros
-- cuando su pelea está a 8/5/3 peleas. Sin estado persistente, las
-- notificaciones son idempotentes solo cuando pelea_actual avanza
-- exactamente de 1 en 1. Cuando el organizador salta peleas (ej. 36→41),
-- los galleros afectados NO reciben alertas porque el offset exacto
-- nunca se cumple.
--
-- Solución: trackear el último umbral notificado por pelea.
-- Umbrales: 8, 5, 3, 2 (URGENTE). Solo se notifica si el umbral
-- computado actualmente es MENOR al último notificado (o si era null).
-- Esto detecta correctamente saltos y evita spam.

ALTER TABLE peleas
  ADD COLUMN IF NOT EXISTS ultimo_umbral_notificado INTEGER DEFAULT NULL;

COMMENT ON COLUMN peleas.ultimo_umbral_notificado IS
  'Último umbral de peleas-faltantes en que se notificó al partido (8/5/3/2). NULL = nunca notificado. Se resetea si la pelea se vuelve a programar.';
