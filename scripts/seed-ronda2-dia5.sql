BEGIN;

-- Crear Ronda 2
INSERT INTO rondas_derby (id, evento_id, numero_ronda, estado)
VALUES ('a2b3c4d5-1234-5678-9abc-def012345678', 'dedb6dc2-30d3-4589-a56d-07f512f74694', 2, 'pendiente');

-- Crear partido nuevo: Se Me Fue La Leona y El Padrino
INSERT INTO partidos_derby (id, evento_id, nombre, estado)
VALUES ('f1a2b3c4-5678-9abc-def0-123456789abc', 'dedb6dc2-30d3-4589-a56d-07f512f74694', 'Se Me Fue La Leona y El Padrino', 'activo');

-- Pelea 12: PALENQUE (2) vs PILOTO (2) — 2030g vs 2020g
INSERT INTO peleas (evento_id, numero_pelea, ronda_id, partido_derby_verde_id, placa_verde, anillo_verde, peso_verde, partido_derby_rojo_id, placa_rojo, anillo_rojo, peso_rojo, estado)
VALUES ('dedb6dc2-30d3-4589-a56d-07f512f74694', 12, 'a2b3c4d5-1234-5678-9abc-def012345678', 'aeb9da66-9b8b-49ab-bb8a-427addc38226', 'PALENQUE (2)', '569', 2030, '215289d1-a538-467f-bf4b-115dcaa42687', 'PILOTO (2)', '763', 2020, 'programada');

-- Pelea 13: PALO HERRADO vs GUANABANO (1) — 2200g vs 2200g
INSERT INTO peleas (evento_id, numero_pelea, ronda_id, partido_derby_verde_id, placa_verde, anillo_verde, peso_verde, partido_derby_rojo_id, placa_rojo, anillo_rojo, peso_rojo, estado)
VALUES ('dedb6dc2-30d3-4589-a56d-07f512f74694', 13, 'a2b3c4d5-1234-5678-9abc-def012345678', 'ab31bb0f-3263-49c8-81df-2cff448edc90', 'PALO HERRADO', '790', 2200, '12413c9a-43ac-4879-bd7d-ed89c8cf545e', 'GUANABANO (1)', '571', 2200, 'programada');

-- Pelea 14: LORIO vs KM 120 — 2230g vs 2230g
INSERT INTO peleas (evento_id, numero_pelea, ronda_id, partido_derby_verde_id, placa_verde, anillo_verde, peso_verde, partido_derby_rojo_id, placa_rojo, anillo_rojo, peso_rojo, estado)
VALUES ('dedb6dc2-30d3-4589-a56d-07f512f74694', 14, 'a2b3c4d5-1234-5678-9abc-def012345678', 'defe2819-c737-42c5-b79a-44f872f02613', 'LORIO', '603', 2230, '02293a7f-4e7d-4b4d-b0ed-5e23214072d7', 'KM 120', '595', 2230, 'programada');

-- Pelea 15: LA FORTUNA vs LA LAJA — 2280g vs 2270g
INSERT INTO peleas (evento_id, numero_pelea, ronda_id, partido_derby_verde_id, placa_verde, anillo_verde, peso_verde, partido_derby_rojo_id, placa_rojo, anillo_rojo, peso_rojo, estado)
VALUES ('dedb6dc2-30d3-4589-a56d-07f512f74694', 15, 'a2b3c4d5-1234-5678-9abc-def012345678', '2e02bc94-037c-4c8a-a2ca-ef287c117847', 'LA FORTUNA', '555', 2280, 'cdd6eca9-7f79-4343-8155-85a26170a5a3', 'LA LAJA', '785', 2270, 'programada');

-- Pelea 16: LA CUMBRE vs LOS JUNIOR (2) — 2290g vs 2290g
INSERT INTO peleas (evento_id, numero_pelea, ronda_id, partido_derby_verde_id, placa_verde, anillo_verde, peso_verde, partido_derby_rojo_id, placa_rojo, anillo_rojo, peso_rojo, estado)
VALUES ('dedb6dc2-30d3-4589-a56d-07f512f74694', 16, 'a2b3c4d5-1234-5678-9abc-def012345678', 'b9f8e3f9-73a0-48a0-9d92-903d729ac94b', 'LA CUMBRE', '579', 2290, '83a9e6dd-9459-447d-8ddd-a92d2e73fe6c', 'LOS JUNIOR (2)', '770', 2290, 'programada');

-- Pelea 17: EL PADRINO (1) vs PILOTO (1) — 2260g vs 2260g
INSERT INTO peleas (evento_id, numero_pelea, ronda_id, partido_derby_verde_id, placa_verde, anillo_verde, peso_verde, partido_derby_rojo_id, placa_rojo, anillo_rojo, peso_rojo, estado)
VALUES ('dedb6dc2-30d3-4589-a56d-07f512f74694', 17, 'a2b3c4d5-1234-5678-9abc-def012345678', 'c986785e-71ae-49ac-9857-9f245d575df2', 'EL PADRINO (1)', '778', 2260, '215289d1-a538-467f-bf4b-115dcaa42687', 'PILOTO (1)', '798', 2260, 'programada');

-- Pelea 18: PALENQUE (1) vs SE ME FUE LA LEONA Y EL PADRINO (3) — 2180g vs 2140g
INSERT INTO peleas (evento_id, numero_pelea, ronda_id, partido_derby_verde_id, placa_verde, anillo_verde, peso_verde, partido_derby_rojo_id, placa_rojo, anillo_rojo, peso_rojo, estado)
VALUES ('dedb6dc2-30d3-4589-a56d-07f512f74694', 18, 'a2b3c4d5-1234-5678-9abc-def012345678', 'aeb9da66-9b8b-49ab-bb8a-427addc38226', 'PALENQUE (1)', '776', 2180, 'f1a2b3c4-5678-9abc-def0-123456789abc', 'SE ME FUE LA LEONA Y EL PADRINO (3)', '118', 2140, 'programada');

-- Pelea 19: LOS JUNIOR (1) vs VIBORAS BLANCAS Y EL PADRINO — 2230g vs 2220g
INSERT INTO peleas (evento_id, numero_pelea, ronda_id, partido_derby_verde_id, placa_verde, anillo_verde, peso_verde, partido_derby_rojo_id, placa_rojo, anillo_rojo, peso_rojo, estado)
VALUES ('dedb6dc2-30d3-4589-a56d-07f512f74694', 19, 'a2b3c4d5-1234-5678-9abc-def012345678', '83a9e6dd-9459-447d-8ddd-a92d2e73fe6c', 'LOS JUNIOR (1)', '764', 2230, 'd3f0d71d-0d86-43e9-9621-f4cb96b63890', 'VIBORAS BLANCAS Y EL PADRINO', '613', 2220, 'programada');

-- Pelea 20: LA PAROTILLA vs GUANABANO (2) — 2270g vs 2270g
INSERT INTO peleas (evento_id, numero_pelea, ronda_id, partido_derby_verde_id, placa_verde, anillo_verde, peso_verde, partido_derby_rojo_id, placa_rojo, anillo_rojo, peso_rojo, estado)
VALUES ('dedb6dc2-30d3-4589-a56d-07f512f74694', 20, 'a2b3c4d5-1234-5678-9abc-def012345678', 'ae083668-167b-4062-9628-db63bb508a82', 'LA PAROTILLA', '787', 2270, '12413c9a-43ac-4879-bd7d-ed89c8cf545e', 'GUANABANO (2)', '565', 2270, 'programada');

-- Pelea 21: PALENQUE (3) vs ISABELA — 2130g vs 2120g
INSERT INTO peleas (evento_id, numero_pelea, ronda_id, partido_derby_verde_id, placa_verde, anillo_verde, peso_verde, partido_derby_rojo_id, placa_rojo, anillo_rojo, peso_rojo, estado)
VALUES ('dedb6dc2-30d3-4589-a56d-07f512f74694', 21, 'a2b3c4d5-1234-5678-9abc-def012345678', 'aeb9da66-9b8b-49ab-bb8a-427addc38226', 'PALENQUE (3)', '561', 2130, '2adb788a-cd58-4db5-93d7-7a17c0f73824', 'ISABELA', '774', 2120, 'programada');

-- Pelea 22: GARCIA vs EL PADRINO (2) — 2250g vs 2240g
INSERT INTO peleas (evento_id, numero_pelea, ronda_id, partido_derby_verde_id, placa_verde, anillo_verde, peso_verde, partido_derby_rojo_id, placa_rojo, anillo_rojo, peso_rojo, estado)
VALUES ('dedb6dc2-30d3-4589-a56d-07f512f74694', 22, 'a2b3c4d5-1234-5678-9abc-def012345678', '854d0941-0f19-412c-8f81-6817a4039a1c', 'GARCIA', '568', 2250, 'c986785e-71ae-49ac-9857-9f245d575df2', 'EL PADRINO (2)', '552', 2240, 'programada');

COMMIT;
