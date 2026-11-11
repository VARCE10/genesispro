-- ==============================================================================
-- GENESISPRO CARRIERAS · SCHEMA EXTENSION (Carreras de Caballos / Carril)
-- ==============================================================================

-- 1. Extender lb_eventos para soportar tipo de evento (palenque o carreras)
ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS tipo_evento VARCHAR(20) NOT NULL DEFAULT 'palenque';
CREATE INDEX IF NOT EXISTS idx_lb_eventos_tipo ON lb_eventos(tipo_evento, is_active, estado);

-- 2. Cuadras participantes (Equivalente a Partidos en gallos)
CREATE TABLE IF NOT EXISTS lb_cuadras (
    id SERIAL PRIMARY KEY,
    nombre VARCHAR(120) NOT NULL,
    propietario VARCHAR(120) DEFAULT '',
    colores VARCHAR(100) DEFAULT '',
    logotipo_url TEXT DEFAULT '',
    ciudad VARCHAR(100) DEFAULT '',
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Caballos registrados
CREATE TABLE IF NOT EXISTS lb_caballos (
    id SERIAL PRIMARY KEY,
    cuadra_id INTEGER REFERENCES lb_cuadras(id) ON DELETE SET NULL,
    nombre VARCHAR(120) NOT NULL,
    apodo VARCHAR(120) DEFAULT '',
    color_gualdrapa VARCHAR(40) DEFAULT 'rojo', -- rojo, verde, azul, amarillo
    chaquetilla VARCHAR(100) DEFAULT '',
    jinete VARCHAR(120) DEFAULT '',
    peso_jinete_kg NUMERIC(5,2) DEFAULT 0.00,
    record VARCHAR(60) DEFAULT '0-0-0',
    foto_url TEXT DEFAULT '',
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Carreras en el Carril
CREATE TABLE IF NOT EXISTS lb_carreras (
    id SERIAL PRIMARY KEY,
    evento_id INTEGER NOT NULL REFERENCES lb_eventos(id) ON DELETE CASCADE,
    numero_carrera INTEGER NOT NULL,
    nombre_carrera VARCHAR(160) DEFAULT '',
    distancia VARCHAR(60) DEFAULT '250 varas', -- ej: 200 varas, 250 varas, 300 varas, 400 yardas
    caballo_1_id INTEGER REFERENCES lb_caballos(id) ON DELETE RESTRICT,
    caballo_2_id INTEGER REFERENCES lb_caballos(id) ON DELETE RESTRICT,
    ventaja_pactada VARCHAR(100) DEFAULT 'Parejo', -- Parejo, Faja, Pico, Tercia, Blanco
    estado VARCHAR(20) NOT NULL DEFAULT 'programada', -- programada, partideros, abierta, cerrada, en_carrera, foto_finish, finalizada, cancelada
    orden_cola INTEGER NOT NULL DEFAULT 1,
    ganador_caballo_id INTEGER REFERENCES lb_caballos(id) ON DELETE SET NULL,
    foto_finish_url TEXT DEFAULT '',
    tiempo_segundos NUMERIC(8,3) DEFAULT 0.000,
    cronometro_estado VARCHAR(20) NOT NULL DEFAULT 'detenido',
    cronometro_iniciado_at TIMESTAMPTZ,
    cierre_motivo TEXT DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_lb_carreras_evento ON lb_carreras(evento_id, orden_cola);
CREATE INDEX IF NOT EXISTS idx_lb_carreras_estado ON lb_carreras(estado);

-- 5. Órdenes de apuesta P2P en carreras
CREATE TABLE IF NOT EXISTS lb_carreras_ordenes (
    id SERIAL PRIMARY KEY,
    evento_id INTEGER NOT NULL REFERENCES lb_eventos(id) ON DELETE CASCADE,
    carrera_id INTEGER NOT NULL REFERENCES lb_carreras(id) ON DELETE CASCADE,
    usuario_id INTEGER NOT NULL REFERENCES lb_usuarios(id) ON DELETE CASCADE,
    caballo_id INTEGER NOT NULL REFERENCES lb_caballos(id) ON DELETE RESTRICT,
    modalidad VARCHAR(20) NOT NULL DEFAULT 'parejo', -- parejo, doy80, agarro80
    monto_total NUMERIC(14,2) NOT NULL CHECK (monto_total > 0),
    monto_cazado NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    monto_pendiente NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    estado VARCHAR(20) NOT NULL DEFAULT 'abierta', -- abierta, parcial, cazada, cerrada_parcial, devuelta, cancelada, liquidada
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_lb_carreras_ord_match ON lb_carreras_ordenes(carrera_id, caballo_id, modalidad, estado, monto_pendiente);

-- 6. Apuestas Cazadas P2P en carreras
CREATE TABLE IF NOT EXISTS lb_carreras_cazadas (
    id SERIAL PRIMARY KEY,
    evento_id INTEGER NOT NULL REFERENCES lb_eventos(id) ON DELETE CASCADE,
    carrera_id INTEGER NOT NULL REFERENCES lb_carreras(id) ON DELETE CASCADE,
    tipo_momio VARCHAR(20) NOT NULL DEFAULT 'parejo',
    orden_c1_id INTEGER REFERENCES lb_carreras_ordenes(id) ON DELETE RESTRICT,
    usuario_c1_id INTEGER REFERENCES lb_usuarios(id) ON DELETE RESTRICT,
    caballo_c1_id INTEGER REFERENCES lb_caballos(id) ON DELETE RESTRICT,
    monto_c1 NUMERIC(14,2) NOT NULL,
    orden_c2_id INTEGER REFERENCES lb_carreras_ordenes(id) ON DELETE RESTRICT,
    usuario_c2_id INTEGER REFERENCES lb_usuarios(id) ON DELETE RESTRICT,
    caballo_c2_id INTEGER REFERENCES lb_caballos(id) ON DELETE RESTRICT,
    monto_c2 NUMERIC(14,2) NOT NULL,
    estado VARCHAR(20) NOT NULL DEFAULT 'activa', -- activa, gana_c1, gana_c2, empate, cancelada
    ganador_usuario_id INTEGER REFERENCES lb_usuarios(id) ON DELETE SET NULL,
    pago_bruto NUMERIC(14,2) DEFAULT 0.00,
    comision_casa NUMERIC(14,2) DEFAULT 0.00,
    pago_neto_ganador NUMERIC(14,2) DEFAULT 0.00,
    ganancia_neta_ganador NUMERIC(14,2) DEFAULT 0.00,
    settled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_lb_carreras_caz_carrera ON lb_carreras_cazadas(carrera_id, estado);
