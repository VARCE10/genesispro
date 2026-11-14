/**
 * GenesisPro Live — P2P Palenque Betting Exchange & Derby Control Engine
 *
 * Implements:
 * - Forma A Brokerage (10% house fee on net winnings ONLY; 100% refund on unmatched/tabla)
 * - P2P Order Matching: Parejo (1:1) and Doy 80 vs Agarro 80 (10:8 ratio)
 * - Derby Standings: Win = 2 pts, Tabla = 1 pt, Loss = 0 pts, plus Comodín (🃏) support
 * - Flexible Hoja de Cotejo: Pre-load fights, jump/reorder queue, rename/withdraw Partidos
 * - Cashier & Folio System: 5-digit Folios (#35801+), instant balance reload/withdrawal, SPEI notifications
 */

const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const https = require('https');
let XLSX = null;
try { XLSX = require('xlsx'); } catch (e) {}
const db = require('../config/database');
const { Errors, asyncHandler } = require('../middleware/errorHandler');
const logger = require('../config/logger');
const { broadcast, sendToUser, getClientCount } = require('../websocket');
const operatorAccess = require('../services/operatorAccess');
const cashierSchema = require('../services/liveCashier').schemaSQL;
const { saveReceipt } = require('../services/receiptStore');
const withdrawalModule = require('../services/withdrawalWorkflow');
const paymentTickets = require('../services/paymentTickets');
const moderationSchema = require('../services/accountModeration').schemaSQL;
const securityControls = require('../services/securityControls');
const depositProofSchema = require('../services/depositProofs').schemaSQL;
const realtimeAccess = require('../services/realtimeAccess');
const clientIp=require('../services/clientIp');
const r2Service = require('../services/r2Service');
const withdrawalWorkflow = withdrawalModule.createWorkflow({db,Errors});
let cashierSchemaReady = null;
async function ensureCashierSchema() {
  await initLiveBettingSchema();
  if (!cashierSchemaReady) cashierSchemaReady = db.query(operatorAccess.schemaSQL + cashierSchema + withdrawalModule.schemaSQL + paymentTickets.schemaSQL + moderationSchema + securityControls.schemaSQL + depositProofSchema + require('../services/paymentCorrections').schemaSQL).then(()=>require('../services/depositProofs').indexHistory(db,Errors)).then(result=>{logger.info('[Security] Historical deposit proofs indexed',result);return result;}).catch(error => { cashierSchemaReady = null; throw error; });
  await cashierSchemaReady;
}


const DEFAULT_EVENT_CODE = 'PALENQUE-LIVE';

// Prevent Firefox, Safari, and VPN/Cloudflare proxies from caching live state or returning stale 304s
router.use((req, res, next) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    'Pragma': 'no-cache',
    'Expires': '0',
    'Surrogate-Control': 'no-store'
  });
  next();
});

// ─── Password Hashing Helpers (built-in scrypt) ───
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(String(storedHash||''))) return false;
  const [salt, key] = storedHash.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(key, 'hex'), Buffer.from(derived, 'hex'));
}

function round2(num) {
  return Math.round((Number(num) + Number.EPSILON) * 100) / 100;
}

// ─── Database Schema Auto-Initialization ───
let schemaInitialized = false;

async function initLiveBettingSchema() {
  if (schemaInitialized) return;
  try {
    await db.query(`
      CREATE SEQUENCE IF NOT EXISTS lb_folio_seq START WITH 35801 INCREMENT BY 1;

      CREATE TABLE IF NOT EXISTS lb_eventos (
        id SERIAL PRIMARY KEY,
        codigo VARCHAR(32) UNIQUE NOT NULL DEFAULT 'PALENQUE-LIVE',
        nombre VARCHAR(160) NOT NULL,
        subtitulo VARCHAR(160) DEFAULT 'Temporada 2026',
        stream_key VARCHAR(80) DEFAULT 'default/live/anillo1',
        comision_pct NUMERIC(5,2) NOT NULL DEFAULT 10.00,
        apuesta_minima NUMERIC(12,2) NOT NULL DEFAULT 100.00,
        banco_nombre VARCHAR(80) DEFAULT 'BBVA Bancomer',
        banco_clabe VARCHAR(32) DEFAULT '012180001234567890',
        banco_beneficiario VARCHAR(120) DEFAULT 'GENESISPRO PALENQUE',
        whatsapp_cajero VARCHAR(32) DEFAULT '',
        aviso_ticker TEXT DEFAULT 'Bienvenidos a GenesisPro Live — Apuestas P2P en vivo Parejo, Doy 80 y Agarro 80. Pagos garantizados al instante.',
        estado VARCHAR(20) NOT NULL DEFAULT 'en_curso',
        hora_limite_depositos TIMESTAMPTZ,
        depositos_abiertos BOOLEAN NOT NULL DEFAULT TRUE,
        retiros_abiertos BOOLEAN NOT NULL DEFAULT FALSE,
        plazo_retiro_horas INTEGER NOT NULL DEFAULT 24,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS lb_usuarios (
        id SERIAL PRIMARY KEY,
        folio INTEGER UNIQUE NOT NULL DEFAULT nextval('lb_folio_seq'),
        username VARCHAR(60) UNIQUE NOT NULL,
        nombre VARCHAR(120) NOT NULL,
        telefono VARCHAR(30),
        password_hash VARCHAR(200) NOT NULL,
        rol VARCHAR(20) NOT NULL DEFAULT 'apostador',
        saldo NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (saldo >= 0),
        saldo_retenido NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (saldo_retenido >= 0),
        saldo_retiro_pendiente NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (saldo_retiro_pendiente >= 0),
        activo BOOLEAN DEFAULT TRUE,
        session_token VARCHAR(120),
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS lb_partidos (
        id SERIAL PRIMARY KEY,
        evento_id INTEGER NOT NULL REFERENCES lb_eventos(id) ON DELETE CASCADE,
        nombre VARCHAR(120) NOT NULL,
        responsable VARCHAR(120) DEFAULT '',
        es_comodin BOOLEAN NOT NULL DEFAULT FALSE,
        estado VARCHAR(20) NOT NULL DEFAULT 'activo',
        peleas_jugadas INTEGER NOT NULL DEFAULT 0,
        peleas_ganadas INTEGER NOT NULL DEFAULT 0,
        peleas_empatadas INTEGER NOT NULL DEFAULT 0,
        peleas_perdidas INTEGER NOT NULL DEFAULT 0,
        puntos INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS lb_peleas (
        id SERIAL PRIMARY KEY,
        evento_id INTEGER NOT NULL REFERENCES lb_eventos(id) ON DELETE CASCADE,
        numero_pelea INTEGER NOT NULL,
        ronda INTEGER NOT NULL DEFAULT 1,
        orden_cola INTEGER NOT NULL DEFAULT 1,
        partido_rojo_id INTEGER REFERENCES lb_partidos(id) ON DELETE SET NULL,
        partido_rojo_nombre VARCHAR(120) NOT NULL,
        anillo_rojo VARCHAR(50) DEFAULT '',
        peso_rojo INTEGER,
        partido_verde_id INTEGER REFERENCES lb_partidos(id) ON DELETE SET NULL,
        partido_verde_nombre VARCHAR(120) NOT NULL,
        anillo_verde VARCHAR(50) DEFAULT '',
        peso_verde INTEGER,
        estado VARCHAR(25) NOT NULL DEFAULT 'programada',
        ganador VARCHAR(15),
        notas TEXT DEFAULT '',
        abierta_at TIMESTAMPTZ,
        cerrada_at TIMESTAMPTZ,
        finalizada_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS lb_ordenes (
        id SERIAL PRIMARY KEY,
        evento_id INTEGER NOT NULL REFERENCES lb_eventos(id) ON DELETE CASCADE,
        pelea_id INTEGER NOT NULL REFERENCES lb_peleas(id) ON DELETE CASCADE,
        usuario_id INTEGER NOT NULL REFERENCES lb_usuarios(id),
        color VARCHAR(10) NOT NULL CHECK (color IN ('rojo', 'verde')),
        modalidad VARCHAR(15) NOT NULL CHECK (modalidad IN ('parejo', 'doy80', 'agarro80')),
        monto_total NUMERIC(14,2) NOT NULL CHECK (monto_total > 0),
        monto_cazado NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (monto_cazado >= 0),
        monto_pendiente NUMERIC(14,2) NOT NULL CHECK (monto_pendiente >= 0),
        estado VARCHAR(25) NOT NULL DEFAULT 'abierta',
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS lb_cazadas (
        id SERIAL PRIMARY KEY,
        evento_id INTEGER NOT NULL REFERENCES lb_eventos(id) ON DELETE CASCADE,
        pelea_id INTEGER NOT NULL REFERENCES lb_peleas(id) ON DELETE CASCADE,
        tipo_momio VARCHAR(15) NOT NULL,
        orden_rojo_id INTEGER NOT NULL REFERENCES lb_ordenes(id),
        usuario_rojo_id INTEGER NOT NULL REFERENCES lb_usuarios(id),
        modalidad_rojo VARCHAR(15) NOT NULL,
        monto_rojo NUMERIC(14,2) NOT NULL,
        orden_verde_id INTEGER NOT NULL REFERENCES lb_ordenes(id),
        usuario_verde_id INTEGER NOT NULL REFERENCES lb_usuarios(id),
        modalidad_verde VARCHAR(15) NOT NULL,
        monto_verde NUMERIC(14,2) NOT NULL,
        estado VARCHAR(20) NOT NULL DEFAULT 'activa',
        ganador_usuario_id INTEGER REFERENCES lb_usuarios(id),
        pago_bruto NUMERIC(14,2) DEFAULT 0.00,
        comision_casa NUMERIC(14,2) DEFAULT 0.00,
        pago_neto_ganador NUMERIC(14,2) DEFAULT 0.00,
        ganancia_neta_ganador NUMERIC(14,2) DEFAULT 0.00,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        settled_at TIMESTAMPTZ
      );

      CREATE TABLE IF NOT EXISTS lb_transacciones (
        id SERIAL PRIMARY KEY,
        usuario_id INTEGER NOT NULL REFERENCES lb_usuarios(id),
        tipo VARCHAR(30) NOT NULL,
        monto NUMERIC(14,2) NOT NULL,
        saldo_anterior NUMERIC(14,2) NOT NULL,
        saldo_nuevo NUMERIC(14,2) NOT NULL,
        referencia VARCHAR(240),
        pelea_id INTEGER REFERENCES lb_peleas(id) ON DELETE SET NULL,
        created_by INTEGER REFERENCES lb_usuarios(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS lb_solicitudes_pago (
        id SERIAL PRIMARY KEY,
        evento_id INTEGER NOT NULL REFERENCES lb_eventos(id) ON DELETE CASCADE,
        usuario_id INTEGER NOT NULL REFERENCES lb_usuarios(id),
        tipo VARCHAR(20) NOT NULL CHECK (tipo IN ('deposito', 'retiro')),
        monto NUMERIC(14,2) NOT NULL CHECK (monto > 0),
        banco VARCHAR(80) DEFAULT '',
        referencia_spei VARCHAR(120) DEFAULT '',
        clabe_destino VARCHAR(40) DEFAULT '',
        beneficiario VARCHAR(120) DEFAULT '',
        comprobante_url TEXT DEFAULT '',
        notas TEXT DEFAULT '',
        estado VARCHAR(20) NOT NULL DEFAULT 'pendiente',
        atendido_por INTEGER REFERENCES lb_usuarios(id) ON DELETE SET NULL,
        atendido_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS hora_limite_depositos TIMESTAMPTZ;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS depositos_abiertos BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS retiros_abiertos BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS plazo_retiro_horas INTEGER NOT NULL DEFAULT 24;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS minutos_gratis INTEGER NOT NULL DEFAULT 10;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS deposito_minimo NUMERIC(14,2) NOT NULL DEFAULT 200.00;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS peleas_max_inactivo INTEGER NOT NULL DEFAULT 6;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS cargo_retiro_sin_jugar_pct NUMERIC(5,2) NOT NULL DEFAULT 20.00;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS pesos_obligatorios VARCHAR(160) DEFAULT '';
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS tolerancia_peso VARCHAR(60) DEFAULT '';
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS entrada_partido NUMERIC(12,2) DEFAULT 0.00;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS por_pelea NUMERIC(12,2) DEFAULT 0.00;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS reglas_derby TEXT DEFAULT '';
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS pelea_anillo1_id INT DEFAULT NULL;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS pelea_anillo2_id INT DEFAULT NULL;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS camara_activa_defecto VARCHAR(80) DEFAULT 'anillo1';
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS stream_key_anillo2 VARCHAR(80) DEFAULT 'default/live/anillo2';
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS modo_dos_anillos BOOLEAN DEFAULT FALSE;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS hora_pesaje VARCHAR(40) DEFAULT '15:00 hrs';
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS hora_inicio VARCHAR(40) DEFAULT '17:00 hrs';
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS fecha_evento VARCHAR(60) DEFAULT '';
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS whatsapp_grupo_jid VARCHAR(120) DEFAULT '';
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT false;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS cantidad_camaras INTEGER DEFAULT 2;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS camaras_config JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS mostrar_tabla_publico BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE lb_peleas ADD COLUMN IF NOT EXISTS anillo_ruedo INT DEFAULT 1;
      ALTER TABLE lb_peleas ADD COLUMN IF NOT EXISTS tiempo_segundos INT DEFAULT 0;
      ALTER TABLE lb_peleas ADD COLUMN IF NOT EXISTS cronometro_estado VARCHAR(20) DEFAULT 'detenido';
      ALTER TABLE lb_peleas ADD COLUMN IF NOT EXISTS cronometro_iniciado_at TIMESTAMPTZ DEFAULT NULL;
      ALTER TABLE lb_peleas ADD COLUMN IF NOT EXISTS mostrar_cintillo BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE lb_peleas ADD COLUMN IF NOT EXISTS cambio_navajas_activo BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE lb_peleas ADD COLUMN IF NOT EXISTS cambio_navajas_iniciado_at TIMESTAMPTZ DEFAULT NULL;
      ALTER TABLE lb_peleas ADD COLUMN IF NOT EXISTS cambio_navajas_duracion_seg INTEGER NOT NULL DEFAULT 120;
      ALTER TABLE lb_peleas ADD COLUMN IF NOT EXISTS motivo_alterno VARCHAR(20) DEFAULT NULL;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS principal_dos_camaras BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS modo_test BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE lb_usuarios ADD COLUMN IF NOT EXISTS saldo_retiro_pendiente NUMERIC(14,2) NOT NULL DEFAULT 0.00;
      ALTER TABLE lb_usuarios ADD COLUMN IF NOT EXISTS preview_started_at TIMESTAMPTZ;
      ALTER TABLE lb_usuarios ADD COLUMN IF NOT EXISTS email VARCHAR(120);
      ALTER TABLE lb_usuarios ADD COLUMN IF NOT EXISTS es_vip BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE lb_usuarios ADD COLUMN IF NOT EXISTS rol_vip VARCHAR(20) NOT NULL DEFAULT 'ninguno';
      ALTER TABLE lb_usuarios ADD COLUMN IF NOT EXISTS aval_primario_id INTEGER REFERENCES lb_usuarios(id) ON DELETE SET NULL;
      ALTER TABLE lb_usuarios ADD COLUMN IF NOT EXISTS saldo_custodia NUMERIC(14,2) NOT NULL DEFAULT 0.00;
      ALTER TABLE lb_usuarios ADD COLUMN IF NOT EXISTS limite_aval NUMERIC(14,2) NOT NULL DEFAULT 500000.00;
      ALTER TABLE lb_usuarios ADD COLUMN IF NOT EXISTS prorroga_peleas_restantes INT NOT NULL DEFAULT 0;
      ALTER TABLE lb_usuarios ADD COLUMN IF NOT EXISTS prorroga_evento_id INT DEFAULT NULL;
      ALTER TABLE lb_usuarios ADD COLUMN IF NOT EXISTS bloqueado_inactividad_hasta TIMESTAMPTZ DEFAULT NULL;
      ALTER TABLE lb_solicitudes_pago ADD COLUMN IF NOT EXISTS comprobante_url TEXT DEFAULT '';
      ALTER TABLE lb_solicitudes_pago ADD COLUMN IF NOT EXISTS comision_retiro NUMERIC(14,2) NOT NULL DEFAULT 0.00;
      ALTER TABLE lb_solicitudes_pago ADD COLUMN IF NOT EXISTS monto_neto NUMERIC(14,2) NOT NULL DEFAULT 0.00;

      CREATE TABLE IF NOT EXISTS lb_password_resets (
        id SERIAL PRIMARY KEY,
        usuario_id INTEGER NOT NULL REFERENCES lb_usuarios(id) ON DELETE CASCADE,
        codigo VARCHAR(10) NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        used BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS lb_invitaciones_vip (
        id SERIAL PRIMARY KEY,
        codigo_token VARCHAR(60) UNIQUE NOT NULL,
        primario_id INTEGER NOT NULL REFERENCES lb_usuarios(id) ON DELETE CASCADE,
        nombre_invitado VARCHAR(120) NOT NULL,
        telefono_autorizado VARCHAR(20) NOT NULL,
        usado BOOLEAN NOT NULL DEFAULT FALSE,
        secundario_usuario_id INTEGER REFERENCES lb_usuarios(id) ON DELETE SET NULL,
        intentos_fallidos INTEGER NOT NULL DEFAULT 0,
        expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '48 hours'),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        used_at TIMESTAMPTZ
      );

      CREATE TABLE IF NOT EXISTS lb_solicitudes_custodia_vip (
        id SERIAL PRIMARY KEY,
        primario_id INTEGER NOT NULL REFERENCES lb_usuarios(id) ON DELETE CASCADE,
        secundario_id INTEGER NOT NULL REFERENCES lb_usuarios(id) ON DELETE CASCADE,
        monto NUMERIC(14,2) NOT NULL,
        estado VARCHAR(20) NOT NULL DEFAULT 'pendiente',
        notas TEXT DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        confirmed_at TIMESTAMPTZ
      );

      CREATE INDEX IF NOT EXISTS idx_lb_usuarios_email ON lb_usuarios(LOWER(email));
      CREATE INDEX IF NOT EXISTS idx_lb_usuarios_vip ON lb_usuarios(es_vip, rol_vip, aval_primario_id);
      CREATE INDEX IF NOT EXISTS idx_lb_invitaciones_vip_token ON lb_invitaciones_vip(codigo_token);
      CREATE INDEX IF NOT EXISTS idx_lb_custodia_vip_sec ON lb_solicitudes_custodia_vip(secundario_id, estado);
      CREATE INDEX IF NOT EXISTS idx_lb_resets_user ON lb_password_resets(usuario_id, codigo, used, expires_at);
      CREATE INDEX IF NOT EXISTS idx_lb_ordenes_book ON lb_ordenes(pelea_id, color, modalidad, estado, created_at);
      CREATE INDEX IF NOT EXISTS idx_lb_ordenes_user ON lb_ordenes(usuario_id, pelea_id);
      CREATE INDEX IF NOT EXISTS idx_lb_cazadas_pelea ON lb_cazadas(pelea_id, estado);
      CREATE INDEX IF NOT EXISTS idx_lb_peleas_evento ON lb_peleas(evento_id, orden_cola);
    `);

    // Ensure default event exists
    const { rows: existingEvents } = await db.query(
      `SELECT * FROM lb_eventos WHERE codigo = $1`,
      [DEFAULT_EVENT_CODE]
    );

    let eventoId;
    if (existingEvents.length === 0) {
      const { rows: [ev] } = await db.query(
        `INSERT INTO lb_eventos (codigo, nombre, subtitulo, stream_key, comision_pct, apuesta_minima)
         VALUES ($1, $2, $3, $4, 10.00, 100.00)
         RETURNING id`,
        [DEFAULT_EVENT_CODE, 'GRAN DERBY GENESISPRO VIP', 'Palenque En Vivo • Temporada 2026', 'default/live/anillo1']
      );
      eventoId = ev.id;
    } else {
      eventoId = existingEvents[0].id;
    }

    // Ensure default Admin / Judge user exists (Folio #35800)
    const { rows: adminRows } = await db.query(
      `SELECT id FROM lb_usuarios WHERE username = 'admin'`
    );
    if (adminRows.length === 0) {
      const adminToken = crypto.randomBytes(24).toString('hex');
      await db.query(
        `INSERT INTO lb_usuarios (folio, username, nombre, telefono, password_hash, rol, saldo, session_token)
         VALUES (35800, 'admin', 'Juez / Cajero General', '0000000000', $1, 'admin', 100000.00, $2)
         ON CONFLICT (folio) DO NOTHING`,
        [hashPassword('admin123'), adminToken]
      );
    }

    // Seed initial Hoja de Cotejo & Partidos if empty so the board is ready to test
    const { rows: partidoCount } = await db.query(
      `SELECT COUNT(*)::int AS cnt FROM lb_partidos WHERE evento_id = $1`,
      [eventoId]
    );
    if (partidoCount[0].cnt === 0) {
      const p1 = await db.query(
        `INSERT INTO lb_partidos (evento_id, nombre, responsable, es_comodin) VALUES ($1, 'Rancho El Centenario', 'Don Jorge', FALSE) RETURNING id, nombre`,
        [eventoId]
      );
      const p2 = await db.query(
        `INSERT INTO lb_partidos (evento_id, nombre, responsable, es_comodin) VALUES ($1, 'Quinta San Marcos', 'Ing. Roberto', FALSE) RETURNING id, nombre`,
        [eventoId]
      );
      const p3 = await db.query(
        `INSERT INTO lb_partidos (evento_id, nombre, responsable, es_comodin) VALUES ($1, 'Gallera Los Altos', 'Lic. Miguel', FALSE) RETURNING id, nombre`,
        [eventoId]
      );
      const p4 = await db.query(
        `INSERT INTO lb_partidos (evento_id, nombre, responsable, es_comodin) VALUES ($1, 'Partido Tierra Caliente', 'Comandante Rafa', FALSE) RETURNING id, nombre`,
        [eventoId]
      );
      const p5 = await db.query(
        `INSERT INTO lb_partidos (evento_id, nombre, responsable, es_comodin) VALUES ($1, 'Criadero La Joya (Comodín)', 'Casa / Invitado', TRUE) RETURNING id, nombre`,
        [eventoId]
      );

      // Seed 3 fights in Hoja de Cotejo (Fight 1 prepared in ring, Fight 2 and 3 scheduled)
      await db.query(
        `INSERT INTO lb_peleas (evento_id, numero_pelea, ronda, orden_cola, partido_rojo_id, partido_rojo_nombre, anillo_rojo, peso_rojo, partido_verde_id, partido_verde_nombre, anillo_verde, peso_verde, estado)
         VALUES
         ($1, 1, 1, 1, $2, $3, '1042', 2250, $4, $5, '2088', 2260, 'preparada'),
         ($1, 2, 1, 2, $6, $7, '3110', 2300, $8, $9, '4015', 2290, 'programada'),
         ($1, 3, 1, 3, $2, $3, '1049', 2400, $10, $11, '9901', 2390, 'programada')`,
        [
          eventoId,
          p1.rows[0].id, p1.rows[0].nombre,
          p2.rows[0].id, p2.rows[0].nombre,
          p3.rows[0].id, p3.rows[0].nombre,
          p4.rows[0].id, p4.rows[0].nombre,
          p5.rows[0].id, p5.rows[0].nombre
        ]
      );
    }

    schemaInitialized = true;
    logger.info('[LiveBetting] Schema and default Palenque event initialized.');
  } catch (err) {
    logger.error('[LiveBetting] Failed to initialize schema:', err);
  }
}

// Run initialization on load
initLiveBettingSchema();

// ─── Helper: Recalculate Derby Standings (2 pts Win, 1 pt Tabla, 0 pts Loss) ───
async function recalcularTablaPosiciones(client, eventoId) {
  const dbConn = client || db;
  await dbConn.query(
    `UPDATE lb_partidos
     SET peleas_jugadas = 0,
         peleas_ganadas = 0,
         peleas_empatadas = 0,
         peleas_perdidas = 0,
         puntos = 0
     WHERE evento_id = $1`,
    [eventoId]
  );

  const { rows: peleasFinalizadas } = await dbConn.query(
    `SELECT partido_rojo_id, partido_verde_id, ganador
     FROM lb_peleas
     WHERE evento_id = $1 AND estado = 'finalizada' AND ganador IN ('rojo', 'verde', 'tabla')`,
    [eventoId]
  );

  const stats = new Map();
  const ensureStat = (id) => {
    if (!id) return null;
    if (!stats.has(id)) {
      stats.set(id, { pj: 0, pg: 0, pe: 0, pp: 0, pts: 0 });
    }
    return stats.get(id);
  };

  for (const p of peleasFinalizadas) {
    const r = ensureStat(p.partido_rojo_id);
    const v = ensureStat(p.partido_verde_id);

    if (p.ganador === 'rojo') {
      if (r) { r.pj++; r.pg++; r.pts += 2; }
      if (v) { v.pj++; v.pp++; }
    } else if (p.ganador === 'verde') {
      if (v) { v.pj++; v.pg++; v.pts += 2; }
      if (r) { r.pj++; r.pp++; }
    } else if (p.ganador === 'tabla') {
      if (r) { r.pj++; r.pe++; r.pts += 1; }
      if (v) { v.pj++; v.pe++; v.pts += 1; }
    }
  }

  for (const [partidoId, s] of stats.entries()) {
    await dbConn.query(
      `UPDATE lb_partidos
       SET peleas_jugadas = $1,
           peleas_ganadas = $2,
           peleas_empatadas = $3,
           peleas_perdidas = $4,
           puntos = $5
       WHERE id = $6 AND evento_id = $7`,
      [s.pj, s.pg, s.pe, s.pp, s.pts, partidoId, eventoId]
    );
  }
}

// ─── Helper: Get Active Event ───
async function getActiveEvent(codigo = DEFAULT_EVENT_CODE) {
  await initLiveBettingSchema();
  if (codigo && codigo !== DEFAULT_EVENT_CODE) {
    const { rows } = await db.query(
      `SELECT * FROM lb_eventos WHERE codigo = $1 AND (tipo_evento = 'palenque' OR tipo_evento IS NULL) LIMIT 1`,
      [codigo]
    );
    if (rows[0]) return rows[0];
  }

  // 0. Primary preference: Explicitly selected active event
  const { rows: selectedRows } = await db.query(
    `SELECT * FROM lb_eventos WHERE is_active = true AND (tipo_evento = 'palenque' OR tipo_evento IS NULL) ORDER BY id DESC LIMIT 1`
  );
  if (selectedRows[0]) return selectedRows[0];

  // 1. Fallback preference: Event currently in progress ('en_curso')
  const { rows: activeRows } = await db.query(
    `SELECT * FROM lb_eventos WHERE estado = 'en_curso' AND (tipo_evento = 'palenque' OR tipo_evento IS NULL) ORDER BY id DESC LIMIT 1`
  );
  if (activeRows[0]) return activeRows[0];

  // 2. Fallback preference: Next scheduled event ('programado')
  const { rows: schedRows } = await db.query(
    `SELECT * FROM lb_eventos WHERE estado = 'programado' AND (tipo_evento = 'palenque' OR tipo_evento IS NULL) ORDER BY id DESC LIMIT 1`
  );
  if (schedRows[0]) return schedRows[0];

  // 3. Fallback: Latest event
  const { rows: fallbackRows } = await db.query(
    `SELECT * FROM lb_eventos WHERE (tipo_evento = 'palenque' OR tipo_evento IS NULL) ORDER BY id DESC LIMIT 1`
  );
  return fallbackRows[0] || null;
}

// ─── Helper: Build Complete Public State for Event ───
async function buildPublicState(eventoCodigo = DEFAULT_EVENT_CODE) {
  const evento = await getActiveEvent(eventoCodigo);
  if (!evento) throw Errors.notFound('Evento en vivo');

  // 1. Get Standings / Partidos
  const { rows: tablaPosiciones } = await db.query(
    `SELECT id, nombre, responsable, es_comodin, estado,
            peleas_jugadas, peleas_ganadas, peleas_empatadas, peleas_perdidas, puntos
     FROM lb_partidos
     WHERE evento_id = $1
     ORDER BY
       CASE WHEN estado = 'retirado' THEN 2 WHEN es_comodin = TRUE THEN 1 ELSE 0 END ASC,
       puntos DESC,
       peleas_ganadas DESC,
       peleas_jugadas ASC,
       id ASC`,
    [evento.id]
  );

  const partidosMap = new Map(tablaPosiciones.map(p => [p.id, p]));

  // 2. Get Hoja de Cotejo (all fights ordered by orden_cola)
  const { rows: hojaCotejoRaw } = await db.query(
    `SELECT p.*,
            pr.puntos AS rojo_puntos, pr.es_comodin AS rojo_es_comodin, pr.estado AS rojo_estado_partido,
            pr.peleas_ganadas AS rojo_pg, pr.peleas_empatadas AS rojo_pe, pr.peleas_perdidas AS rojo_pp,
            pv.puntos AS verde_puntos, pv.es_comodin AS verde_es_comodin, pv.estado AS verde_estado_partido,
            pv.peleas_ganadas AS verde_pg, pv.peleas_empatadas AS verde_pe, pv.peleas_perdidas AS verde_pp
     FROM lb_peleas p
     LEFT JOIN lb_partidos pr ON pr.id = p.partido_rojo_id
     LEFT JOIN lb_partidos pv ON pv.id = p.partido_verde_id
     WHERE p.evento_id = $1
     ORDER BY p.orden_cola ASC, p.numero_pelea ASC`,
    [evento.id]
  );

  // 3. Determine Active Fight in Ring 1 & Ring 2 independently:
  let peleaActiva =
    (evento.pelea_anillo1_id ? hojaCotejoRaw.find(p => p.id === evento.pelea_anillo1_id && ['preparada', 'abierta', 'cerrada', 'en_combate', 'programada'].includes(p.estado)) : null) ||
    hojaCotejoRaw.find(p => (p.anillo_ruedo === 1 || !p.anillo_ruedo) && ['abierta', 'cerrada', 'en_combate'].includes(p.estado)) ||
    hojaCotejoRaw.find(p => (p.anillo_ruedo === 1 || !p.anillo_ruedo) && p.estado === 'preparada') ||
    hojaCotejoRaw.find(p => (p.anillo_ruedo === 1 || !p.anillo_ruedo) && p.estado === 'programada') ||
    [...hojaCotejoRaw].filter(p => (p.anillo_ruedo === 1 || !p.anillo_ruedo) && p.estado === 'finalizada').sort((a, b) => new Date(b.finalizada_at || 0) - new Date(a.finalizada_at || 0))[0] ||
    null;

  let peleaAnillo2 = evento.modo_dos_anillos ? (
    (evento.pelea_anillo2_id ? hojaCotejoRaw.find(p => p.id === evento.pelea_anillo2_id && ['preparada', 'abierta', 'cerrada', 'en_combate', 'programada'].includes(p.estado)) : null) ||
    hojaCotejoRaw.find(p => p.anillo_ruedo === 2 && ['abierta', 'cerrada', 'en_combate'].includes(p.estado)) ||
    hojaCotejoRaw.find(p => p.anillo_ruedo === 2 && p.estado === 'preparada') ||
    hojaCotejoRaw.find(p => p.anillo_ruedo === 2 && p.estado === 'programada') ||
    null
  ) : null;

  // Also get the latest finished fight for the "Último Resultado" banner
  const ultimoResultado = [...hojaCotejoRaw]
    .filter(p => p.estado === 'finalizada' && p.ganador)
    .sort((a, b) => new Date(b.finalizada_at || 0) - new Date(a.finalizada_at || 0))[0] || null;

  // 4. Calculate Orderbook & Matched Totals independently for peleaActiva (Anillo 1) and peleaAnillo2 (Anillo 2)
  async function computeOrderbookForFight(peleaId) {
    const ob = {
      esperando: {
        rojo: { parejo: 0, doy80: 0, agarro80: 0, ordenes: 0 },
        verde: { parejo: 0, doy80: 0, agarro80: 0, ordenes: 0 },
      },
      liquidezInmediata: {
        rojo: { parejo: 0, doy80: 0, agarro80: 0 },
        verde: { parejo: 0, doy80: 0, agarro80: 0 },
      },
      totalCazadoRojo: 0,
      totalCazadoVerde: 0,
      totalCazadasCount: 0,
      cazadasRecientes: [],
    };
    if (!peleaId) return ob;

    const { rows: bookRows } = await db.query(
      `SELECT color, modalidad,
              COALESCE(SUM(monto_pendiente), 0)::numeric(14,2) AS pendiente,
              COUNT(*)::int AS count
       FROM lb_ordenes
       WHERE pelea_id = $1 AND estado IN ('abierta', 'parcial') AND monto_pendiente > 0
       GROUP BY color, modalidad`,
      [peleaId]
    );

    for (const r of bookRows) {
      if (ob.esperando[r.color] && ob.esperando[r.color][r.modalidad] !== undefined) {
        ob.esperando[r.color][r.modalidad] = Number(r.pendiente);
        ob.esperando[r.color].ordenes += r.count;
      }
    }

    ob.liquidezInmediata.rojo.parejo = round2(ob.esperando.verde.parejo);
    ob.liquidezInmediata.rojo.doy80 = round2(ob.esperando.verde.agarro80 * 1.25);
    ob.liquidezInmediata.rojo.agarro80 = round2(ob.esperando.verde.doy80 * 0.80);

    ob.liquidezInmediata.verde.parejo = round2(ob.esperando.rojo.parejo);
    ob.liquidezInmediata.verde.doy80 = round2(ob.esperando.rojo.agarro80 * 1.25);
    ob.liquidezInmediata.verde.agarro80 = round2(ob.esperando.rojo.doy80 * 0.80);

    const { rows: [cazadasSum] } = await db.query(
      `SELECT COALESCE(SUM(monto_rojo), 0)::numeric(14,2) AS suma_rojo,
              COALESCE(SUM(monto_verde), 0)::numeric(14,2) AS suma_verde,
              COUNT(*)::int AS cnt
       FROM lb_cazadas
       WHERE pelea_id = $1`,
      [peleaId]
    );
    if (cazadasSum) {
      ob.totalCazadoRojo = Number(cazadasSum.suma_rojo);
      ob.totalCazadoVerde = Number(cazadasSum.suma_verde);
      ob.totalCazadasCount = cazadasSum.cnt;
    }

    const { rows: recentMatches } = await db.query(
      `SELECT c.id, c.tipo_momio, c.modalidad_rojo, c.monto_rojo, c.modalidad_verde, c.monto_verde, c.created_at,
              ur.folio AS folio_rojo, uv.folio AS folio_verde
       FROM lb_cazadas c
       JOIN lb_usuarios ur ON ur.id = c.usuario_rojo_id
       JOIN lb_usuarios uv ON uv.id = c.usuario_verde_id
       WHERE c.pelea_id = $1
       ORDER BY c.id DESC
       LIMIT 12`,
      [peleaId]
    );
    ob.cazadasRecientes = recentMatches;
    return ob;
  }

  const orderbook = await computeOrderbookForFight(peleaActiva ? peleaActiva.id : null);
  const orderbookAnillo2 = await computeOrderbookForFight(peleaAnillo2 ? peleaAnillo2.id : null);

  let proximoEvento = null;
  try {
    const { rows: [prox] } = await db.query(`
      SELECT id, codigo, nombre, subtitulo, fecha_evento, hora_pesaje, hora_inicio,
             entrada_partido, por_pelea, pesos_obligatorios, tolerancia_peso, reglas_derby, whatsapp_grupo_url
      FROM lb_eventos
      WHERE id != $1 AND estado = 'programado' AND (tipo_evento = 'palenque' OR tipo_evento IS NULL)
      ORDER BY id ASC
      LIMIT 1
    `, [evento.id]);
    proximoEvento = prox || null;
  } catch (errProx) {
    logger.warn('[buildPublicState] Error getting proximoEvento:', errProx.message);
  }

  return {
    evento,
    peleaActiva,
    peleaAnillo2,
    ultimoResultado,
    orderbook,
    orderbookAnillo2,
    tablaPosiciones,
    hojaCotejo: hojaCotejoRaw,
    proximoEvento,
    viewers: Math.max(1, getClientCount(evento.codigo) + getClientCount(String(evento.id))),
  };
}

// ─── Helper: Broadcast Public State Update ───
async function broadcastEventState(extraPayload = {}) {
  try {
    const state = await buildPublicState(DEFAULT_EVENT_CODE);
    const payload = {
      type: 'state_update',
      ...extraPayload,
      state,
      ts: Date.now(),
    };
    broadcast(DEFAULT_EVENT_CODE, payload);
    broadcast(String(state.evento.id), payload);
    return state;
  } catch (err) {
    logger.error('[LiveBetting] Error broadcasting state:', err);
    return null;
  }
}

// ─── Auth Middleware for Bettors & Operators ───
async function authenticateBettor(req, res, next) {
  try {
    await ensureCashierSchema();
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : (req.headers['x-lb-token'] || '');

    if (!token) {
      return next(Errors.unauthorized('Inicia sesión con tu Folio o usuario para apostar'));
    }

    const { rows: [user] } = await db.query(
      `SELECT id, folio, username, nombre, telefono, email, rol, saldo, saldo_retenido, activo
       FROM lb_usuarios
       WHERE session_token = $1`,
      [token]
    );

    if (!user || !user.activo) {
      return next(Errors.unauthorized('Sesión inválida o expirada. Vuelve a iniciar sesión.'));
    }

    req.lbUser = user;
    req.lbAuthentication={kind:'bearer',hash:realtimeAccess.digest(token)};
    next();
  } catch (err) {
    next(err);
  }
}

async function authenticateOperator(req, res, next) {
  try {
    if(req.lbOperatorVerified)return next();
    const finish=()=>{operatorAccess.assertOrigin(req,Errors);req.lbOperatorVerified=true;return next();};
    await ensureCashierSchema();
    const session = await operatorAccess.findSession(db, req, Errors);
    if (session) { req.lbOperator = session;req.lbAuthentication={kind:'operator_cookie',hash:operatorAccess.digest(operatorAccess.readCookie(req))}; return finish(); }
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : (req.headers['x-lb-token'] || '');
    if (token) {
      const { rows: [user] } = await db.query('SELECT id,folio,username,nombre,rol,activo FROM lb_usuarios WHERE session_token=$1', [token]);
      if (user?.activo && ['admin','juez','cajero'].includes(user.rol)) { req.lbOperator=user;req.lbAuthentication={kind:'bearer',hash:realtimeAccess.digest(token)}; return finish(); }
      if (user?.activo) return next(Errors.forbidden('Esta operación requiere una cuenta de operador.'));
    }
    return next(Errors.unauthorized('Inicia sesión de operador para abrir la caja o la mesa de control.'));
  } catch (error) { next(error); }
}

// ─── Anti-Bot & Anti-Piracy Security Helpers ───
const CHALLENGE_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const ipRateLimits = new Map(); // ip -> { regCount, regResetAt, loginFails, loginResetAt, opLoginFails, opLoginResetAt }

function getClientIp(req) {return clientIp.address(req);}

function checkRateLimit(ip, kind) {
  const now = Date.now();
  let rec = ipRateLimits.get(ip);
  if (!rec) {
    rec = { regCount: 0, regResetAt: now + 30 * 60 * 1000, loginFails: 0, loginResetAt: now + 10 * 60 * 1000, opLoginFails: 0, opLoginResetAt: now + 15 * 60 * 1000 };
    ipRateLimits.set(ip, rec);
  }
  if (now > rec.regResetAt) { rec.regCount = 0; rec.regResetAt = now + 30 * 60 * 1000; }
  if (now > rec.loginResetAt) { rec.loginFails = 0; rec.loginResetAt = now + 10 * 60 * 1000; }
  if (now > rec.opLoginResetAt) { rec.opLoginFails = 0; rec.opLoginResetAt = now + 15 * 60 * 1000; }

  if (kind === 'register' && rec.regCount >= 6) {
    throw Errors.badRequest('Demasiados registros desde esta conexión. Espera unos minutos o contacta a Caja.');
  }
  // 'login' = apostadores (umbral más alto, mayor volumen, menor privilegio).
  if (kind === 'login' && rec.loginFails >= 10) {
    throw Errors.badRequest('Demasiados intentos fallidos. Espera 10 minutos por seguridad anti-bots.');
  }
  // 'login_operador' = operadores (admin/juez/cajero) y reauth — contador independiente del de
  // apostadores para que, en la red compartida de un palenque, fallos de un apostador no agoten
  // el cupo del operador. Umbral más bajo porque protege rutas de mayor privilegio sobre dinero.
  if (kind === 'login_operador' && rec.opLoginFails >= 5) {
    logger.warn(`[RateLimit] IP ${ip} bloqueada en login_operador tras ${rec.opLoginFails} fallos`);
    throw Errors.badRequest('Demasiados intentos fallidos de operador. Espera 15 minutos por seguridad.');
  }
  return rec;
}

// Rate limit de apuestas por usuario (no por IP: varios apostadores comparten red en el
// palenque). Umbral generoso — protege contra scripts/bots automatizados, no contra el
// apostador humano apostando rápido en vivo.
const userOrderRateLimits = new Map(); // `${userId}:${kind}` -> { count, resetAt }
function checkOrderRateLimit(userId, kind = 'crear') {
  const key = `${userId}:${kind}`;
  const now = Date.now();
  let rec = userOrderRateLimits.get(key);
  if (!rec || now > rec.resetAt) {
    rec = { count: 0, resetAt: now + 60 * 1000 };
    userOrderRateLimits.set(key, rec);
  }
  rec.count += 1;
  if (rec.count > 30) {
    throw Errors.badRequest('Demasiadas apuestas en poco tiempo. Espera un momento.');
  }
}

function signHmac(payloadStr) {
  return crypto.createHmac('sha256', CHALLENGE_SECRET).update(payloadStr).digest('hex').slice(0, 32);
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

function validatePasswordOrPin(pw) {
  if (!pw || typeof pw !== 'string') return false;
  const trimmed = pw.trim();
  // Standard 1: 6-digit numeric PIN (WhatsApp / banking standard)
  if (/^\d{6}$/.test(trimmed)) return true;
  // Standard 2: Alphanumeric or secure passphrase (min 6 chars)
  if (trimmed.length >= 6) return true;
  return false;
}

function validateAlphanumericPassword(pw) {
  return validatePasswordOrPin(pw);
}

function maskEmail(email) {
  const parts = String(email || '').split('@');
  if (parts.length !== 2) return email;
  const name = parts[0];
  const domain = parts[1];
  const maskedName = name.length <= 2
    ? name[0] + '*'
    : name[0] + '*'.repeat(Math.max(1, name.length - 2)) + name[name.length - 1];
  return `${maskedName}@${domain}`;
}

async function sendRecoveryEmail(toEmail, folio, nombre, codigo) {
  const resendApiKey = process.env.RESEND_API_KEY;
  const resendFrom = process.env.RESEND_FROM || 'GenesisPro <noreply@genesispro.vip>';

  const html = `
    <!DOCTYPE html>
    <html>
    <head><meta charset="utf-8"></head>
    <body style="margin:0; padding:24px; background:#070b14; font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif; color:#e2e8f0;">
      <div style="max-width:520px; margin:0 auto; background:#0f172a; border:1px solid #d97706; border-radius:16px; padding:28px; box-shadow:0 12px 36px rgba(0,0,0,0.6);">
        <div style="text-align:center; margin-bottom:20px;">
          <div style="font-size:34px;">🐓⚔️</div>
          <div style="font-size:20px; font-weight:900; color:#fbbf24; letter-spacing:0.5px; margin-top:6px;">GENESISPRO PALENQUE LIVE</div>
          <div style="font-size:12px; color:#94a3b8;">Recuperación de Acceso y Folio Oficial</div>
        </div>
        <p style="font-size:14px; line-height:1.5; color:#cbd5e1; margin-bottom:18px;">
          Hola <b>${escapeHtml(nombre)}</b>,<br>
          Recibimos una solicitud para restablecer tu contraseña y recuperar el acceso a tu cuenta de apuestas.
        </p>
        <div style="background:#1e293b; border-left:4px solid #fbbf24; border-radius:8px; padding:12px 16px; margin-bottom:20px;">
          <div style="font-size:11px; text-transform:uppercase; color:#94a3b8; font-weight:700;">Tu Folio Único Oficial:</div>
          <div style="font-size:24px; font-weight:900; color:#fbbf24; letter-spacing:1px;">Folio #${folio}</div>
        </div>
        <div style="text-align:center; background:radial-gradient(circle at center, #1e293b, #0f172a); border:2px dashed #f59e0b; border-radius:12px; padding:20px 16px; margin-bottom:22px;">
          <div style="font-size:12px; color:#cbd5e1; font-weight:700; margin-bottom:8px;">TU CÓDIGO DE RECUPERACIÓN (VÁLIDO 15 MINUTOS):</div>
          <div style="font-family:monospace,Consolas; font-size:38px; font-weight:900; letter-spacing:8px; color:#34d399; text-shadow:0 2px 10px rgba(52,211,153,0.3);">${codigo}</div>
        </div>
        <p style="font-size:13px; line-height:1.5; color:#94a3b8; margin-bottom:20px;">
          Ingresa estos 6 dígitos en la pantalla de GenesisPro Live junto con tu nueva contraseña alfanumérica (mínimo 6 caracteres con letras y números).
        </p>
        <div style="border-top:1px solid rgba(255,255,255,0.08); padding-top:14px; font-size:11px; color:#64748b; line-height:1.4;">
          ⚠️ Si tú no solicitaste este código, puedes ignorar este correo; tu cuenta permanece segura. Nadie del equipo de GenesisPro te pedirá jamás tu contraseña.
        </div>
      </div>
    </body>
    </html>
  `;

  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${resendApiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: resendFrom,
      to: [toEmail],
      subject: `Código de recuperación: ${codigo} (Folio #${folio}) • GenesisPro Live`,
      html
    })
  });

  const resJson = await resp.json();
  if (!resp.ok) {
    logger.error('[Resend] Error response:', resJson);
    throw new Error(resJson?.message || 'Error al enviar correo con Resend');
  }
  return resJson;
}

// ════════════════════════════════════════════════════════════════════════════
// 1. PUBLIC & USER ENDPOINTS (WITH ANTI-BOT & STREAM PROTECTION)
// ════════════════════════════════════════════════════════════════════════════

// GET /api/v1/live-betting/state
router.get('/state', asyncHandler(async (req, res) => {
  const state = await buildPublicState(req.query.evento || DEFAULT_EVENT_CODE);
  res.json({ success: true, data: state });
}));

// GET /api/v1/live-betting/auth/challenge — Dynamic Cryptographic Anti-Bot Challenge
router.get('/auth/challenge', asyncHandler(async (req, res) => {
  const ua = String(req.headers['user-agent'] || '');
  const ref = String(req.headers['referer'] || req.headers['origin'] || '');
  if (/curl|wget|python|httpie|axios|node-fetch|go-http|postman/i.test(ua) || !ref.includes('genesispro.vip')) {
    throw Errors.forbidden('Acceso permitido únicamente desde el navegador oficial.');
  }

  const a = Math.floor(Math.random() * 9) + 3; // 3..11
  const b = Math.floor(Math.random() * 8) + 2; // 2..9
  const issuedAt = Date.now();
  const nonce = crypto.randomBytes(6).toString('hex');
  const raw = `${a}|${b}|${issuedAt}|${nonce}`;
  const sig = signHmac(raw);
  const challengeToken = Buffer.from(`${raw}|${sig}`).toString('base64');

  res.json({
    success: true,
    data: {
      pregunta: `¿Cuánto es ${a} + ${b}?`,
      challengeToken,
    }
  });
}));

// POST /api/v1/live-betting/auth/register
router.post('/auth/register', asyncHandler(async (req, res) => {
  await initLiveBettingSchema();
  const clientIp = getClientIp(req);
  const ua = String(req.headers['user-agent'] || '');
  const origin = String(req.headers['origin'] || req.headers['referer'] || '');

  if (/curl|wget|python|httpie|axios|node-fetch|go-http|postman/i.test(ua) || !origin.includes('genesispro.vip')) {
    logger.warn(`[AntiBot] Blocked CLI/script registration from IP ${clientIp} UA=${ua}`);
    throw Errors.forbidden('El registro automático por consola o script está bloqueado.');
  }

  const rateRec = checkRateLimit(clientIp, 'register');

  const { nombre, username, telefono, email, password, website_trap, challengeToken, challengeAnswer } = req.body;

  // 1. Honeypot trap: bots fill hidden fields
  if (website_trap && String(website_trap).trim().length > 0) {
    logger.warn(`[AntiBot] Honeypot triggered from IP ${clientIp}`);
    throw Errors.badRequest('Solicitud bloqueada por el filtro anti-bots.');
  }

  // 2. Strictly require cryptographic Anti-Bot challenge (mandatory for all registrations)
  if (!challengeToken || challengeAnswer === undefined || challengeAnswer === '') {
    throw Errors.badRequest('Resuelve la suma de seguridad anti-bots para crear tu Folio.');
  }
  let decoded = '';
  try {
    decoded = Buffer.from(String(challengeToken), 'base64').toString('utf8');
  } catch (e) {
    throw Errors.badRequest('Token de seguridad inválido. Recarga el reto.');
  }
  const parts = decoded.split('|');
  if (parts.length !== 5) {
    throw Errors.badRequest('Reto de seguridad inválido.');
  }
  const [aStr, bStr, issuedAtStr, nonce, sig] = parts;
  const expectedSig = signHmac(`${aStr}|${bStr}|${issuedAtStr}|${nonce}`);
  if (sig !== expectedSig) {
    throw Errors.badRequest('Firma de seguridad anti-bots inválida.');
  }
  const elapsedMs = Date.now() - Number(issuedAtStr);
  if (elapsedMs < 1500) {
    logger.warn(`[AntiBot] Superhuman registration speed (${elapsedMs}ms) from IP ${clientIp}`);
    throw Errors.badRequest('Envío demasiado rápido (detección anti-bots). Intenta de nuevo.');
  }
  if (elapsedMs > 15 * 60 * 1000) {
    throw Errors.badRequest('El reto de seguridad expiró. Intenta de nuevo.');
  }
  if (Number(challengeAnswer) !== (Number(aStr) + Number(bStr))) {
    throw Errors.badRequest('La respuesta a la suma de verificación es incorrecta.');
  }

  if (!nombre || String(nombre).trim().length < 2) {
    throw Errors.badRequest('Ingresa tu nombre o alias (mínimo 2 letras)');
  }

  const cleanPhone = telefono ? String(telefono).replace(/[^\d]/g, '') : '';
  if (!cleanPhone || cleanPhone.length < 10) {
    throw Errors.badRequest('Ingresa tu número de teléfono celular válido a 10 dígitos');
  }

  let cleanEmail = null;
  if (email && String(email).trim().length > 0) {
    cleanEmail = String(email).trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      throw Errors.badRequest('Si ingresas correo, debe ser un correo válido (ej. tu_correo@gmail.com)');
    }
  }

  const cleanUser = String(username || cleanPhone)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');

  if (!validatePasswordOrPin(password)) {
    throw Errors.badRequest('Crea un PIN numérico de 6 dígitos (ej. 123456) o contraseña de al menos 6 caracteres.');
  }

  // Check duplicates
  const duplicateQuery = cleanEmail
    ? `SELECT id, folio, telefono, email FROM lb_usuarios WHERE LOWER(username) = $1 OR telefono = $2 OR (email IS NOT NULL AND LOWER(email) = $3)`
    : `SELECT id, folio, telefono, email FROM lb_usuarios WHERE LOWER(username) = $1 OR telefono = $2`;
  const duplicateParams = cleanEmail ? [cleanUser, cleanPhone, cleanEmail] : [cleanUser, cleanPhone];
  const { rows: existing } = await db.query(duplicateQuery, duplicateParams);

  if (existing.length > 0) {
    const match = existing[0];
    if (match.telefono === cleanPhone) {
      throw Errors.conflict(`Ese número de teléfono ya está registrado (Folio #${match.folio}). Inicia sesión.`);
    }
    if (cleanEmail && match.email && match.email.toLowerCase() === cleanEmail) {
      throw Errors.conflict(`Ese correo electrónico ya está registrado (Folio #${match.folio}). Inicia sesión o recupéralo.`);
    }
    throw Errors.conflict(`Ese usuario ya está registrado (Folio #${match.folio}). Inicia sesión.`);
  }

  rateRec.regCount += 1;

  const sessionToken = crypto.randomBytes(24).toString('hex');
  const { rows: [newUser] } = await db.query(
    `INSERT INTO lb_usuarios (username, nombre, telefono, email, password_hash, rol, saldo, session_token)
     VALUES ($1, $2, $3, $4, $5, 'apostador', 0.00, $6)
     RETURNING id, folio, username, nombre, telefono, email, rol, saldo, saldo_retenido, saldo_retiro_pendiente, created_at`,
    [cleanUser, String(nombre).trim(), cleanPhone, cleanEmail, hashPassword(password), sessionToken]
  );

  const activeEvt = await getActiveEvent().catch(() => null);
  const whatsappGroupUrl = activeEvt?.whatsapp_grupo_url || '';

  res.status(201).json({
    success: true,
    data: {
      token: sessionToken,
      usuario: newUser,
      whatsappGroupUrl
    }
  });
}));

// POST /api/v1/live-betting/auth/login — Accepts Folio, Phone or Email + Password
router.post('/auth/login', asyncHandler(async (req, res) => {
  await initLiveBettingSchema();
  const clientIp = getClientIp(req);
  const rateRec = checkRateLimit(clientIp, 'login');

  const { identificador, password } = req.body;
  if (!identificador || !password) {
    throw Errors.badRequest('Ingresa tu Folio, Celular o Correo y tu contraseña');
  }

  const rawId = String(identificador).trim().replace(/^#/, '');
  const isNumericFolio = /^\d+$/.test(rawId);
  const digitsOnly = rawId.replace(/\D/g, '');
  const last10 = digitsOnly.length >= 10 ? digitsOnly.slice(-10) : '';

  const { rows } = await db.query(
    `SELECT * FROM lb_usuarios
     WHERE LOWER(username) = LOWER($1)
        OR telefono = $1
        OR ($4 <> '' AND RIGHT(REGEXP_REPLACE(COALESCE(telefono, ''), '\\D', '', 'g'), 10) = $4)
        OR (email IS NOT NULL AND LOWER(email) = LOWER($1))
        OR ($2::boolean = TRUE AND folio = $3)`,
    [rawId, isNumericFolio && rawId.length <= 8, isNumericFolio && rawId.length <= 8 ? parseInt(rawId, 10) : -1, last10]
  );

  const user = rows[0];
  if (!user || !verifyPassword(password, user.password_hash)) {
    rateRec.loginFails += 1;
    throw Errors.unauthorized('Folio/Celular/Correo o contraseña incorrectos');
  }
  if (!user.activo) {
    throw Errors.forbidden('Tu Folio ha sido suspendido por seguridad. Contacta a la mesa de control.');
  }

  rateRec.loginFails = 0;

  // SINGLE-SESSION ENFORCEMENT: Rotate session_token on every login for bettors so accounts cannot be shared!
  const sessionToken = user.rol === 'admin' && user.session_token
    ? user.session_token
    : crypto.randomBytes(24).toString('hex');

  await db.query(`UPDATE lb_usuarios SET session_token = $1 WHERE id = $2`, [sessionToken, user.id]);

  // Notify any previously open browser/device of this Folio that a new session took over
  sendToUser(DEFAULT_EVENT_CODE, user.id, {
    type: 'session_kicked',
    newTokenPrefix: sessionToken.slice(0, 8),
    reason: 'Tu Folio inició sesión en otro dispositivo. Por seguridad anti-retransmisión solo se permite 1 pantalla activa por Folio.',
  });

  res.json({
    success: true,
    data: {
      token: sessionToken,
      usuario: {
        id: user.id,
        folio: user.folio,
        username: user.username,
        nombre: user.nombre,
        telefono: user.telefono,
        email: user.email,
        rol: user.rol,
        saldo: Number(user.saldo),
        saldo_retenido: Number(user.saldo_retenido),
        saldo_retiro_pendiente: Number(user.saldo_retiro_pendiente || 0),
      }
    }
  });
}));

// POST /api/v1/live-betting/auth/forgot-password — Sends 6-digit recovery OTP via Resend
router.post('/auth/forgot-password', asyncHandler(async (req, res) => {
  await initLiveBettingSchema();
  const clientIp = getClientIp(req);
  checkRateLimit(clientIp, 'login');

  const { identificador } = req.body;
  if (!identificador || !String(identificador).trim()) {
    throw Errors.badRequest('Ingresa tu Correo electrónico o Celular registrado');
  }

  const rawId = String(identificador).trim().replace(/^#/, '');
  const isNumericFolio = /^\d+$/.test(rawId);

  const { rows } = await db.query(
    `SELECT id, folio, nombre, telefono, email, activo,rol FROM lb_usuarios
     WHERE LOWER(email) = LOWER($1)
        OR telefono = $1
        OR LOWER(username) = LOWER($1)
        OR ($2::boolean = TRUE AND folio = $3)`,
    [rawId, isNumericFolio && rawId.length <= 8, isNumericFolio && rawId.length <= 8 ? parseInt(rawId, 10) : -1]
  );

  const user = rows[0];
  if (!user) {
    throw Errors.notFound('No encontramos ninguna cuenta con ese correo o teléfono. Revisa los datos o regístrate.');
  }

  if (!user.email || !isValidEmail(user.email)) {
    throw Errors.badRequest(`El Folio #${user.folio} no tiene correo registrado. Contacta a Caja para restablecer tu acceso.`);
  }

  if (!user.activo) {
    throw Errors.forbidden('Tu Folio ha sido suspendido por seguridad. Contacta a la mesa de control.');
  }

  // Generate 6-digit code
  const codigo = String(Math.floor(100000 + Math.random() * 900000));

  // Invalidate any older unused codes for this user
  await db.query(`UPDATE lb_password_resets SET used = TRUE WHERE usuario_id = $1 AND used = FALSE`, [user.id]);

  // Store in lb_password_resets with 15 min expiry
  await db.query(
    `INSERT INTO lb_password_resets (usuario_id, codigo, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '15 minutes')`,
    [user.id, codigo]
  );

  try {
    await sendRecoveryEmail(user.email, user.folio, user.nombre, codigo);
  } catch (err) {
    logger.error('[LiveBetting] Error sending recovery email:', err);
    throw Errors.internal('No se pudo enviar el correo de recuperación. Intenta de nuevo en unos momentos o contacta a Caja.');
  }

  const masked = maskEmail(user.email);
  res.json({
    success: true,
    mensaje: `Enviamos un código de 6 dígitos a ${masked}. Revisa tu bandeja de entrada o spam.`,
    data: {
      folio: user.folio,
      emailMasked: masked,
    }
  });
}));

// POST /api/v1/live-betting/auth/reset-password — Verifies OTP and sets new alphanumeric password
router.post('/auth/reset-password', asyncHandler(async (req, res) => {
  await initLiveBettingSchema();
  const clientIp = getClientIp(req);
  checkRateLimit(clientIp, 'login');

  const { identificador, codigo, newPassword } = req.body;
  if (!identificador || !codigo || !newPassword) {
    throw Errors.badRequest('Ingresa tu identificador, código de 6 dígitos y tu nueva contraseña');
  }

  if (!validatePasswordOrPin(newPassword)) {
    throw Errors.badRequest('El PIN debe tener 6 dígitos numéricos (ej. 123456) o contraseña de al menos 6 caracteres');
  }

  const cleanCodigo = String(codigo).trim().replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleanCodigo)) {
    throw Errors.badRequest('El código de verificación debe ser de 6 dígitos numéricos');
  }

  const rawId = String(identificador).trim().replace(/^#/, '');
  const isNumericFolio = /^\d+$/.test(rawId);

  const { rows: users } = await db.query(
    `SELECT id, folio, nombre, telefono, email, activo,rol FROM lb_usuarios
     WHERE LOWER(email) = LOWER($1)
        OR telefono = $1
        OR LOWER(username) = LOWER($1)
        OR ($2::boolean = TRUE AND folio = $3)`,
    [rawId, isNumericFolio && rawId.length <= 8, isNumericFolio && rawId.length <= 8 ? parseInt(rawId, 10) : -1]
  );

  const user = users[0];
  if (!user) {
    throw Errors.notFound('Cuenta no encontrada');
  }

  if(!user.activo)throw Errors.forbidden('Esta cuenta requiere atención de soporte.');
  if(user.rol!=='apostador'&&String(newPassword).length<10)throw Errors.badRequest('Las contraseñas de operador requieren al menos 10 caracteres.');

  // Find valid reset record
  const { rows: resets } = await db.query(
    `SELECT id FROM lb_password_resets
     WHERE usuario_id = $1 AND codigo = $2 AND used = FALSE AND expires_at > NOW()
     ORDER BY id DESC LIMIT 1`,
    [user.id, cleanCodigo]
  );

  if (resets.length === 0) {
    throw Errors.badRequest('El código de 6 dígitos es incorrecto o ya expiró (vigencia de 15 minutos). Solicita uno nuevo.');
  }

  const resetId = resets[0].id;

  const sessionToken=crypto.randomBytes(24).toString('hex');
  const hashed=hashPassword(newPassword);
  const updatedUser=await db.transaction(async client=>{
    const {rows:[claim]}=await client.query('UPDATE lb_password_resets SET used=TRUE WHERE id=$1 AND used=FALSE AND expires_at>NOW() RETURNING id',[resetId]);
    if(!claim)throw Errors.badRequest('El código ya se utilizó o expiró.');
    const {rows:[updated]}=await client.query(`UPDATE lb_usuarios SET password_hash=$1,session_token=$2 WHERE id=$3 RETURNING id,folio,username,nombre,telefono,email,rol,saldo,saldo_retenido,saldo_retiro_pendiente`,[hashed,sessionToken,user.id]);
    await client.query('DELETE FROM lb_operator_sessions WHERE usuario_id=$1',[user.id]);
    await securityControls.record(client,{id:user.id},'password_recovered',user.id);
    return updated;
  });

  res.json({
    success: true,
    mensaje: '¡Tu contraseña ha sido actualizada con éxito!',
    data: {
      token: sessionToken,
      usuario: {
        id: updatedUser.id,
        folio: updatedUser.folio,
        username: updatedUser.username,
        nombre: updatedUser.nombre,
        telefono: updatedUser.telefono,
        email: updatedUser.email,
        rol: updatedUser.rol,
        saldo: Number(updatedUser.saldo),
        saldo_retenido: Number(updatedUser.saldo_retenido),
        saldo_retiro_pendiente: Number(updatedUser.saldo_retiro_pendiente || 0),
      }
    }
  });
}));

// Single-Use Ephemeral Stream Nonce Store (Anti-Scraper / Anti-MPV / Anti-Restream)
const streamNonceStore = new Map(); // nonce -> { userId, folio, ua, createdAt }
const ipPreviewStartMap = new Map(); // ip -> timestamp ms (prevents creating multiple $0 accounts on same IP to reset preview timer)

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of streamNonceStore.entries()) {
    if (now - v.createdAt > 30000) streamNonceStore.delete(k);
  }
}, 15000);

async function computeUserRolloverAndAccess(userId, evento, clientIp, startPreviewIfZero = false) {
  const { rows: [u] } = await db.query(
    `SELECT id, folio, nombre, rol, saldo, saldo_retenido, saldo_retiro_pendiente, preview_started_at, created_at,
            es_vip, rol_vip, aval_primario_id, saldo_custodia, limite_aval,
            prorroga_peleas_restantes, prorroga_evento_id, bloqueado_inactividad_hasta
     FROM lb_usuarios WHERE id = $1`,
    [userId]
  );

  const { rows: [depRow] } = await db.query(
    `SELECT COALESCE(SUM(monto), 0)::numeric(14,2) AS total_depositado
     FROM lb_transacciones
     WHERE usuario_id = $1 AND tipo IN ('recarga', 'deposito_bbva_verificado') AND monto > 0`,
    [userId]
  );

  const { rows: [jugRow] } = await db.query(
    `SELECT COALESCE(SUM(monto_cazado), 0)::numeric(14,2) AS total_jugado,
            MAX(created_at) AS ultima_orden_at
     FROM lb_ordenes
     WHERE usuario_id = $1 AND monto_cazado > 0`,
    [userId]
  );

  const totalDepositado = Number(depRow?.total_depositado || 0);
  const totalJugado = Number(jugRow?.total_jugado || 0);
  const montoFaltanteRollover = Math.max(0, round2(totalDepositado - totalJugado));
  const rolloverCumplido = totalDepositado <= 0 || totalJugado >= totalDepositado;
  const cargoPct = Number(evento.cargo_retiro_sin_jugar_pct ?? 20);
  const depositoMinimo = Number(evento.deposito_minimo ?? 200);
  const minutosGratis = Number(evento.minutos_gratis ?? 10);
  const peleasMaxInactivo = Number(evento.peleas_max_inactivo ?? 6);

  const rollover = {
    totalDepositado,
    totalJugado,
    montoFaltanteRollover,
    rolloverCumplido,
    cargoPct,
    depositoMinimo,
    minutosGratis,
    peleasMaxInactivo,
  };

  // Operators & judges always have full video access
  if (u.rol !== 'apostador') {
    return {
      rollover,
      accesoVideo: { permitido: true, modo: 'operador', segundosRestantes: null, peleasSinApostar: 0 }
    };
  }

  // VIP Privilege #2 & #3: Unlimited stream viewing time & no mandatory minimum bet/deposit to watch
  if (u.es_vip || u.rol_vip === 'primario' || u.rol_vip === 'secundario' || u.aval_primario_id) {
    return {
      rollover: { ...rollover, rolloverCumplido: true, montoFaltanteRollover: 0 },
      accesoVideo: {
        permitido: true,
        modo: 'vip_ilimitado',
        esVip: true,
        rolVip: u.rol_vip || 'vip',
        segundosRestantes: null,
        peleasSinApostar: 0,
        peleasMaxInactivo: 9999,
      }
    };
  }

  const tieneSaldoODeposito = Number(u.saldo) > 0 || Number(u.saldo_retenido) > 0 || totalDepositado > 0;

  // ─── RULE 1: ZERO-BALANCE NEW USER -> COURTESY FREE PREVIEW TIMER ───
  if (!tieneSaldoODeposito) {
    let previewStartMs = u.preview_started_at ? new Date(u.preview_started_at).getTime() : null;
    const ipStartMs = clientIp ? ipPreviewStartMap.get(clientIp) : null;

    if (ipStartMs && (!previewStartMs || ipStartMs < previewStartMs)) {
      previewStartMs = ipStartMs;
    }

    if (!previewStartMs && startPreviewIfZero) {
      previewStartMs = Date.now();
      await db.query(`UPDATE lb_usuarios SET preview_started_at = to_timestamp($1 / 1000.0) WHERE id = $2`, [previewStartMs, userId]);
      if (clientIp) ipPreviewStartMap.set(clientIp, previewStartMs);
    } else if (previewStartMs && !u.preview_started_at) {
      await db.query(`UPDATE lb_usuarios SET preview_started_at = to_timestamp($1 / 1000.0) WHERE id = $2`, [previewStartMs, userId]);
    }

    if (previewStartMs && clientIp && !ipPreviewStartMap.has(clientIp)) {
      ipPreviewStartMap.set(clientIp, previewStartMs);
    }

    const totalPreviewSec = Math.max(0, minutosGratis * 60);
    const transcurridoSec = previewStartMs ? Math.floor((Date.now() - previewStartMs) / 1000) : 0;
    const segundosRestantes = Math.max(0, totalPreviewSec - transcurridoSec);

    if (segundosRestantes <= 0) {
      return {
        rollover,
        accesoVideo: {
          permitido: false,
          modo: 'cortesia_vencida',
          motivo: `Tu cortesía gratuita de ${minutosGratis} minutos ha concluido. Realiza un depósito mínimo de $${depositoMinimo.toLocaleString('es-MX')} MXN en Cajero para disfrutar de toda la jugada en vivo y apostar.`,
          segundosRestantes: 0,
          depositoMinimo,
          minutosGratis,
        }
      };
    }

    return {
      rollover,
      accesoVideo: {
        permitido: true,
        modo: 'cortesia_activa',
        segundosRestantes,
        depositoMinimo,
        minutosGratis,
      }
    };
  }

  // ─── CHECK 4-HOUR INACTIVITY COOLDOWN ───
  const nowMs = Date.now();
  if (u.bloqueado_inactividad_hasta && new Date(u.bloqueado_inactividad_hasta).getTime() > nowMs) {
    // Check if user has deposited since the block was set
    const blockStart = new Date(new Date(u.bloqueado_inactividad_hasta).getTime() - 4 * 3600 * 1000);
    const { rows: [recentDep] } = await db.query(
      `SELECT id FROM lb_solicitudes_pago WHERE usuario_id = $1 AND tipo = 'deposito' AND estado = 'aprobada' AND atendido_at > $2 LIMIT 1`,
      [userId, blockStart]
    );
    if (recentDep) {
      // User made a new deposit! Clear lock immediately
      await db.query(`UPDATE lb_usuarios SET bloqueado_inactividad_hasta = NULL, prorroga_peleas_restantes = 0 WHERE id = $1`, [userId]);
      u.bloqueado_inactividad_hasta = null;
    } else {
      const msRestantes = new Date(u.bloqueado_inactividad_hasta).getTime() - nowMs;
      const minutosRestantes = Math.max(1, Math.ceil(msRestantes / 60000));
      return {
        rollover,
        accesoVideo: {
          permitido: false,
          modo: 'bloqueo_temporal_4h',
          motivo: `Señal en pausa temporal. Concluyeron tus 3 peleas de cortesía sin registrar jugada. La transmisión se reactivará automáticamente en ${minutosRestantes} minutos o al iniciar el próximo evento. ¡O recarga saldo en Caja para desbloquearla de inmediato!`,
          minutosRestantes,
          segundosRestantes: Math.ceil(msRestantes / 1000),
          puedePedirProrroga: false
        }
      };
    }
  }

  // ─── RULE 2: DEPOSITED USER -> "BUTACA ACTIVA" (MAX CONSECUTIVE FIGHTS WITHOUT BETTING) ───
  const { rows: [activeOrderRow] } = await db.query(
    `SELECT COUNT(*)::int AS cnt
     FROM lb_ordenes o
     JOIN lb_peleas p ON p.id = o.pelea_id
     WHERE o.usuario_id = $1 AND p.evento_id = $2
       AND p.estado IN ('preparada', 'abierta', 'cerrada')
       AND o.estado != 'cancelada'`,
    [userId, evento.id]
  );

  if (Number(activeOrderRow?.cnt || 0) > 0) {
    if (u.prorroga_peleas_restantes > 0 || u.bloqueado_inactividad_hasta) {
      await db.query(`UPDATE lb_usuarios SET prorroga_peleas_restantes = 0, prorroga_evento_id = NULL, bloqueado_inactividad_hasta = NULL WHERE id = $1`, [userId]);
    }
    return {
      rollover,
      accesoVideo: {
        permitido: true,
        modo: 'apostador_activo',
        segundosRestantes: null,
        peleasSinApostar: 0,
        peleasMaxInactivo,
      }
    };
  }

  // Count how many fights in this event finished AFTER the user's last matched order (or account creation)
  const refTimestamp = jugRow?.ultima_orden_at || u.created_at;
  const { rows: [missedFightsRow] } = await db.query(
    `SELECT COUNT(*)::int AS cnt
     FROM lb_peleas p
     WHERE p.evento_id = $1
       AND p.estado = 'finalizada'
       AND COALESCE(p.finalizada_at, p.created_at) > $2
       AND NOT EXISTS (
         SELECT 1 FROM lb_ordenes o
         WHERE o.pelea_id = p.id AND o.usuario_id = $3 AND o.monto_cazado > 0
       )`,
    [evento.id, refTimestamp, userId]
  );

  const peleasSinApostar = Number(missedFightsRow?.cnt || 0);
  if (peleasMaxInactivo > 0 && peleasSinApostar >= peleasMaxInactivo) {
    // If user has active grace period remaining:
    if (u.prorroga_peleas_restantes > 0 && (!u.prorroga_evento_id || Number(u.prorroga_evento_id) === Number(evento.id))) {
      return {
        rollover,
        accesoVideo: {
          permitido: true,
          modo: 'prorroga_activa',
          peleasRestantes: u.prorroga_peleas_restantes,
          segundosRestantes: null,
          peleasSinApostar,
          peleasMaxInactivo,
          motivo: `Prórroga activa: te quedan ${u.prorroga_peleas_restantes} pelea(s) de cortesía para apostar.`
        }
      };
    }

    // Has no active prorroga -> show full-screen educational notice
    return {
      rollover,
      accesoVideo: {
        permitido: false,
        modo: 'aviso_inactividad_educativo',
        motivo: `Acceso Exclusivo: Llevas ${peleasSinApostar} peleas observando sin registrar posturas. La transmisión en vivo de GenesisPro es un beneficio exclusivo para apostadores activos en el palenque.`,
        puedePedirProrroga: true,
        segundosRestantes: null,
        peleasSinApostar,
        peleasMaxInactivo,
      }
    };
  }

  return {
    rollover,
    accesoVideo: {
      permitido: true,
      modo: 'apostador_activo',
      segundosRestantes: null,
      peleasSinApostar,
      peleasMaxInactivo,
    }
  };
}

async function resolveActiveStreamKey(rawKey, evento = null) {
  let key = String(rawKey || '').split('/').pop().trim();
  if (!evento) {
    try { evento = await getActiveEvent(); } catch (_) {}
  }

  // Mapeo inteligente de alias genéricos (anillo1 / anillo2) a la llave real e{id}_ del evento activo
  if (key === 'anillo1' || key === '1' || !key) {
    key = evento?.camara_activa_defecto || evento?.stream_key || (evento?.id ? `e${evento.id}_anillo1` : 'anillo1');
  } else if (key === 'anillo2' || key === '2') {
    key = evento?.stream_key_anillo2 || (evento?.id ? `e${evento.id}_anillo2` : 'anillo2');
  }

  key = key.split('/').pop().trim();
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(key)) throw Errors.badRequest('Cámara no válida.');
  return key;
}

// GET /api/v1/live-betting/stream-token — Generates Single-Use Stream Nonce + Dynamic WebRTC URL + Forensic Watermark
router.get('/stream-token', authenticateBettor, asyncHandler(async (req, res) => {
  const user = req.lbUser;
  const clientIp = getClientIp(req);
  const ua = String(req.headers['user-agent'] || '');

  // Reject CLI media extractors directly
  if (/libmpv|mpv|ffmpeg|lavf|vlc|curl|wget|python|yt-dlp|streamlink/i.test(ua)) {
    throw Errors.forbidden('Reproductor externo no permitido.');
  }

  const evento = await getActiveEvent();
  const { accesoVideo, rollover } = await computeUserRolloverAndAccess(user.id, evento, clientIp, true);

  // Forensic Anti-Piracy Watermark: Minimal unique Folio identifier (discreet & non-invasive)
  const watermarkText = `#${user.folio}`;

  if (!accesoVideo.permitido) {
    return res.json({
      success: true,
      data: {
        blocked: true,
        modo: accesoVideo.modo,
        mensaje: accesoVideo.motivo,
        puedePedirProrroga: accesoVideo.puedePedirProrroga || false,
        minutosRestantes: accesoVideo.minutosRestantes || null,
        accesoVideo,
        rollover,
        watermarkText,
      }
    });
  }

  const rawKey = String(req.query.key || evento?.stream_key || 'anillo1');
  const cleanKey = await resolveActiveStreamKey(rawKey);

  // Generate 1-time cryptographic nonce (valid for 25 seconds, consumed on WebSocket upgrade)
  const nonce = crypto.randomBytes(24).toString('base64url');
  streamNonceStore.set(nonce, {
    userId: user.id,
    folio: user.folio,
    cleanKey,authRecord:{id:user.id,auth:req.lbAuthentication},
    ua,
    createdAt: Date.now(),
  });

  const wsUrl = `wss://genesispro.vip/stream/live/${cleanKey}?direction=recv&st=${encodeURIComponent(nonce)}`;

  res.json({
    success: true,
    data: {
      blocked: false,
      streamToken: nonce,
      wsUrl,
      accesoVideo,
      rollover,
      watermarkText,
    }
  });
}));

// POST /api/v1/live-betting/solicitar-prorroga — Usuario acepta prórroga de 3 peleas
router.post('/solicitar-prorroga', authenticateBettor, asyncHandler(async (req, res) => {
  const userId = req.lbUser.id;
  const evento = await getActiveEvent();

  const { rows: [u] } = await db.query(
    `SELECT id, folio, nombre, saldo, bloqueado_inactividad_hasta, prorroga_peleas_restantes FROM lb_usuarios WHERE id = $1`,
    [userId]
  );
  if (!u) throw Errors.notFound('Usuario');

  if (u.bloqueado_inactividad_hasta && new Date(u.bloqueado_inactividad_hasta).getTime() > Date.now()) {
    throw Errors.badRequest('Tu cuenta está en enfriamiento de 4 horas. Recarga saldo en Caja para reactivar tu señal de inmediato.');
  }

  await db.query(
    `UPDATE lb_usuarios
     SET prorroga_peleas_restantes = 3,
         prorroga_evento_id = $1,
         bloqueado_inactividad_hasta = NULL
     WHERE id = $2`,
    [evento?.id || null, userId]
  );

  res.json({
    success: true,
    mensaje: 'Prórroga de 3 peleas activada. ¡Tienes 3 peleas para elegir gallo y jugar!',
    peleasRestantes: 3
  });
}));

// GET /api/v1/live-betting/internal/verify-stream — Called by Nginx auth_request before WebRTC WebSocket upgrade
router.get('/internal/verify-stream', asyncHandler(async (req, res) => {
  if(req.headers['x-internal-stream-verify']!=='1')return res.status(403).end();
  const origUri = String(req.headers['x-original-uri'] || '');
  const origUa = String(req.headers['x-original-ua'] || req.headers['user-agent'] || '');

  if (/libmpv|mpv|ffmpeg|lavf|vlc|curl|wget|python|yt-dlp|streamlink/i.test(origUa)) {
    return res.status(403).end();
  }

  const qIndex = origUri.indexOf('?');
  if (qIndex === -1) return res.status(403).end();

  const params = new URLSearchParams(origUri.slice(qIndex + 1));
  const st = params.get('st');
  if (!st || !streamNonceStore.has(st)) {
    return res.status(403).end();
  }

  const entry = streamNonceStore.get(st);
  // Consume immediately (Single-Use Nonce: cannot be reused or copied into another tool)
  streamNonceStore.delete(st);

  if (Date.now() - entry.createdAt > 25000) {
    return res.status(403).end();
  }

  if (entry.ua && origUa && entry.ua !== origUa) {
    return res.status(403).end();
  }

  const camera=origUri.slice(0,qIndex).match(/\/(?:ws|stream)\/live\/([a-zA-Z0-9_-]{1,64})$/)?.[1];
  if(camera!==entry.cleanKey||!await realtimeAccess.validate(db,entry.authRecord))return res.status(403).end();
  return res.status(200).end();
}));

// GET /api/v1/live-betting/me
router.get('/me', authenticateBettor, asyncHandler(async (req, res) => {
  const userId = req.lbUser.id;
  const evento = await getActiveEvent();
  const clientIp = getClientIp(req);

  // Refresh user balance & VIP fields
  const { rows: [usuario] } = await db.query(
    `SELECT u.id, u.folio, u.username, u.nombre, u.telefono, u.email, u.rol,
            u.saldo, u.saldo_retenido, u.saldo_retiro_pendiente, u.preview_started_at, u.created_at,
            u.es_vip, u.rol_vip, u.aval_primario_id, u.saldo_custodia, u.limite_aval,
            ap.nombre AS aval_primario_nombre, ap.folio AS aval_primario_folio
     FROM lb_usuarios u
     LEFT JOIN lb_usuarios ap ON ap.id = u.aval_primario_id
     WHERE u.id = $1`,
    [userId]
  );

  const { rollover, accesoVideo } = await computeUserRolloverAndAccess(userId, evento, clientIp, false);

  // If VIP Primario or Secundario, load VIP network & custody requests
  let misReferidosVip = [];
  let solicitudesCustodiaPendientes = [];
  if (usuario.rol_vip === 'primario' || usuario.es_vip) {
    const { rows: refs } = await db.query(
      `SELECT id, folio, nombre, telefono, saldo, saldo_retenido, created_at
       FROM lb_usuarios
       WHERE aval_primario_id = $1
       ORDER BY id DESC`,
      [userId]
    );
    misReferidosVip = refs;
  }
  const { rows: custPend } = await db.query(
    `SELECT sc.*,
            p.nombre AS primario_nombre, p.folio AS primario_folio,
            s.nombre AS secundario_nombre, s.folio AS secundario_folio
     FROM lb_solicitudes_custodia_vip sc
     JOIN lb_usuarios p ON p.id = sc.primario_id
     JOIN lb_usuarios s ON s.id = sc.secundario_id
     WHERE (sc.primario_id = $1 OR sc.secundario_id = $1)
     ORDER BY CASE WHEN sc.estado = 'pendiente' THEN 0 ELSE 1 END ASC, sc.id DESC
     LIMIT 20`,
    [userId]
  );
  solicitudesCustodiaPendientes = custPend;

  // User's orders in this event
  const { rows: misOrdenes } = await db.query(
    `SELECT o.*, p.numero_pelea, p.partido_rojo_nombre, p.partido_verde_nombre, p.estado AS pelea_estado, p.ganador AS pelea_ganador
     FROM lb_ordenes o
     JOIN lb_peleas p ON p.id = o.pelea_id
     WHERE o.usuario_id = $1 AND o.evento_id = $2
     ORDER BY o.id DESC
     LIMIT 50`,
    [userId, evento.id]
  );

  // User's matched bets (cazadas) in this event
  const { rows: misCazadas } = await db.query(
    `SELECT c.*,
            p.numero_pelea, p.partido_rojo_nombre, p.partido_verde_nombre, p.estado AS pelea_estado, p.ganador AS pelea_ganador,
            ur.folio AS folio_rojo, uv.folio AS folio_verde
     FROM lb_cazadas c
     JOIN lb_peleas p ON p.id = c.pelea_id
     JOIN lb_usuarios ur ON ur.id = c.usuario_rojo_id
     JOIN lb_usuarios uv ON uv.id = c.usuario_verde_id
     WHERE (c.usuario_rojo_id = $1 OR c.usuario_verde_id = $1) AND c.evento_id = $2
     ORDER BY c.id DESC
     LIMIT 60`,
    [userId, evento.id]
  );

  // Format misCazadas from the perspective of this user
  const cazadasFormateadas = misCazadas.map(c => {
    const soyRojo = c.usuario_rojo_id === userId;
    const miColor = soyRojo ? 'rojo' : 'verde';
    const miModalidad = soyRojo ? c.modalidad_rojo : c.modalidad_verde;
    const miMonto = Number(soyRojo ? c.monto_rojo : c.monto_verde);
    const montoRival = Number(soyRojo ? c.monto_verde : c.monto_rojo);
    const folioRival = soyRojo ? c.folio_verde : c.folio_rojo;

    // Potential net profit if I win (Forma A: 90% of rival's stake)
    const comisionPct = Number(evento.comision_pct || 10);
    const gananciaPotencialNeta = round2(montoRival * (1 - comisionPct / 100));
    const cobroPotencialTotal = round2(miMonto + gananciaPotencialNeta);

    return {
      id: c.id,
      pelea_id: c.pelea_id,
      numero_pelea: c.numero_pelea,
      partido_rojo_nombre: c.partido_rojo_nombre,
      partido_verde_nombre: c.partido_verde_nombre,
      pelea_estado: c.pelea_estado,
      pelea_ganador: c.pelea_ganador,
      mi_color: miColor,
      mi_modalidad: miModalidad,
      mi_monto: miMonto,
      monto_rival: montoRival,
      folio_rival: folioRival,
      ganancia_potencial_neta: gananciaPotencialNeta,
      cobro_potencial_total: cobroPotencialTotal,
      estado: c.estado,
      gane: c.ganador_usuario_id === userId,
      pago_neto_recibido: c.ganador_usuario_id === userId ? Number(c.pago_neto_ganador) : (c.estado === 'tabla' || c.estado === 'cancelada' ? miMonto : 0),
      ganancia_neta_real: c.ganador_usuario_id === userId ? Number(c.ganancia_neta_ganador) : 0,
      settled_at: c.settled_at,
      created_at: c.created_at,
    };
  });

  // Payment requests
  const { rows: misSolicitudes } = await db.query(
    `SELECT * FROM lb_solicitudes_pago WHERE usuario_id = $1 ORDER BY id DESC LIMIT 20`,
    [userId]
  );

  const {rows:misAvisos}=await db.query(`SELECT a.*,COALESCE((SELECT json_agg(json_build_object('canal',e.canal,'estado',e.estado,'enviado_at',e.enviado_at)) FROM lb_caja_entregas e WHERE e.aviso_id=a.id),'[]'::json) AS entregas FROM lb_caja_avisos a WHERE a.usuario_id=$1 ORDER BY a.id DESC LIMIT 50`,[userId]);
  // Recent balance transactions
  const { rows: misTransacciones } = await db.query(
    `SELECT * FROM lb_transacciones WHERE usuario_id = $1 ORDER BY id DESC LIMIT 40`,
    [userId]
  );

  res.json({
    success: true,
    data: {
      usuario: {
        ...usuario,
        saldo: Number(usuario.saldo),
        saldo_retenido: Number(usuario.saldo_retenido),
        saldo_retiro_pendiente: Number(usuario.saldo_retiro_pendiente || 0),
        saldo_custodia: Number(usuario.saldo_custodia || 0),
        limite_aval: Number(usuario.limite_aval || 500000),
      },
      misReferidosVip,
      solicitudesCustodiaPendientes,
      rollover,
      accesoVideo,
      misOrdenes,
      misCazadas: cazadasFormateadas,
      misSolicitudes,
      misAvisos,
      misTransacciones,
    }
  });
}));

// ════════════════════════════════════════════════════════════════════════════
// 2. P2P ORDER MATCHING ENGINE (Parejo 1:1 & Doy 80 / Agarro 80)
// ════════════════════════════════════════════════════════════════════════════

router.post('/ordenes', authenticateBettor, asyncHandler(async (req, res) => {
  const { peleaId, color, modalidad, monto } = req.body;
  const userId = req.lbUser.id;
  checkOrderRateLimit(userId);

  if (!['rojo', 'verde'].includes(color)) {
    throw Errors.badRequest('Color inválido. Elige rojo o verde.');
  }
  if (!['parejo', 'doy80', 'agarro80'].includes(modalidad)) {
    throw Errors.badRequest('Modalidad inválida. Elige parejo, doy80 o agarro80.');
  }

  const montoNum = round2(Number(monto));
  if (!montoNum || isNaN(montoNum) || montoNum <= 0) {
    throw Errors.badRequest('Ingresa un monto válido para apostar');
  }

  const result = await db.transaction(async (client) => {
    const evento = await getActiveEvent();

    if (montoNum < Number(evento.apuesta_minima || 100)) {
      throw Errors.badRequest(`La apuesta mínima es de $${Number(evento.apuesta_minima).toLocaleString('es-MX')}`);
    }

    // Lock fight row and verify it is 'abierta'
    let targetPeleaId = peleaId;
    if (!targetPeleaId) {
      const { rows: [activeF] } = await client.query(
        `SELECT id FROM lb_peleas WHERE evento_id = $1 AND estado = 'abierta' ORDER BY orden_cola ASC LIMIT 1`,
        [evento.id]
      );
      if (!activeF) throw Errors.badRequest('Las apuestas están CERRADAS en este momento. No se pueden modificar ni agregar apuestas.');
      targetPeleaId = activeF.id;
    }

    const { rows: [pelea] } = await client.query(
      `SELECT * FROM lb_peleas WHERE id = $1 AND evento_id = $2 FOR UPDATE`,
      [targetPeleaId, evento.id]
    );
    if (!pelea) throw Errors.notFound('Pelea');
    if (pelea.estado !== 'abierta') {
      throw Errors.badRequest(`No se pueden meter ni modificar apuestas: la Pelea #${pelea.numero_pelea} está ${pelea.estado.toUpperCase()}`);
    }

    // Lock user row and check available balance
    const { rows: [user] } = await client.query(
      `SELECT * FROM lb_usuarios WHERE id = $1 FOR UPDATE`,
      [userId]
    );
    if (!user || !user.activo) throw Errors.forbidden('Tu cuenta fue suspendida. Contacta a soporte para revisar el acceso.');
    const saldoActual = Number(user.saldo);
    if (saldoActual < montoNum) {
      throw Errors.badRequest(`Saldo insuficiente. Tienes $${saldoActual.toLocaleString('es-MX')} disponible y tu apuesta requiere $${montoNum.toLocaleString('es-MX')}.`);
    }

    // Deduct from saldo and move to saldo_retenido
    const nuevoSaldo = round2(saldoActual - montoNum);
    const nuevoRetenido = round2(Number(user.saldo_retenido) + montoNum);
    await client.query(
      `UPDATE lb_usuarios SET saldo = $1, saldo_retenido = $2 WHERE id = $3`,
      [nuevoSaldo, nuevoRetenido, userId]
    );

    await client.query(
      `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia, pelea_id)
       VALUES ($1, 'retencion_apuesta', $2, $3, $4, $5, $6)`,
      [
        userId,
        -montoNum,
        saldoActual,
        nuevoSaldo,
        `Apuesta Pelea #${pelea.numero_pelea} (${color.toUpperCase()} - ${modalidad.toUpperCase()})`,
        pelea.id
      ]
    );

    // Create the order
    const { rows: [miOrden] } = await client.query(
      `INSERT INTO lb_ordenes (evento_id, pelea_id, usuario_id, color, modalidad, monto_total, monto_cazado, monto_pendiente, estado)
       VALUES ($1, $2, $3, $4, $5, $6, 0.00, $6, 'abierta')
       RETURNING *`,
      [evento.id, pelea.id, userId, color, modalidad, montoNum]
    );

    // Determine counterpart color and modality
    const colorRival = color === 'rojo' ? 'verde' : 'rojo';
    const modalidadRival =
      modalidad === 'parejo' ? 'parejo' :
      modalidad === 'doy80' ? 'agarro80' : 'doy80';

    // Find waiting counterpart orders FIFO (excluding same user so user never matches against themselves)
    const { rows: ordenesRivales } = await client.query(
      `SELECT * FROM lb_ordenes
       WHERE pelea_id = $1
         AND color = $2
         AND modalidad = $3
         AND estado IN ('abierta', 'parcial')
         AND monto_pendiente > 0
         AND usuario_id != $4
       ORDER BY created_at ASC, id ASC
       FOR UPDATE`,
      [pelea.id, colorRival, modalidadRival, userId]
    );

    let miPendiente = montoNum;
    let miCazado = 0;
    const cazadasCreadas = [];
    const usuariosAfectados = new Set([userId]);

    for (const rival of ordenesRivales) {
      if (miPendiente <= 0.009) break;
      const rivalPendiente = Number(rival.monto_pendiente);
      if (rivalPendiente <= 0.009) continue;

      let consumoMio = 0;
      let consumoRival = 0;
      let tipoMomio = modalidad === 'parejo' ? 'parejo' : '80';

      if (modalidad === 'parejo') {
        const matchAmt = round2(Math.min(miPendiente, rivalPendiente));
        consumoMio = matchAmt;
        consumoRival = matchAmt;
      } else if (modalidad === 'doy80') {
        const maxDoyCubiertoPorRival = round2(rivalPendiente * 1.25);
        const doyMatched = round2(Math.min(miPendiente, maxDoyCubiertoPorRival));
        const agarroMatched = round2(doyMatched * 0.80);
        if (doyMatched <= 0 || agarroMatched <= 0) continue;
        consumoMio = doyMatched;
        consumoRival = agarroMatched;
      } else if (modalidad === 'agarro80') {
        const maxDoyQueCubro = round2(miPendiente * 1.25);
        const doyMatched = round2(Math.min(rivalPendiente, maxDoyQueCubro));
        const agarroMatched = round2(doyMatched * 0.80);
        if (doyMatched <= 0 || agarroMatched <= 0) continue;
        consumoMio = agarroMatched;
        consumoRival = doyMatched;
      }

      if (consumoMio <= 0 || consumoRival <= 0) continue;

      miPendiente = round2(miPendiente - consumoMio);
      miCazado = round2(miCazado + consumoMio);

      const nuevoRivalPendiente = round2(rivalPendiente - consumoRival);
      const nuevoRivalCazado = round2(Number(rival.monto_cazado) + consumoRival);
      const nuevoRivalEstado = nuevoRivalPendiente <= 0.009 ? 'cazada' : 'parcial';

      await client.query(
        `UPDATE lb_ordenes
         SET monto_cazado = $1, monto_pendiente = $2, estado = $3
         WHERE id = $4`,
        [nuevoRivalCazado, Math.max(0, nuevoRivalPendiente), nuevoRivalEstado, rival.id]
      );

      const soyRojo = color === 'rojo';
      const { rows: [cazada] } = await client.query(
        `INSERT INTO lb_cazadas (
           evento_id, pelea_id, tipo_momio,
           orden_rojo_id, usuario_rojo_id, modalidad_rojo, monto_rojo,
           orden_verde_id, usuario_verde_id, modalidad_verde, monto_verde,
           estado
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'activa')
         RETURNING *`,
        [
          evento.id,
          pelea.id,
          tipoMomio,
          soyRojo ? miOrden.id : rival.id,
          soyRojo ? userId : rival.usuario_id,
          soyRojo ? modalidad : rival.modalidad,
          soyRojo ? consumoMio : consumoRival,
          soyRojo ? rival.id : miOrden.id,
          soyRojo ? rival.usuario_id : userId,
          soyRojo ? rival.modalidad : modalidad,
          soyRojo ? consumoRival : consumoMio,
        ]
      );

      cazadasCreadas.push(cazada);
      usuariosAfectados.add(rival.usuario_id);
    }

    const miEstadoFinal =
      miPendiente <= 0.009 ? 'cazada' :
      miCazado > 0 ? 'parcial' : 'abierta';

    const { rows: [ordenActualizada] } = await client.query(
      `UPDATE lb_ordenes
       SET monto_cazado = $1, monto_pendiente = $2, estado = $3
       WHERE id = $4
       RETURNING *`,
      [miCazado, Math.max(0, miPendiente), miEstadoFinal, miOrden.id]
    );

    return {
      evento,
      pelea,
      orden: ordenActualizada,
      cazadas: cazadasCreadas,
      nuevoSaldo,
      nuevoRetenido,
      usuariosAfectados: Array.from(usuariosAfectados),
    };
  });

  await broadcastEventState({
    lastAction: 'order_placed',
    peleaId: result.pelea.id,
    matchedCount: result.cazadas.length,
  });

  for (const uid of result.usuariosAfectados) {
    sendToUser(DEFAULT_EVENT_CODE, uid, {
      type: 'user_update',
      reason: result.cazadas.length > 0 ? 'bet_matched' : 'order_placed',
    });
  }

  res.status(201).json({
    success: true,
    data: {
      orden: result.orden,
      cazadas: result.cazadas,
      saldo: result.nuevoSaldo,
      saldo_retenido: result.nuevoRetenido,
      mensaje:
        result.orden.estado === 'cazada'
          ? `¡Apuesta CAZADA al 100% ($${Number(result.orden.monto_cazado).toLocaleString('es-MX')}) — Queda amarrada en firme!`
          : result.orden.estado === 'parcial'
          ? `Se cazaron $${Number(result.orden.monto_cazado).toLocaleString('es-MX')} en firme y quedan $${Number(result.orden.monto_pendiente).toLocaleString('es-MX')} buscando rival.`
          : `Tu apuesta por $${Number(result.orden.monto_total).toLocaleString('es-MX')} está en pizarra buscando rival.`,
    }
  });
}));

// POST /api/v1/live-betting/ordenes/:id/cancelar — Cancel ONLY unmatched portion while bets are still OPEN
router.post('/ordenes/:id/cancelar', authenticateBettor, asyncHandler(async (req, res) => {
  const ordenId = parseInt(req.params.id, 10);
  const userId = req.lbUser.id;
  checkOrderRateLimit(userId, 'cancelar');

  const result = await db.transaction(async (client) => {
    const { rows: [orden] } = await client.query(
      `SELECT * FROM lb_ordenes WHERE id = $1 AND usuario_id = $2 FOR UPDATE`,
      [ordenId, userId]
    );
    if (!orden) throw Errors.notFound('Orden de apuesta');

    // Lock the fight and verify bets are still 'abierta'
    const { rows: [pelea] } = await client.query(
      `SELECT id, numero_pelea, estado FROM lb_peleas WHERE id = $1 FOR UPDATE`,
      [orden.pelea_id]
    );
    if (!pelea || pelea.estado !== 'abierta') {
      throw Errors.badRequest('Las apuestas ya están CERRADAS. Una vez cerradas las puertas no se puede modificar ni cancelar ningún saldo de apuesta.');
    }

    const montoPendiente = Number(orden.monto_pendiente);
    if (montoPendiente <= 0 || !['abierta', 'parcial'].includes(orden.estado)) {
      throw Errors.badRequest('Esta apuesta ya fue CAZADA en firme con otro apostador y no se puede cancelar.');
    }

    const { rows: [user] } = await client.query(
      `SELECT * FROM lb_usuarios WHERE id = $1 FOR UPDATE`,
      [userId]
    );

    const saldoAnterior = Number(user.saldo);
    const nuevoSaldo = round2(saldoAnterior + montoPendiente);
    const nuevoRetenido = round2(Math.max(0, Number(user.saldo_retenido) - montoPendiente));

    await client.query(
      `UPDATE lb_usuarios SET saldo = $1, saldo_retenido = $2 WHERE id = $3`,
      [nuevoSaldo, nuevoRetenido, userId]
    );

    const montoCazado = Number(orden.monto_cazado);
    const nuevoEstado = montoCazado > 0 ? 'cazada' : 'cancelada';

    const { rows: [ordenAct] } = await client.query(
      `UPDATE lb_ordenes
       SET monto_pendiente = 0.00,
           monto_total = CASE WHEN $1 > 0 THEN $1 ELSE monto_total END,
           estado = $2
       WHERE id = $3
       RETURNING *`,
      [montoCazado, nuevoEstado, ordenId]
    );

    await client.query(
      `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia, pelea_id)
       VALUES ($1, 'devolucion_no_cazada', $2, $3, $4, $5, $6)`,
      [
        userId,
        montoPendiente,
        saldoAnterior,
        nuevoSaldo,
        `Retiro de monto no cazado antes del cierre (Orden #${ordenId})`,
        orden.pelea_id
      ]
    );

    return { orden: ordenAct, devuelto: montoPendiente, nuevoSaldo };
  });

  await broadcastEventState({ lastAction: 'order_cancelled' });
  sendToUser(DEFAULT_EVENT_CODE, userId, { type: 'user_update', reason: 'order_cancelled' });

  res.json({
    success: true,
    data: result,
    mensaje: `Se devolvieron $${result.devuelto.toLocaleString('es-MX')} (no cazados) a tu monedero.`
  });
}));

// ════════════════════════════════════════════════════════════════════════════
// 3. SELF-SERVICE CASHIER: BBVA DEPOSIT VOUCHER UPLOAD & 24H WITHDRAWAL REQUEST
// ════════════════════════════════════════════════════════════════════════════

router.post('/cajero/solicitar', authenticateBettor, asyncHandler(async (req, res) => {
  const { tipo, monto, banco, referencia_spei, clabe_destino, beneficiario, notas, comprobante_base64 } = req.body;
  const userId = req.lbUser.id;

  if (!['deposito', 'retiro'].includes(tipo)) {
    throw Errors.badRequest('Tipo de solicitud inválido (deposito o retiro)');
  }
  if(tipo==='retiro'){
  // Retiro: la revisión crea una confirmación de un solo uso; repetirla devuelve la misma solicitud.
  const result = await withdrawalWorkflow.submit(req.body.confirmacion_token,userId);
  if (!result.repetida) {
    broadcast(DEFAULT_EVENT_CODE,{type:'cashier_alert',solicitud:{id:result.solicitud.id,folio:req.lbUser.folio,tipo:'retiro'},ts:Date.now()});
    sendToUser(DEFAULT_EVENT_CODE,userId,{type:'user_update',reason:'withdrawal_requested'});

    // Notificar instantáneamente por WhatsApp a Admin y a David Michel (Bancomer) (omitir en Modo TEST)
    try {
      const activeEvt = await getActiveEvent();
      if (!activeEvt?.modo_test) {
        fetch('http://genesispro-whatsapp:4000/api/whatsapp/notify-withdrawal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            solicitudId: result.solicitud.id,
            folio: req.lbUser.folio,
            nombre: req.lbUser.nombre,
            telefono: req.lbUser.telefono,
            monto: result.solicitud.monto_neto || result.solicitud.monto,
            banco: result.solicitud.banco,
            clabeDestino: result.solicitud.clabe_destino,
            beneficiario: result.solicitud.beneficiario,
            origen: 'Panel Web Apostador'
          })
        }).catch(e => console.warn('[notify-withdrawal fetch warn]:', e.message));
      }
    } catch (_) {}
  }
  return res.status(result.repetida?200:201).json({success:true,data:result.solicitud,repetida:result.repetida,mensaje:result.repetida?'La solicitud ya estaba registrada. No se apartó dinero nuevamente.':'Solicitud registrada. El importe quedó apartado y el retiro se tramitará en un máximo de 24 horas.'});
  }
  let montoNum;
  try { montoNum = require('../services/liveCashier').pesos(require('../services/liveCashier').cents(monto)); } catch(e) { throw Errors.badRequest(e.message); }
  if (!montoNum || Number(montoNum) <= 0) {
    throw Errors.badRequest('Ingresa un monto válido mayor a $0');
  }

  const evento = await getActiveEvent();

  // ─── CASE A: DEPÓSITO A BANCOMER (REQUIERE COMPROBANTE, MÍNIMO Y HORA LÍMITE) ───
  if (tipo === 'deposito') {
    const depMin = Number(evento.deposito_minimo ?? 200);
    if (montoNum < depMin) {
      throw Errors.badRequest(`El depósito mínimo es de $${depMin.toLocaleString('es-MX')} MXN.`);
    }
    if (!evento.depositos_abiertos) {
      throw Errors.badRequest('La recepción de depósitos está CERRADA en este momento. Los depósitos deben registrarse antes del horario límite de la jugada.');
    }
    if (evento.hora_limite_depositos && new Date() > new Date(evento.hora_limite_depositos)) {
      throw Errors.badRequest('La hora límite para registrar depósitos ha finalizado. Los saldos deben quedar activados antes de la jugada.');
    }
    if (!comprobante_base64 || !String(comprobante_base64).startsWith('data:image/')) {
      throw Errors.badRequest('Es obligatorio adjuntar la foto o captura de tu comprobante de depósito a Bancomer (BBVA) para supervisarlo y activar tu monedero.');
    }

    const comprobanteUrl = saveReceipt(comprobante_base64, Errors);

    const { rows: [solicitud] } = await db.query(
      `INSERT INTO lb_solicitudes_pago (evento_id, usuario_id, tipo, monto, monto_neto, comision_retiro, banco, referencia_spei, clabe_destino, beneficiario, comprobante_url, notas)
       VALUES ($1, $2, 'deposito', $3, $3, 0.00, $4, $5, '', $6, $7, $8)
       RETURNING *`,
      [
        evento.id,
        userId,
        montoNum,
        banco || 'BBVA Bancomer',
        referencia_spei || '',
        beneficiario || req.lbUser.nombre,
        comprobanteUrl,
        notas || ''
      ]
    );

    broadcast(DEFAULT_EVENT_CODE, {
      type: 'cashier_alert',
      solicitud: {id:solicitud.id,folio:req.lbUser.folio,tipo:solicitud.tipo},
      ts: Date.now(),
    });

    // Notificar instantáneamente al WhatsApp del Administrador (omitir en Modo TEST)
    try {
      if (!evento?.modo_test) {
        fetch('http://genesispro-whatsapp:4000/api/whatsapp/notify-admin-deposit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            folio: req.lbUser.folio,
            nombre: req.lbUser.nombre,
            monto: montoNum,
            banco: banco || 'BBVA Bancomer',
            referencia: referencia_spei || '',
            comprobanteUrl,
            solicitudId: solicitud.id
          })
        }).catch(e => console.warn('[AdminDepositAlert fetch warn]:', e.message));
      }
    } catch (e) {}

    return res.status(201).json({
      success: true,
      data: solicitud,
      mensaje: 'Comprobante enviado a supervisión. En cuanto verifiquemos tu depósito en nuestra app Bancomer, activaremos tu monedero con tu saldo.'
    });
  }


}));

// ════════════════════════════════════════════════════════════════════════════
// 4. JUDGE & CASHIER CONTROL PANEL ENDPOINTS (/admin/*)
// ════════════════════════════════════════════════════════════════════════════

router.use('/admin',authenticateOperator,securityControls.authorize);

// GET /api/v1/live-betting/admin/stream-token — WebRTC stream nonce for Judge Program Return Monitor
router.get('/admin/stream-token', authenticateOperator, asyncHandler(async (req, res) => {
  const evento = await getActiveEvent();
  const rawKey = String(req.query.key || evento?.stream_key || 'anillo1');
  const cleanKey = await resolveActiveStreamKey(rawKey);
  const nonce = crypto.randomBytes(24).toString('base64url');
  streamNonceStore.set(nonce, {
    userId: req.lbOperator.id,
    folio: req.lbOperator.folio,
    cleanKey,authRecord:{id:req.lbOperator.id,auth:req.lbAuthentication},
    ua: String(req.headers['user-agent'] || 'judge-console'),
    createdAt: Date.now(),
  });
  const wsUrl = `wss://genesispro.vip/stream/live/${cleanKey}?direction=recv&st=${encodeURIComponent(nonce)}`;
  res.json({
    success: true,
    data: {
      wsUrl,
      cleanKey,
      eventoId: evento?.id,
    }
  });
}));

async function getActiveOmeStreams() {
  try {
    const res = await fetch('http://genesispro-ome:8081/v1/vhosts/default/apps/live/streams', {
      headers: {
        'Authorization': 'Basic ' + Buffer.from(process.env.OME_API_SECRET || process.env.OME_API_TOKEN || 'genesispro_ome_api_2024').toString('base64')
      },
      signal: AbortSignal.timeout(1200)
    });
    if (!res.ok) return [];
    const json = await res.json();
    return Array.isArray(json.response) ? json.response : [];
  } catch (_) {
    return [];
  }
}

// GET /api/v1/live-betting/admin/dashboard
router.get('/admin/dashboard', authenticateOperator, asyncHandler(async (req, res) => {
  const publicState = await buildPublicState();
  const eventoId = publicState.evento.id;
  const activeOmeStreams = await getActiveOmeStreams();

  const { rows: usuarios } = await db.query(
    `SELECT u.id, u.folio, u.username, u.nombre, u.telefono, u.rol,
            u.saldo, u.saldo_retenido, u.saldo_retiro_pendiente, u.activo, u.created_at,
            u.es_vip, u.rol_vip, u.aval_primario_id, u.saldo_custodia, u.limite_aval,
            ap.nombre AS aval_primario_nombre, ap.folio AS aval_primario_folio
     FROM lb_usuarios u
     LEFT JOIN lb_usuarios ap ON ap.id = u.aval_primario_id
     ORDER BY CASE WHEN u.rol != 'apostador' THEN 1 ELSE 0 END ASC, u.es_vip DESC, u.folio DESC
     LIMIT 250`
  );

  const { rows: invitacionesVip } = await db.query(
    `SELECT iv.*, p.nombre AS primario_nombre, p.folio AS primario_folio,
            s.nombre AS secundario_nombre, s.folio AS secundario_folio
     FROM lb_invitaciones_vip iv
     JOIN lb_usuarios p ON p.id = iv.primario_id
     LEFT JOIN lb_usuarios s ON s.id = iv.secundario_usuario_id
     ORDER BY iv.id DESC
     LIMIT 60`
  );

  const { rows: solicitudesCustodiaVip } = await db.query(
    `SELECT sc.*, p.nombre AS primario_nombre, p.folio AS primario_folio, p.saldo_custodia AS primario_saldo_custodia,
            s.nombre AS secundario_nombre, s.folio AS secundario_folio, s.saldo AS secundario_saldo
     FROM lb_solicitudes_custodia_vip sc
     JOIN lb_usuarios p ON p.id = sc.primario_id
     JOIN lb_usuarios s ON s.id = sc.secundario_id
     ORDER BY CASE WHEN sc.estado = 'pendiente' THEN 0 ELSE 1 END ASC, sc.id DESC
     LIMIT 60`
  );

  const { rows: solicitudesPago } = await db.query(
    `SELECT s.*, u.folio, u.nombre AS usuario_nombre, u.telefono AS usuario_telefono, u.saldo AS usuario_saldo, u.saldo_retiro_pendiente
     FROM lb_solicitudes_pago s
     JOIN lb_usuarios u ON u.id = s.usuario_id
     WHERE s.evento_id = $1
     ORDER BY CASE WHEN s.estado = 'pendiente' THEN 0 ELSE 1 END ASC, s.id DESC
     LIMIT 80`,
    [eventoId]
  );

  const { rows: transaccionesRecientes } = await db.query(
    `SELECT t.*, u.folio, u.nombre AS usuario_nombre
     FROM lb_transacciones t
     JOIN lb_usuarios u ON u.id = t.usuario_id
     ORDER BY t.id DESC
     LIMIT 80`
  );

  // Active fight detailed orders & matched bets (Anillo 1 & Anillo 2 independently)
  let ordenesPeleaActiva = [];
  let cazadasPeleaActiva = [];
  if (publicState.peleaActiva) {
    const { rows: ord } = await db.query(
      `SELECT o.*, u.folio, u.nombre AS usuario_nombre
       FROM lb_ordenes o
       JOIN lb_usuarios u ON u.id = o.usuario_id
       WHERE o.pelea_id = $1
       ORDER BY o.id DESC`,
      [publicState.peleaActiva.id]
    );
    ordenesPeleaActiva = ord;

    const { rows: caz } = await db.query(
      `SELECT c.*, ur.folio AS folio_rojo, ur.nombre AS nombre_rojo,
              uv.folio AS folio_verde, uv.nombre AS nombre_verde
       FROM lb_cazadas c
       JOIN lb_usuarios ur ON ur.id = c.usuario_rojo_id
       JOIN lb_usuarios uv ON uv.id = c.usuario_verde_id
       WHERE c.pelea_id = $1
       ORDER BY c.id DESC`,
      [publicState.peleaActiva.id]
    );
    cazadasPeleaActiva = caz;
  }

  let ordenesPeleaAnillo2 = [];
  let cazadasPeleaAnillo2 = [];
  if (publicState.peleaAnillo2) {
    const { rows: ord2 } = await db.query(
      `SELECT o.*, u.folio, u.nombre AS usuario_nombre
       FROM lb_ordenes o
       JOIN lb_usuarios u ON u.id = o.usuario_id
       WHERE o.pelea_id = $1
       ORDER BY o.id DESC`,
      [publicState.peleaAnillo2.id]
    );
    ordenesPeleaAnillo2 = ord2;

    const { rows: caz2 } = await db.query(
      `SELECT c.*, ur.folio AS folio_rojo, ur.nombre AS nombre_rojo,
              uv.folio AS folio_verde, uv.nombre AS nombre_verde
       FROM lb_cazadas c
       JOIN lb_usuarios ur ON ur.id = c.usuario_rojo_id
       JOIN lb_usuarios uv ON uv.id = c.usuario_verde_id
       WHERE c.pelea_id = $1
       ORDER BY c.id DESC`,
      [publicState.peleaAnillo2.id]
    );
    cazadasPeleaAnillo2 = caz2;
  }

  // Financial Summary (Corretaje 10% Forma A earned across the event)
  const { rows: [finanzas] } = await db.query(
    `SELECT
       COALESCE(SUM(monto_rojo + monto_verde), 0)::numeric(14,2) AS volumen_total_cazado,
       COALESCE(SUM(comision_casa), 0)::numeric(14,2) AS comision_total_casa,
       COUNT(*)::int AS total_cazadas_evento
     FROM lb_cazadas
     WHERE evento_id = $1`,
    [eventoId]
  );

  const { rows: [saldosUsuarios] } = await db.query(
    `SELECT
       COALESCE(SUM(saldo), 0)::numeric(14,2) AS total_saldo_disponible,
       COALESCE(SUM(saldo_retenido), 0)::numeric(14,2) AS total_saldo_retenido,
       COALESCE(SUM(saldo_retiro_pendiente), 0)::numeric(14,2) AS total_saldo_retiro_pendiente,
       COALESCE(SUM(saldo_custodia), 0)::numeric(14,2) AS total_saldo_custodia_vip,
       COUNT(*)::int AS total_apostadores
     FROM lb_usuarios
     WHERE rol = 'apostador'`
  );

  res.json({
    success: true,
    data: {
      ...publicState,
      activeOmeStreams,
      usuarios:req.lbOperator.rol==='juez'?[]:usuarios,
      invitacionesVip:req.lbOperator.rol==='juez'?[]:invitacionesVip,
      solicitudesCustodiaVip:req.lbOperator.rol==='juez'?[]:solicitudesCustodiaVip,
      solicitudesPago:req.lbOperator.rol==='juez'?[]:solicitudesPago,
      transaccionesRecientes:req.lbOperator.rol==='juez'?[]:transaccionesRecientes,
      ordenesPeleaActiva:req.lbOperator.rol==='juez'?[]:ordenesPeleaActiva,
      cazadasPeleaActiva:req.lbOperator.rol==='juez'?[]:cazadasPeleaActiva,
      ordenesPeleaAnillo2:req.lbOperator.rol==='juez'?[]:ordenesPeleaAnillo2,
      cazadasPeleaAnillo2:req.lbOperator.rol==='juez'?[]:cazadasPeleaAnillo2,
      finanzas: req.lbOperator.rol==='juez'?{}:{
        ...finanzas,
        ...saldosUsuarios,
      }
    }
  });
}));

// PUT /api/v1/live-betting/admin/evento — Update event settings, deposit cutoff, and anti-free-rider rules
router.put('/admin/evento', authenticateOperator, asyncHandler(async (req, res) => {
  const evento = await getActiveEvent();
  const {
    nombre, subtitulo, stream_key, comision_pct, apuesta_minima,
    banco_nombre, banco_clabe, banco_beneficiario, whatsapp_cajero, whatsapp_admin_alert, whatsapp_grupo_url, aviso_ticker,
    hora_limite_depositos, depositos_abiertos, retiros_abiertos, estado,
    minutos_gratis, deposito_minimo, peleas_max_inactivo, cargo_retiro_sin_jugar_pct,
    pesos_obligatorios, tolerancia_peso, entrada_partido, por_pelea, reglas_derby,
    stream_key_anillo2, camara_activa_defecto, pelea_anillo1_id, pelea_anillo2_id, modo_dos_anillos
  } = req.body;

  const updated=await db.transaction(async client=>{
    const {rows:[current]}=await client.query('SELECT * FROM lb_eventos WHERE id=$1 FOR UPDATE',[evento.id]);
    const changed=securityControls.sensitiveChanges(req.body,current);
    if(changed.length)await securityControls.requireRecent(client,req,Errors);
    if(req.body.comision_pct!==undefined&&Number(req.body.comision_pct)!==10)throw Errors.badRequest('La comisión Forma A es del 10% sobre utilidad ganadora.');
    if(req.body.cargo_retiro_sin_jugar_pct!==undefined&&(!Number.isFinite(Number(req.body.cargo_retiro_sin_jugar_pct))||Number(req.body.cargo_retiro_sin_jugar_pct)<0||Number(req.body.cargo_retiro_sin_jugar_pct)>=100))throw Errors.badRequest('Cargo de retiro inválido.');
    if(req.body.banco_clabe!==undefined&&!/^\d{16}(?:\d{2})?$/.test(String(req.body.banco_clabe).replace(/\s/g,'')))throw Errors.badRequest('Ingresa una tarjeta de 16 dígitos o CLABE de 18.');
    const { rows: [updated] } = await client.query(
    `UPDATE lb_eventos
     SET nombre = COALESCE($1, nombre),
         subtitulo = COALESCE($2, subtitulo),
         stream_key = COALESCE($3, stream_key),
         comision_pct = COALESCE($4, comision_pct),
         apuesta_minima = COALESCE($5, apuesta_minima),
         banco_nombre = COALESCE($6, banco_nombre),
         banco_clabe = COALESCE($7, banco_clabe),
         banco_beneficiario = COALESCE($8, banco_beneficiario),
         whatsapp_cajero = COALESCE($9, whatsapp_cajero),
         aviso_ticker = COALESCE($10, aviso_ticker),
         hora_limite_depositos = CASE WHEN $11::text IS NOT NULL THEN (CASE WHEN $11::text = '' THEN NULL ELSE $11::timestamptz END) ELSE hora_limite_depositos END,
         depositos_abiertos = COALESCE($12, depositos_abiertos),
         retiros_abiertos = COALESCE($13, retiros_abiertos),
         estado = COALESCE($14, estado),
         minutos_gratis = COALESCE($15, minutos_gratis),
         deposito_minimo = COALESCE($16, deposito_minimo),
         peleas_max_inactivo = COALESCE($17, peleas_max_inactivo),
         cargo_retiro_sin_jugar_pct = COALESCE($18, cargo_retiro_sin_jugar_pct),
         pesos_obligatorios = COALESCE($19, pesos_obligatorios),
         tolerancia_peso = COALESCE($20, tolerancia_peso),
         entrada_partido = COALESCE($21, entrada_partido),
         por_pelea = COALESCE($22, por_pelea),
         reglas_derby = COALESCE($23, reglas_derby),
         stream_key_anillo2 = COALESCE($24, stream_key_anillo2),
         camara_activa_defecto = COALESCE($25, camara_activa_defecto),
         pelea_anillo1_id = CASE WHEN $26::int IS NOT NULL THEN (CASE WHEN $26::int = 0 THEN NULL ELSE $26::int END) ELSE pelea_anillo1_id END,
         pelea_anillo2_id = CASE WHEN $27::int IS NOT NULL THEN (CASE WHEN $27::int = 0 THEN NULL ELSE $27::int END) ELSE pelea_anillo2_id END,
         modo_dos_anillos = COALESCE($28, modo_dos_anillos),
         whatsapp_admin_alert = COALESCE($29, whatsapp_admin_alert),
         whatsapp_grupo_url = COALESCE($30, whatsapp_grupo_url)
     WHERE id = $31
     RETURNING *`,
    [
      nombre, subtitulo, stream_key, comision_pct, apuesta_minima,
      banco_nombre, banco_clabe, banco_beneficiario, whatsapp_cajero, aviso_ticker,
      hora_limite_depositos !== undefined ? String(hora_limite_depositos || '') : null,
      depositos_abiertos !== undefined ? Boolean(depositos_abiertos) : null,
      retiros_abiertos !== undefined ? Boolean(retiros_abiertos) : null,
      estado || null,
      minutos_gratis !== undefined && minutos_gratis !== '' ? parseInt(minutos_gratis, 10) : null,
      deposito_minimo !== undefined && deposito_minimo !== '' ? round2(Number(deposito_minimo)) : null,
      peleas_max_inactivo !== undefined && peleas_max_inactivo !== '' ? parseInt(peleas_max_inactivo, 10) : null,
      cargo_retiro_sin_jugar_pct !== undefined && cargo_retiro_sin_jugar_pct !== '' ? round2(Number(cargo_retiro_sin_jugar_pct)) : null,
      pesos_obligatorios !== undefined ? String(pesos_obligatorios) : null,
      tolerancia_peso !== undefined ? String(tolerancia_peso) : null,
      entrada_partido !== undefined && entrada_partido !== '' ? round2(Number(entrada_partido)) : null,
      por_pelea !== undefined && por_pelea !== '' ? round2(Number(por_pelea)) : null,
      reglas_derby !== undefined ? String(reglas_derby) : null,
      stream_key_anillo2 !== undefined ? String(stream_key_anillo2) : null,
      camara_activa_defecto !== undefined ? String(camara_activa_defecto) : null,
      pelea_anillo1_id !== undefined ? parseInt(pelea_anillo1_id, 10) : null,
      pelea_anillo2_id !== undefined ? parseInt(pelea_anillo2_id, 10) : null,
      modo_dos_anillos !== undefined ? Boolean(modo_dos_anillos) : null,
      whatsapp_admin_alert !== undefined ? String(whatsapp_admin_alert) : null,
      whatsapp_grupo_url !== undefined ? String(whatsapp_grupo_url).trim() : null,
      evento.id
    ]
  );

    await securityControls.record(client,req.lbOperator,'event_configuration_changed',evento.id,{campos:Object.keys(req.body).filter(k=>!['password','token'].includes(k)),sensibles:changed});
    return updated;
  });
  await broadcastEventState({ lastAction: 'event_updated' });
  res.json({ success: true, data: updated });
}));

// ─── DERBY & EVENT LIFECYCLE MANAGEMENT ───

// Helpers for WhatsApp Group Announcements
async function broadcastToWhatsAppGroup(groupId, text, options = {}) {
  if (!groupId || !text) return false;
  try {
    let isTest = false;
    if (options.eventoId) {
      const { rows: [evt] } = await db.query('SELECT modo_test FROM lb_eventos WHERE id = $1 LIMIT 1', [options.eventoId]);
      isTest = !!evt?.modo_test;
    } else {
      const { rows: [evt] } = await db.query('SELECT modo_test FROM lb_eventos WHERE is_active = true LIMIT 1');
      isTest = !!evt?.modo_test;
    }
    if (isTest) {
      console.log(`[WhatsApp Group Broadcast OMITIDO]: Evento en MODO TEST (grupo: ${groupId}).`);
      return false;
    }
  } catch (_) {}
  try {
    const res = await fetch('http://genesispro-whatsapp:4000/api/whatsapp/broadcast-group', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupId, text })
    });
    const json = await res.json();
    return json.success;
  } catch (err) {
    console.error('[WhatsApp Group Broadcast Error]:', err.message);
    return false;
  }
}

async function fetchWhatsAppGroups() {
  try {
    const res = await fetch('http://genesispro-whatsapp:4000/api/whatsapp/groups');
    const json = await res.json();
    return json.groups || [];
  } catch (err) {
    console.error('[WhatsApp Fetch Groups Error]:', err.message);
    return [];
  }
}

async function joinWhatsAppGroup(inviteLink) {
  try {
    const res = await fetch('http://genesispro-whatsapp:4000/api/whatsapp/join-group', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteLink })
    });
    const json = await res.json();
    return json;
  } catch (err) {
    console.error('[WhatsApp Join Group Error]:', err.message);
    return { success: false, error: err.message };
  }
}

function formatNewDerbyAnnouncement(evento) {
  const pesaje = evento.hora_pesaje || '15:00 hrs (3:00 PM)';
  const inicio = evento.hora_inicio || '17:00 hrs (5:00 PM)';
  const fecha = evento.fecha_evento || 'Hoy';
  const depMin = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(evento.deposito_minimo || 200));
  const apMin = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(evento.apuesta_minima || 100));

  let fichaPesos = '';
  if (evento.pesos_obligatorios) {
    fichaPesos = `\n⚖️ *Pesos:* ${evento.pesos_obligatorios}${evento.tolerancia_peso ? ` (Tol. ${evento.tolerancia_peso})` : ''}`;
  }

  let fichaEntrada = '';
  if (Number(evento.entrada_partido) > 0) {
    const entFormat = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(evento.entrada_partido));
    fichaEntrada = `\n💰 *Entrada por Partido:* ${entFormat} MXN`;
  }

  return `📅 *¡¡NUEVO DERBY CONFIRMADO EN GENESISPRO PALENQUE!!* 🐓✨\n` +
         `━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
         `🎪 *${String(evento.nombre).toUpperCase()}*\n` +
         (evento.subtitulo ? `🏷️ *${evento.subtitulo}*\n` : '') +
         `📆 *Fecha:* ${fecha}\n` +
         `⚖️ *Pesaje Oficial:* *${pesaje}*\n` +
         `🥊 *Inicio de Transmisión y Peleas:* *${inicio}*\n` +
         `━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
         `📊 *Ficha Técnica:*` +
         fichaPesos +
         fichaEntrada +
         `\n💵 *Apuesta mínima:* ${apMin} MXN\n` +
         `💳 *Depósito mínimo:* ${depMin} MXN\n` +
         `━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
         `📲 *¡Ve fondeando tu saldo con anticipación y asegura tu lugar en la jugada!*\n\n` +
         `👉 *Accede a la plataforma oficial en vivo:*\n` +
         `https://genesispro.vip/palenque/live\n\n` +
         `💬 *¿Ocupas cuenta o consultar tu saldo?*\n` +
         `Escribe en privado a este WhatsApp y con gusto te atendemos al instante.`;
}

function formatHotDerbyStartedAnnouncement(evento) {
  return `🔥 *¡¡ARRANCÓ EL DERBY, SEÑORES GALLEROS!!* 🐓💥\n` +
         `━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
         `🔴 Estamos transmitiendo **TOTALMENTE EN VIVO** en el redondel.\n\n` +
         `🎪 *${String(evento.nombre).toUpperCase()}*\n` +
         `🥊 La primera pelea está en cotejo y las bancas están abiertas.\n` +
         `━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
         `👉 *ENTRA YA A VER LA TRANSMISIÓN EN DIRECTO Y METER TUS JUGADAS:*\n` +
         `https://genesispro.vip/palenque/live\n\n` +
         `¡Mucho éxito en sus apuestas, que gane el mejor gallo! 🍀⚔️`;
}

// GET /api/v1/live-betting/admin/eventos — List all events with fight and party counts
router.get('/admin/eventos', authenticateOperator, asyncHandler(async (req, res) => {
  const { rows } = await db.query(`
    SELECT e.*,
           (SELECT COUNT(*)::int FROM lb_peleas p WHERE p.evento_id = e.id) AS total_peleas,
           (SELECT COUNT(*)::int FROM lb_peleas p WHERE p.evento_id = e.id AND p.estado = 'finalizada') AS peleas_finalizadas,
           (SELECT COUNT(*)::int FROM lb_partidos part WHERE part.evento_id = e.id) AS total_partidos
    FROM lb_eventos e
    ORDER BY e.id DESC
  `);
  res.json({ success: true, data: rows });
}));

// GET /api/v1/live-betting/admin/whatsapp/grupos — Get participating WhatsApp groups
router.get('/admin/whatsapp/grupos', authenticateOperator, asyncHandler(async (req, res) => {
  const groups = await fetchWhatsAppGroups();
  res.json({ success: true, data: groups });
}));

// POST /api/v1/live-betting/admin/whatsapp/difundir-grupo — Broadcast manual announcement to group
router.post('/admin/whatsapp/difundir-grupo', authenticateOperator, asyncHandler(async (req, res) => {
  const { grupoId, mensaje } = req.body;
  if (!grupoId || !mensaje) throw Errors.badRequest('Faltan grupoId o mensaje');
  const sent = await broadcastToWhatsAppGroup(grupoId, mensaje);
  if (!sent) throw Errors.internal('No se pudo enviar el comunicado al grupo');
  res.json({ success: true, message: 'Comunicado difundido exitosamente al grupo de WhatsApp.' });
}));

// POST /api/v1/live-betting/admin/whatsapp/unir-grupo — Join WhatsApp group via invite link or code
router.post('/admin/whatsapp/unir-grupo', authenticateOperator, asyncHandler(async (req, res) => {
  const { enlace, codigo } = req.body;
  const target = enlace || codigo;
  if (!target) throw Errors.badRequest('El enlace o código de invitación de WhatsApp es requerido');
  const result = await joinWhatsAppGroup(target);
  if (!result.success) throw Errors.badRequest(result.error || 'No se pudo unir al grupo');
  res.json({ success: true, message: result.message, data: result.data });
}));

// POST /api/v1/live-betting/admin/eventos — Create a new derby event
router.post('/admin/eventos', authenticateOperator, asyncHandler(async (req, res) => {
  const {
    nombre, subtitulo, stream_key, comision_pct, apuesta_minima,
    banco_nombre, banco_clabe, banco_beneficiario, whatsapp_cajero, aviso_ticker,
    deposito_minimo, entrada_partido, por_pelea, pesos_obligatorios, tolerancia_peso,
    reglas_derby, modo_dos_anillos, estado,
    hora_pesaje, hora_inicio, fecha_evento, whatsapp_grupo_jid, notificar_whatsapp_grupo,
    cantidad_camaras, camaras_config
  } = req.body;

  if (!nombre || !String(nombre).trim()) {
    throw Errors.badRequest('El nombre del derby es obligatorio');
  }

  const cleanNombre = String(nombre).trim();
  const slug = 'DERBY-' + Date.now().toString(36).toUpperCase();
  const initialEstado = ['programado', 'en_curso'].includes(estado) ? estado : 'programado';

  const cleanCamarasConfig = (Array.isArray(camaras_config) && camaras_config.length > 0)
    ? camaras_config
    : [
        { id: 1, nombre: 'Anillo 1 (Principal)', anillo: 'anillo1', stream_key: 'anillo1' },
        { id: 2, nombre: 'Anillo 2 (Alargue)', anillo: 'anillo2', stream_key: 'anillo2' }
      ];
  const primaryRing1 = cleanCamarasConfig.find(c => c.anillo === 'anillo1' || Number(c.anillo) === 1);
  const primaryRing2 = cleanCamarasConfig.find(c => c.anillo === 'anillo2' || Number(c.anillo) === 2);
  const finalStreamKey1 = stream_key ? String(stream_key).trim() : (primaryRing1?.stream_key || 'anillo1');
  const finalStreamKey2 = primaryRing2?.stream_key || 'anillo2';
  const finalCantidadCamaras = cantidad_camaras ? parseInt(cantidad_camaras, 10) : (cleanCamarasConfig.length || 2);
  const cleanModoTest = Boolean(req.body.modo_test);

  const { rows: [newEvent] } = await db.query(`
    INSERT INTO lb_eventos (
      codigo, nombre, subtitulo, stream_key, comision_pct, apuesta_minima,
      banco_nombre, banco_clabe, banco_beneficiario, whatsapp_cajero, aviso_ticker,
      deposito_minimo, entrada_partido, por_pelea, pesos_obligatorios, tolerancia_peso,
      reglas_derby, modo_dos_anillos, estado, depositos_abiertos, retiros_abiertos,
      hora_pesaje, hora_inicio, fecha_evento, whatsapp_grupo_jid,
      cantidad_camaras, camaras_config, stream_key_anillo2, modo_test
    ) VALUES (
      $1, $2, $3, $4, $5, $6,
      $7, $8, $9, $10, $11,
      $12, $13, $14, $15, $16,
      $17, $18, $19, true, false,
      $20, $21, $22, $23,
      $24, $25, $26, $27
    ) RETURNING *
  `, [
    slug,
    cleanNombre,
    subtitulo ? String(subtitulo).trim() : 'Palenque En Vivo',
    finalStreamKey1,
    comision_pct ? round2(Number(comision_pct)) : 10.00,
    apuesta_minima ? round2(Number(apuesta_minima)) : 100.00,
    banco_nombre ? String(banco_nombre).trim() : 'BBVA',
    banco_clabe ? String(banco_clabe).trim() : '4152 3145 0538 1007',
    banco_beneficiario ? String(banco_beneficiario).trim() : 'GENESISPRO PALENQUE',
    whatsapp_cajero ? String(whatsapp_cajero).trim() : '+52 33 3399 7054',
    aviso_ticker ? String(aviso_ticker).trim() : 'Bienvenidos a GenesisPro Palenque.',
    deposito_minimo ? round2(Number(deposito_minimo)) : 200.00,
    entrada_partido ? round2(Number(entrada_partido)) : 0.00,
    por_pelea ? round2(Number(por_pelea)) : 0.00,
    pesos_obligatorios ? String(pesos_obligatorios).trim() : '',
    tolerancia_peso ? String(tolerancia_peso).trim() : '',
    reglas_derby ? String(reglas_derby).trim() : '',
    Boolean(modo_dos_anillos),
    initialEstado,
    hora_pesaje ? String(hora_pesaje).trim() : '15:00 hrs',
    hora_inicio ? String(hora_inicio).trim() : '17:00 hrs',
    fecha_evento ? String(fecha_evento).trim() : '',
    whatsapp_grupo_jid ? String(whatsapp_grupo_jid).trim() : '',
    finalCantidadCamaras,
    JSON.stringify(cleanCamarasConfig),
    finalStreamKey2,
    cleanModoTest
  ]);

  // Orquestación automática de cámaras por Event ID (e{id}_anillo1, e{id}_anillo2, e{id}_cam...)
  const formattedCamarasConfig = cleanCamarasConfig.map((c, idx) => {
    let key = '';
    if (c.anillo === 'anillo1' || Number(c.anillo) === 1 || idx === 0) {
      key = `e${newEvent.id}_anillo1`;
    } else if (c.anillo === 'anillo2' || Number(c.anillo) === 2 || (idx === 1 && Boolean(modo_dos_anillos))) {
      key = `e${newEvent.id}_anillo2`;
    } else {
      const cleanSlug = String(c.nombre || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '');
      key = `e${newEvent.id}_${cleanSlug || ('cam' + (idx + 1))}`;
    }
    return {
      ...c,
      id: c.id || (idx + 1),
      orden: c.orden || (idx + 1),
      stream_key: key
    };
  });

  const finalKey1 = formattedCamarasConfig.find(c => c.anillo === 'anillo1' || Number(c.anillo) === 1)?.stream_key || `e${newEvent.id}_anillo1`;
  const finalKey2 = formattedCamarasConfig.find(c => c.anillo === 'anillo2' || Number(c.anillo) === 2)?.stream_key || `e${newEvent.id}_anillo2`;

  await db.query(`
    UPDATE lb_eventos
    SET stream_key = $1,
        stream_key_anillo2 = $2,
        camara_activa_defecto = $1,
        camaras_config = $3::jsonb
    WHERE id = $4
  `, [finalKey1, finalKey2, JSON.stringify(formattedCamarasConfig), newEvent.id]);

  newEvent.stream_key = finalKey1;
  newEvent.stream_key_anillo2 = finalKey2;
  newEvent.camara_activa_defecto = finalKey1;
  newEvent.camaras_config = formattedCamarasConfig;

  // If group notification requested and group JID provided, broadcast to WhatsApp Group (solo si NO está en modo TEST)
  if (!newEvent.modo_test && notificar_whatsapp_grupo && newEvent.whatsapp_grupo_jid) {
    broadcastToWhatsAppGroup(newEvent.whatsapp_grupo_jid, formatNewDerbyAnnouncement(newEvent), { eventoId: newEvent.id }).catch(err => {
      console.error('[WhatsApp Broadcast New Derby Error]:', err.message);
    });
  }

  await db.query('UPDATE lb_eventos SET is_active = (id = $1)', [newEvent.id]);
  newEvent.is_active = true;

  await broadcastEventState({ lastAction: 'event_created' });
  res.status(201).json({ success: true, data: newEvent });
}));

// PUT /api/v1/live-betting/admin/eventos/:id — Edit an existing derby event
router.put('/admin/eventos/:id', authenticateOperator, asyncHandler(async (req, res) => {
  const eventoId = parseInt(req.params.id, 10);
  const { rows: [evt] } = await db.query('SELECT * FROM lb_eventos WHERE id = $1', [eventoId]);
  if (!evt) throw Errors.notFound('Evento no encontrado');

  const {
    nombre, subtitulo, stream_key, comision_pct, apuesta_minima,
    banco_nombre, banco_clabe, banco_beneficiario, whatsapp_cajero, aviso_ticker,
    deposito_minimo, entrada_partido, por_pelea, pesos_obligatorios, tolerancia_peso,
    reglas_derby, modo_dos_anillos,
    hora_pesaje, hora_inicio, fecha_evento, whatsapp_grupo_jid,
    cantidad_camaras, camaras_config
  } = req.body;

  let streamKeyRing1 = stream_key !== undefined ? String(stream_key).trim() : null;
  let streamKeyRing2 = null;
  let jsonCamarasConfig = null;
  let numCantidadCamaras = cantidad_camaras !== undefined ? parseInt(cantidad_camaras, 10) : null;
  const modo_test = req.body.modo_test !== undefined ? Boolean(req.body.modo_test) : null;

  if (camaras_config !== undefined) {
    const rawList = Array.isArray(camaras_config) ? camaras_config : [];
    const list = rawList.map((c, idx) => {
      let key = '';
      if (c.anillo === 'anillo1' || Number(c.anillo) === 1 || idx === 0) {
        key = `e${eventoId}_anillo1`;
      } else if (c.anillo === 'anillo2' || Number(c.anillo) === 2) {
        key = `e${eventoId}_anillo2`;
      } else {
        const cleanSlug = String(c.nombre || '')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9]/g, '_')
          .replace(/_+/g, '_')
          .replace(/^_|_$/g, '');
        key = `e${eventoId}_${cleanSlug || ('cam' + (idx + 1))}`;
      }
      return {
        ...c,
        id: c.id || (idx + 1),
        orden: c.orden || (idx + 1),
        stream_key: key
      };
    });
    jsonCamarasConfig = JSON.stringify(list);
    const c1 = list.find(c => c.anillo === 'anillo1' || Number(c.anillo) === 1);
    const c2 = list.find(c => c.anillo === 'anillo2' || Number(c.anillo) === 2);
    if (c1?.stream_key) streamKeyRing1 = c1.stream_key;
    if (c2?.stream_key) streamKeyRing2 = c2.stream_key;
  }

  const { rows: [updated] } = await db.query(`
    UPDATE lb_eventos
    SET nombre = COALESCE($1, nombre),
        subtitulo = COALESCE($2, subtitulo),
        stream_key = COALESCE($3, stream_key),
        comision_pct = COALESCE($4, comision_pct),
        apuesta_minima = COALESCE($5, apuesta_minima),
        banco_nombre = COALESCE($6, banco_nombre),
        banco_clabe = COALESCE($7, banco_clabe),
        banco_beneficiario = COALESCE($8, banco_beneficiario),
        whatsapp_cajero = COALESCE($9, whatsapp_cajero),
        aviso_ticker = COALESCE($10, aviso_ticker),
        deposito_minimo = COALESCE($11, deposito_minimo),
        entrada_partido = COALESCE($12, entrada_partido),
        por_pelea = COALESCE($13, por_pelea),
        pesos_obligatorios = COALESCE($14, pesos_obligatorios),
        tolerancia_peso = COALESCE($15, tolerancia_peso),
        reglas_derby = COALESCE($16, reglas_derby),
        modo_dos_anillos = COALESCE($17, modo_dos_anillos),
        hora_pesaje = COALESCE($18, hora_pesaje),
        hora_inicio = COALESCE($19, hora_inicio),
        fecha_evento = COALESCE($20, fecha_evento),
        whatsapp_grupo_jid = COALESCE($21, whatsapp_grupo_jid),
        cantidad_camaras = COALESCE($22, cantidad_camaras),
        camaras_config = COALESCE($23::jsonb, camaras_config),
        stream_key_anillo2 = COALESCE($24, stream_key_anillo2),
        modo_test = COALESCE($25, modo_test)
    WHERE id = $26
    RETURNING *
  `, [
    nombre !== undefined ? String(nombre).trim() : null,
    subtitulo !== undefined ? String(subtitulo).trim() : null,
    streamKeyRing1,
    comision_pct !== undefined ? Number(comision_pct) : null,
    apuesta_minima !== undefined ? Number(apuesta_minima) : null,
    banco_nombre !== undefined ? String(banco_nombre).trim() : null,
    banco_clabe !== undefined ? String(banco_clabe).trim() : null,
    banco_beneficiario !== undefined ? String(banco_beneficiario).trim() : null,
    whatsapp_cajero !== undefined ? String(whatsapp_cajero).trim() : null,
    aviso_ticker !== undefined ? String(aviso_ticker).trim() : null,
    deposito_minimo !== undefined ? Number(deposito_minimo) : null,
    entrada_partido !== undefined ? Number(entrada_partido) : null,
    por_pelea !== undefined ? Number(por_pelea) : null,
    pesos_obligatorios !== undefined ? String(pesos_obligatorios).trim() : null,
    tolerancia_peso !== undefined ? String(tolerancia_peso).trim() : null,
    reglas_derby !== undefined ? String(reglas_derby).trim() : null,
    modo_dos_anillos !== undefined ? !!modo_dos_anillos : null,
    hora_pesaje !== undefined ? String(hora_pesaje).trim() : null,
    hora_inicio !== undefined ? String(hora_inicio).trim() : null,
    fecha_evento !== undefined ? String(fecha_evento).trim() : null,
    whatsapp_grupo_jid !== undefined ? String(whatsapp_grupo_jid).trim() : null,
    numCantidadCamaras,
    jsonCamarasConfig,
    streamKeyRing2,
    modo_test,
    eventoId
  ]);

  await broadcastEventState({ lastAction: 'event_updated', eventoId });
  res.json({ success: true, data: updated, message: `Evento "${updated.nombre}" actualizado exitosamente.` });
}));

// POST /api/v1/live-betting/admin/eventos/:id/iniciar — Start transmission and set event to 'en_curso'
router.post('/admin/eventos/:id/iniciar', authenticateOperator, asyncHandler(async (req, res) => {
  const eventoId = parseInt(req.params.id, 10);
  const { rows: [evt] } = await db.query('SELECT * FROM lb_eventos WHERE id = $1', [eventoId]);
  if (!evt) throw Errors.notFound('Evento no encontrado');

  // Set any other 'en_curso' events to 'finalizado' so only one is active at a time
  await db.query(`UPDATE lb_eventos SET estado = 'finalizado' WHERE id != $1 AND estado = 'en_curso'`, [eventoId]);
  await db.query(`UPDATE lb_eventos SET is_active = (id = $1)`, [eventoId]);

  // Set this event to 'en_curso' and enable deposits
  const { rows: [started] } = await db.query(`
    UPDATE lb_eventos
    SET estado = 'en_curso',
        depositos_abiertos = true,
        hora_limite_depositos = NULL,
        is_active = true
    WHERE id = $1
    RETURNING *
  `, [eventoId]);

  // If WhatsApp group configured, send HOT announcement! (solo si NO está en modo TEST)
  if (!started.modo_test && started.whatsapp_grupo_jid) {
    broadcastToWhatsAppGroup(started.whatsapp_grupo_jid, formatHotDerbyStartedAnnouncement(started), { eventoId: started.id }).catch(err => {
      console.error('[WhatsApp Broadcast HOT Error]:', err.message);
    });
  }

  await broadcastEventState({ lastAction: 'event_started', eventoId });
  res.json({ success: true, data: started, message: `Evento "${started.nombre}" iniciado. Transmisión en vivo habilitada.` });
}));

// POST /api/v1/live-betting/admin/eventos/:id/finalizar — Finalize derby, close bets and open withdrawals
router.post('/admin/eventos/:id/finalizar', authenticateOperator, asyncHandler(async (req, res) => {
  const eventoId = parseInt(req.params.id, 10);
  const { rows: [evt] } = await db.query('SELECT * FROM lb_eventos WHERE id = $1', [eventoId]);
  if (!evt) throw Errors.notFound('Evento no encontrado');

  const {
    anunciar_campeon,
    campeon_nombre,
    campeon_puntos,
    notificar_proximo_evento_grupo
  } = req.body || {};

  // Cancel any open unmatched orders and refund them
  const { rows: openOrders } = await db.query(`
    SELECT id, usuario_id, monto_pendiente
    FROM lb_ordenes
    WHERE evento_id = $1 AND estado IN ('abierta', 'parcial') AND monto_pendiente > 0
  `, [eventoId]);

  for (const ord of openOrders) {
    await db.query(`
      UPDATE lb_usuarios
      SET saldo = saldo + $1,
          saldo_retenido = GREATEST(0, saldo_retenido - $1)
      WHERE id = $2
    `, [ord.monto_pendiente, ord.usuario_id]);
    await db.query(`
      UPDATE lb_ordenes
      SET estado = 'cancelada', monto_pendiente = 0
      WHERE id = $1
    `, [ord.id]);
  }

  // Set event to finalizado, record champion if provided, and enable withdrawals
  const { rows: [finalized] } = await db.query(`
    UPDATE lb_eventos
    SET estado = 'finalizado',
        depositos_abiertos = false,
        retiros_abiertos = true,
        hora_limite_depositos = NOW(),
        finalizado_at = NOW(),
        anunciar_campeon = $2,
        campeon_nombre = $3,
        campeon_puntos = $4
    WHERE id = $1
    RETURNING *
  `, [
    eventoId,
    Boolean(anunciar_campeon),
    campeon_nombre ? String(campeon_nombre).trim() : '',
    campeon_puntos ? parseInt(campeon_puntos, 10) : 0
  ]);

  // If group announcement requested, find next scheduled event and broadcast to WhatsApp group
  let proximoNotificado = null;
  if (!evt.modo_test && notificar_proximo_evento_grupo && evt.whatsapp_grupo_jid) {
    try {
      const { rows: [nextEvt] } = await db.query(`
        SELECT * FROM lb_eventos
        WHERE id != $1 AND estado = 'programado'
        ORDER BY id ASC
        LIMIT 1
      `, [eventoId]);
      if (nextEvt && !nextEvt.modo_test) {
        proximoNotificado = nextEvt.nombre;
        broadcastToWhatsAppGroup(evt.whatsapp_grupo_jid, formatNewDerbyAnnouncement(nextEvt), { eventoId: nextEvt.id }).catch(err => {
          console.error('[WhatsApp Broadcast Next Derby on Finalize Error]:', err.message);
        });
      }
    } catch (e) {
      console.warn('[Broadcast next derby error]:', e.message);
    }
  }

  await broadcastEventState({ lastAction: 'event_finalized', eventoId });
  res.json({
    success: true,
    data: finalized,
    proximoNotificado,
    message: `Evento "${finalized.nombre}" finalizado. Transmisión cerrada y retiros habilitados.`
  });
}));

// POST /api/v1/live-betting/admin/eventos/:id/pausar — Put transmission on standby ('programado')
router.post('/admin/eventos/:id/pausar', authenticateOperator, asyncHandler(async (req, res) => {
  const eventoId = parseInt(req.params.id, 10);
  const { rows: [evt] } = await db.query('SELECT * FROM lb_eventos WHERE id = $1', [eventoId]);
  if (!evt) throw Errors.notFound('Evento no encontrado');

  await db.query(`UPDATE lb_eventos SET is_active = (id = $1)`, [eventoId]);

  const { rows: [paused] } = await db.query(`
    UPDATE lb_eventos
    SET estado = 'programado',
        is_active = true
    WHERE id = $1
    RETURNING *
  `, [eventoId]);

  await broadcastEventState({ lastAction: 'event_paused', eventoId });
  res.json({ success: true, data: paused, message: `Evento "${paused.nombre}" puesto en espera (Programado). Transmisión pausada.` });
}));

// POST /api/v1/live-betting/admin/eventos/:id/seleccionar — Select active derby
router.post('/admin/eventos/:id/seleccionar', authenticateOperator, asyncHandler(async (req, res) => {
  const eventoId = parseInt(req.params.id, 10);
  const { rows: [evt] } = await db.query('SELECT * FROM lb_eventos WHERE id = $1', [eventoId]);
  if (!evt) throw Errors.notFound('Evento no encontrado');

  await db.query('UPDATE lb_eventos SET is_active = (id = $1)', [eventoId]);
  const { rows: [selected] } = await db.query('SELECT * FROM lb_eventos WHERE id = $1', [eventoId]);

  await broadcastEventState({ lastAction: 'event_selected', eventoId });
  res.json({
    success: true,
    data: selected,
    message: `Derby activo seleccionado: "${selected.nombre}".`
  });
}));

// POST /api/v1/live-betting/admin/eventos/:id/desactivar — Deactivate event and put system in rest mode
router.post('/admin/eventos/:id/desactivar', authenticateOperator, asyncHandler(async (req, res) => {
  const eventoId = parseInt(req.params.id, 10);
  const { rows: [evt] } = await db.query('SELECT * FROM lb_eventos WHERE id = $1', [eventoId]);
  if (!evt) throw Errors.notFound('Evento no encontrado');

  const { rows: [deactivated] } = await db.query(`
    UPDATE lb_eventos
    SET estado = 'finalizado',
        depositos_abiertos = false
    WHERE id = $1
    RETURNING *
  `, [eventoId]);

  await broadcastEventState({ lastAction: 'event_deactivated', eventoId });
  res.json({ success: true, data: deactivated, message: `Evento "${deactivated.nombre}" desactivado. Sistema en modo reposo.` });
}));

// POST /api/v1/live-betting/admin/eventos/desactivar-todos — Deactivate all events into rest mode
router.post('/admin/eventos/desactivar-todos', authenticateOperator, asyncHandler(async (req, res) => {
  await db.query(`UPDATE lb_eventos SET estado = 'finalizado' WHERE estado IN ('en_curso', 'programado')`);
  await broadcastEventState({ lastAction: 'all_events_deactivated' });
  res.json({ success: true, message: 'Todos los derbis han sido puestos en reposo. Sistema inactivo.' });
}));

// DELETE /api/v1/live-betting/admin/eventos/:id — Delete an event safely
router.delete('/admin/eventos/:id', authenticateOperator, asyncHandler(async (req, res) => {
  const eventoId = parseInt(req.params.id, 10);
  const { rows: [evt] } = await db.query('SELECT * FROM lb_eventos WHERE id = $1', [eventoId]);
  if (!evt) throw Errors.notFound('Evento no encontrado');

  // Acción permanente e irreversible: exige reautenticación reciente del operador, igual que
  // los cambios bancarios — no solo un confirm() en el frontend.
  await securityControls.requireRecent(db, req, Errors);
  await securityControls.record(db, req.lbOperator, 'event_deleted', eventoId, { nombre: evt.nombre, codigo: evt.codigo });

  // Safety 1: Cannot delete while in progress
  if (evt.estado === 'en_curso') {
    throw Errors.badRequest('No puedes eliminar un derby que está EN CURSO con transmisión activa. Debes pausarlo o finalizarlo primero.');
  }

  // Safety 2: Must keep at least one event in the database
  const { rows: [{ count }] } = await db.query('SELECT COUNT(*)::int AS count FROM lb_eventos');
  if (count <= 1) {
    throw Errors.badRequest('No puedes eliminar el único evento registrado. El sistema debe conservar al menos un evento base.');
  }

  // Safety 3: Check for pending cashier requests
  const { rows: [{ pendingCount }] } = await db.query(
    `SELECT COUNT(*)::int AS "pendingCount" FROM lb_solicitudes_pago WHERE evento_id = $1 AND estado = 'pendiente'`,
    [eventoId]
  );
  if (pendingCount > 0) {
    throw Errors.badRequest(`El evento tiene ${pendingCount} solicitudes de pago pendientes en Caja. Atiéndelas o recházalas antes de eliminar.`);
  }

  // Cancel and refund any open unmatched orders in this event before deleting
  const { rows: openOrders } = await db.query(`
    SELECT id, usuario_id, monto_pendiente
    FROM lb_ordenes
    WHERE evento_id = $1 AND estado IN ('abierta', 'parcial') AND monto_pendiente > 0
  `, [eventoId]);

  for (const ord of openOrders) {
    await db.query(`
      UPDATE lb_usuarios
      SET saldo = saldo + $1,
          saldo_retenido = GREATEST(0, saldo_retenido - $1)
      WHERE id = $2
    `, [ord.monto_pendiente, ord.usuario_id]);
    await db.query(`
      UPDATE lb_ordenes
      SET estado = 'cancelada', monto_pendiente = 0
      WHERE id = $1
    `, [ord.id]);
  }

  // Delete the event (cascades to child tables)
  await db.query('DELETE FROM lb_eventos WHERE id = $1', [eventoId]);

  // If this was the active event, assign is_active to the most recent remaining event
  if (evt.is_active) {
    await db.query(`
      UPDATE lb_eventos
      SET is_active = true
      WHERE id = (SELECT id FROM lb_eventos ORDER BY id DESC LIMIT 1)
    `);
  }

  await broadcastEventState({ lastAction: 'event_deleted', eventoId });
  res.json({
    success: true,
    message: `Derby "${evt.nombre}" (#${evt.id}) eliminado exitosamente.`
  });
}));


// ─── PARTIDOS & COMODÍN MANAGEMENT ───

// POST /api/v1/live-betting/admin/partidos
router.post('/admin/partidos', authenticateOperator, asyncHandler(async (req, res) => {
  const evento = await getActiveEvent();
  const { nombre, responsable, es_comodin } = req.body;
  if (!nombre || !String(nombre).trim()) {
    throw Errors.badRequest('El nombre del Partido es obligatorio');
  }

  const { rows: [partido] } = await db.query(
    `INSERT INTO lb_partidos (evento_id, nombre, responsable, es_comodin)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [evento.id, String(nombre).trim(), responsable || '', Boolean(es_comodin)]
  );

  await broadcastEventState({ lastAction: 'partido_added' });
  res.status(201).json({ success: true, data: partido });
}));

// PUT /api/v1/live-betting/admin/partidos/:id
router.put('/admin/partidos/:id', authenticateOperator, asyncHandler(async (req, res) => {
  const partidoId = parseInt(req.params.id, 10);
  const { nombre, responsable, es_comodin, estado } = req.body;

  const updated = await db.transaction(async (client) => {
    const { rows: [p] } = await client.query(
      `UPDATE lb_partidos
       SET nombre = COALESCE($1, nombre),
           responsable = COALESCE($2, responsable),
           es_comodin = COALESCE($3, es_comodin),
           estado = COALESCE($4, estado)
       WHERE id = $5
       RETURNING *`,
      [
        nombre ? String(nombre).trim() : null,
        responsable !== undefined ? String(responsable) : null,
        es_comodin !== undefined ? Boolean(es_comodin) : null,
        estado || null,
        partidoId
      ]
    );
    if (!p) throw Errors.notFound('Partido');

    // Sync Partido name in lb_peleas so Hoja de Cotejo reflects any rename immediately
    if (nombre) {
      await client.query(
        `UPDATE lb_peleas SET partido_rojo_nombre = $1 WHERE partido_rojo_id = $2`,
        [p.nombre, partidoId]
      );
      await client.query(
        `UPDATE lb_peleas SET partido_verde_nombre = $1 WHERE partido_verde_id = $2`,
        [p.nombre, partidoId]
      );
    }

    return p;
  });

  await broadcastEventState({ lastAction: 'partido_updated' });
  res.json({ success: true, data: updated });
}));

// DELETE /api/v1/live-betting/admin/partidos/:id
router.delete('/admin/partidos/:id', authenticateOperator, asyncHandler(async (req, res) => {
  const partidoId = parseInt(req.params.id, 10);
  const evento = await getActiveEvent();
  const forzar = req.query.forzar === 'true';

  // Verificar si tiene apuestas cazadas activas con dinero real en peleas en curso
  const { rows: activeBets } = await db.query(
    `SELECT c.id, p.numero_pelea, p.estado 
     FROM lb_cazadas c 
     JOIN lb_peleas p ON p.id = c.pelea_id
     WHERE (p.partido_rojo_id = $1 OR p.partido_verde_id = $1)
       AND c.estado = 'activa'
     LIMIT 1`,
    [partidoId]
  );

  if (activeBets.length > 0 && !forzar) {
    throw Errors.badRequest(`No se puede eliminar el partido porque actualmente tiene apuestas cazadas activas con dinero real en la Pelea #${activeBets[0].numero_pelea} (${activeBets[0].estado.toUpperCase()}). Debes liquidar o cancelar esa pelea primero.`);
  }

  await db.transaction(async (client) => {
    // Desvincular de todas las peleas donde participe (establecer partido_rojo_id/verde_id = NULL y nombre 'POR ASIGNAR')
    await client.query(
      `UPDATE lb_peleas SET partido_rojo_id = NULL, partido_rojo_nombre = 'POR ASIGNAR' WHERE partido_rojo_id = $1`,
      [partidoId]
    );
    await client.query(
      `UPDATE lb_peleas SET partido_verde_id = NULL, partido_verde_nombre = 'POR ASIGNAR' WHERE partido_verde_id = $1`,
      [partidoId]
    );

    await client.query(`DELETE FROM lb_partidos WHERE id = $1`, [partidoId]);

    if (evento) {
      await recalcularTablaPosiciones(client, evento.id);
    }
  });

  await broadcastEventState({ lastAction: 'partido_deleted', partidoId });
  res.json({ success: true, mensaje: 'Partido eliminado correctamente del derby.' });
}));

// ─── HOJA DE COTEJO & FIGHT QUEUE MANAGEMENT ───

// ─── AI & Smart Cotejo Parser Helpers ───
function callClaudeVision(base64Data, mediaType = 'image/jpeg') {
  return new Promise((resolve, reject) => {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return reject(new Error('ANTHROPIC_API_KEY no configurada en el servidor'));

    const promptText = `Eres un experto juez de mesa y amarrador de palenque en México con décadas de experiencia en derbies.
Analiza con total precisión esta imagen de una Hoja de Cotejo oficial de peleas de gallos (derby / palenque).

Tu misión es identificar y extraer todas las peleas cotejadas:
- Cada pelea empareja a dos partidos: ESQUINA ROJA (🔴) vs ESQUINA VERDE (🟢).
- Extrae el número de pelea, la ronda (si aparece, o 1), el nombre del Partido Rojo, su peso en gramos (ej. 2150 o 2240), y el nombre del Partido Verde con su peso en gramos.
- Si los pesos vienen en kilos con punto o guión (ej. 2.150 o 2-150), conviértelos a gramos enteros (2150).
- Normaliza los nombres de los partidos quitando caracteres extraños pero conservando su nombre auténtico (ej. "Rancho San José", "La Herradura", "Los Morales").

Devuelve EXCLUSIVAMENTE un JSON válido con esta estructura exacta (sin texto previo ni posterior, sin markdown adicional):
{"peleas": [{"numero_pelea": 1, "ronda": 1, "partido_rojo": "Nombre Rojo", "peso_rojo": 2150, "anillo_rojo": "", "partido_verde": "Nombre Verde", "peso_verde": 2160, "anillo_verde": ""}]}`;

    const payload = JSON.stringify({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 4000,
      messages: [{
        role: "user",
        content: [
          {
            type: "image",
            source: {
              type: "base64",
              media_type: mediaType,
              data: base64Data
            }
          },
          {
            type: "text",
            text: promptText
          }
        ]
      }]
    });

    const req = https.request({
      hostname: "api.anthropic.com",
      path: "/v1/messages",
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload)
      }
    }, res => {
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(`Error IA (${res.statusCode}): ${data.slice(0, 180)}`));
        }
        try {
          const parsed = JSON.parse(data);
          const text = parsed.content?.[0]?.text || "";
          const jsonMatch = text.match(/\{[\s\S]*\}/);
          if (!jsonMatch) return reject(new Error("La IA no devolvió un JSON reconocible"));
          const result = JSON.parse(jsonMatch[0]);
          resolve(result.peleas || []);
        } catch (err) {
          reject(new Error(`Error parseando respuesta de IA: ${err.message}`));
        }
      });
    });

    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function callClaudeTextParse(rawText) {
  return new Promise((resolve, reject) => {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return reject(new Error('ANTHROPIC_API_KEY no configurada'));

    const promptText = `Eres un juez de palenque en México. Extrae las peleas de cotejo a partir de este texto.
Cada pelea tiene un Partido Rojo vs Partido Verde, y opcionalmente número de pelea, ronda y pesos.
Devuelve EXCLUSIVAMENTE un JSON con clave "peleas":
{"peleas": [{"numero_pelea": 1, "ronda": 1, "partido_rojo": "...", "peso_rojo": 2150, "anillo_rojo": "", "partido_verde": "...", "peso_verde": 2160, "anillo_verde": ""}]}

Texto:
${rawText}`;

    const payload = JSON.stringify({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 3500,
      messages: [{ role: "user", content: promptText }]
    });

    const req = https.request({
      hostname: "api.anthropic.com",
      path: "/v1/messages",
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload)
      }
    }, res => {
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(`Error IA (${res.statusCode}): ${data.slice(0, 180)}`));
        }
        try {
          const parsed = JSON.parse(data);
          const text = parsed.content?.[0]?.text || "";
          const jsonMatch = text.match(/\{[\s\S]*\}/);
          if (!jsonMatch) return reject(new Error("No se pudo estructurar el texto"));
          const result = JSON.parse(jsonMatch[0]);
          resolve(result.peleas || []);
        } catch (err) {
          reject(new Error(`Error parseando texto con IA: ${err.message}`));
        }
      });
    });

    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function parseTextHeuristically(rawText) {
  const lines = String(rawText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const peleas = [];
  let fightCounter = 1;

  for (let line of lines) {
    if (/^(pelea|partido|cotejo|ronda|rojo|verde|anillo|peso|orden|no\.|num)\b/i.test(line) && !/\bvs\b/i.test(line)) {
      continue;
    }

      let parts = (line.includes('\t') ? line.split('\t') : (line.includes('|') ? line.split('|') : line.split(',')))
        .map(s => s.trim())
        .filter(p => p && !/^(vs\.?|contra|\-)$/i.test(p));

    if (parts.length >= 2 && !line.toLowerCase().includes(' vs ') && !line.toLowerCase().includes(' contra ')) {
      let num = fightCounter;
      let rIdx = 0;
      if (/^\d+$/.test(parts[0])) {
        num = parseInt(parts[0], 10);
        rIdx = 1;
      }
      let rojo = parts[rIdx] || '';
      let pesoR = '';
      let verde = '';
      let pesoV = '';

      if (parts[rIdx + 1] && /^\d{3,4}$/.test(parts[rIdx + 1])) {
        pesoR = parts[rIdx + 1];
        verde = parts[rIdx + 2] || '';
        pesoV = parts[rIdx + 3] || '';
      } else {
        verde = parts[rIdx + 1] || '';
      }

      rojo = rojo.replace(/^[\s\|\.\-\#\:]+/, '').replace(/[\s\|\.\-\#\:]+$/, '').trim();
      verde = verde.replace(/^[\s\|\.\-\#\:]+/, '').replace(/[\s\|\.\-\#\:]+$/, '').trim();

      if (rojo && verde) {
        peleas.push({
          numero_pelea: num,
          ronda: 1,
          partido_rojo: rojo,
          peso_rojo: pesoR ? parseInt(pesoR, 10) : '',
          anillo_rojo: '',
          partido_verde: verde,
          peso_verde: pesoV ? parseInt(pesoV, 10) : '',
          anillo_verde: ''
        });
        fightCounter = Math.max(fightCounter, num + 1);
        continue;
      }
    }

    const vsMatch = line.match(/^(?:(?:pelea\s*#?|#)?\s*(\d+)[\.\-\:\|\s]*)?(.+?)\s+(?:vs\.?|contra|\-)\s+(.+)$/i);
    if (vsMatch) {
      const num = vsMatch[1] ? parseInt(vsMatch[1], 10) : fightCounter;
      let rawRojo = vsMatch[2].replace(/^[\s\|\.\-\#\:]+/, '').replace(/[\s\|\.\-\#\:]+$/, '').trim();
      let rawVerde = vsMatch[3].replace(/^[\s\|\.\-\#\:]+/, '').replace(/[\s\|\.\-\#\:]+$/, '').trim();

      let pesoR = '';
      let pesoV = '';

      const wMatchR = rawRojo.match(/\(?(\d[\.\-]\d{2,3}|\d{3,4})\s*(?:g|gr|kg)?\)?$/i);
      if (wMatchR) {
        pesoR = wMatchR[1].replace(/[\.\-]/, '');
        rawRojo = rawRojo.slice(0, wMatchR.index).replace(/[\s\|\.\-\#\:]+$/, '').trim();
      }

      const wMatchV = rawVerde.match(/\(?(\d[\.\-]\d{2,3}|\d{3,4})\s*(?:g|gr|kg)?\)?$/i);
      if (wMatchV) {
        pesoV = wMatchV[1].replace(/[\.\-]/, '');
        rawVerde = rawVerde.slice(0, wMatchV.index).replace(/[\s\|\.\-\#\:]+$/, '').trim();
      }

      if (rawRojo && rawVerde) {
        peleas.push({
          numero_pelea: num,
          ronda: 1,
          partido_rojo: rawRojo,
          peso_rojo: pesoR ? parseInt(pesoR, 10) : '',
          anillo_rojo: '',
          partido_verde: rawVerde,
          peso_verde: pesoV ? parseInt(pesoV, 10) : '',
          anillo_verde: ''
        });
        fightCounter = Math.max(fightCounter, num + 1);
      }
    }
  }

  return peleas;
}

function parseExcelBuffer(buffer) {
  if (!XLSX) throw new Error('Módulo XLSX no disponible');
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });

  const peleas = [];
  let fightCounter = 1;

  let startIdx = 0;
  let colPelea = -1, colRonda = -1, colRojo = -1, colPesoR = -1, colVerde = -1, colPesoV = -1;

  for (let i = 0; i < Math.min(rows.length, 6); i++) {
    const row = rows[i].map(c => String(c).toLowerCase().trim());
    for (let c = 0; c < row.length; c++) {
      const val = row[c];
      if (/\b(pelea|num|#)\b/i.test(val)) colPelea = c;
      if (/\b(ronda|rd)\b/i.test(val)) colRonda = c;
      if (/peso.*rojo|peso.*1|gr.*rojo|anillo.*rojo/i.test(val)) {
        colPesoR = c;
      } else if (/rojo|partido\s*1|partido\s*a|frente/i.test(val)) {
        colRojo = c;
      }
      if (/peso.*verde|peso.*2|gr.*verde|anillo.*verde/i.test(val)) {
        colPesoV = c;
      } else if (/verde|partido\s*2|partido\s*b/i.test(val)) {
        colVerde = c;
      }
    }
    if (colRojo !== -1 && colVerde !== -1) {
      startIdx = i + 1;
      break;
    }
  }

  for (let i = startIdx; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.length < 2) continue;

    let num = fightCounter;
    let ronda = 1;
    let rojo = '';
    let verde = '';
    let pesoR = '';
    let pesoV = '';

    if (colRojo !== -1 && colVerde !== -1) {
      rojo = String(row[colRojo] || '').trim();
      verde = String(row[colVerde] || '').trim();
      if (colPelea !== -1 && row[colPelea]) num = parseInt(row[colPelea], 10) || fightCounter;
      if (colRonda !== -1 && row[colRonda]) ronda = parseInt(row[colRonda], 10) || 1;
      if (colPesoR !== -1 && row[colPesoR]) pesoR = String(row[colPesoR]).replace(/[^\d]/g, '');
      if (colPesoV !== -1 && row[colPesoV]) pesoV = String(row[colPesoV]).replace(/[^\d]/g, '');
    } else {
      const nonEmpties = row.map(c => String(c).trim()).filter(Boolean);
      if (nonEmpties.length < 2) continue;
      if (/^\d+$/.test(nonEmpties[0])) {
        num = parseInt(nonEmpties[0], 10);
        rojo = nonEmpties[1] || '';
        verde = nonEmpties[2] || '';
      } else {
        rojo = nonEmpties[0] || '';
        verde = nonEmpties[1] || '';
      }
    }

    if (rojo && verde && !/^(partido|rojo|verde|pelea)/i.test(rojo)) {
      peleas.push({
        numero_pelea: num,
        ronda,
        partido_rojo: rojo,
        peso_rojo: pesoR ? parseInt(pesoR, 10) : '',
        anillo_rojo: '',
        partido_verde: verde,
        peso_verde: pesoV ? parseInt(pesoV, 10) : '',
        anillo_verde: ''
      });
      fightCounter = Math.max(fightCounter, num + 1);
    }
  }

  return peleas;
}

// POST /api/v1/live-betting/admin/cotejo/scan-photo — Extract Cotejo fights from photo using Claude Vision
router.post('/admin/cotejo/scan-photo', authenticateOperator, asyncHandler(async (req, res) => {
  let { imageBase64, mediaType } = req.body;
  if (!imageBase64) throw Errors.badRequest('Se requiere la imagen en base64');

  if (imageBase64.includes(';base64,')) {
    const parts = imageBase64.split(';base64,');
    if (!mediaType && parts[0].includes('data:')) {
      mediaType = parts[0].replace('data:', '');
    }
    imageBase64 = parts[1];
  }
  if (!mediaType) mediaType = 'image/jpeg';

  const peleas = await callClaudeVision(imageBase64, mediaType);
  res.json({ success: true, count: peleas.length, data: { peleas } });
}));

// POST /api/v1/live-betting/admin/cotejo/parse-text — Extract Cotejo fights from pasted text/WhatsApp
router.post('/admin/cotejo/parse-text', authenticateOperator, asyncHandler(async (req, res) => {
  const { text } = req.body;
  if (!text || !text.trim()) throw Errors.badRequest('Ingresa el texto de la hoja de cotejo');

  let peleas = parseTextHeuristically(text);
  if (peleas.length === 0 && process.env.ANTHROPIC_API_KEY) {
    try {
      peleas = await callClaudeTextParse(text);
    } catch (e) {
      logger.warn(`Fallback Claude Text Parse falló: ${e.message}`);
    }
  }
  res.json({ success: true, count: peleas.length, data: { peleas } });
}));

// POST /api/v1/live-betting/admin/cotejo/parse-excel — Extract Cotejo fights from Excel (.xlsx/.xls/.csv) buffer
router.post('/admin/cotejo/parse-excel', authenticateOperator, asyncHandler(async (req, res) => {
  const { fileBase64 } = req.body;
  if (!fileBase64) throw Errors.badRequest('Se requiere el archivo Excel en base64');

  const cleanB64 = fileBase64.includes(';base64,') ? fileBase64.split(';base64,')[1] : fileBase64;
  const buffer = Buffer.from(cleanB64, 'base64');
  const peleas = parseExcelBuffer(buffer);
  res.json({ success: true, count: peleas.length, data: { peleas } });
}));

// POST /api/v1/live-betting/admin/peleas/bulk — Bulk save verified fights into lb_partidos and lb_peleas
router.post('/admin/peleas/bulk', authenticateOperator, asyncHandler(async (req, res) => {
  const evento = await getActiveEvent();
  const { peleas } = req.body;
  if (!Array.isArray(peleas) || peleas.length === 0) {
    throw Errors.badRequest('Se requiere un arreglo con al menos una pelea');
  }

  const createdFights = await db.transaction(async (client) => {
    const { rows: [maxRow] } = await client.query(
      `SELECT COALESCE(MAX(numero_pelea), 0)::int AS max_num,
              COALESCE(MAX(orden_cola), 0)::int AS max_orden
       FROM lb_peleas WHERE evento_id = $1`,
      [evento.id]
    );
    let nextNum = maxRow.max_num;
    let nextOrden = maxRow.max_orden;

    const { rows: activeFights } = await client.query(
      `SELECT id FROM lb_peleas WHERE evento_id = $1 AND estado IN ('abierta', 'cerrada', 'preparada')`,
      [evento.id]
    );
    let hasPrepared = activeFights.length > 0;

    const results = [];

    for (let i = 0; i < peleas.length; i++) {
      const p = peleas[i];
      let rojoNombre = String(p.partido_rojo || p.partido_rojo_nombre || '').trim();
      let verdeNombre = String(p.partido_verde || p.partido_verde_nombre || '').trim();
      if (!rojoNombre || !verdeNombre) continue;

      // Find or create Partido Rojo
      let rojoId = null;
      const { rows: [foundRojo] } = await client.query(
        `SELECT id FROM lb_partidos WHERE evento_id = $1 AND LOWER(TRIM(nombre)) = LOWER($2) LIMIT 1`,
        [evento.id, rojoNombre]
      );
      if (foundRojo) {
        rojoId = foundRojo.id;
      } else {
        const { rows: [newRojo] } = await client.query(
          `INSERT INTO lb_partidos (evento_id, nombre, responsable, es_comodin, estado)
           VALUES ($1, $2, '', false, 'activo')
           RETURNING id`,
          [evento.id, rojoNombre]
        );
        rojoId = newRojo.id;
      }

      // Find or create Partido Verde
      let verdeId = null;
      const { rows: [foundVerde] } = await client.query(
        `SELECT id FROM lb_partidos WHERE evento_id = $1 AND LOWER(TRIM(nombre)) = LOWER($2) LIMIT 1`,
        [evento.id, verdeNombre]
      );
      if (foundVerde) {
        verdeId = foundVerde.id;
      } else {
        const { rows: [newVerde] } = await client.query(
          `INSERT INTO lb_partidos (evento_id, nombre, responsable, es_comodin, estado)
           VALUES ($1, $2, '', false, 'activo')
           RETURNING id`,
          [evento.id, verdeNombre]
        );
        verdeId = newVerde.id;
      }

      nextNum = p.numero_pelea ? parseInt(p.numero_pelea, 10) : (nextNum + 1);
      nextOrden++;

      const estadoInicial = (!hasPrepared && i === 0) ? 'preparada' : 'programada';
      if (estadoInicial === 'preparada') hasPrepared = true;

      const pesoRojo = p.peso_rojo ? parseInt(String(p.peso_rojo).replace(/[^\d]/g, ''), 10) : null;
      const pesoVerde = p.peso_verde ? parseInt(String(p.peso_verde).replace(/[^\d]/g, ''), 10) : null;
      const ronda = p.ronda ? parseInt(p.ronda, 10) : 1;

      const { rows: [created] } = await client.query(
        `INSERT INTO lb_peleas (
          evento_id, numero_pelea, ronda, orden_cola,
          partido_rojo_id, partido_rojo_nombre, anillo_rojo, peso_rojo,
          partido_verde_id, partido_verde_nombre, anillo_verde, peso_verde,
          estado, notas
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        RETURNING *`,
        [
          evento.id,
          nextNum,
          ronda,
          nextOrden,
          rojoId,
          rojoNombre,
          String(p.anillo_rojo || ''),
          pesoRojo,
          verdeId,
          verdeNombre,
          String(p.anillo_verde || ''),
          pesoVerde,
          estadoInicial,
          String(p.notas || '')
        ]
      );
      results.push(created);
    }

    return results;
  });

  await broadcastEventState({ lastAction: 'cotejo_bulk_imported', count: createdFights.length });
  res.status(201).json({ success: true, count: createdFights.length, data: createdFights });
}));

// POST /api/v1/live-betting/admin/peleas — Add a single fight to Hoja de Cotejo
router.post('/admin/peleas', authenticateOperator, asyncHandler(async (req, res) => {
  const evento = await getActiveEvent();
  const {
    numero_pelea, ronda, partido_rojo_id, partido_rojo_nombre, anillo_rojo, peso_rojo,
    partido_verde_id, partido_verde_nombre, anillo_verde, peso_verde, notas, subir_ahora, anillo_ruedo
  } = req.body;

  const pelea = await db.transaction(async (client) => {
    // Resolve Partido names if IDs are passed
    let rojoNombre = partido_rojo_nombre ? String(partido_rojo_nombre).trim() : '';
    let verdeNombre = partido_verde_nombre ? String(partido_verde_nombre).trim() : '';

    if (partido_rojo_id) {
      const { rows: [pr] } = await client.query(`SELECT nombre FROM lb_partidos WHERE id = $1`, [partido_rojo_id]);
      if (pr) rojoNombre = pr.nombre;
    }
    if (partido_verde_id) {
      const { rows: [pv] } = await client.query(`SELECT nombre FROM lb_partidos WHERE id = $1`, [partido_verde_id]);
      if (pv) verdeNombre = pv.nombre;
    }

    if (!rojoNombre || !verdeNombre) {
      throw Errors.badRequest('Debes indicar el Partido Rojo y el Partido Verde');
    }

    const { rows: [maxRow] } = await client.query(
      `SELECT COALESCE(MAX(numero_pelea), 0)::int AS max_num,
              COALESCE(MAX(orden_cola), 0)::int AS max_orden
       FROM lb_peleas WHERE evento_id = $1`,
      [evento.id]
    );

    const numPelea = numero_pelea ? parseInt(numero_pelea, 10) : maxRow.max_num + 1;
    const ordenCola = maxRow.max_orden + 1;

    let targetRing = 1;
    if (anillo_ruedo !== undefined && anillo_ruedo !== null && anillo_ruedo !== 'auto') {
      targetRing = parseInt(anillo_ruedo, 10) === 2 ? 2 : 1;
    } else if (evento.modo_dos_anillos) {
      const { rows: ring1Active } = await client.query(
        `SELECT id FROM lb_peleas WHERE evento_id = $1 AND COALESCE(anillo_ruedo, 1) = 1 AND estado IN ('abierta', 'cerrada', 'preparada')`,
        [evento.id]
      );
      const { rows: ring2Active } = await client.query(
        `SELECT id FROM lb_peleas WHERE evento_id = $1 AND anillo_ruedo = 2 AND estado IN ('abierta', 'cerrada', 'preparada')`,
        [evento.id]
      );
      if (ring1Active.length > 0 && ring2Active.length === 0) {
        targetRing = 2;
      }
    }

    // Check if there is any prepared/open fight in targetRing; if none or subir_ahora, set 'preparada'
    const { rows: activeFightsInRing } = await client.query(
      `SELECT id, estado FROM lb_peleas WHERE evento_id = $1 AND COALESCE(anillo_ruedo, 1) = $2 AND estado IN ('abierta', 'cerrada', 'preparada')`,
      [evento.id, targetRing]
    );

    let estadoInicial = 'programada';
    if (subir_ahora || activeFightsInRing.length === 0) {
      const blockingFight = activeFightsInRing.find(f => f.estado === 'abierta' || f.estado === 'cerrada');
      if (!blockingFight) {
        if (subir_ahora) {
          await client.query(
            `UPDATE lb_peleas SET estado = 'programada' WHERE evento_id = $1 AND COALESCE(anillo_ruedo, 1) = $2 AND estado = 'preparada'`,
            [evento.id, targetRing]
          );
        }
        estadoInicial = 'preparada';
      }
    }

    const { rows: [created] } = await client.query(
      `INSERT INTO lb_peleas (
         evento_id, numero_pelea, ronda, orden_cola,
         partido_rojo_id, partido_rojo_nombre, anillo_rojo, peso_rojo,
         partido_verde_id, partido_verde_nombre, anillo_verde, peso_verde,
         estado, notas, anillo_ruedo
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING *`,
      [
        evento.id,
        numPelea,
        ronda || 1,
        ordenCola,
        partido_rojo_id || null,
        rojoNombre,
        anillo_rojo || '',
        peso_rojo ? parseInt(peso_rojo, 10) : null,
        partido_verde_id || null,
        verdeNombre,
        anillo_verde || '',
        peso_verde ? parseInt(peso_verde, 10) : null,
        estadoInicial,
        notas || '',
        targetRing
      ]
    );

    if (estadoInicial === 'preparada') {
      if (targetRing === 2) {
        await client.query(
          `UPDATE lb_eventos
           SET pelea_anillo2_id = $1,
               pelea_anillo1_id = CASE WHEN pelea_anillo1_id = $1 THEN NULL ELSE pelea_anillo1_id END
           WHERE id = $2`,
          [created.id, evento.id]
        );
      } else {
        await client.query(
          `UPDATE lb_eventos
           SET pelea_anillo1_id = $1,
               pelea_anillo2_id = CASE WHEN pelea_anillo2_id = $1 THEN NULL ELSE pelea_anillo2_id END
           WHERE id = $2`,
          [created.id, evento.id]
        );
      }
    }

    return created;
  });

  await broadcastEventState({ lastAction: 'pelea_added', peleaId: pelea.id });
  res.status(201).json({ success: true, data: pelea });
}));

// PUT /api/v1/live-betting/admin/peleas/:id — Edit fight (change Partido, weight, ring, order, or postpone)
router.put('/admin/peleas/:id', authenticateOperator, asyncHandler(async (req, res) => {
  const peleaId = parseInt(req.params.id, 10);
  const {
    numero_pelea, ronda, orden_cola,
    partido_rojo_id, partido_rojo_nombre, anillo_rojo, peso_rojo,
    partido_verde_id, partido_verde_nombre, anillo_verde, peso_verde,
    anillo_ruedo,
    estado, notas
  } = req.body;

  const updated = await db.transaction(async (client) => {
    const { rows: [existing] } = await client.query(`SELECT * FROM lb_peleas WHERE id = $1 FOR UPDATE`, [peleaId]);
    if (!existing) throw Errors.notFound('Pelea');

    let rojoId = partido_rojo_id !== undefined ? partido_rojo_id : existing.partido_rojo_id;
    let rojoNombre = partido_rojo_nombre !== undefined ? partido_rojo_nombre : existing.partido_rojo_nombre;
    let verdeId = partido_verde_id !== undefined ? partido_verde_id : existing.partido_verde_id;
    let verdeNombre = partido_verde_nombre !== undefined ? partido_verde_nombre : existing.partido_verde_nombre;

    if (partido_rojo_id) {
      const { rows: [pr] } = await client.query(`SELECT nombre FROM lb_partidos WHERE id = $1`, [partido_rojo_id]);
      if (pr) rojoNombre = pr.nombre;
    } else if (partido_rojo_nombre) {
      const { rows: [pr] } = await client.query(
        `SELECT id, nombre FROM lb_partidos WHERE evento_id = $1 AND LOWER(TRIM(nombre)) = LOWER($2) LIMIT 1`,
        [existing.evento_id, partido_rojo_nombre.trim()]
      );
      if (pr) {
        rojoId = pr.id;
        rojoNombre = pr.nombre;
      }
    }

    if (partido_verde_id) {
      const { rows: [pv] } = await client.query(`SELECT nombre FROM lb_partidos WHERE id = $1`, [partido_verde_id]);
      if (pv) verdeNombre = pv.nombre;
    } else if (partido_verde_nombre) {
      const { rows: [pv] } = await client.query(
        `SELECT id, nombre FROM lb_partidos WHERE evento_id = $1 AND LOWER(TRIM(nombre)) = LOWER($2) LIMIT 1`,
        [existing.evento_id, partido_verde_nombre.trim()]
      );
      if (pv) {
        verdeId = pv.id;
        verdeNombre = pv.nombre;
      }
    }

    let targetAnillo = existing.anillo_ruedo || 1;
    if (anillo_ruedo !== undefined && anillo_ruedo !== null) {
      targetAnillo = parseInt(anillo_ruedo, 10) === 2 ? 2 : 1;
    }

    const targetEstado = estado || existing.estado;

    if (targetEstado === 'preparada') {
      if (targetAnillo === 1) {
        await client.query(
          `UPDATE lb_peleas SET estado = 'programada' WHERE evento_id = $1 AND estado = 'preparada' AND (anillo_ruedo = 1 OR anillo_ruedo IS NULL) AND id != $2`,
          [existing.evento_id, peleaId]
        );
        await client.query(
          `UPDATE lb_eventos SET pelea_anillo1_id = $1, pelea_anillo2_id = CASE WHEN pelea_anillo2_id = $1 THEN NULL ELSE pelea_anillo2_id END WHERE id = $2`,
          [peleaId, existing.evento_id]
        );
      } else {
        await client.query(
          `UPDATE lb_peleas SET estado = 'programada' WHERE evento_id = $1 AND estado = 'preparada' AND anillo_ruedo = 2 AND id != $2`,
          [existing.evento_id, peleaId]
        );
        await client.query(
          `UPDATE lb_eventos SET pelea_anillo2_id = $1, pelea_anillo1_id = CASE WHEN pelea_anillo1_id = $1 THEN NULL ELSE pelea_anillo1_id END WHERE id = $2`,
          [peleaId, existing.evento_id]
        );
      }
    } else if (targetEstado === 'programada') {
      await client.query(
        `UPDATE lb_eventos
         SET pelea_anillo1_id = CASE WHEN pelea_anillo1_id = $1 THEN NULL ELSE pelea_anillo1_id END,
             pelea_anillo2_id = CASE WHEN pelea_anillo2_id = $1 THEN NULL ELSE pelea_anillo2_id END
         WHERE id = $2`,
        [peleaId, existing.evento_id]
      );
    }

    const { rows: [p] } = await client.query(
      `UPDATE lb_peleas
       SET numero_pelea = COALESCE($1, numero_pelea),
           ronda = COALESCE($2, ronda),
           orden_cola = COALESCE($3, orden_cola),
           partido_rojo_id = $4,
           partido_rojo_nombre = $5,
           anillo_rojo = COALESCE($6, anillo_rojo),
           peso_rojo = $7,
           partido_verde_id = $8,
           partido_verde_nombre = $9,
           anillo_verde = COALESCE($10, anillo_verde),
           peso_verde = $11,
           estado = COALESCE($12, estado),
           notas = COALESCE($13, notas),
           anillo_ruedo = $14
       WHERE id = $15
       RETURNING *`,
      [
        numero_pelea ? parseInt(numero_pelea, 10) : null,
        ronda ? parseInt(ronda, 10) : null,
        orden_cola ? parseInt(orden_cola, 10) : null,
        rojoId,
        rojoNombre,
        anillo_rojo !== undefined ? anillo_rojo : null,
        peso_rojo !== undefined ? (peso_rojo ? parseInt(peso_rojo, 10) : null) : existing.peso_rojo,
        verdeId,
        verdeNombre,
        anillo_verde !== undefined ? anillo_verde : null,
        peso_verde !== undefined ? (peso_verde ? parseInt(peso_verde, 10) : null) : existing.peso_verde,
        estado || null,
        notas !== undefined ? notas : null,
        targetAnillo,
        peleaId
      ]
    );

    if (existing.estado === 'finalizada' || p.estado === 'finalizada') {
      await recalcularTablaPosiciones(client, existing.evento_id);
    }

    return p;
  });

  await broadcastEventState({ lastAction: 'pelea_updated', peleaId });
  res.json({ success: true, data: updated });
}));

// DELETE /api/v1/live-betting/admin/peleas/:id — Remove a fight from Hoja de Cotejo
router.delete('/admin/peleas/:id', authenticateOperator, asyncHandler(async (req, res) => {
  const peleaId = parseInt(req.params.id, 10);
  const { rows: [p] } = await db.query(`SELECT * FROM lb_peleas WHERE id = $1`, [peleaId]);
  if (!p) throw Errors.notFound('Pelea');

  await db.transaction(async (client) => {
    // 1. Desvincular de los anillos en lb_eventos si esta pelea estaba montada en el ruedo
    await client.query(
      `UPDATE lb_eventos SET pelea_anillo1_id = NULL WHERE pelea_anillo1_id = $1`,
      [peleaId]
    );
    await client.query(
      `UPDATE lb_eventos SET pelea_anillo2_id = NULL WHERE pelea_anillo2_id = $1`,
      [peleaId]
    );

    // 2. Reembolsar 100% órdenes pendientes o parciales no cazadas
    await devolverNoCazadasDePelea(client, peleaId, p.numero_pelea);

    // 3. Reembolsar 100% y liberar saldo retenido de apuestas cazadas activas si no estaba finalizada
    const { rows: cazadasActivas } = await client.query(
      `SELECT * FROM lb_cazadas WHERE pelea_id = $1 AND estado = 'activa' FOR UPDATE`,
      [peleaId]
    );

    for (const caz of cazadasActivas) {
      const montoRojo = Number(caz.monto_rojo);
      const montoVerde = Number(caz.monto_verde);

      // Liberar saldo retenido de ambos apostadores
      await client.query(
        `UPDATE lb_usuarios SET saldo_retenido = GREATEST(0, saldo_retenido - $1) WHERE id = $2`,
        [montoRojo, caz.usuario_rojo_id]
      );
      await client.query(
        `UPDATE lb_usuarios SET saldo_retenido = GREATEST(0, saldo_retenido - $1) WHERE id = $2`,
        [montoVerde, caz.usuario_verde_id]
      );

      // Devolver saldo a ambos apostadores
      for (const side of [
        { uid: caz.usuario_rojo_id, monto: montoRojo },
        { uid: caz.usuario_verde_id, monto: montoVerde }
      ]) {
        const { rows: [uSide] } = await client.query(
          `SELECT saldo FROM lb_usuarios WHERE id = $1 FOR UPDATE`,
          [side.uid]
        );
        const saldoAnt = Number(uSide.saldo);
        const saldoNuevo = round2(saldoAnt + side.monto);
        await client.query(
          `UPDATE lb_usuarios SET saldo = $1 WHERE id = $2`,
          [saldoNuevo, side.uid]
        );
        await client.query(
          `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia, pelea_id)
           VALUES ($1, 'devolucion_cancelada', $2, $3, $4, $5, $6)`,
          [
            side.uid,
            side.monto,
            saldoAnt,
            saldoNuevo,
            `Devolución 100% por eliminación de Pelea #${p.numero_pelea}`,
            peleaId
          ]
        );
      }
    }

    // 4. Desvincular transacciones de esta pelea para no violar FK
    await client.query(`UPDATE lb_transacciones SET pelea_id = NULL WHERE pelea_id = $1`, [peleaId]);

    // 5. Eliminar lb_cazadas ANTES de lb_ordenes (evita violación de FK lb_cazadas_orden_rojo_id_fkey)
    await client.query(`DELETE FROM lb_cazadas WHERE pelea_id = $1`, [peleaId]);

    // 6. Eliminar lb_ordenes
    await client.query(`DELETE FROM lb_ordenes WHERE pelea_id = $1`, [peleaId]);

    // 7. Eliminar la pelea
    await client.query(`DELETE FROM lb_peleas WHERE id = $1`, [peleaId]);

    // 8. Recalcular tabla de posiciones si la pelea estaba finalizada
    if (p.estado === 'finalizada') {
      await recalcularTablaPosiciones(client, p.evento_id);
    }
  });

  await broadcastEventState({ lastAction: 'pelea_deleted', peleaId });
  res.json({ success: true, mensaje: `Pelea #${p.numero_pelea} eliminada correctamente.` });
}));

// POST /api/v1/live-betting/admin/peleas/:id/subir-anillo
// Jump/Reorder fight: puts this specific fight onto Anillo 1 or Anillo 2
router.post('/admin/peleas/:id/subir-anillo', authenticateOperator, asyncHandler(async (req, res) => {
  const peleaId = parseInt(req.params.id, 10);
  let targetRing = 1;
  const rawAnillo = req.body?.anillo !== undefined ? req.body.anillo : (req.body?.anillo_ruedo !== undefined ? req.body.anillo_ruedo : null);
  if (rawAnillo !== null && rawAnillo !== undefined && rawAnillo !== 'auto') {
    targetRing = parseInt(rawAnillo, 10) === 2 ? 2 : 1;
  } else {
    // Smart auto allocation: if Anillo 1 is occupied and Anillo 2 is free in modo 2 anillos, pick Anillo 2!
    const { rows: [evt] } = await db.query(
      `SELECT e.pelea_anillo1_id, e.pelea_anillo2_id, e.modo_dos_anillos,
              p1.estado AS p1_estado, p2.estado AS p2_estado
       FROM lb_eventos e
       LEFT JOIN lb_peleas p1 ON p1.id = e.pelea_anillo1_id
       LEFT JOIN lb_peleas p2 ON p2.id = e.pelea_anillo2_id
       WHERE e.id = (SELECT evento_id FROM lb_peleas WHERE id = $1)`,
      [peleaId]
    );
    const a1Occupied = evt?.pelea_anillo1_id && evt.p1_estado && evt.p1_estado !== 'finalizada' && evt.p1_estado !== 'cancelada';
    const a2Occupied = evt?.pelea_anillo2_id && evt.p2_estado && evt.p2_estado !== 'finalizada' && evt.p2_estado !== 'cancelada';
    if (evt?.modo_dos_anillos && a1Occupied && !a2Occupied) {
      targetRing = 2;
    } else {
      targetRing = 1;
    }
  }

  const pelea = await db.transaction(async (client) => {
    const { rows: [target] } = await client.query(`SELECT * FROM lb_peleas WHERE id = $1 FOR UPDATE`, [peleaId]);
    if (!target) throw Errors.notFound('Pelea');

    if (targetRing === 1) {
      // Verify no other fight in Anillo 1 currently has open/closed bets unsettled
      const { rows: activeBetsFights } = await client.query(
        `SELECT numero_pelea, estado FROM lb_peleas
         WHERE evento_id = $1 AND id != $2 AND estado IN ('abierta', 'cerrada') AND (anillo_ruedo = 1 OR anillo_ruedo IS NULL)`,
        [target.evento_id, peleaId]
      );
      if (activeBetsFights.length > 0) {
        throw Errors.badRequest(
          `La Pelea #${activeBetsFights[0].numero_pelea} en Anillo 1 tiene apuestas ${activeBetsFights[0].estado.toUpperCase()}. Liquídala o muévela a Anillo 2 antes de subir otra pelea al Anillo 1.`
        );
      }

      // Move any other 'preparada' fight in Anillo 1 back to 'programada'
      await client.query(
        `UPDATE lb_peleas SET estado = 'programada' WHERE evento_id = $1 AND estado = 'preparada' AND (anillo_ruedo = 1 OR anillo_ruedo IS NULL) AND id != $2`,
        [target.evento_id, peleaId]
      );

      const { rows: [updated] } = await client.query(
        `UPDATE lb_peleas
         SET estado = 'preparada',
             mostrar_cintillo = false,
             anillo_ruedo = 1,
             cronometro_estado = 'detenido',
             tiempo_segundos = 0,
             cronometro_iniciado_at = NULL
         WHERE id = $1
         RETURNING *`,
        [peleaId]
      );

      await client.query(
        `UPDATE lb_eventos
         SET pelea_anillo1_id = $1,
             pelea_anillo2_id = CASE WHEN pelea_anillo2_id = $1 THEN NULL ELSE pelea_anillo2_id END
         WHERE id = $2`,
        [peleaId, target.evento_id]
      );

      return updated;
    } else {
      // targetRing === 2
      const { rows: activeBetsFights } = await client.query(
        `SELECT numero_pelea, estado FROM lb_peleas
         WHERE evento_id = $1 AND id != $2 AND estado IN ('abierta', 'cerrada') AND anillo_ruedo = 2`,
        [target.evento_id, peleaId]
      );
      if (activeBetsFights.length > 0) {
        throw Errors.badRequest(
          `La Pelea #${activeBetsFights[0].numero_pelea} en Anillo 2 tiene apuestas ${activeBetsFights[0].estado.toUpperCase()}. Liquídala primero antes de asignar otra pelea al Anillo 2.`
        );
      }

      const { rows: [updated] } = await client.query(
        `UPDATE lb_peleas
         SET anillo_ruedo = 2,
             estado = CASE WHEN estado = 'finalizada' THEN estado ELSE 'preparada' END,
             mostrar_cintillo = CASE WHEN estado = 'finalizada' THEN mostrar_cintillo ELSE false END
         WHERE id = $1 RETURNING *`,
        [peleaId]
      );

      await client.query(
        `UPDATE lb_eventos
         SET pelea_anillo2_id = $1,
             pelea_anillo1_id = CASE WHEN pelea_anillo1_id = $1 THEN NULL ELSE pelea_anillo1_id END
         WHERE id = $2`,
        [peleaId, target.evento_id]
      );

      return updated;
    }
  });

  await broadcastEventState({ lastAction: 'fight_on_ring', peleaId: pelea.id, anillo: targetRing });
  res.json({
    success: true,
    data: pelea,
    mensaje: `Pelea #${pelea.numero_pelea} (${pelea.partido_rojo_nombre} vs ${pelea.partido_verde_nombre}) asignada al Anillo ${targetRing}.`
  });
}));

// ─── LIVE FIGHT STATE MACHINE: ABRIR / CERRAR / LIQUIDAR ───

// Helper: Refund all unmatched amounts for a fight
async function devolverNoCazadasDePelea(client, peleaId, numeroPelea) {
  const { rows: ordenesPendientes } = await client.query(
    `SELECT * FROM lb_ordenes
     WHERE pelea_id = $1 AND monto_pendiente > 0 AND estado IN ('abierta', 'parcial')
     FOR UPDATE`,
    [peleaId]
  );

  let totalDevuelto = 0;
  const usuariosReembolsados = [];

  for (const ord of ordenesPendientes) {
    const devMonto = Number(ord.monto_pendiente);
    if (devMonto <= 0) continue;

    const { rows: [u] } = await client.query(
      `SELECT saldo, saldo_retenido FROM lb_usuarios WHERE id = $1 FOR UPDATE`,
      [ord.usuario_id]
    );

    const saldoAnt = Number(u.saldo);
    const saldoNuevo = round2(saldoAnt + devMonto);
    const retenidoNuevo = round2(Math.max(0, Number(u.saldo_retenido) - devMonto));

    await client.query(
      `UPDATE lb_usuarios SET saldo = $1, saldo_retenido = $2 WHERE id = $3`,
      [saldoNuevo, retenidoNuevo, ord.usuario_id]
    );

    const estadoOrden = Number(ord.monto_cazado) > 0 ? 'cerrada_parcial' : 'devuelta';
    await client.query(
      `UPDATE lb_ordenes SET monto_pendiente = 0.00, estado = $1 WHERE id = $2`,
      [estadoOrden, ord.id]
    );

    await client.query(
      `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia, pelea_id)
       VALUES ($1, 'devolucion_no_cazada', $2, $3, $4, $5, $6)`,
      [
        ord.usuario_id,
        devMonto,
        saldoAnt,
        saldoNuevo,
        `Devolución automática 100% monto no cazado — Pelea #${numeroPelea}`,
        peleaId
      ]
    );

    totalDevuelto = round2(totalDevuelto + devMonto);
    usuariosReembolsados.push(ord.usuario_id);
  }

  return { totalDevuelto, count: ordenesPendientes.length, usuariosReembolsados };
}

// POST /api/v1/live-betting/admin/peleas/:id/abrir — 🟢 ABRIR APUESTAS (Independiente por Anillo 1 / Anillo 2)
router.post('/admin/peleas/:id/abrir', authenticateOperator, asyncHandler(async (req, res) => {
  const peleaId = parseInt(req.params.id, 10);

  const pelea = await db.transaction(async (client) => {
    const { rows: [target] } = await client.query(`SELECT * FROM lb_peleas WHERE id = $1 FOR UPDATE`, [peleaId]);
    if (!target) throw Errors.notFound('Pelea');
    if (target.estado === 'finalizada') {
      throw Errors.badRequest('Esta pelea ya fue finalizada y liquidada.');
    }
    if (target.estado === 'en_combate' || target.cronometro_estado === 'corriendo' || Number(target.tiempo_segundos || 0) > 0) {
      throw Errors.badRequest('No se pueden abrir apuestas en una pelea que ya inició combate.');
    }

    // Mismo lock de fila de evento que usa /corregir-sentencia, para que abrir apuestas de
    // cualquier pelea del evento se serialice correctamente contra una corrección de sentencia
    // en curso de otra pelea del mismo evento.
    await client.query(`SELECT id FROM lb_eventos WHERE id = $1 FOR UPDATE`, [target.evento_id]);

    const targetRing = req.body?.anillo
      ? (Number(req.body.anillo) === 2 ? 2 : 1)
      : (Number(target.anillo_ruedo) === 2 ? 2 : 1);

    // Ensure no other fight IN THE SAME RING is currently 'abierta' or 'cerrada'
    const { rows: otherActive } = await client.query(
      `SELECT numero_pelea FROM lb_peleas
       WHERE evento_id = $1 AND id != $2 AND COALESCE(anillo_ruedo, 1) = $3 AND estado IN ('abierta', 'cerrada')`,
      [target.evento_id, peleaId, targetRing]
    );
    if (otherActive.length > 0) {
      throw Errors.badRequest(`La Pelea #${otherActive[0].numero_pelea} sigue activa en el Anillo ${targetRing}. Liquídala antes de abrir otra en ese mismo anillo.`);
    }

    // Move any other 'preparada' fight IN THE SAME RING back to 'programada' (never touch the other ring!)
    await client.query(
      `UPDATE lb_peleas SET estado = 'programada'
       WHERE evento_id = $1 AND id != $2 AND COALESCE(anillo_ruedo, 1) = $3 AND estado = 'preparada'`,
      [target.evento_id, peleaId, targetRing]
    );

    const { rows: [updated] } = await client.query(
      `UPDATE lb_peleas
       SET estado = 'abierta', mostrar_cintillo = true, anillo_ruedo = $2, abierta_at = COALESCE(abierta_at, NOW())
       WHERE id = $1
       RETURNING *`,
      [peleaId, targetRing]
    );

    if (targetRing === 2) {
      await client.query(
        `UPDATE lb_eventos SET pelea_anillo2_id = $1, modo_dos_anillos = true WHERE id = $2`,
        [peleaId, target.evento_id]
      );
    } else {
      await client.query(
        `UPDATE lb_eventos SET pelea_anillo1_id = $1 WHERE id = $2`,
        [peleaId, target.evento_id]
      );
    }

    return updated;
  });

  await broadcastEventState({
    lastAction: 'bets_opened',
    peleaId: pelea.id,
    numeroPelea: pelea.numero_pelea,
    anillo: pelea.anillo_ruedo || 1
  });

  res.json({
    success: true,
    data: pelea,
    mensaje: `🟢 ¡Apuestas ABIERTAS para la Pelea #${pelea.numero_pelea} (Anillo ${pelea.anillo_ruedo || 1})!`
  });
}));

// POST /api/v1/live-betting/admin/peleas/:id/cerrar — 🔴 CERRAR APUESTAS ("¡Cierren las puertas!")
router.post('/admin/peleas/:id/cerrar', authenticateOperator, asyncHandler(async (req, res) => {
  const peleaId = parseInt(req.params.id, 10);

  const result = await db.transaction(async (client) => {
    const { rows: [target] } = await client.query(`SELECT * FROM lb_peleas WHERE id = $1 FOR UPDATE`, [peleaId]);
    if (!target) throw Errors.notFound('Pelea');
    if (target.estado !== 'abierta') {
      throw Errors.badRequest(`La pelea no está abierta (estado actual: ${target.estado}).`);
    }

    // Automatically refund 100% of all unmatched amounts (monto_pendiente)
    const devoluciones = await devolverNoCazadasDePelea(client, peleaId, target.numero_pelea);

    const { rows: [updated] } = await client.query(
      `UPDATE lb_peleas
       SET estado = 'cerrada',
           cerrada_at = NOW(),
           cronometro_estado = 'detenido',
           cronometro_iniciado_at = NULL,
           tiempo_segundos = 0
       WHERE id = $1
       RETURNING *`,
      [peleaId]
    );

    return { pelea: updated, devoluciones };
  });

  // Trigger OME fight recording in background
  try {
    const streamToRecord = (result.pelea.anillo_ruedo === 2) ? 'anillo_b' : 'anillo_a';
    r2Service.startFightRecording({
      peleaId: result.pelea.id,
      numeroPelea: result.pelea.numero_pelea,
      streamName: streamToRecord
    }).catch(e => console.warn('[R2 startFightRecording warn]:', e.message));
  } catch (errRec) {
    console.warn('[R2 startFightRecording exception]:', errRec.message);
  }

  await broadcastEventState({
    lastAction: 'bets_closed',
    peleaId: result.pelea.id,
    numeroPelea: result.pelea.numero_pelea,
    totalDevuelto: result.devoluciones.totalDevuelto,
  });

  for (const uid of result.devoluciones.usuariosReembolsados) {
    sendToUser(DEFAULT_EVENT_CODE, uid, { type: 'user_update', reason: 'unmatched_refunded' });
  }

  res.json({
    success: true,
    data: result,
    mensaje: `🔴 ¡Apuestas CERRADAS! Se devolvieron $${result.devoluciones.totalDevuelto.toLocaleString('es-MX')} de apuestas no cazadas al 100%.`
  });
}));

// POST /api/v1/live-betting/admin/peleas/:id/cintillo — Alternar o fijar visibilidad de cintillo (manual)
router.post('/admin/peleas/:id/cintillo', authenticateOperator, asyncHandler(async (req, res) => {
  const peleaId = parseInt(req.params.id, 10);
  const { mostrar } = req.body || {};

  const { rows: [pelea] } = await db.query(
    `UPDATE lb_peleas
     SET mostrar_cintillo = CASE WHEN $2::boolean IS NOT NULL THEN $2::boolean ELSE NOT COALESCE(mostrar_cintillo, false) END
     WHERE id = $1
     RETURNING *`,
    [peleaId, mostrar !== undefined ? Boolean(mostrar) : null]
  );
  if (!pelea) throw Errors.notFound('Pelea');

  await broadcastEventState({
    lastAction: 'cintillo_toggled',
    peleaId: pelea.id,
    numeroPelea: pelea.numero_pelea,
    anillo: pelea.anillo_ruedo || 1,
    mostrar_cintillo: pelea.mostrar_cintillo
  });

  res.json({
    success: true,
    data: pelea,
    mensaje: pelea.mostrar_cintillo ? '📺 Cintillo MOSTRADO en pantalla' : '📺 Cintillo OCULTO (pantalla limpia)'
  });
}));

// POST /api/v1/live-betting/admin/peleas/:id/cambio-navaja — Transmitir aviso oficial de Cambio de Navaja
router.post('/admin/peleas/:id/cambio-navaja', authenticateOperator, asyncHandler(async (req, res) => {
  const peleaId = parseInt(req.params.id, 10);
  const ring = req.body?.anillo ? parseInt(req.body.anillo, 10) : 1;

  const { rows: [pelea] } = await db.query(
    `SELECT * FROM lb_peleas WHERE id = $1`,
    [peleaId]
  );
  if (!pelea) throw Errors.notFound('Pelea');

  await broadcastEventState({
    lastAction: 'knife_change',
    peleaId: pelea.id,
    numeroPelea: pelea.numero_pelea,
    anillo: ring,
    partidoRojo: pelea.partido_rojo_nombre,
    partidoVerde: pelea.partido_verde_nombre,
    ts: Date.now()
  });

  res.json({
    success: true,
    data: pelea,
    mensaje: `🔪 Aviso de Cambio de Navaja transmitido en vivo (Pelea #${pelea.numero_pelea}, Anillo ${ring})`
  });
}));

// POST /api/v1/live-betting/admin/aviso-navaja — Emitir aviso de navaja por anillo
router.post('/admin/aviso-navaja', authenticateOperator, asyncHandler(async (req, res) => {
  const ring = parseInt(req.body?.anillo || 1, 10);
  const evento = await getActiveEvent();
  const peleaId = ring === 2 ? evento.pelea_anillo2_id : evento.pelea_anillo1_id;

  let pelea = null;
  if (peleaId) {
    const { rows: [p] } = await db.query(`SELECT * FROM lb_peleas WHERE id = $1`, [peleaId]);
    pelea = p;
  }

  await broadcastEventState({
    lastAction: 'knife_change',
    peleaId: pelea ? pelea.id : null,
    numeroPelea: pelea ? pelea.numero_pelea : '--',
    anillo: ring,
    partidoRojo: pelea ? pelea.partido_rojo_nombre : 'ROJO',
    partidoVerde: pelea ? pelea.partido_verde_nombre : 'VERDE',
    ts: Date.now()
  });

  res.json({
    success: true,
    mensaje: `🔪 Aviso de Cambio de Navaja transmitido en vivo (Anillo ${ring})`
  });
}));

// POST /api/v1/live-betting/admin/aviso-ronda — Anunciar o quitar preparación de ronda en pantalla
router.post('/admin/aviso-ronda', authenticateOperator, asyncHandler(async (req, res) => {
  const { ronda, subtitulo, activo } = req.body || {};
  const esActivo = activo !== false;
  const rondaStr = String(ronda || '1').trim().toUpperCase();
  const titulo = rondaStr === 'FINAL' ? 'PREPARANDO GRAN FINAL' : `PREPARANDO RONDA ${rondaStr}`;
  const sub = subtitulo ? String(subtitulo).trim() : 'Cotejo y pesaje de gallos en redondel · En breve abren apuestas';

  await broadcastEventState({
    lastAction: 'round_prep_announcement',
    ronda: rondaStr,
    titulo,
    subtitulo: sub,
    activo: esActivo,
    ts: Date.now()
  });

  res.json({
    success: true,
    data: { ronda: rondaStr, titulo, subtitulo: sub, activo: esActivo },
    mensaje: esActivo ? `📢 Aviso oficial "${titulo}" transmitido a todas las pantallas` : '🚫 Aviso de preparación de ronda removido de pantalla'
  });
}));

// Lógica compartida de liquidación: paga ganadores / reembolsa tabla-cancelada, marca cazadas y
// órdenes, finaliza la pelea, recalcula la tabla de posiciones y libera los punteros de anillo.
// La usan tanto /liquidar (primera sentencia) como /corregir-sentencia (re-liquidación tras
// revertir una sentencia equivocada) — debe ejecutarse dentro de la MISMA transacción que el
// lock/validación previos del caller.
async function liquidarPeleaConResultado(client, pelea, resultado, operatorId, opts = {}) {
  const peleaId = pelea.id;
  const { rows: [evento] } = await client.query(`SELECT * FROM lb_eventos WHERE id = $1`, [pelea.evento_id]);
  const comisionPct = Number(evento.comision_pct || 10.0);

  // 1. First refund any remaining unmatched orders if fight wasn't closed yet
  const devoluciones = await devolverNoCazadasDePelea(client, peleaId, pelea.numero_pelea);

  // 2. Fetch all active matched bets (lb_cazadas) for this fight
  const { rows: cazadasActivas } = await client.query(
    `SELECT * FROM lb_cazadas WHERE pelea_id = $1 AND estado = 'activa' FOR UPDATE`,
    [peleaId]
  );

  let totalPagadoGanadores = 0;
  let totalComisionCasa = 0;
  const usuariosLiquidados = new Set(devoluciones.usuariosReembolsados);

  for (const caz of cazadasActivas) {
    const montoRojo = Number(caz.monto_rojo);
    const montoVerde = Number(caz.monto_verde);
    usuariosLiquidados.add(caz.usuario_rojo_id);
    usuariosLiquidados.add(caz.usuario_verde_id);

    // Release saldo_retenido for both Rojo and Verde users
    await client.query(
      `UPDATE lb_usuarios SET saldo_retenido = GREATEST(0, saldo_retenido - $1) WHERE id = $2`,
      [montoRojo, caz.usuario_rojo_id]
    );
    await client.query(
      `UPDATE lb_usuarios SET saldo_retenido = GREATEST(0, saldo_retenido - $1) WHERE id = $2`,
      [montoVerde, caz.usuario_verde_id]
    );

    if (resultado === 'rojo' || resultado === 'verde') {
      const ganaRojo = resultado === 'rojo';
      const ganadorUserId = ganaRojo ? caz.usuario_rojo_id : caz.usuario_verde_id;
      const stakeGanador = ganaRojo ? montoRojo : montoVerde;
      const gananciaBruta = ganaRojo ? montoVerde : montoRojo; // Rival's stake

      // FORMA A: 10% brokerage ONLY on net winnings (rival's stake)
      const comisionCasa = round2(gananciaBruta * (comisionPct / 100));
      const gananciaNeta = round2(gananciaBruta - comisionCasa);
      const pagoTotal = round2(stakeGanador + gananciaNeta);
      const pagoBruto = round2(stakeGanador + gananciaBruta);

      const { rows: [uGanador] } = await client.query(
        `SELECT saldo FROM lb_usuarios WHERE id = $1 FOR UPDATE`,
        [ganadorUserId]
      );
      const saldoAnt = Number(uGanador.saldo);
      const saldoNuevo = round2(saldoAnt + pagoTotal);

      await client.query(
        `UPDATE lb_usuarios SET saldo = $1 WHERE id = $2`,
        [saldoNuevo, ganadorUserId]
      );

      await client.query(
        `UPDATE lb_cazadas
         SET estado = $1,
             ganador_usuario_id = $2,
             pago_bruto = $3,
             comision_casa = $4,
             pago_neto_ganador = $5,
             ganancia_neta_ganador = $6,
             settled_at = NOW()
         WHERE id = $7`,
        [
          ganaRojo ? 'gana_rojo' : 'gana_verde',
          ganadorUserId,
          pagoBruto,
          comisionCasa,
          pagoTotal,
          gananciaNeta,
          caz.id
        ]
      );

      await client.query(
        `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia, pelea_id, created_by)
         VALUES ($1, 'pago_ganancia', $2, $3, $4, $5, $6, $7)`,
        [
          ganadorUserId,
          pagoTotal,
          saldoAnt,
          saldoNuevo,
          `Premio Pelea #${pelea.numero_pelea} — GANÓ ${resultado.toUpperCase()} (Apuesta $${stakeGanador.toLocaleString('es-MX')} + Ganancia Neta $${gananciaNeta.toLocaleString('es-MX')})`,
          peleaId,
          operatorId
        ]
      );

      totalPagadoGanadores = round2(totalPagadoGanadores + pagoTotal);
      totalComisionCasa = round2(totalComisionCasa + comisionCasa);
    } else {
      // TABLA or CANCELADA: 100% refund to both sides, $0 commission
      for (const side of [
        { uid: caz.usuario_rojo_id, monto: montoRojo, color: 'ROJO' },
        { uid: caz.usuario_verde_id, monto: montoVerde, color: 'VERDE' }
      ]) {
        const { rows: [uSide] } = await client.query(
          `SELECT saldo FROM lb_usuarios WHERE id = $1 FOR UPDATE`,
          [side.uid]
        );
        const sAnt = Number(uSide.saldo);
        const sNuevo = round2(sAnt + side.monto);

        await client.query(`UPDATE lb_usuarios SET saldo = $1 WHERE id = $2`, [sNuevo, side.uid]);
        await client.query(
          `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia, pelea_id, created_by)
           VALUES ($1, 'reembolso_tabla', $2, $3, $4, $5, $6, $7)`,
          [
            side.uid,
            side.monto,
            sAnt,
            sNuevo,
            `Devolución 100% por Pelea ${resultado.toUpperCase()} — Pelea #${pelea.numero_pelea} (${side.color})`,
            peleaId,
            operatorId
          ]
        );
      }

      await client.query(
        `UPDATE lb_cazadas
         SET estado = $1,
             pago_bruto = $2,
             comision_casa = 0.00,
             pago_neto_ganador = 0.00,
             ganancia_neta_ganador = 0.00,
             settled_at = NOW()
         WHERE id = $3`,
        [resultado, round2(montoRojo + montoVerde), caz.id]
      );
    }
  }

  // Mark matched orders as 'liquidada'
  await client.query(
    `UPDATE lb_ordenes SET estado = 'liquidada' WHERE pelea_id = $1 AND monto_cazado > 0`,
    [peleaId]
  );

  // Calculate final elapsed time for cronometro if running
  let finalSegundos = pelea.tiempo_segundos || 0;
  if (pelea.cronometro_estado === 'corriendo' && pelea.cronometro_iniciado_at) {
    finalSegundos += Math.max(0, Math.floor((Date.now() - new Date(pelea.cronometro_iniciado_at).getTime()) / 1000));
  }

  // Update fight status
  await client.query(
    `UPDATE lb_peleas
     SET estado = 'finalizada',
         ganador = $1,
         mostrar_cintillo = false,
         cerrada_at = COALESCE(cerrada_at, NOW()),
         finalizada_at = NOW(),
         cronometro_estado = 'pausado',
         tiempo_segundos = $3,
         cronometro_iniciado_at = NULL
     WHERE id = $2
     RETURNING *`,
    [resultado, peleaId, finalSegundos]
  );

  // Recalculate Derby Standings (2-1-0 points)
  await recalcularTablaPosiciones(client, pelea.evento_id);

  // Bettors with matched bets on this fight reset any prorroga / inactivity lock, and inactive
  // bettors who did not bet decrement their grace period. Esto solo debe ocurrir UNA vez por
  // pelea (ya corrió en la liquidación original) — al reliquidar desde /corregir-sentencia se
  // omite con opts.skipProrroga para no penalizar dos veces la misma pelea.
  if (!opts.skipProrroga) {
    await client.query(
      `UPDATE lb_usuarios
       SET prorroga_peleas_restantes = 0,
           prorroga_evento_id = NULL,
           bloqueado_inactividad_hasta = NULL
       WHERE id IN (
         SELECT DISTINCT usuario_id FROM lb_ordenes WHERE pelea_id = $1 AND monto_cazado > 0
       )`,
      [peleaId]
    );

    // Decrement grace period for inactive bettors who did not bet in this fight; trigger 4h lock if exhausted
    await client.query(
      `UPDATE lb_usuarios
       SET prorroga_peleas_restantes = GREATEST(0, prorroga_peleas_restantes - 1),
           bloqueado_inactividad_hasta = CASE
             WHEN (prorroga_peleas_restantes - 1) <= 0 THEN NOW() + INTERVAL '4 hours'
             ELSE bloqueado_inactividad_hasta
           END
       WHERE prorroga_peleas_restantes > 0
         AND (prorroga_evento_id IS NULL OR prorroga_evento_id = $2)
         AND id NOT IN (
           SELECT DISTINCT usuario_id FROM lb_ordenes WHERE pelea_id = $1 AND monto_cazado > 0
         )`,
      [peleaId, pelea.evento_id]
    );
  }

  // Clear from active ring pointers
  await client.query(
    `UPDATE lb_eventos
     SET pelea_anillo1_id = CASE WHEN pelea_anillo1_id = $1 THEN NULL ELSE pelea_anillo1_id END,
         pelea_anillo2_id = CASE WHEN pelea_anillo2_id = $1 THEN NULL ELSE pelea_anillo2_id END
     WHERE id = $2`,
    [peleaId, pelea.evento_id]
  );

  // Fetch updated points of winning Partido
  const { rows: [peleaConPuntos] } = await client.query(
    `SELECT p.*,
            pr.puntos AS rojo_puntos, pr.es_comodin AS rojo_es_comodin,
            pv.puntos AS verde_puntos, pv.es_comodin AS verde_es_comodin
     FROM lb_peleas p
     LEFT JOIN lb_partidos pr ON pr.id = p.partido_rojo_id
     LEFT JOIN lb_partidos pv ON pv.id = p.partido_verde_id
     WHERE p.id = $1`,
    [peleaId]
  );

  return {
    pelea: peleaConPuntos,
    totalPagadoGanadores,
    totalComisionCasa,
    cazadasLiquidadas: cazadasActivas.length,
    usuariosLiquidados: Array.from(usuariosLiquidados),
  };
}

// POST /api/v1/live-betting/admin/peleas/:id/liquidar — 🏆 DECLARAR GANADOR & PAGAR FORMA A
router.post('/admin/peleas/:id/liquidar', authenticateOperator, asyncHandler(async (req, res) => {
  const peleaId = parseInt(req.params.id, 10);
  const { ganador } = req.body; // 'rojo' | 'verde' | 'tabla' | 'cancelada'

  if (!['rojo', 'verde', 'tabla', 'cancelada'].includes(ganador)) {
    throw Errors.badRequest('Resultado inválido. Elige rojo, verde, tabla o cancelada.');
  }

  const result = await db.transaction(async (client) => {
    const { rows: [pelea] } = await client.query(`SELECT * FROM lb_peleas WHERE id = $1 FOR UPDATE`, [peleaId]);
    if (!pelea) throw Errors.notFound('Pelea');
    if (pelea.estado === 'finalizada') {
      throw Errors.badRequest('Esta pelea ya fue liquidada anteriormente.');
    }

    await securityControls.requireRecent(client, req, Errors);

    const liquidacion = await liquidarPeleaConResultado(client, pelea, ganador, req.lbOperator?.id || null);

    await securityControls.record(client, req.lbOperator, 'fight_settled', peleaId, {
      resultado: ganador,
      numero_pelea: pelea.numero_pelea
    });

    return liquidacion;
  });

  // Build winner announcement metadata for the bettors' banner
  const p = result.pelea;
  const anuncioGanador = {
    peleaId: p.id,
    numeroPelea: p.numero_pelea,
    ganador: p.ganador,
    tituloColor:
      p.ganador === 'rojo' ? '¡GANÓ EL COLOR ROJO!' :
      p.ganador === 'verde' ? '¡GANÓ EL COLOR VERDE!' :
      p.ganador === 'tabla' ? '¡PELEA TABLA (EMPATE)!' : 'PELEA CANCELADA',
    partidoGanadorNombre:
      p.ganador === 'rojo' ? p.partido_rojo_nombre :
      p.ganador === 'verde' ? p.partido_verde_nombre :
      `${p.partido_rojo_nombre} vs ${p.partido_verde_nombre}`,
    puntosGanador:
      p.ganador === 'rojo' ? p.rojo_puntos :
      p.ganador === 'verde' ? p.verde_puntos : null,
    puntosSumados:
      p.ganador === 'rojo' || p.ganador === 'verde' ? '+2 PUNTOS' :
      p.ganador === 'tabla' ? '+1 PUNTO CADA PARTIDO' : 'SIN PUNTOS',
  };

  await broadcastEventState({
    lastAction: 'fight_settled',
    anuncioGanador,
  });

  for (const uid of result.usuariosLiquidados) {
    sendToUser(DEFAULT_EVENT_CODE, uid, {
      type: 'user_update',
      reason: 'fight_settled',
      anuncioGanador,
    });
  }

  // Stop OME recording and upload fight clip to Cloudflare R2 in background
  try {
    r2Service.stopAndUploadFightRecording({
      peleaId: p.id,
      numeroPelea: p.numero_pelea,
      eventoId: p.evento_id,
      partidoRojo: p.partido_rojo_nombre,
      partidoVerde: p.partido_verde_nombre,
      ganador: p.ganador,
      dbClient: db
    }).catch(err => console.warn('[R2 stopAndUploadFightRecording warn]:', err.message));
  } catch (errUpload) {
    console.warn('[R2 stopAndUploadFightRecording exception]:', errUpload.message);
  }

  res.json({
    success: true,
    data: {
      ...result,
      anuncioGanador,
    },
    mensaje: `${anuncioGanador.tituloColor} (${anuncioGanador.partidoGanadorNombre}) — ${result.cazadasLiquidadas} apuestas liquidadas.`
  });
}));

// POST /api/v1/live-betting/admin/peleas/:id/corregir-sentencia — Corrige una sentencia ya
// dictada (reversión + re-liquidación atómica), SOLO mientras no se hayan abierto apuestas de
// otra pelea del mismo evento. Pasado ese punto, el fallo del juez es irrevocable en el sistema.
router.post('/admin/peleas/:id/corregir-sentencia', authenticateOperator, asyncHandler(async (req, res) => {
  const peleaId = parseInt(req.params.id, 10);
  const nuevoResultado = req.body.nuevo_resultado;
  const motivo = String(req.body.motivo || '').trim();

  if (!['rojo', 'verde', 'tabla', 'cancelada'].includes(nuevoResultado)) {
    throw Errors.badRequest('Resultado inválido. Elige rojo, verde, tabla o cancelada.');
  }
  if (motivo.length < 10) {
    throw Errors.badRequest('Describe el motivo de la corrección (mínimo 10 caracteres).');
  }

  const result = await db.transaction(async (client) => {
    const { rows: [pelea] } = await client.query(`SELECT * FROM lb_peleas WHERE id = $1 FOR UPDATE`, [peleaId]);
    if (!pelea) throw Errors.notFound('Pelea');
    if (pelea.estado !== 'finalizada') {
      throw Errors.badRequest('Esta pelea no está finalizada. Solo se pueden corregir peleas ya sentenciadas.');
    }

    // Lock de la fila del evento: serializa esta corrección contra /abrir de cualquier otra pelea
    // del mismo evento (que también toma este mismo lock), cerrando la condición de carrera entre
    // "verificar la ventana" y "comprometer la corrección".
    await client.query(`SELECT id FROM lb_eventos WHERE id = $1 FOR UPDATE`, [pelea.evento_id]);

    // Ventana de corrección: se cierra si OTRA pelea del mismo evento (cualquier anillo) está
    // actualmente abierta, o si cualquiera de sus timestamps de ciclo de vida (abierta/cerrada/
    // finalizada) ocurrió después de que ESTA pelea se liquidó — porque desde ese momento el
    // ganador ya pudo re-apostar su premio. Se usa el estado actual (no solo abierta_at) para
    // cubrir también peleas que ya estaban abiertas en otro anillo antes de esta liquidación, y
    // ediciones manuales de estado que no pasan por /abrir.
    const { rows: [otraActividad] } = await client.query(
      `SELECT 1 FROM lb_peleas
       WHERE evento_id = $1 AND id <> $2
         AND (
           estado = 'abierta'
           OR GREATEST(COALESCE(abierta_at, '-infinity'), COALESCE(cerrada_at, '-infinity'), COALESCE(finalizada_at, '-infinity')) > $3
         )
       LIMIT 1`,
      [pelea.evento_id, peleaId, pelea.finalizada_at]
    );
    if (otraActividad) {
      throw Errors.badRequest('Ya hay actividad de apuestas en otra pelea — esta sentencia ya es irrevocable.');
    }

    await securityControls.requireRecent(client, req, Errors);

    const resultadoAnterior = pelea.ganador;

    // 1. Fetch settled matched bets and reverse their payouts/refunds exactly.
    const { rows: cazadas } = await client.query(
      `SELECT * FROM lb_cazadas WHERE pelea_id = $1 AND estado IN ('gana_rojo', 'gana_verde', 'tabla', 'cancelada') FOR UPDATE`,
      [peleaId]
    );

    for (const caz of cazadas) {
      if (caz.estado === 'gana_rojo' || caz.estado === 'gana_verde') {
        const ganadorUserId = caz.ganador_usuario_id;
        const pagoNeto = Number(caz.pago_neto_ganador || 0);

        if (ganadorUserId && pagoNeto > 0) {
          const { rows: [u] } = await client.query(
            `SELECT saldo FROM lb_usuarios WHERE id = $1 FOR UPDATE`,
            [ganadorUserId]
          );
          const saldoAnt = Number(u.saldo);
          const saldoNuevo = round2(saldoAnt - pagoNeto);
          // Dentro de la ventana de corrección el ganador no pudo haber gastado el premio en otra
          // pelea (no había ninguna abierta). Si esto fuera negativo de todos modos, es un estado
          // inesperado: abortamos la transacción entera en vez de truncar el saldo a 0 en silencio.
          if (saldoNuevo < 0) {
            throw Errors.internal(`Saldo insuficiente para corregir la Pelea #${pelea.numero_pelea}. Esto no debería ocurrir dentro de la ventana de corrección — contacta a soporte técnico antes de continuar.`);
          }

          await client.query(`UPDATE lb_usuarios SET saldo = $1 WHERE id = $2`, [saldoNuevo, ganadorUserId]);
          await client.query(
            `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia, pelea_id, created_by)
             VALUES ($1, 'reversion_sentencia', $2, $3, $4, $5, $6, $7)`,
            [
              ganadorUserId,
              -pagoNeto,
              saldoAnt,
              saldoNuevo,
              `Reversión de Premio por Corrección de Sentencia — Pelea #${pelea.numero_pelea}`,
              peleaId,
              req.lbOperator?.id || null
            ]
          );
        }
      } else if (caz.estado === 'tabla' || caz.estado === 'cancelada') {
        for (const uid of [caz.usuario_rojo_id, caz.usuario_verde_id]) {
          const monto = uid === caz.usuario_rojo_id ? Number(caz.monto_rojo) : Number(caz.monto_verde);
          const { rows: [u] } = await client.query(
            `SELECT saldo FROM lb_usuarios WHERE id = $1 FOR UPDATE`,
            [uid]
          );
          const saldoAnt = Number(u.saldo);
          const saldoNuevo = round2(saldoAnt - monto);
          if (saldoNuevo < 0) {
            throw Errors.internal(`Saldo insuficiente para corregir la Pelea #${pelea.numero_pelea}. Esto no debería ocurrir dentro de la ventana de corrección — contacta a soporte técnico antes de continuar.`);
          }

          await client.query(`UPDATE lb_usuarios SET saldo = $1 WHERE id = $2`, [saldoNuevo, uid]);
          await client.query(
            `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia, pelea_id, created_by)
             VALUES ($1, 'reversion_sentencia', $2, $3, $4, $5, $6, $7)`,
            [
              uid,
              -monto,
              saldoAnt,
              saldoNuevo,
              `Reversión de Devolución por Corrección de Sentencia — Pelea #${pelea.numero_pelea}`,
              peleaId,
              req.lbOperator?.id || null
            ]
          );
        }
      }

      // Re-hold the stakes and revert the cazada back to 'activa' so liquidarPeleaConResultado
      // can re-settle it cleanly with the corrected result.
      await client.query(
        `UPDATE lb_usuarios SET saldo_retenido = saldo_retenido + $1 WHERE id = $2`,
        [Number(caz.monto_rojo), caz.usuario_rojo_id]
      );
      await client.query(
        `UPDATE lb_usuarios SET saldo_retenido = saldo_retenido + $1 WHERE id = $2`,
        [Number(caz.monto_verde), caz.usuario_verde_id]
      );
      await client.query(
        `UPDATE lb_cazadas
         SET estado = 'activa',
             ganador_usuario_id = NULL,
             pago_bruto = 0,
             comision_casa = 0,
             pago_neto_ganador = 0,
             ganancia_neta_ganador = 0,
             settled_at = NULL
         WHERE id = $1`,
        [caz.id]
      );
    }

    // Revert orders + fight status back to the pre-liquidación state so the shared settlement
    // function can run again cleanly with the corrected result.
    await client.query(
      `UPDATE lb_ordenes SET estado = 'cazada' WHERE pelea_id = $1 AND monto_cazado > 0`,
      [peleaId]
    );
    const { rows: [peleaParaReliquidar] } = await client.query(
      `UPDATE lb_peleas SET estado = 'cerrada', ganador = NULL, finalizada_at = NULL WHERE id = $1 RETURNING *`,
      [peleaId]
    );

    // 2. Re-liquidar con el resultado correcto (cubre 'cancelada' = anular toda la pelea, con
    // reembolso 100% sin comisión — ya incluido en liquidarPeleaConResultado).
    const liquidacion = await liquidarPeleaConResultado(client, peleaParaReliquidar, nuevoResultado, req.lbOperator?.id || null, { skipProrroga: true });

    await securityControls.record(client, req.lbOperator, 'fight_sentence_corrected', peleaId, {
      numero_pelea: pelea.numero_pelea,
      resultado_anterior: resultadoAnterior,
      resultado_nuevo: nuevoResultado,
      motivo
    });

    return liquidacion;
  });

  const p = result.pelea;
  const anuncioGanador = {
    peleaId: p.id,
    numeroPelea: p.numero_pelea,
    ganador: p.ganador,
    tituloColor:
      p.ganador === 'rojo' ? '¡CORRECCIÓN: GANÓ EL COLOR ROJO!' :
      p.ganador === 'verde' ? '¡CORRECCIÓN: GANÓ EL COLOR VERDE!' :
      p.ganador === 'tabla' ? 'CORRECCIÓN: PELEA TABLA (EMPATE)' : 'CORRECCIÓN: PELEA ANULADA',
    partidoGanadorNombre:
      p.ganador === 'rojo' ? p.partido_rojo_nombre :
      p.ganador === 'verde' ? p.partido_verde_nombre :
      `${p.partido_rojo_nombre} vs ${p.partido_verde_nombre}`,
    puntosGanador:
      p.ganador === 'rojo' ? p.rojo_puntos :
      p.ganador === 'verde' ? p.verde_puntos : null,
    puntosSumados:
      p.ganador === 'rojo' || p.ganador === 'verde' ? '+2 PUNTOS' :
      p.ganador === 'tabla' ? '+1 PUNTO CADA PARTIDO' : 'SIN PUNTOS',
  };

  await broadcastEventState({
    lastAction: 'fight_sentence_corrected',
    anuncioGanador,
  });

  for (const uid of result.usuariosLiquidados) {
    sendToUser(DEFAULT_EVENT_CODE, uid, {
      type: 'user_update',
      reason: 'fight_sentence_corrected',
      anuncioGanador,
    });
  }

  res.json({
    success: true,
    data: { ...result, anuncioGanador },
    mensaje: `Sentencia corregida en la Pelea #${p.numero_pelea}: ${anuncioGanador.tituloColor}`
  });
}));

// POST /api/v1/live-betting/admin/peleas/:id/mover-anillo — Switch fight between Ring 1 and Ring 2 (supports swap)
router.post('/admin/peleas/:id/mover-anillo', authenticateOperator, asyncHandler(async (req, res) => {
  const peleaId = parseInt(req.params.id, 10);
  const rawAnillo = req.body.anillo !== undefined ? req.body.anillo : req.body.anillo_ruedo;
  const destinoAnillo = parseInt(rawAnillo, 10) === 2 ? 2 : 1;
  const evento = await getActiveEvent();

  const updatedPelea = await db.transaction(async (client) => {
    const { rows: [pelea] } = await client.query(`SELECT * FROM lb_peleas WHERE id = $1 FOR UPDATE`, [peleaId]);
    if (!pelea) throw Errors.notFound('Pelea');

    const { rows: [evtRow] } = await client.query(
      `SELECT pelea_anillo1_id, pelea_anillo2_id FROM lb_eventos WHERE id = $1 FOR UPDATE`,
      [evento.id]
    );
    const currentA1 = evtRow.pelea_anillo1_id;
    const currentA2 = evtRow.pelea_anillo2_id;
    if (pelea.estado === 'abierta') {
      // Auto-close bets: cancel open unmatched orders and refund them, and set estado = 'cerrada'
      const { rows: openOrders } = await client.query(
        `SELECT id, usuario_id, monto FROM lb_ordenes WHERE pelea_id = $1 AND estado = 'abierta'`,
        [peleaId]
      );
      for (const ord of openOrders) {
        await client.query(
          `UPDATE lb_usuarios SET saldo = saldo + $1, saldo_retenido = GREATEST(0, saldo_retenido - $1) WHERE id = $2`,
          [ord.monto, ord.usuario_id]
        );
        await client.query(
          `UPDATE lb_ordenes SET estado = 'cancelada', cancelada_at = NOW() WHERE id = $1`,
          [ord.id]
        );
      }
      await client.query(`UPDATE lb_peleas SET estado = 'cerrada', cerrada_at = NOW() WHERE id = $1`, [peleaId]);
    }

    if (destinoAnillo === 2) {
      if (currentA2 && currentA2 !== peleaId) {
        // Swap: previous A2 fight moves to Anillo 1
        await client.query(`UPDATE lb_peleas SET anillo_ruedo = 1 WHERE id = $1`, [currentA2]);
        await client.query(
          `UPDATE lb_eventos SET pelea_anillo1_id = $1, pelea_anillo2_id = $2 WHERE id = $3`,
          [currentA2, peleaId, evento.id]
        );
      } else {
        await client.query(
          `UPDATE lb_eventos
           SET pelea_anillo2_id = $1,
               pelea_anillo1_id = CASE WHEN pelea_anillo1_id = $1 THEN NULL ELSE pelea_anillo1_id END
           WHERE id = $2`,
          [peleaId, evento.id]
        );
      }
      await client.query(`UPDATE lb_peleas SET anillo_ruedo = 2 WHERE id = $1`, [peleaId]);
    } else {
      // destinoAnillo === 1
      if (currentA1 && currentA1 !== peleaId) {
        // Swap: previous A1 fight moves to Anillo 2
        await client.query(`UPDATE lb_peleas SET anillo_ruedo = 2 WHERE id = $1`, [currentA1]);
        await client.query(
          `UPDATE lb_eventos SET pelea_anillo1_id = $1, pelea_anillo2_id = $2 WHERE id = $3`,
          [peleaId, currentA1, evento.id]
        );
      } else {
        await client.query(
          `UPDATE lb_eventos
           SET pelea_anillo1_id = $1,
               pelea_anillo2_id = CASE WHEN pelea_anillo2_id = $1 THEN NULL ELSE pelea_anillo2_id END
           WHERE id = $2`,
          [peleaId, evento.id]
        );
      }
      await client.query(`UPDATE lb_peleas SET anillo_ruedo = 1 WHERE id = $1`, [peleaId]);
    }

    const { rows: [p] } = await client.query(`SELECT * FROM lb_peleas WHERE id = $1`, [peleaId]);
    return p;
  });

  // Seamless recording transfer when a fight in combat is moved between rings
  try {
    if (['cerrada', 'en_combate'].includes(updatedPelea.estado)) {
      r2Service.transferFightRing({
        peleaId: updatedPelea.id,
        numeroPelea: updatedPelea.numero_pelea,
        toRing: destinoAnillo
      }).catch(e => console.warn('[R2 transferFightRing warn]:', e.message));
    }
  } catch (errTransfer) {
    console.warn('[R2 transferFightRing exception]:', errTransfer.message);
  }

  await broadcastEventState({
    lastAction: 'fight_moved_ring',
    peleaId,
    anillo: destinoAnillo
  });

  res.json({
    success: true,
    data: updatedPelea,
    mensaje: `Pelea #${updatedPelea.numero_pelea} asignada al Anillo ${destinoAnillo}.`
  });
}));

// POST /api/v1/live-betting/admin/evento/camara-principal — Set default broadcast camera
router.post('/admin/evento/camara-principal', authenticateOperator, asyncHandler(async (req, res) => {
  const camara = String(req.body.camara || req.body.camara_activa_defecto || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(camara)) {
    throw Errors.badRequest('Cámara inválida.');
  }

  const evento = await getActiveEvent();
  await db.query(`UPDATE lb_eventos SET camara_activa_defecto = $1 WHERE id = $2`, [camara, evento.id]);

  await broadcastEventState({
    lastAction: 'camera_switched',
    camara
  });

  res.json({ success: true, camara });
}));

// POST /api/v1/live-betting/admin/peleas/:id/cronometro — Official ring fight timer
router.post('/admin/peleas/:id/cronometro', authenticateOperator, asyncHandler(async (req, res) => {
  const peleaId = parseInt(req.params.id, 10);
  const { accion, segundos } = req.body;
  const evento = await getActiveEvent();

  const updated = await db.transaction(async (client) => {
    const { rows: [pelea] } = await client.query(`SELECT * FROM lb_peleas WHERE id = $1 FOR UPDATE`, [peleaId]);
    if (!pelea) throw Errors.notFound('Pelea');

    let nuevoEstado = pelea.cronometro_estado || 'detenido';
    let nuevoSegundos = pelea.tiempo_segundos || 0;
    let nuevoIniciado = pelea.cronometro_iniciado_at;
    let cambioNavajasActivo = Boolean(pelea.cambio_navajas_activo);
    let cambioNavajasIniciadoAt = pelea.cambio_navajas_iniciado_at;
    let cambioNavajasDuracionSeg = Number(pelea.cambio_navajas_duracion_seg || 120);
    let motivoAlterno = pelea.motivo_alterno || null;

    if (accion === 'iniciar') {
      if (pelea.estado === 'abierta') {
        throw Errors.badRequest('No se puede iniciar el cronómetro con apuestas abiertas. Debes cantar ¡PUERTAS! (Cerrar Apuestas) primero.');
      }
      nuevoEstado = 'corriendo';
      nuevoIniciado = new Date();
      cambioNavajasActivo = false;
      motivoAlterno = null;
    } else if (accion === 'pausar') {
      nuevoEstado = 'pausado';
      if (pelea.cronometro_iniciado_at) {
        const transcurrido = Math.floor((Date.now() - new Date(pelea.cronometro_iniciado_at).getTime()) / 1000);
        nuevoSegundos += transcurrido;
      }
      nuevoIniciado = null;
    } else if (accion === 'cambio_navajas' || accion === 'levantada') {
      // Pausar el cronómetro oficial de combate y acumular segundos
      if (pelea.cronometro_iniciado_at) {
        const transcurrido = Math.floor((Date.now() - new Date(pelea.cronometro_iniciado_at).getTime()) / 1000);
        nuevoSegundos += transcurrido;
      }
      nuevoEstado = 'pausado';
      nuevoIniciado = null;
      if (accion === 'cambio_navajas') {
        motivoAlterno = 'navaja';
        cambioNavajasActivo = true;
        cambioNavajasIniciadoAt = new Date();
        cambioNavajasDuracionSeg = typeof segundos === 'number' && segundos > 0 ? segundos : 120;
      } else {
        // Levantada por observación: sin tiempo fijo, la cierra el juez al reanudar
        motivoAlterno = 'levantada';
        cambioNavajasActivo = false;
        cambioNavajasIniciadoAt = null;
      }
    } else if (accion === 'cancelar_cambio_navajas') {
      cambioNavajasActivo = false;
      cambioNavajasIniciadoAt = null;
      motivoAlterno = null;
    } else if (accion === 'reiniciar') {
      nuevoEstado = 'detenido';
      nuevoSegundos = 0;
      nuevoIniciado = null;
      cambioNavajasActivo = false;
      cambioNavajasIniciadoAt = null;
      motivoAlterno = null;
    } else if (accion === 'ajustar' && typeof segundos === 'number') {
      nuevoSegundos = Math.max(0, segundos);
    }

    const { rows: [updatedRow] } = await client.query(
      `UPDATE lb_peleas
       SET cronometro_estado = $1, tiempo_segundos = $2, cronometro_iniciado_at = $3,
           cambio_navajas_activo = $4, cambio_navajas_iniciado_at = $5, cambio_navajas_duracion_seg = $6,
           motivo_alterno = $8
       WHERE id = $7
       RETURNING *`,
      [nuevoEstado, nuevoSegundos, nuevoIniciado, cambioNavajasActivo, cambioNavajasIniciadoAt, cambioNavajasDuracionSeg, peleaId, motivoAlterno]
    );
    return updatedRow;
  });

  await broadcastEventState({
    lastAction: accion === 'cambio_navajas' ? 'cambio_navajas_iniciado' : (accion === 'levantada' ? 'levantada_iniciada' : (accion === 'cancelar_cambio_navajas' ? 'cambio_navajas_cancelado' : 'timer_updated')),
    peleaId,
    cronometro: {
      estado: updated.cronometro_estado,
      segundos: updated.tiempo_segundos,
      iniciadoAt: updated.cronometro_iniciado_at
    },
    cambioNavajas: {
      activo: updated.cambio_navajas_activo,
      iniciadoAt: updated.cambio_navajas_iniciado_at,
      duracion: updated.cambio_navajas_duracion_seg,
      motivo: updated.motivo_alterno,
      peleaId
    }
  });

  res.json({
    success: true,
    data: updated,
    mensaje: accion === 'cambio_navajas' ? `Tiempo de Cambio de Navajas activado (${updated.cambio_navajas_duracion_seg}s)` : (accion === 'levantada' ? 'Pelea levantada por observación' : (accion === 'cancelar_cambio_navajas' ? 'Cambio de Navajas cancelado' : 'Cronómetro actualizado'))
  });
}));

// POST /api/v1/live-betting/admin/evento/camaras — Interruptores de cámaras (Alterno / Principal con 2 cámaras). Son excluyentes.
router.post('/admin/evento/camaras', authenticateOperator, asyncHandler(async (req, res) => {
  const evento = await getActiveEvent();
  let alterno = req.body.modo_dos_anillos !== undefined ? Boolean(req.body.modo_dos_anillos) : Boolean(evento.modo_dos_anillos);
  let principal2 = req.body.principal_dos_camaras !== undefined ? Boolean(req.body.principal_dos_camaras) : Boolean(evento.principal_dos_camaras);
  // Excluyentes: lo último que el operador encendió gana
  if (alterno && principal2) {
    if (req.body.principal_dos_camaras !== undefined && req.body.modo_dos_anillos === undefined) alterno = false;
    else principal2 = false;
  }
  await db.query(
    `UPDATE lb_eventos SET modo_dos_anillos = $1, principal_dos_camaras = $2 WHERE id = $3`,
    [alterno, principal2, evento.id]
  );
  await broadcastEventState({ lastAction: 'camaras_config', modo_dos_anillos: alterno, principal_dos_camaras: principal2 });
  res.json({ success: true, modo_dos_anillos: alterno, principal_dos_camaras: principal2 });
}));

// POST /api/v1/live-betting/admin/peleas/siguiente — Advance screen to next scheduled fight in Hoja de Cotejo
router.post('/admin/peleas/siguiente', authenticateOperator, asyncHandler(async (req, res) => {
  const evento = await getActiveEvent();

  const siguiente = await db.transaction(async (client) => {
    const { rows: [nextFight] } = await client.query(
      `SELECT p.*
       FROM lb_peleas p
       LEFT JOIN lb_partidos pr ON pr.id = p.partido_rojo_id
       LEFT JOIN lb_partidos pv ON pv.id = p.partido_verde_id
       WHERE p.evento_id = $1
         AND p.estado = 'programada'
         AND COALESCE(pr.estado, 'activo') != 'retirado'
         AND COALESCE(pv.estado, 'activo') != 'retirado'
       ORDER BY p.orden_cola ASC, p.numero_pelea ASC
       LIMIT 1
       FOR UPDATE OF p`,
      [evento.id]
    );

    if (!nextFight) {
      throw Errors.badRequest('No hay más peleas programadas pendientes en la Hoja de Cotejo.');
    }

    let targetRing = req.body && req.body.anillo ? (Number(req.body.anillo) === 2 ? 2 : 1) : null;
    if (!targetRing) {
      const { rows: a1Active } = await client.query(
        `SELECT id FROM lb_peleas WHERE evento_id = $1 AND COALESCE(anillo_ruedo, 1) = 1 AND estado IN ('abierta', 'cerrada', 'preparada')`,
        [evento.id]
      );
      const { rows: a2Active } = await client.query(
        `SELECT id FROM lb_peleas WHERE evento_id = $1 AND anillo_ruedo = 2 AND estado IN ('abierta', 'cerrada', 'preparada')`,
        [evento.id]
      );
      if (evento.modo_dos_anillos && a1Active.length > 0 && a2Active.length === 0) {
        targetRing = 2;
      } else {
        targetRing = 1;
      }
    }

    // Verify targetRing does not have an unliquidated abierta/cerrada fight
    const { rows: ringBusy } = await client.query(
      `SELECT numero_pelea, estado FROM lb_peleas
       WHERE evento_id = $1 AND COALESCE(anillo_ruedo, 1) = $2 AND estado IN ('abierta', 'cerrada')`,
      [evento.id, targetRing]
    );
    if (ringBusy.length > 0) {
      throw Errors.badRequest(
        `La Pelea #${ringBusy[0].numero_pelea} sigue activa (${ringBusy[0].estado.toUpperCase()}) en el Anillo ${targetRing}. Liquídala antes de subir la siguiente pelea a ese anillo.`
      );
    }

    // Demote any previously prepared fight in the target ring only
    await client.query(
      `UPDATE lb_peleas
       SET estado = 'programada'
       WHERE evento_id = $1 AND estado = 'preparada' AND COALESCE(anillo_ruedo, 1) = $2`,
      [evento.id, targetRing]
    );

    const { rows: [updated] } = await client.query(
      `UPDATE lb_peleas
       SET estado = 'preparada',
           mostrar_cintillo = false,
           anillo_ruedo = $2,
           cronometro_estado = 'detenido',
           tiempo_segundos = 0,
           cronometro_iniciado_at = NULL
       WHERE id = $1
       RETURNING *`,
      [nextFight.id, targetRing]
    );

    if (targetRing === 2) {
      await client.query(
        `UPDATE lb_eventos
         SET pelea_anillo2_id = $1,
             pelea_anillo1_id = CASE WHEN pelea_anillo1_id = $1 THEN NULL ELSE pelea_anillo1_id END
         WHERE id = $2`,
        [nextFight.id, evento.id]
      );
    } else {
      await client.query(
        `UPDATE lb_eventos
         SET pelea_anillo1_id = $1,
             pelea_anillo2_id = CASE WHEN pelea_anillo2_id = $1 THEN NULL ELSE pelea_anillo2_id END
         WHERE id = $2`,
        [nextFight.id, evento.id]
      );
    }

    return { ...updated, targetRing };
  });

  await broadcastEventState({ lastAction: 'next_fight_prepared', peleaId: siguiente.id, targetRing: siguiente.targetRing });
  res.json({
    success: true,
    data: siguiente,
    mensaje: `Pelea #${siguiente.numero_pelea} (${siguiente.partido_rojo_nombre} vs ${siguiente.partido_verde_nombre}) lista en Anillo ${siguiente.targetRing || 1}.`
  });
}));

// ─── CASHIER & USER BALANCE MANAGEMENT ───

// POST /api/v1/live-betting/admin/evento/ventana-caja
// Controls Deposit Cutoff Window & Broadcast Close (enabling 24h withdrawals)
router.post('/admin/evento/ventana-caja', authenticateOperator, asyncHandler(async (req, res) => {
  const evento = await getActiveEvent();
  const { accion, hora_limite_depositos } = req.body;
  // accion: 'abrir_depositos' | 'cerrar_depositos' | 'fijar_hora_limite' | 'cerrar_transmision_abrir_retiros' | 'reabrir_transmision'

  let query = '';
  let params = [];
  let msg = '';

  if (accion === 'abrir_depositos') {
    query = `UPDATE lb_eventos SET depositos_abiertos = TRUE WHERE id = $1 RETURNING *`;
    params = [evento.id];
    msg = '🟢 Recepción de depósitos a Bancomer ABIERTA.';
  } else if (accion === 'cerrar_depositos') {
    query = `UPDATE lb_eventos SET depositos_abiertos = FALSE WHERE id = $1 RETURNING *`;
    params = [evento.id];
    msg = '🔴 Recepción de depósitos CERRADA. Los apostadores ya tienen sus saldos listos para jugar.';
  } else if (accion === 'fijar_hora_limite') {
    query = `UPDATE lb_eventos SET hora_limite_depositos = $1, depositos_abiertos = TRUE WHERE id = $2 RETURNING *`;
    params = [hora_limite_depositos || null, evento.id];
    msg = hora_limite_depositos
      ? `⏰ Hora límite de depósitos fijada: ${new Date(hora_limite_depositos).toLocaleString('es-MX')}`
      : '⏰ Hora límite automática desactivada.';
  } else if (accion === 'cerrar_transmision_abrir_retiros') {
    query = `UPDATE lb_eventos SET estado = 'finalizado', depositos_abiertos = FALSE, retiros_abiertos = TRUE WHERE id = $1 RETURNING *`;
    params = [evento.id];
    msg = '🏁 Transmisión CERRADA y Ventana de Solicitud de Retiros (liquidación máx. 24 hrs) HABILITADA para todos los apostadores.';
  } else if (accion === 'reabrir_transmision') {
    query = `UPDATE lb_eventos SET estado = 'en_curso', retiros_abiertos = FALSE WHERE id = $1 RETURNING *`;
    params = [evento.id];
    msg = '📡 Transmisión EN CURSO nuevamente (Monederos en modo juego activo).';
  } else {
    throw Errors.badRequest('Acción de ventana de caja no reconocida');
  }

  const { rows: [updated] } = await db.query(query, params);
  await broadcastEventState({ lastAction: accion });

  res.json({ success: true, data: updated, mensaje: msg });
}));

// ════════════════════════════════════════════════════════════════════════════
// 5. IMPECCABLE ACCOUNTING LEDGER & AUDIT (CUADRE CONTABLE BANCOMER)
// ════════════════════════════════════════════════════════════════════════════

// GET /api/v1/live-betting/admin/contabilidad
router.get('/admin/contabilidad', authenticateOperator, asyncHandler(async (req, res) => {
  const evento = await getActiveEvent();

  // 1. All bettors with their complete accounting breakdown
  const { rows: apostadores } = await db.query(
    `SELECT
       u.id, u.folio, u.username, u.nombre, u.telefono,
       u.saldo AS saldo_disponible,
       u.saldo_retenido AS saldo_en_juego,
       u.saldo_retiro_pendiente AS retiro_en_proceso_24h,
       COALESCE((
         SELECT SUM(t.monto) FROM lb_transacciones t
         WHERE t.usuario_id = u.id AND t.tipo IN ('recarga', 'deposito_bbva_verificado') AND t.monto > 0
       ), 0)::numeric(14,2) AS total_depositado,
       COALESCE((
         SELECT SUM(ABS(t.monto)) FROM lb_transacciones t
         WHERE t.usuario_id = u.id AND t.tipo = 'retiro' AND t.monto < 0
       ), 0)::numeric(14,2) + COALESCE((
         SELECT SUM(s.monto) FROM lb_solicitudes_pago s
         WHERE s.usuario_id = u.id AND s.tipo = 'retiro' AND s.estado = 'aprobada'
       ), 0)::numeric(14,2) AS total_retirado_pagado,
       COALESCE((
         SELECT SUM(c.ganancia_neta_ganador) FROM lb_cazadas c
         WHERE c.ganador_usuario_id = u.id AND c.estado IN ('gana_rojo', 'gana_verde')
       ), 0)::numeric(14,2) AS total_ganado_neto,
       COALESCE((
         SELECT SUM(
           CASE
             WHEN c.usuario_rojo_id = u.id AND c.estado = 'gana_verde' THEN c.monto_rojo
             WHEN c.usuario_verde_id = u.id AND c.estado = 'gana_rojo' THEN c.monto_verde
             ELSE 0
           END
         ) FROM lb_cazadas c
         WHERE c.usuario_rojo_id = u.id OR c.usuario_verde_id = u.id
       ), 0)::numeric(14,2) AS total_perdido,
       COALESCE((
         SELECT SUM(c.comision_casa) FROM lb_cazadas c
         WHERE c.ganador_usuario_id = u.id AND c.estado IN ('gana_rojo', 'gana_verde')
       ), 0)::numeric(14,2) AS comision_aportada_casa,
       COALESCE((
         SELECT COUNT(*) FROM lb_cazadas c
         WHERE (c.usuario_rojo_id = u.id OR c.usuario_verde_id = u.id) AND c.estado IN ('gana_rojo', 'gana_verde', 'tabla')
       ), 0)::int AS cazadas_jugadas
     FROM lb_usuarios u
     WHERE u.rol = 'apostador'
     ORDER BY u.folio ASC`
  );

  // Verify mathematical invariant per user:
  // Saldo Esperado = Depositado + GanadoNeto - Perdido - RetiradoPagado - RetiroEnProceso24h - SaldoEnJuego
  const estadoCuentaUsuarios = apostadores.map(a => {
    const dep = Number(a.total_depositado);
    const gan = Number(a.total_ganado_neto);
    const per = Number(a.total_perdido);
    const retPag = Number(a.total_retirado_pagado);
    const retPend = Number(a.retiro_en_proceso_24h);
    const enJuego = Number(a.saldo_en_juego);
    const disp = Number(a.saldo_disponible);

    const saldoTeorico = round2(dep + gan - per - retPag - retPend - enJuego);
    const diferencia = round2(disp - saldoTeorico);

    return {
      ...a,
      total_depositado: dep,
      total_ganado_neto: gan,
      total_perdido: per,
      total_retirado_pagado: retPag,
      retiro_en_proceso_24h: retPend,
      saldo_en_juego: enJuego,
      saldo_disponible: disp,
      comision_aportada_casa: Number(a.comision_aportada_casa),
      saldo_teorico_calculado: saldoTeorico,
      diferencia_auditoria: diferencia,
      cuadre_impecable: Math.abs(diferencia) < 0.01,
    };
  });

  // 2. Fight-by-fight brokerage & volume breakdown
  const { rows: cortePorPelea } = await db.query(
    `SELECT
       p.id, p.numero_pelea, p.ronda, p.partido_rojo_nombre, p.partido_verde_nombre,
       p.estado, p.ganador, p.finalizada_at,
       COALESCE(SUM(c.monto_rojo), 0)::numeric(14,2) AS cazado_rojo,
       COALESCE(SUM(c.monto_verde), 0)::numeric(14,2) AS cazado_verde,
       COALESCE(SUM(c.comision_casa), 0)::numeric(14,2) AS comision_casa_pelea,
       COUNT(c.id)::int AS num_cazadas
     FROM lb_peleas p
     LEFT JOIN lb_cazadas c ON c.pelea_id = p.id
     WHERE p.evento_id = $1
     GROUP BY p.id
     ORDER BY p.numero_pelea ASC`,
    [evento.id]
  );

  // 3. Global Bancomer Reconciliation (Ecuación Maestra de Conservación del Dinero)
  const totalDepositosVerificados = round2(estadoCuentaUsuarios.reduce((s, u) => s + u.total_depositado, 0));
  const totalRetirosPagados = round2(estadoCuentaUsuarios.reduce((s, u) => s + u.total_retirado_pagado, 0));
  const totalRetirosPendientes24h = round2(estadoCuentaUsuarios.reduce((s, u) => s + u.retiro_en_proceso_24h, 0));
  const totalSaldosDisponibles = round2(estadoCuentaUsuarios.reduce((s, u) => s + u.saldo_disponible, 0));
  const totalSaldosEnJuego = round2(estadoCuentaUsuarios.reduce((s, u) => s + u.saldo_en_juego, 0));
  const totalComisionCasa10Pct = round2(cortePorPelea.reduce((s, p) => s + Number(p.comision_casa_pelea), 0));

  const dineroNetoEnCuentaBancomer = round2(totalDepositosVerificados - totalRetirosPagados);
  const sumaSaldosYComisionCasa = round2(
    totalSaldosDisponibles + totalSaldosEnJuego + totalRetirosPendientes24h + totalComisionCasa10Pct
  );
  const diferenciaGlobal = round2(dineroNetoEnCuentaBancomer - sumaSaldosYComisionCasa);

  res.json({
    success: true,
    data: {
      cuadreGlobal: {
        totalDepositosVerificados,
        totalRetirosPagados,
        dineroNetoEnCuentaBancomer,
        totalSaldosDisponibles,
        totalSaldosEnJuego,
        totalRetirosPendientes24h,
        totalAPagarApostadores: round2(totalSaldosDisponibles + totalRetirosPendientes24h),
        totalComisionCasa10Pct,
        sumaSaldosYComisionCasa,
        diferenciaGlobal,
        cuadreImpecable: Math.abs(diferenciaGlobal) < 0.01,
      },
      estadoCuentaUsuarios,
      cortePorPelea,
    }
  });
}));

// GET /api/v1/live-betting/admin/contabilidad/folio/:folio — Full Audit Kardex for a specific Folio
router.get('/admin/contabilidad/folio/:folio', authenticateOperator, asyncHandler(async (req, res) => {
  const folio = parseInt(String(req.params.folio).replace(/^#/, ''), 10);
  const { rows: [usuario] } = await db.query(
    `SELECT id, folio, username, nombre, telefono, rol, saldo, saldo_retenido, saldo_retiro_pendiente, created_at
     FROM lb_usuarios WHERE folio = $1`,
    [folio]
  );
  if (!usuario) throw Errors.notFound('Folio');

  const { rows: transacciones } = await db.query(
    `SELECT * FROM lb_transacciones WHERE usuario_id = $1 ORDER BY id ASC`,
    [usuario.id]
  );

  const { rows: solicitudes } = await db.query(
    `SELECT * FROM lb_solicitudes_pago WHERE usuario_id = $1 ORDER BY id DESC`,
    [usuario.id]
  );

  const { rows: cazadas } = await db.query(
    `SELECT c.*, p.numero_pelea, p.partido_rojo_nombre, p.partido_verde_nombre, p.ganador,
            ur.folio AS folio_rojo, uv.folio AS folio_verde
     FROM lb_cazadas c
     JOIN lb_peleas p ON p.id = c.pelea_id
     JOIN lb_usuarios ur ON ur.id = c.usuario_rojo_id
     JOIN lb_usuarios uv ON uv.id = c.usuario_verde_id
     WHERE c.usuario_rojo_id = $1 OR c.usuario_verde_id = $1
     ORDER BY c.id ASC`,
    [usuario.id]
  );

  res.json({
    success: true,
    data: {
      usuario,
      transacciones,
      solicitudes,
      cazadas,
    }
  });
}));

// POST /api/v1/live-betting/admin/usuarios — Create user directly from Cashier Desk with optional initial balance
router.post('/admin/usuarios', authenticateOperator, asyncHandler(async (req, res) => {
  const { nombre, username, telefono, password, saldoInicial, rol } = req.body;
  if (!password || String(password).length < ((rol && rol !== 'apostador') ? 10 : 6)) throw Errors.badRequest('Asigna una contraseña válida para la nueva cuenta.');
  if (rol && !['apostador','admin','juez','cajero'].includes(rol)) throw Errors.badRequest('Rol inválido.');
  if (rol && rol !== 'apostador' && req.lbOperator.rol !== 'admin') throw Errors.forbidden('Solo un administrador puede crear operadores.');
  if (Number(saldoInicial || 0) !== 0) throw Errors.badRequest('Crea el folio sin saldo y registra después el depósito con su comprobante o efectivo en la caja.');
  if (!nombre) throw Errors.badRequest('Nombre requerido');

  const cleanUser = String(username || telefono || `user${Date.now().toString().slice(-4)}`)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
  const pass = String(password);
  const saldoNum = 0;
  const sessionToken = crypto.randomBytes(24).toString('hex');

  const nuevoUsuario = await db.transaction(async (client) => {
    const { rows: [u] } = await client.query(
      `INSERT INTO lb_usuarios (username, nombre, telefono, password_hash, rol, saldo, session_token)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, folio, username, nombre, telefono, rol, saldo, saldo_retenido, saldo_retiro_pendiente, created_at`,
      [cleanUser, String(nombre).trim(), telefono || null, hashPassword(pass), rol || 'apostador', saldoNum, sessionToken]
    );

    return u;
  });

  res.status(201).json({
    success: true,
    data: nuevoUsuario,
    mensaje: `Usuario creado con Folio #${nuevoUsuario.folio} y saldo $${saldoNum.toLocaleString('es-MX')}`
  });
}));

// POST /api/v1/live-betting/admin/usuarios/:id/reset-password — Operator direct password reset in Caja
router.post('/admin/usuarios/:id/reset-password', authenticateOperator, asyncHandler(async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  const { rows: [targetUser] } = await db.query('SELECT rol FROM lb_usuarios WHERE id=$1', [userId]);
  if (targetUser && targetUser.rol !== 'apostador' && req.lbOperator.rol !== 'admin') throw Errors.forbidden('Solo un administrador puede modificar otro operador.');
  const { newPassword } = req.body;
  const pw = String(newPassword || '').trim();
  if(targetUser&&targetUser.rol!=='apostador'&&pw.length<10)throw Errors.badRequest('Las contraseñas de operador requieren al menos 10 caracteres.');
  if (!validatePasswordOrPin(pw)) {
    throw Errors.badRequest('El PIN debe tener 6 dígitos numéricos (ej. 123456) o contraseña de al menos 6 caracteres');
  }

  const updated=await db.transaction(async client=>{
    await securityControls.requireRecent(client,req,Errors);
    const { rows: [updated] } = await client.query(
    `UPDATE lb_usuarios
     SET password_hash = $1,session_token=NULL
     WHERE id = $2
     RETURNING id, folio, nombre, telefono, email`,
    [hashPassword(pw), userId]
  );
    if (!updated) throw Errors.notFound('Usuario no encontrado');
    await client.query('DELETE FROM lb_operator_sessions WHERE usuario_id=$1',[userId]);
    await securityControls.record(client,req.lbOperator,'password_reset_by_admin',userId);
    return updated;
  });
  sendToUser(DEFAULT_EVENT_CODE,userId,{type:'session_kicked',reason:'Tu contraseña cambió. Inicia sesión nuevamente.'});

  res.json({
    success: true,
    data: updated,
    mensaje: `Contraseña del Folio #${updated.folio} actualizada. Las sesiones anteriores fueron revocadas.`
  });
}));

// ════════════════════════════════════════════════════════════════════════════
// 6. TACTICAL RING DISPATCHER, LEADERBOARD OVERLAY & VIP NETWORK CUSTODY
// ════════════════════════════════════════════════════════════════════════════

async function sendWhatsAppDirectMessage(phone, text) {
  if (!phone || !text) return false;
  try {
    const { rows: [evt] } = await db.query('SELECT modo_test FROM lb_eventos WHERE is_active = true LIMIT 1');
    if (evt?.modo_test) {
      logger.info(`[WhatsApp Direct OMITIDO]: Evento en MODO TEST (destino: ${phone}).`);
      return false;
    }
  } catch (_) {}
  try {
    const res = await fetch('http://genesispro-whatsapp:4000/api/whatsapp/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, text }),
      signal: AbortSignal.timeout(4500),
    });
    const json = await res.json();
    return Boolean(json.success);
  } catch (err) {
    logger.warn(`[WhatsApp Direct Send Warn]: ${err.message}`);
    return false;
  }
}

// POST /api/v1/live-betting/admin/evento/tabla-publico — Toggle Derby Standings Overlay on Spectator Stream
router.post('/admin/evento/tabla-publico', authenticateOperator, asyncHandler(async (req, res) => {
  const evento = await getActiveEvent();
  const explicit = req.body.mostrar !== undefined ? Boolean(req.body.mostrar) : !evento.mostrar_tabla_publico;

  const { rows: [updated] } = await db.query(
    `UPDATE lb_eventos SET mostrar_tabla_publico = $1 WHERE id = $2 RETURNING *`,
    [explicit, evento.id]
  );

  await broadcastEventState({
    lastAction: 'tabla_publico_toggled',
    mostrar_tabla_publico: updated.mostrar_tabla_publico,
  });

  res.json({
    success: true,
    data: updated,
    mostrar_tabla_publico: updated.mostrar_tabla_publico,
    mensaje: updated.mostrar_tabla_publico
      ? '📺 Tabla de Posiciones EN PANTALLA para todos los espectadores (con auto-scroll activo).'
      : '📺 Tabla de Posiciones ocultada de la pantalla de espectadores.'
  });
}));

// POST /api/v1/live-betting/admin/partidos/bulk — Register multiple parties at once from floating modal
router.post('/admin/partidos/bulk', authenticateOperator, asyncHandler(async (req, res) => {
  const evento = await getActiveEvent();
  const { nombres, texto, es_comodin } = req.body;

  let rawList = [];
  if (Array.isArray(nombres)) {
    rawList = nombres;
  } else if (typeof nombres === 'string') {
    rawList = nombres.split(/[\r\n,;]+/);
  } else if (typeof texto === 'string') {
    rawList = texto.split(/[\r\n,;]+/);
  }

  const cleanNames = rawList
    .map(s => String(s || '').replace(/^\s*[\d\.\-\)\#]+\s*/, '').trim())
    .filter(Boolean);

  if (cleanNames.length === 0) {
    throw Errors.badRequest('Ingresa al menos un nombre de partido o criadero');
  }

  const created = await db.transaction(async (client) => {
    const { rows: existing } = await client.query(
      `SELECT LOWER(TRIM(nombre)) AS norm FROM lb_partidos WHERE evento_id = $1`,
      [evento.id]
    );
    const existingSet = new Set(existing.map(r => r.norm));
    const inserted = [];

    for (const name of cleanNames) {
      const norm = name.toLowerCase();
      if (existingSet.has(norm)) continue;
      existingSet.add(norm);

      const { rows: [p] } = await client.query(
        `INSERT INTO lb_partidos (evento_id, nombre, responsable, es_comodin, estado)
         VALUES ($1, $2, '', $3, 'activo')
         RETURNING *`,
        [evento.id, name, Boolean(es_comodin)]
      );
      inserted.push(p);
    }
    return inserted;
  });

  await broadcastEventState({ lastAction: 'partidos_bulk_added', count: created.length });
  res.status(201).json({
    success: true,
    count: created.length,
    data: created,
    mensaje: created.length > 0
      ? `✅ Se agregaron ${created.length} partido(s) a la bandeja táctica.`
      : 'Los partidos ingresados ya estaban registrados en este derby.'
  });
}));

// POST /api/v1/live-betting/admin/pelea-rapida — Pair Rojo vs Verde from tactical dock and dispatch to Ring 1 or Ring 2
router.post('/admin/pelea-rapida', authenticateOperator, asyncHandler(async (req, res) => {
  const evento = await getActiveEvent();
  const {
    partido_rojo_id, partido_rojo_nombre, peso_rojo, anillo_rojo,
    partido_verde_id, partido_verde_nombre, peso_verde, anillo_verde,
    ronda, anillo_ruedo, abrir_apuestas
  } = req.body;

  const targetRing = parseInt(anillo_ruedo, 10) === 2 ? 2 : 1;
  const openImmediately = Boolean(abrir_apuestas);

  const pelea = await db.transaction(async (client) => {
    let rojoId = partido_rojo_id ? parseInt(partido_rojo_id, 10) : null;
    let verdeId = partido_verde_id ? parseInt(partido_verde_id, 10) : null;
    let rojoNombre = partido_rojo_nombre ? String(partido_rojo_nombre).trim() : '';
    let verdeNombre = partido_verde_nombre ? String(partido_verde_nombre).trim() : '';

    if (rojoId) {
      const { rows: [pr] } = await client.query(`SELECT id, nombre FROM lb_partidos WHERE id = $1`, [rojoId]);
      if (pr) rojoNombre = pr.nombre;
    } else if (rojoNombre) {
      const { rows: [pr] } = await client.query(
        `SELECT id, nombre FROM lb_partidos WHERE evento_id = $1 AND LOWER(TRIM(nombre)) = LOWER($2) LIMIT 1`,
        [evento.id, rojoNombre]
      );
      if (pr) {
        rojoId = pr.id;
        rojoNombre = pr.nombre;
      } else {
        const { rows: [newPr] } = await client.query(
          `INSERT INTO lb_partidos (evento_id, nombre, responsable, es_comodin, estado) VALUES ($1, $2, '', false, 'activo') RETURNING id, nombre`,
          [evento.id, rojoNombre]
        );
        rojoId = newPr.id;
        rojoNombre = newPr.nombre;
      }
    }

    if (verdeId) {
      const { rows: [pv] } = await client.query(`SELECT id, nombre FROM lb_partidos WHERE id = $1`, [verdeId]);
      if (pv) verdeNombre = pv.nombre;
    } else if (verdeNombre) {
      const { rows: [pv] } = await client.query(
        `SELECT id, nombre FROM lb_partidos WHERE evento_id = $1 AND LOWER(TRIM(nombre)) = LOWER($2) LIMIT 1`,
        [evento.id, verdeNombre]
      );
      if (pv) {
        verdeId = pv.id;
        verdeNombre = pv.nombre;
      } else {
        const { rows: [newPv] } = await client.query(
          `INSERT INTO lb_partidos (evento_id, nombre, responsable, es_comodin, estado) VALUES ($1, $2, '', false, 'activo') RETURNING id, nombre`,
          [evento.id, verdeNombre]
        );
        verdeId = newPv.id;
        verdeNombre = newPv.nombre;
      }
    }

    if (!rojoNombre || !verdeNombre) {
      throw Errors.badRequest('Selecciona o arrastra el Partido Rojo y el Partido Verde para armar la pelea');
    }
    if (rojoId && verdeId && rojoId === verdeId) {
      throw Errors.badRequest('El Partido Rojo y el Partido Verde deben ser distintos');
    }

    // Check if target ring has an active fight with open/closed bets
    if (targetRing === 1) {
      const { rows: activeR1 } = await client.query(
        `SELECT id, numero_pelea, estado FROM lb_peleas
         WHERE evento_id = $1 AND estado IN ('abierta', 'cerrada') AND (anillo_ruedo = 1 OR anillo_ruedo IS NULL)`,
        [evento.id]
      );
      if (activeR1.length > 0) {
        throw Errors.badRequest(`Anillo 1 tiene la Pelea #${activeR1[0].numero_pelea} con apuestas ${activeR1[0].estado.toUpperCase()}. Declara ganador o pásala a Anillo 2 primero.`);
      }
      await client.query(
        `UPDATE lb_peleas SET estado = 'programada' WHERE evento_id = $1 AND estado = 'preparada' AND (anillo_ruedo = 1 OR anillo_ruedo IS NULL)`,
        [evento.id]
      );
    } else {
      const { rows: activeR2 } = await client.query(
        `SELECT id, numero_pelea, estado FROM lb_peleas
         WHERE evento_id = $1 AND estado IN ('abierta', 'cerrada') AND anillo_ruedo = 2`,
        [evento.id]
      );
      if (activeR2.length > 0) {
        throw Errors.badRequest(`Anillo 2 tiene la Pelea #${activeR2[0].numero_pelea} en curso (${activeR2[0].estado.toUpperCase()}). Declara su resultado primero.`);
      }
      await client.query(
        `UPDATE lb_peleas SET estado = 'programada' WHERE evento_id = $1 AND estado = 'preparada' AND anillo_ruedo = 2`,
        [evento.id]
      );
    }

    // Check if there is already a 'programada' fight matching these two parties in the queue; if not, create new
    const { rows: [maxRow] } = await client.query(
      `SELECT COALESCE(MAX(numero_pelea), 0)::int AS max_num,
              COALESCE(MAX(orden_cola), 0)::int AS max_orden
       FROM lb_peleas WHERE evento_id = $1`,
      [evento.id]
    );

    const estadoInicial = (openImmediately && targetRing === 1) ? 'abierta' : 'preparada';
    const { rows: [created] } = await client.query(
      `INSERT INTO lb_peleas (
         evento_id, numero_pelea, ronda, orden_cola,
         partido_rojo_id, partido_rojo_nombre, anillo_rojo, peso_rojo,
         partido_verde_id, partido_verde_nombre, anillo_verde, peso_verde,
         anillo_ruedo, estado, abierta_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING *`,
      [
        evento.id,
        maxRow.max_num + 1,
        ronda ? parseInt(ronda, 10) : 1,
        maxRow.max_orden + 1,
        rojoId,
        rojoNombre,
        anillo_rojo ? String(anillo_rojo).trim() : '',
        peso_rojo ? parseInt(String(peso_rojo).replace(/\D/g, ''), 10) : null,
        verdeId,
        verdeNombre,
        anillo_verde ? String(anillo_verde).trim() : '',
        peso_verde ? parseInt(String(peso_verde).replace(/\D/g, ''), 10) : null,
        targetRing,
        estadoInicial,
        estadoInicial === 'abierta' ? new Date() : null
      ]
    );

    if (targetRing === 1) {
      await client.query(
        `UPDATE lb_eventos SET pelea_anillo1_id = $1, estado = 'en_curso' WHERE id = $2`,
        [created.id, evento.id]
      );
    } else {
      await client.query(
        `UPDATE lb_eventos SET pelea_anillo2_id = $1, modo_dos_anillos = TRUE, estado = 'en_curso' WHERE id = $2`,
        [created.id, evento.id]
      );
    }

    return created;
  });

  await broadcastEventState({
    lastAction: openImmediately ? 'pelea_rapida_abierta' : 'pelea_rapida_preparada',
    peleaId: pelea.id,
    anillo: targetRing,
  });

  res.status(201).json({
    success: true,
    data: pelea,
    mensaje: openImmediately
      ? `🟢 Pelea #${pelea.numero_pelea} (${pelea.partido_rojo_nombre} vs ${pelea.partido_verde_nombre}) en Anillo ${targetRing} con APUESTAS ABIERTAS y cintillo en vivo.`
      : `🏟️ Pelea #${pelea.numero_pelea} (${pelea.partido_rojo_nombre} vs ${pelea.partido_verde_nombre}) cargada en Anillo ${targetRing}.`
  });
}));

// POST /api/v1/live-betting/admin/usuarios/:id/vip — Configure VIP Role, Aval Limit, Direct VIP Balance, or Custody Settlement
router.post('/admin/usuarios/:id/vip', authenticateOperator, asyncHandler(async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  const {
    es_vip, rol_vip, limite_aval, aval_primario_id,
    monto_asignar, concepto, liquidar_custodia_monto
  } = req.body;

  const result = await db.transaction(async (client) => {
    const { rows: [u] } = await client.query(`SELECT * FROM lb_usuarios WHERE id = $1 FOR UPDATE`, [userId]);
    if (!u) throw Errors.notFound('Usuario');

    let nextEsVip = es_vip !== undefined ? Boolean(es_vip) : u.es_vip;
    let nextRolVip = rol_vip !== undefined ? String(rol_vip).trim().toLowerCase() : u.rol_vip;
    if (!['ninguno', 'primario', 'secundario'].includes(nextRolVip)) nextRolVip = 'ninguno';
    if (nextRolVip === 'primario' || nextRolVip === 'secundario') nextEsVip = true;
    if (!nextEsVip && rol_vip === undefined) nextRolVip = 'ninguno';

    const nextLimite = limite_aval !== undefined ? round2(Number(limite_aval)) : Number(u.limite_aval || 500000);
    const nextAvalId = aval_primario_id !== undefined ? (aval_primario_id ? parseInt(aval_primario_id, 10) : null) : u.aval_primario_id;

    let nuevoSaldo = Number(u.saldo);
    let nuevoSaldoCustodia = Number(u.saldo_custodia || 0);
    let msgExtra = '';

    // Privilege #1: Direct VIP Balance Assignment without bank receipt
    if (monto_asignar !== undefined && Number(monto_asignar) !== 0) {
      const delta = round2(Number(monto_asignar));
      if (nuevoSaldo + delta < 0) {
        throw Errors.badRequest('El saldo del usuario no puede quedar negativo.');
      }
      const saldoAnterior = nuevoSaldo;
      nuevoSaldo = round2(nuevoSaldo + delta);

      await client.query(
        `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, concepto)
         VALUES ($1, 'recarga', $2, $3, $4, $5)`,
        [
          userId,
          delta,
          saldoAnterior,
          nuevoSaldo,
          concepto || `Asignación Directa VIP sin comprobante (Operador #${req.lbOperator.folio})`
        ]
      );
      msgExtra = ` Se acreditaron $${delta.toLocaleString('es-MX')} MXN de saldo VIP directo.`;
    }

    // Custody settlement (when Primario settles cash in person with house/admin)
    if (liquidar_custodia_monto !== undefined && Number(liquidar_custodia_monto) !== 0) {
      const liq = round2(Number(liquidar_custodia_monto));
      nuevoSaldoCustodia = Math.max(0, round2(nuevoSaldoCustodia - liq));
      msgExtra += ` Se liquidaron $${liq.toLocaleString('es-MX')} MXN del Saldo en Custodia.`;
    }

    const { rows: [updated] } = await client.query(
      `UPDATE lb_usuarios
       SET es_vip = $1,
           rol_vip = $2,
           limite_aval = $3,
           aval_primario_id = $4,
           saldo = $5,
           saldo_custodia = $6
       WHERE id = $7
       RETURNING id, folio, username, nombre, telefono, rol, saldo, saldo_retenido, saldo_retiro_pendiente,
                 es_vip, rol_vip, aval_primario_id, saldo_custodia, limite_aval`,
      [nextEsVip, nextRolVip, nextLimite, nextAvalId, nuevoSaldo, nuevoSaldoCustodia, userId]
    );

    return { updated, msgExtra, assignedAmount: Number(monto_asignar || 0) };
  });

  sendToUser(DEFAULT_EVENT_CODE, userId, {
    type: 'user_update',
    reason: 'vip_updated',
    usuario: result.updated,
  });

  if (result.assignedAmount > 0 && result.updated.telefono) {
    const fmtMonto = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(result.assignedAmount);
    const fmtSaldo = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(result.updated.saldo));
    sendWhatsAppDirectMessage(
      result.updated.telefono,
      `👑 *ATENCIÓN EXCLUSIVA VIP — GENESISPRO*\n\n` +
      `Hola *${result.updated.nombre}* (Folio #${result.updated.folio}), se ha acreditado una asignación directa a tu cuenta VIP:\n\n` +
      `💰 *Monto Asignado:* ${fmtMonto} MXN\n` +
      `💵 *Saldo Disponible para Apostar:* ${fmtSaldo} MXN\n` +
      `📺 *Transmisión:* Ilimitada sin cortes\n\n` +
      `👉 *Entra directo al ruedo:* https://genesispro.vip/palenque/live`
    );
  }

  res.json({
    success: true,
    data: result.updated,
    mensaje: `👑 Configuración VIP actualizada para ${result.updated.nombre} (Folio #${result.updated.folio}).${result.msgExtra}`
  });
}));

// POST /api/v1/live-betting/admin/vip/invitacion — Generate 1-Use Nominal VIP Link bound strictly to guest cell phone
router.post('/admin/vip/invitacion', authenticateOperator, asyncHandler(async (req, res) => {
  const { primario_id, nombre_invitado, telefono_autorizado } = req.body;
  if (!primario_id || !nombre_invitado || !telefono_autorizado) {
    throw Errors.badRequest('Indica el VIP Primario, nombre del invitado y su celular a 10 dígitos');
  }

  const cleanPhone = String(telefono_autorizado).replace(/\D/g, '').slice(-10);
  if (cleanPhone.length !== 10) {
    throw Errors.badRequest('El número celular del referenciado debe tener exactamente 10 dígitos');
  }

  const { rows: [primario] } = await db.query(
    `SELECT id, folio, nombre, telefono, es_vip, rol_vip FROM lb_usuarios WHERE id = $1`,
    [parseInt(primario_id, 10)]
  );
  if (!primario) throw Errors.notFound('VIP Primario');

  // Ensure user is marked as primario if not already
  if (primario.rol_vip !== 'primario') {
    await db.query(`UPDATE lb_usuarios SET es_vip = TRUE, rol_vip = 'primario' WHERE id = $1`, [primario.id]);
  }

  const randCode = crypto.randomBytes(4).toString('hex').toUpperCase();
  const token = `INV_VIP_${primario.folio}_${randCode}`;

  const { rows: [invitacion] } = await db.query(
    `INSERT INTO lb_invitaciones_vip (codigo_token, primario_id, nombre_invitado, telefono_autorizado, expires_at)
     VALUES ($1, $2, $3, $4, NOW() + INTERVAL '48 hours')
     RETURNING *`,
    [token, primario.id, String(nombre_invitado).trim(), cleanPhone]
  );

  // Get active WhatsApp bot phone number if connected
  const evento = await getActiveEvent();
  const botPhone = String(evento?.whatsapp_cajero || '523333997054').replace(/\D/g, '');
  const waLink = `https://wa.me/${botPhone}?text=${encodeURIComponent(token)}`;

  res.status(201).json({
    success: true,
    data: {
      ...invitacion,
      primario_nombre: primario.nombre,
      primario_folio: primario.folio,
      waLink,
    },
    mensaje: `🔐 Link VIP de 1 solo uso generado para ${nombre_invitado} (Cel. autorizado: ${cleanPhone}).`
  });
}));

// POST /api/v1/live-betting/admin/vip/solicitar-custodia — Request or execute custody balance assignment from Primario to Secundario
router.post('/admin/vip/solicitar-custodia', authenticateOperator, asyncHandler(async (req, res) => {
  const { primario_id, secundario_id, monto, confirmar_directo, notas } = req.body;
  const montoNum = round2(Number(monto));
  if (!primario_id || !secundario_id || !montoNum || montoNum <= 0) {
    throw Errors.badRequest('Selecciona el VIP Primario, el Secundario y un monto válido mayor a $0');
  }

  const result = await db.transaction(async (client) => {
    const { rows: [primario] } = await client.query(`SELECT * FROM lb_usuarios WHERE id = $1 FOR UPDATE`, [parseInt(primario_id, 10)]);
    const { rows: [secundario] } = await client.query(`SELECT * FROM lb_usuarios WHERE id = $1 FOR UPDATE`, [parseInt(secundario_id, 10)]);
    if (!primario || !secundario) throw Errors.notFound('Usuario Primario o Secundario');

    const nuevaCustodia = round2(Number(primario.saldo_custodia || 0) + montoNum);
    const limiteAval = Number(primario.limite_aval || 500000);
    if (nuevaCustodia > limiteAval) {
      throw Errors.badRequest(`El monto excede el límite de aval autorizado para ${primario.nombre} ($${limiteAval.toLocaleString('es-MX')} MXN).`);
    }

    if (confirmar_directo) {
      const saldoSecAnt = Number(secundario.saldo);
      const saldoSecNuevo = round2(saldoSecAnt + montoNum);

      await client.query(`UPDATE lb_usuarios SET saldo = $1, es_vip = TRUE, rol_vip = CASE WHEN rol_vip = 'ninguno' THEN 'secundario' ELSE rol_vip END, aval_primario_id = COALESCE(aval_primario_id, $2) WHERE id = $3`, [saldoSecNuevo, primario.id, secundario.id]);
      await client.query(`UPDATE lb_usuarios SET saldo_custodia = $1, es_vip = TRUE, rol_vip = 'primario' WHERE id = $2`, [nuevaCustodia, primario.id]);

      const { rows: [solicitud] } = await client.query(
        `INSERT INTO lb_solicitudes_custodia_vip (primario_id, secundario_id, monto, estado, notas, confirmed_at)
         VALUES ($1, $2, $3, 'confirmada', $4, NOW())
         RETURNING *`,
        [primario.id, secundario.id, montoNum, notas || `Acreditación directa por mesa de control`]
      );

      await client.query(
        `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, concepto)
         VALUES ($1, 'recarga', $2, $3, $4, $5)`,
        [
          secundario.id,
          montoNum,
          saldoSecAnt,
          saldoSecNuevo,
          `Saldo VIP asignado bajo custodia de ${primario.nombre} (Folio #${primario.folio})`
        ]
      );

      return { modo: 'confirmada', solicitud, primario, secundario, saldoSecNuevo, nuevaCustodia };
    } else {
      const { rows: [solicitud] } = await client.query(
        `INSERT INTO lb_solicitudes_custodia_vip (primario_id, secundario_id, monto, estado, notas)
         VALUES ($1, $2, $3, 'pendiente', $4)
         RETURNING *`,
        [primario.id, secundario.id, montoNum, notas || 'Esperando confirmación de recibido del Secundario']
      );
      return { modo: 'pendiente', solicitud, primario, secundario };
    }
  });

  const fmtMonto = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(montoNum);
  if (result.modo === 'confirmada') {
    sendToUser(DEFAULT_EVENT_CODE, result.secundario.id, { type: 'user_update', reason: 'vip_custody_credited' });
    sendToUser(DEFAULT_EVENT_CODE, result.primario.id, { type: 'user_update', reason: 'vip_custody_updated' });

    if (result.secundario.telefono) {
      sendWhatsAppDirectMessage(
        result.secundario.telefono,
        `👑 *SALDO VIP ACREDITADO EN FIRME*\n\n` +
        `Hola *${result.secundario.nombre}* (Folio #${result.secundario.folio}):\n` +
        `Se han abonado *${fmtMonto} MXN* a tu cuenta bajo el aval y custodia de *${result.primario.nombre}* (Folio #${result.primario.folio}).\n\n` +
        `💵 *Nuevo Saldo Disponible:* $${result.saldoSecNuevo.toLocaleString('es-MX')} MXN\n` +
        `👉 *Juega en vivo aquí:* https://genesispro.vip/palenque/live`
      );
    }
    if (result.primario.telefono) {
      sendWhatsAppDirectMessage(
        result.primario.telefono,
        `🔐 *RESGUARDO EN CUSTODIA ACTUALIZADO*\n\n` +
        `Don *${result.primario.nombre}*, se acreditaron *${fmtMonto} MXN* a su referenciado *${result.secundario.nombre}* (Folio #${result.secundario.folio}).\n\n` +
        `🤝 *Su Saldo en Custodia de Red:* $${result.nuevaCustodia.toLocaleString('es-MX')} MXN\n` +
        `💼 *Su Saldo Propio de Apuesta:* $${Number(result.primario.saldo).toLocaleString('es-MX')} MXN`
      );
    }
  } else {
    sendToUser(DEFAULT_EVENT_CODE, result.secundario.id, { type: 'user_update', reason: 'vip_custody_pending' });
    if (result.secundario.telefono) {
      sendWhatsAppDirectMessage(
        result.secundario.telefono,
        `👑 *AUTORIZACIÓN DE SALDO VIP — GENESISPRO*\n\n` +
        `Hola *${result.secundario.nombre}* (Folio #${result.secundario.folio}):\n` +
        `Don *${result.primario.nombre}* solicita asignarte *${fmtMonto} MXN* de saldo para jugar hoy bajo su custodia.\n\n` +
        `👉 *Responde con la palabra ACEPTAR* en este chat para confirmar de recibido y acreditar los *${fmtMonto} MXN* al instante en tu cuenta.`
      );
    }
  }

  res.status(201).json({
    success: true,
    data: result.solicitud,
    mensaje: result.modo === 'confirmada'
      ? `✅ ${fmtMonto} acreditados al instante a ${result.secundario.nombre} y registrados en custodia de ${result.primario.nombre}.`
      : `📲 Solicitud enviada por WhatsApp a ${result.secundario.nombre}. En cuanto responda ACEPTAR se acreditará el saldo automáticamente.`
  });
}));

// POST /api/v1/live-betting/vip/aceptar-custodia — Secundario accepts pending custody balance assignment from Web UI
router.post('/vip/aceptar-custodia', authenticateBettor, asyncHandler(async (req, res) => {
  const userId = req.lbUser.id;
  const { solicitudId } = req.body;

  const result = await db.transaction(async (client) => {
    const { rows: [sol] } = await client.query(
      `SELECT * FROM lb_solicitudes_custodia_vip
       WHERE id = $1 AND secundario_id = $2 AND estado = 'pendiente'
       FOR UPDATE`,
      [parseInt(solicitudId, 10), userId]
    );
    if (!sol) throw Errors.badRequest('La solicitud de saldo ya fue procesada o no existe.');

    const { rows: [primario] } = await client.query(`SELECT * FROM lb_usuarios WHERE id = $1 FOR UPDATE`, [sol.primario_id]);
    const { rows: [secundario] } = await client.query(`SELECT * FROM lb_usuarios WHERE id = $1 FOR UPDATE`, [sol.secundario_id]);

    const montoNum = round2(Number(sol.monto));
    const saldoAnt = Number(secundario.saldo);
    const saldoNuevo = round2(saldoAnt + montoNum);
    const nuevaCustodia = round2(Number(primario.saldo_custodia || 0) + montoNum);

    await client.query(`UPDATE lb_usuarios SET saldo = $1 WHERE id = $2`, [saldoNuevo, secundario.id]);
    await client.query(`UPDATE lb_usuarios SET saldo_custodia = $1 WHERE id = $2`, [nuevaCustodia, primario.id]);
    await client.query(
      `UPDATE lb_solicitudes_custodia_vip SET estado = 'confirmada', confirmed_at = NOW() WHERE id = $1`,
      [sol.id]
    );

    await client.query(
      `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, concepto)
       VALUES ($1, 'recarga', $2, $3, $4, $5)`,
      [
        secundario.id,
        montoNum,
        saldoAnt,
        saldoNuevo,
        `Saldo VIP aceptado bajo custodia de ${primario.nombre} (Folio #${primario.folio})`
      ]
    );

    return { sol, primario, secundario, montoNum, saldoNuevo, nuevaCustodia };
  });

  sendToUser(DEFAULT_EVENT_CODE, result.secundario.id, { type: 'user_update', reason: 'vip_custody_accepted' });
  sendToUser(DEFAULT_EVENT_CODE, result.primario.id, { type: 'user_update', reason: 'vip_custody_accepted' });

  const fmtMonto = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(result.montoNum);
  if (result.primario.telefono) {
    sendWhatsAppDirectMessage(
      result.primario.telefono,
      `✅ *ASIGNACIÓN CONFIRMADA POR SU REFERENCIADO*\n\n` +
      `Don *${result.primario.nombre}*, su invitado *${result.secundario.nombre}* (Folio #${result.secundario.folio}) acaba de aceptar los *${fmtMonto} MXN*.\n\n` +
      `🤝 *Su Saldo Total en Custodia:* $${result.nuevaCustodia.toLocaleString('es-MX')} MXN\n` +
      `💼 *Su Saldo Propio de Apuesta:* $${Number(result.primario.saldo).toLocaleString('es-MX')} MXN`
    );
  }

  res.json({
    success: true,
    data: { saldo: result.saldoNuevo },
    mensaje: `¡Listo! Se acreditaron ${fmtMonto} MXN a tu saldo disponible.`
  });
}));

// POST /api/v1/live-betting/internal/vip-notify — Internal hook for WhatsApp Bot to trigger real-time WebSocket sync
router.post('/internal/vip-notify', asyncHandler(async (req, res) => {
  const { primarioId, secundarioId, reason } = req.body || {};
  if (primarioId) {
    sendToUser(DEFAULT_EVENT_CODE, Number(primarioId), { type: 'user_update', reason: reason || 'vip_bot_sync' });
  }
  if (secundarioId) {
    sendToUser(DEFAULT_EVENT_CODE, Number(secundarioId), { type: 'user_update', reason: reason || 'vip_bot_sync' });
  }
  await broadcastEventState({ lastAction: reason || 'vip_bot_sync' });
  res.json({ success: true });
}));

require('./liveSecurityRoutes')(router,{db,Errors,asyncHandler,authenticateOperator,authenticateBettor,verifyPassword,checkRateLimit,getClientIp,DEFAULT_EVENT_CODE});

require('./liveCashierRoutes')(router, { db, Errors, asyncHandler, authenticateOperator, ensureCashierSchema, hashPassword, verifyPassword, getClientIp, checkRateLimit, getActiveEvent, sendToUser, DEFAULT_EVENT_CODE, authenticateBettor, withdrawalWorkflow, enablePaymentWorker:process.env.LB_DISABLE_BACKGROUND_JOBS!=='1' });

module.exports = router;

