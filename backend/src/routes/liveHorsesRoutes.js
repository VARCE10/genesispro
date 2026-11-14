/**
 * GenesisPro Carreras — P2P Horse Racing (Carril / Parejeras) Betting Exchange Engine
 * 
 * Implements:
 * - Forma A Brokerage (10% house fee on net winnings ONLY; 100% refund on unmatched/empate)
 * - P2P Order Matching: Parejo (1:1) and Doy 80 vs Agarro 80 (10:8 ratio)
 * - Cuadras & Caballos management
 * - Photo-Finish resolution & Instant payouts to Unified GenesisPro Wallet
 */

'use strict';

const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const db = require('../config/database');
const { Errors, asyncHandler } = require('../middleware/errorHandler');
const logger = require('../config/logger');
const { broadcast, sendToUser } = require('../websocket');
const operatorAccess = require('../services/operatorAccess');

const DEFAULT_EVENT_CODE = 'CARRILES-LIVE';

function round2(num) {
  return Math.round((Number(num) + Number.EPSILON) * 100) / 100;
}

// ─── Authentication Middleware ───
const authenticateBettor = asyncHandler(async (req, res, next) => {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '') || req.cookies?.lb_session;
  if (!token) throw Errors.unauthorized('Inicia sesión con tu Folio para apostar en las carreras.');

  const { rows: [user] } = await db.query(
    `SELECT id, folio, username, nombre, telefono, rol, saldo, saldo_retenido, activo
     FROM lb_usuarios
     WHERE session_token = $1 LIMIT 1`,
    [token]
  );

  if (!user || !user.activo) {
    throw Errors.unauthorized('Sesión expirada o usuario suspendido.');
  }

  req.lbUser = user;
  next();
});

const authenticateOperator = asyncHandler(async (req, res, next) => {
  // Check cookie session
  let session;
  try {
    session = await operatorAccess.findSession(db, req, Errors);
  } catch (e) {}
  if (session) {
    if (!['admin', 'juez'].includes(session.rol)) {
      throw Errors.forbidden('Esta operación requiere una cuenta con rol de Juez o Administrador.');
    }
    req.lbOperator = session;
    return next();
  }

  // Check Bearer token or custom header
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : (req.headers['x-operator-token'] || req.headers['x-lb-token'] || '');

  if (token) {
    const { rows: [user] } = await db.query(
      `SELECT id, folio, username, nombre, rol, activo
       FROM lb_usuarios
       WHERE session_token = $1 LIMIT 1`,
      [token]
    );
    if (user?.activo && ['admin', 'juez'].includes(user.rol)) {
      req.lbOperator = user;
      return next();
    }
    if (user?.activo) {
      throw Errors.forbidden('Esta operación requiere una cuenta con rol de Juez o Administrador.');
    }
  }

  throw Errors.unauthorized('Inicia sesión como Juez u Operador para controlar las carreras.');
});

// Helper: Get active horse racing event
async function getActiveHorsesEvent() {
  const { rows: activeRows } = await db.query(
    `SELECT * FROM lb_eventos
     WHERE tipo_evento = 'carreras' AND (is_active = true OR estado = 'en_curso')
     ORDER BY id DESC LIMIT 1`
  );
  if (activeRows[0]) return activeRows[0];

  const { rows: schedRows } = await db.query(
    `SELECT * FROM lb_eventos
     WHERE tipo_evento = 'carreras' AND estado = 'programado'
     ORDER BY id DESC LIMIT 1`
  );
  if (schedRows[0]) return schedRows[0];

  const { rows: anyRows } = await db.query(
    `SELECT * FROM lb_eventos
     WHERE tipo_evento = 'carreras'
     ORDER BY id DESC LIMIT 1`
  );
  return anyRows[0] || null;
}

// Helper: Refund unmatched amounts for a race
async function devolverNoCazadasDeCarrera(client, carreraId, numeroCarrera) {
  const { rows: ordenesPendientes } = await client.query(
    `SELECT * FROM lb_carreras_ordenes
     WHERE carrera_id = $1 AND monto_pendiente > 0 AND estado IN ('abierta', 'parcial')
     FOR UPDATE`,
    [carreraId]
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
      `UPDATE lb_carreras_ordenes SET monto_pendiente = 0.00, estado = $1 WHERE id = $2`,
      [estadoOrden, ord.id]
    );

    await client.query(
      `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia)
       VALUES ($1, 'devolucion_carrera_no_cazada', $2, $3, $4, $5)`,
      [
        ord.usuario_id,
        devMonto,
        saldoAnt,
        saldoNuevo,
        `Devolución automática 100% no cazada — Carrera #${numeroCarrera}`
      ]
    );

    totalDevuelto = round2(totalDevuelto + devMonto);
    usuariosReembolsados.push(ord.usuario_id);
  }

  return { totalDevuelto, count: ordenesPendientes.length, usuariosReembolsados };
}

// ─── PUBLIC STATE ENDPOINT ───
// GET /api/v1/carreras/estado
router.get('/estado', asyncHandler(async (req, res) => {
  const evento = await getActiveHorsesEvent();
  if (!evento) {
    return res.json({
      success: true,
      data: {
        evento: null,
        carreraActiva: null,
        carreras: [],
        mensaje: 'No hay evento de carreras activo en este momento.'
      }
    });
  }

  // Active race (or next in queue)
  const { rows: [carreraActiva] } = await db.query(
    `SELECT c.*,
            c1.nombre AS caballo_1_nombre, c1.apodo AS caballo_1_apodo, c1.jinete AS caballo_1_jinete,
            c1.color_gualdrapa AS caballo_1_color, c1.foto_url AS caballo_1_foto,
            q1.nombre AS cuadra_1_nombre, q1.colores AS cuadra_1_colores,
            c2.nombre AS caballo_2_nombre, c2.apodo AS caballo_2_apodo, c2.jinete AS caballo_2_jinete,
            c2.color_gualdrapa AS caballo_2_color, c2.foto_url AS caballo_2_foto,
            q2.nombre AS cuadra_2_nombre, q2.colores AS cuadra_2_colores
     FROM lb_carreras c
     LEFT JOIN lb_caballos c1 ON c1.id = c.caballo_1_id
     LEFT JOIN lb_cuadras q1 ON q1.id = c1.cuadra_id
     LEFT JOIN lb_caballos c2 ON c2.id = c.caballo_2_id
     LEFT JOIN lb_cuadras q2 ON q2.id = c2.cuadra_id
     WHERE c.evento_id = $1 AND c.estado IN ('partideros', 'abierta', 'cerrada', 'en_carrera', 'foto_finish')
     ORDER BY c.orden_cola ASC, c.id ASC
     LIMIT 1`,
    [evento.id]
  );

  // If no active race, get next programada
  let carreraActual = carreraActiva;
  if (!carreraActual) {
    const { rows: [nextC] } = await db.query(
      `SELECT c.*,
              c1.nombre AS caballo_1_nombre, c1.apodo AS caballo_1_apodo, c1.jinete AS caballo_1_jinete,
              c1.color_gualdrapa AS caballo_1_color, c1.foto_url AS caballo_1_foto,
              q1.nombre AS cuadra_1_nombre, q1.colores AS cuadra_1_colores,
              c2.nombre AS caballo_2_nombre, c2.apodo AS caballo_2_apodo, c2.jinete AS caballo_2_jinete,
              c2.color_gualdrapa AS caballo_2_color, c2.foto_url AS caballo_2_foto,
              q2.nombre AS cuadra_2_nombre, q2.colores AS cuadra_2_colores
       FROM lb_carreras c
       LEFT JOIN lb_caballos c1 ON c1.id = c.caballo_1_id
       LEFT JOIN lb_cuadras q1 ON q1.id = c1.cuadra_id
       LEFT JOIN lb_caballos c2 ON c2.id = c.caballo_2_id
       LEFT JOIN lb_cuadras q2 ON q2.id = c2.cuadra_id
       WHERE c.evento_id = $1 AND c.estado = 'programada'
       ORDER BY c.orden_cola ASC, c.id ASC
       LIMIT 1`,
      [evento.id]
    );
    carreraActual = nextC || null;
  }

  // All races of the event for queue preview
  const { rows: carreras } = await db.query(
    `SELECT c.id, c.numero_carrera, c.nombre_carrera, c.distancia, c.ventaja_pactada, c.estado,
            c.ganador_caballo_id, c.foto_finish_url, c.tiempo_segundos,
            c1.nombre AS c1_nombre, q1.nombre AS q1_nombre,
            c2.nombre AS c2_nombre, q2.nombre AS q2_nombre
     FROM lb_carreras c
     LEFT JOIN lb_caballos c1 ON c1.id = c.caballo_1_id
     LEFT JOIN lb_cuadras q1 ON q1.id = c1.cuadra_id
     LEFT JOIN lb_caballos c2 ON c2.id = c.caballo_2_id
     LEFT JOIN lb_cuadras q2 ON q2.id = c2.cuadra_id
     WHERE c.evento_id = $1
     ORDER BY c.orden_cola ASC, c.id ASC`,
    [evento.id]
  );

  // Active bets summary if a race is active
  let bolsaCaballo1 = 0;
  let bolsaCaballo2 = 0;
  let cazadasTotal = 0;

  if (carreraActual) {
    const { rows: sumRows } = await db.query(
      `SELECT caballo_id, COALESCE(SUM(monto_total), 0) AS total
       FROM lb_carreras_ordenes
       WHERE carrera_id = $1 AND estado NOT IN ('cancelada', 'devuelta')
       GROUP BY caballo_id`,
      [carreraActual.id]
    );
    for (const r of sumRows) {
      if (Number(r.caballo_id) === Number(carreraActual.caballo_1_id)) bolsaCaballo1 = Number(r.total);
      if (Number(r.caballo_id) === Number(carreraActual.caballo_2_id)) bolsaCaballo2 = Number(r.total);
    }

    const { rows: [cazRes] } = await db.query(
      `SELECT COALESCE(SUM(monto_c1 + monto_c2), 0) AS total_cazado, COUNT(*) AS count
       FROM lb_carreras_cazadas
       WHERE carrera_id = $1 AND estado = 'activa'`,
      [carreraActual.id]
    );
    cazadasTotal = Number(cazRes?.total_cazado || 0);
  }

  res.json({
    success: true,
    data: {
      evento: {
        id: evento.id,
        nombre: evento.nombre,
        subtitulo: evento.subtitulo,
        stream_key: evento.stream_key,
        apuesta_minima: evento.apuesta_minima,
        comision_pct: evento.comision_pct,
        aviso_ticker: evento.aviso_ticker,
        banco_nombre: evento.banco_nombre,
        banco_clabe: evento.banco_clabe,
        banco_beneficiario: evento.banco_beneficiario,
        whatsapp_cajero: evento.whatsapp_cajero,
        whatsapp_grupo_url: evento.whatsapp_grupo_url
      },
      carreraActual,
      carreras,
      bolsa: {
        caballo1: round2(bolsaCaballo1),
        caballo2: round2(bolsaCaballo2),
        cazadoEnFirme: round2(cazadasTotal)
      }
    }
  });
}));

// ─── PLACE BET ENDPOINT (P2P MOTOR) ───
// POST /api/v1/carreras/ordenes
router.post('/ordenes', authenticateBettor, asyncHandler(async (req, res) => {
  const userId = req.lbUser.id;
  const { carreraId, caballoId, modalidad = 'parejo', monto } = req.body;

  const montoNum = round2(monto);
  if (isNaN(montoNum) || montoNum <= 0) {
    throw Errors.badRequest('Importe de apuesta inválido.');
  }

  const result = await db.transaction(async (client) => {
    // 1. Fetch and lock active event
    const evento = await getActiveHorsesEvent();
    if (!evento) throw Errors.badRequest('No hay un evento de carreras activo.');

    if (montoNum < Number(evento.apuesta_minima || 100)) {
      throw Errors.badRequest(`La apuesta mínima es de $${Number(evento.apuesta_minima).toLocaleString('es-MX')}`);
    }

    // 2. Fetch and lock race
    const { rows: [carrera] } = await client.query(
      `SELECT * FROM lb_carreras WHERE id = $1 AND evento_id = $2 FOR UPDATE`,
      [carreraId, evento.id]
    );
    if (!carrera) throw Errors.notFound('Carrera no encontrada.');
    if (carrera.estado !== 'abierta') {
      throw Errors.badRequest(`Las apuestas están CERRADAS: la Carrera #${carrera.numero_carrera} está en estatus ${carrera.estado.toUpperCase()}`);
    }

    const c1Id = Number(carrera.caballo_1_id);
    const c2Id = Number(carrera.caballo_2_id);
    const chosenCaballoId = Number(caballoId);

    if (chosenCaballoId !== c1Id && chosenCaballoId !== c2Id) {
      throw Errors.badRequest('El caballo seleccionado no participa en esta carrera parejera.');
    }

    // 3. Lock user balance
    const { rows: [user] } = await client.query(
      `SELECT * FROM lb_usuarios WHERE id = $1 FOR UPDATE`,
      [userId]
    );
    if (!user || !user.activo) throw Errors.forbidden('Usuario inactivo o suspendido.');

    const saldoActual = Number(user.saldo);
    if (saldoActual < montoNum) {
      throw Errors.badRequest(`Saldo insuficiente. Disponible: $${saldoActual.toLocaleString('es-MX')}; Requerido: $${montoNum.toLocaleString('es-MX')}.`);
    }

    // 4. Deduct saldo -> saldo_retenido
    const nuevoSaldo = round2(saldoActual - montoNum);
    const nuevoRetenido = round2(Number(user.saldo_retenido) + montoNum);

    await client.query(
      `UPDATE lb_usuarios SET saldo = $1, saldo_retenido = $2 WHERE id = $3`,
      [nuevoSaldo, nuevoRetenido, userId]
    );

    await client.query(
      `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia)
       VALUES ($1, 'retencion_apuesta_carrera', $2, $3, $4, $5)`,
      [
        userId,
        -montoNum,
        saldoActual,
        nuevoSaldo,
        `Apuesta Carrera #${carrera.numero_carrera} (${chosenCaballoId === c1Id ? 'Caballo 1' : 'Caballo 2'} - ${modalidad.toUpperCase()})`
      ]
    );

    // 5. Create Order
    const { rows: [miOrden] } = await client.query(
      `INSERT INTO lb_carreras_ordenes (evento_id, carrera_id, usuario_id, caballo_id, modalidad, monto_total, monto_cazado, monto_pendiente, estado)
       VALUES ($1, $2, $3, $4, $5, $6, 0.00, $6, 'abierta')
       RETURNING *`,
      [evento.id, carrera.id, userId, chosenCaballoId, modalidad, montoNum]
    );

    // 6. Match with counterpart FIFO
    const rivalCaballoId = chosenCaballoId === c1Id ? c2Id : c1Id;
    const modalidadRival = modalidad === 'parejo' ? 'parejo' : modalidad === 'doy80' ? 'agarro80' : 'doy80';

    const { rows: ordenesRivales } = await client.query(
      `SELECT * FROM lb_carreras_ordenes
       WHERE carrera_id = $1
         AND caballo_id = $2
         AND modalidad = $3
         AND estado IN ('abierta', 'parcial')
         AND monto_pendiente > 0
         AND usuario_id != $4
       ORDER BY created_at ASC, id ASC
       FOR UPDATE`,
      [carrera.id, rivalCaballoId, modalidadRival, userId]
    );

    let miPendiente = montoNum;
    let miCazado = 0;
    const cazadasCreadas = [];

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
        `UPDATE lb_carreras_ordenes
         SET monto_cazado = $1, monto_pendiente = $2, estado = $3
         WHERE id = $4`,
        [nuevoRivalCazado, Math.max(0, nuevoRivalPendiente), nuevoRivalEstado, rival.id]
      );

      const soyC1 = chosenCaballoId === c1Id;
      const { rows: [cazada] } = await client.query(
        `INSERT INTO lb_carreras_cazadas (
           evento_id, carrera_id, tipo_momio,
           orden_c1_id, usuario_c1_id, caballo_c1_id, monto_c1,
           orden_c2_id, usuario_c2_id, caballo_c2_id, monto_c2,
           estado
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'activa')
         RETURNING *`,
        [
          evento.id,
          carrera.id,
          tipoMomio,
          soyC1 ? miOrden.id : rival.id,
          soyC1 ? userId : rival.usuario_id,
          c1Id,
          soyC1 ? consumoMio : consumoRival,
          soyC1 ? rival.id : miOrden.id,
          soyC1 ? rival.usuario_id : userId,
          c2Id,
          soyC1 ? consumoRival : consumoMio,
        ]
      );

      cazadasCreadas.push(cazada);
    }

    const miEstadoFinal = miPendiente <= 0.009 ? 'cazada' : miCazado > 0 ? 'parcial' : 'abierta';
    const { rows: [ordenActualizada] } = await client.query(
      `UPDATE lb_carreras_ordenes
       SET monto_cazado = $1, monto_pendiente = $2, estado = $3
       WHERE id = $4
       RETURNING *`,
      [miCazado, Math.max(0, miPendiente), miEstadoFinal, miOrden.id]
    );

    return {
      orden: ordenActualizada,
      cazadas: cazadasCreadas,
      nuevoSaldo,
      nuevoRetenido
    };
  });

  broadcast('carreras', { type: 'carreras:apuesta', carreraId: carreraId });

  res.status(201).json({
    success: true,
    data: result,
    mensaje: result.cazadas.length > 0
      ? `¡Apuesta pactada y CAZADA en firme por $${Number(result.orden.monto_cazado).toLocaleString('es-MX')}!`
      : `Tu postura de $${montoNum.toLocaleString('es-MX')} está ABIERTA en bolsa esperando rival.`
  });
}));

// ─── CANCEL UNMATCHED BET ───
// POST /api/v1/carreras/ordenes/:id/cancelar
router.post('/ordenes/:id/cancelar', authenticateBettor, asyncHandler(async (req, res) => {
  const ordenId = parseInt(req.params.id, 10);
  const userId = req.lbUser.id;

  const result = await db.transaction(async (client) => {
    const { rows: [orden] } = await client.query(
      `SELECT * FROM lb_carreras_ordenes WHERE id = $1 AND usuario_id = $2 FOR UPDATE`,
      [ordenId, userId]
    );
    if (!orden) throw Errors.notFound('Orden no encontrada.');

    const { rows: [carrera] } = await client.query(
      `SELECT id, numero_carrera, estado FROM lb_carreras WHERE id = $1 FOR UPDATE`,
      [orden.carrera_id]
    );
    if (!carrera || carrera.estado !== 'abierta') {
      throw Errors.badRequest('Las apuestas ya están CERRADAS o la carrera ya arrancó.');
    }

    const montoPendiente = Number(orden.monto_pendiente);
    if (montoPendiente <= 0 || !['abierta', 'parcial'].includes(orden.estado)) {
      throw Errors.badRequest('Esta postura ya fue cazada en firme y no se puede cancelar.');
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
      `UPDATE lb_carreras_ordenes
       SET monto_pendiente = 0.00,
           monto_total = CASE WHEN $1 > 0 THEN $1 ELSE monto_total END,
           estado = $2
       WHERE id = $3 RETURNING *`,
      [montoCazado, nuevoEstado, ordenId]
    );

    await client.query(
      `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia)
       VALUES ($1, 'cancelacion_apuesta_carrera', $2, $3, $4, $5)`,
      [
        userId,
        montoPendiente,
        saldoAnterior,
        nuevoSaldo,
        `Cancelación saldo no cazado — Carrera #${carrera.numero_carrera}`
      ]
    );

    return { orden: ordenAct, nuevoSaldo, nuevoRetenido, devuelto: montoPendiente, carreraId: carrera.id };
  });

  broadcast('carreras', { type: 'carreras:apuesta', carreraId: result.carreraId });

  res.json({
    success: true,
    data: result,
    mensaje: `Se canceló tu postura pendiente y se reintegraron $${result.devuelto.toLocaleString('es-MX')} a tu saldo disponible.`
  });
}));

// ─── GET USER'S ACTIVE & MATCHED BETS ───
// GET /api/v1/carreras/mis-ordenes
router.get('/mis-ordenes', authenticateBettor, asyncHandler(async (req, res) => {
  const userId = req.lbUser.id;
  const carreraId = parseInt(req.query.carreraId, 10);

  let query = `
    SELECT o.id, o.carrera_id, o.usuario_id, o.caballo_id, o.modalidad,
           o.monto_total, o.monto_cazado, o.monto_pendiente, o.estado, o.created_at,
           c.nombre AS caballo_nombre, c.chaquetilla AS color_chaquetilla,
           cu.nombre AS cuadra_nombre,
           ca.numero_carrera, ca.distancia, ca.estado AS carrera_estado
    FROM lb_carreras_ordenes o
    JOIN lb_caballos c ON c.id = o.caballo_id
    JOIN lb_cuadras cu ON cu.id = c.cuadra_id
    JOIN lb_carreras ca ON ca.id = o.carrera_id
    WHERE o.usuario_id = $1
  `;
  const params = [userId];
  if (carreraId) {
    query += ` AND o.carrera_id = $2`;
    params.push(carreraId);
  }
  query += ` ORDER BY o.id DESC LIMIT 30`;

  const { rows: ordenes } = await db.query(query, params);

  // Also get matched details
  const { rows: cazadas } = await db.query(
    `SELECT cz.id, cz.carrera_id, cz.monto_c1, cz.monto_c2, cz.tipo_momio, cz.comision_casa, cz.created_at,
            u1.folio AS folio_1, u2.folio AS folio_2,
            c1.nombre AS caballo_1_nombre, c2.nombre AS caballo_2_nombre
     FROM lb_carreras_cazadas cz
     JOIN lb_usuarios u1 ON u1.id = cz.usuario_c1_id
     JOIN lb_usuarios u2 ON u2.id = cz.usuario_c2_id
     JOIN lb_caballos c1 ON c1.id = cz.caballo_c1_id
     JOIN lb_caballos c2 ON c2.id = cz.caballo_c2_id
     WHERE cz.usuario_c1_id = $1 OR cz.usuario_c2_id = $1
     ORDER BY cz.id DESC LIMIT 20`,
    [userId]
  );

  res.json({
    success: true,
    data: { ordenes, cazadas }
  });
}));

// ─── OPERATOR RACE STATE CONTROL ───

// POST /api/v1/carreras/admin/carreras/:id/partideros
router.post('/admin/carreras/:id/partideros', authenticateOperator, asyncHandler(async (req, res) => {
  const carreraId = parseInt(req.params.id, 10);
  const { rows: [c] } = await db.query(
    `UPDATE lb_carreras
     SET estado = 'partideros'
     WHERE id = $1 RETURNING *`,
    [carreraId]
  );
  if (!c) throw Errors.notFound('Carrera no encontrada.');

  broadcast('carreras', { type: 'carreras:estado_update', estado: 'partideros', carreraId });

  res.json({ success: true, data: c, mensaje: `Carrera #${c.numero_carrera}: Caballos entrando a partideros.` });
}));

// POST /api/v1/carreras/admin/carreras/:id/abrir
router.post('/admin/carreras/:id/abrir', authenticateOperator, asyncHandler(async (req, res) => {
  const carreraId = parseInt(req.params.id, 10);
  const { rows: [c] } = await db.query(
    `UPDATE lb_carreras
     SET estado = 'abierta'
     WHERE id = $1 RETURNING *`,
    [carreraId]
  );
  if (!c) throw Errors.notFound('Carrera no encontrada.');

  broadcast('carreras', { type: 'carreras:estado_update', estado: 'abierta', carreraId });

  res.json({ success: true, data: c, mensaje: `Carrera #${c.numero_carrera}: ¡APUESTAS ABIERTAS!` });
}));

// POST /api/v1/carreras/admin/carreras/:id/cerrar — ¡Arrancan!
router.post('/admin/carreras/:id/cerrar', authenticateOperator, asyncHandler(async (req, res) => {
  const carreraId = parseInt(req.params.id, 10);
  const result = await db.transaction(async (client) => {
    const { rows: [c] } = await client.query(
      `SELECT * FROM lb_carreras WHERE id = $1 FOR UPDATE`,
      [carreraId]
    );
    if (!c) throw Errors.notFound('Carrera no encontrada.');

    // Devolver todas las órdenes no cazadas al dar la voz de arranque
    const devoluciones = await devolverNoCazadasDeCarrera(client, carreraId, c.numero_carrera);

    const { rows: [updated] } = await client.query(
      `UPDATE lb_carreras
       SET estado = 'en_carrera',
           cronometro_estado = 'corriendo',
           cronometro_iniciado_at = NOW()
       WHERE id = $1 RETURNING *`,
      [carreraId]
    );

    return { carrera: updated, devoluciones };
  });

  broadcast('carreras', { type: 'carreras:arrancan', estado: 'en_carrera', carreraId });

  res.json({
    success: true,
    data: result.carrera,
    mensaje: `¡ARRANCAN! Puertas abiertas. Apuestas cerradas y $${result.devoluciones.totalDevuelto.toLocaleString('es-MX')} no cazados devueltos a los apostadores.`
  });
}));

// POST /api/v1/carreras/admin/carreras/:id/foto-finish
router.post('/admin/carreras/:id/foto-finish', authenticateOperator, asyncHandler(async (req, res) => {
  const carreraId = parseInt(req.params.id, 10);
  const { fotoFinishUrl, tiempoSegundos } = req.body;

  const { rows: [c] } = await db.query(
    `UPDATE lb_carreras
     SET estado = 'foto_finish',
         foto_finish_url = COALESCE($2, foto_finish_url),
         tiempo_segundos = COALESCE($3, tiempo_segundos),
         cronometro_estado = 'detenido'
     WHERE id = $1 RETURNING *`,
    [carreraId, fotoFinishUrl || null, tiempoSegundos ? Number(tiempoSegundos) : null]
  );
  if (!c) throw Errors.notFound('Carrera no encontrada.');

  broadcast('carreras', { type: 'carreras:foto_finish', estado: 'foto_finish', carreraId, fotoFinishUrl: c.foto_finish_url });

  res.json({ success: true, data: c, mensaje: `Llegada cerrada: FOTO FINISH en revisión oficial de meta.` });
}));

// POST /api/v1/carreras/admin/carreras/:id/liquidar
router.post('/admin/carreras/:id/liquidar', authenticateOperator, asyncHandler(async (req, res) => {
  const carreraId = parseInt(req.params.id, 10);
  const { ganadorCaballoId, esEmpate = false, fotoFinishUrl, tiempoOficial } = req.body;

  const result = await db.transaction(async (client) => {
    const { rows: [carrera] } = await client.query(
      `SELECT * FROM lb_carreras WHERE id = $1 FOR UPDATE`,
      [carreraId]
    );
    if (!carrera) throw Errors.notFound('Carrera');
    if (carrera.estado === 'finalizada') {
      throw Errors.badRequest('Esta carrera ya fue liquidada.');
    }

    const { rows: [evento] } = await client.query(`SELECT * FROM lb_eventos WHERE id = $1`, [carrera.evento_id]);
    const comisionPct = Number(evento?.comision_pct || 10.0);

    // Devolver no cazadas de seguridad
    await devolverNoCazadasDeCarrera(client, carreraId, carrera.numero_carrera);

    // Fetch active matched bets
    const { rows: cazadasActivas } = await client.query(
      `SELECT * FROM lb_carreras_cazadas WHERE carrera_id = $1 AND estado = 'activa' FOR UPDATE`,
      [carreraId]
    );

    const c1Id = Number(carrera.caballo_1_id);
    const c2Id = Number(carrera.caballo_2_id);
    const ganadorId = Number(ganadorCaballoId);

    let totalPagado = 0;
    let totalComision = 0;

    for (const caz of cazadasActivas) {
      const montoC1 = Number(caz.monto_c1);
      const montoC2 = Number(caz.monto_c2);

      // Release saldo_retenido for both sides
      await client.query(
        `UPDATE lb_usuarios SET saldo_retenido = GREATEST(0, saldo_retenido - $1) WHERE id = $2`,
        [montoC1, caz.usuario_c1_id]
      );
      await client.query(
        `UPDATE lb_usuarios SET saldo_retenido = GREATEST(0, saldo_retenido - $1) WHERE id = $2`,
        [montoC2, caz.usuario_c2_id]
      );

      if (!esEmpate && (ganadorId === c1Id || ganadorId === c2Id)) {
        const ganaC1 = ganadorId === c1Id;
        const ganadorUserId = ganaC1 ? caz.usuario_c1_id : caz.usuario_c2_id;
        const stakeGanador = ganaC1 ? montoC1 : montoC2;
        const gananciaBruta = ganaC1 ? montoC2 : montoC1;

        // FORMA A: 10% brokerage ONLY on net winnings
        const comisionCasa = round2(gananciaBruta * (comisionPct / 100));
        const gananciaNeta = round2(gananciaBruta - comisionCasa);
        const pagoTotal = round2(stakeGanador + gananciaNeta);

        const { rows: [uGanador] } = await client.query(
          `SELECT saldo FROM lb_usuarios WHERE id = $1 FOR UPDATE`,
          [ganadorUserId]
        );
        const saldoAnt = Number(uGanador.saldo);
        const saldoNuevo = round2(saldoAnt + pagoTotal);

        await client.query(`UPDATE lb_usuarios SET saldo = $1 WHERE id = $2`, [saldoNuevo, ganadorUserId]);

        await client.query(
          `UPDATE lb_carreras_cazadas
           SET estado = $1,
               ganador_usuario_id = $2,
               pago_bruto = $3,
               comision_casa = $4,
               pago_neto_ganador = $5,
               ganancia_neta_ganador = $6,
               settled_at = NOW()
           WHERE id = $7`,
          [ganaC1 ? 'gana_c1' : 'gana_c2', ganadorUserId, round2(stakeGanador + gananciaBruta), comisionCasa, pagoTotal, gananciaNeta, caz.id]
        );

        await client.query(
          `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia)
           VALUES ($1, 'pago_ganancia_carrera', $2, $3, $4, $5)`,
          [
            ganadorUserId,
            pagoTotal,
            saldoAnt,
            saldoNuevo,
            `Premio Carrera #${carrera.numero_carrera} — GANADOR OFICIAL (Postura $${stakeGanador.toLocaleString('es-MX')} + Ganancia Neta $${gananciaNeta.toLocaleString('es-MX')})`
          ]
        );

        totalPagado = round2(totalPagado + pagoTotal);
        totalComision = round2(totalComision + comisionCasa);
      } else {
        // EMPATE / TABLA: 100% refund, 0% commission
        for (const side of [
          { uid: caz.usuario_c1_id, monto: montoC1 },
          { uid: caz.usuario_c2_id, monto: montoC2 }
        ]) {
          const { rows: [uSide] } = await client.query(
            `SELECT saldo FROM lb_usuarios WHERE id = $1 FOR UPDATE`,
            [side.uid]
          );
          const sAnt = Number(uSide.saldo);
          const sNuevo = round2(sAnt + side.monto);

          await client.query(`UPDATE lb_usuarios SET saldo = $1 WHERE id = $2`, [sNuevo, side.uid]);
          await client.query(
            `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia)
             VALUES ($1, 'reembolso_carrera_empate', $2, $3, $4, $5)`,
            [
              side.uid,
              side.monto,
              sAnt,
              sNuevo,
              `Devolución 100% por Empate / Dead-Heat — Carrera #${carrera.numero_carrera}`
            ]
          );
        }

        await client.query(
          `UPDATE lb_carreras_cazadas
           SET estado = 'empate',
               pago_bruto = $1,
               comision_casa = 0.00,
               pago_neto_ganador = 0.00,
               ganancia_neta_ganador = 0.00,
               settled_at = NOW()
           WHERE id = $2`,
          [round2(montoC1 + montoC2), caz.id]
        );
      }
    }

    // Mark matched orders as 'liquidada'
    await client.query(
      `UPDATE lb_carreras_ordenes SET estado = 'liquidada' WHERE carrera_id = $1 AND monto_cazado > 0`,
      [carreraId]
    );

    // Finalize race record
    const { rows: [finalizada] } = await client.query(
      `UPDATE lb_carreras
       SET estado = 'finalizada',
           ganador_caballo_id = $2,
           foto_finish_url = COALESCE($3, foto_finish_url),
           tiempo_segundos = COALESCE($4, tiempo_segundos),
           cronometro_estado = 'detenido'
       WHERE id = $1 RETURNING *`,
      [carreraId, esEmpate ? null : ganadorId, fotoFinishUrl || null, tiempoOficial ? Number(tiempoOficial) : null]
    );

    return { carrera: finalizada, totalPagado, totalComision };
  });

  broadcast('carreras', {
    type: 'carreras:liquidada',
    estado: 'finalizada',
    carreraId: result.carrera.id,
    ganadorCaballoId: result.carrera.ganador_caballo_id
  });

  res.json({
    success: true,
    data: result.carrera,
    mensaje: `Carrera #${result.carrera.numero_carrera} liquidada oficialmente. Pagados $${result.totalPagado.toLocaleString('es-MX')} a ganadores.`
  });
}));

// GET /api/v1/carreras/admin/catalogo
router.get('/admin/catalogo', authenticateOperator, asyncHandler(async (req, res) => {
  const { rows: cuadras } = await db.query(
    `SELECT * FROM lb_cuadras WHERE activo = true ORDER BY nombre ASC`
  );
  const { rows: caballos } = await db.query(
    `SELECT c.*, q.nombre AS cuadra_nombre
     FROM lb_caballos c
     JOIN lb_cuadras q ON q.id = c.cuadra_id
     WHERE c.activo = true
     ORDER BY c.nombre ASC`
  );
  res.json({ success: true, data: { cuadras, caballos } });
}));

// POST /api/v1/carreras/admin/cuadras/crear
router.post('/admin/cuadras/crear', authenticateOperator, asyncHandler(async (req, res) => {
  const { nombre, propietario = '', colores = '', ciudad = '' } = req.body;
  if (!nombre || !nombre.trim()) throw Errors.badRequest('El nombre de la cuadra es obligatorio.');

  const { rows: [cuadra] } = await db.query(
    `INSERT INTO lb_cuadras (nombre, propietario, colores, ciudad)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [nombre.trim(), propietario.trim(), colores.trim(), ciudad.trim()]
  );
  res.json({ success: true, data: cuadra, mensaje: `Cuadra "${cuadra.nombre}" registrada correctamente.` });
}));

// POST /api/v1/carreras/admin/caballos/crear
router.post('/admin/caballos/crear', authenticateOperator, asyncHandler(async (req, res) => {
  const { cuadraId, nombre, apodo = '', jinete = '', chaquetilla = '', colorGualdrapa = '' } = req.body;
  if (!cuadraId) throw Errors.badRequest('Selecciona la cuadra del caballo.');
  if (!nombre || !nombre.trim()) throw Errors.badRequest('El nombre del caballo es obligatorio.');

  const { rows: [caballo] } = await db.query(
    `INSERT INTO lb_caballos (cuadra_id, nombre, apodo, jinete, chaquetilla, color_gualdrapa)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [parseInt(cuadraId, 10), nombre.trim(), apodo.trim(), jinete.trim(), chaquetilla.trim(), colorGualdrapa.trim()]
  );
  res.json({ success: true, data: caballo, mensaje: `Caballo "${caballo.nombre}" registrado correctamente.` });
}));

// POST /api/v1/carreras/admin/carreras/crear
router.post('/admin/carreras/crear', authenticateOperator, asyncHandler(async (req, res) => {
  const evento = await getActiveHorsesEvent();
  if (!evento) throw Errors.badRequest('No hay un evento de carreras activo para programar.');

  const {
    numeroCarrera,
    nombreCarrera = 'Carrera Parejera',
    distancia = '250 Varas',
    ventajaPactada = 'Parejo',
    caballo1Id,
    caballo2Id
  } = req.body;

  if (!caballo1Id || !caballo2Id) throw Errors.badRequest('Debes seleccionar ambos caballos para la carrera parejera.');
  if (parseInt(caballo1Id, 10) === parseInt(caballo2Id, 10)) throw Errors.badRequest('Los caballos participantes deben ser diferentes.');

  const { rows: [nextOrder] } = await db.query(
    `SELECT COALESCE(MAX(orden_cola), 0) + 1 AS next_order, COALESCE(MAX(numero_carrera), 0) + 1 AS next_num
     FROM lb_carreras WHERE evento_id = $1`,
    [evento.id]
  );

  const num = numeroCarrera ? parseInt(numeroCarrera, 10) : nextOrder.next_num;

  const { rows: [carrera] } = await db.query(
    `INSERT INTO lb_carreras (
       evento_id, numero_carrera, nombre_carrera, distancia, ventaja_pactada,
       caballo_1_id, caballo_2_id, estado, orden_cola
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'programada', $8)
     RETURNING *`,
    [
      evento.id,
      num,
      nombreCarrera.trim(),
      distancia.trim(),
      ventajaPactada.trim(),
      parseInt(caballo1Id, 10),
      parseInt(caballo2Id, 10),
      nextOrder.next_order
    ]
  );

  broadcast('carreras', { type: 'carreras:estado_update', estado: 'programada', carreraId: carrera.id });

  res.json({ success: true, data: carrera, mensaje: `Carrera #${carrera.numero_carrera} programada con éxito.` });
}));

// POST /api/v1/carreras/admin/carreras/:id/activar
router.post('/admin/carreras/:id/activar', authenticateOperator, asyncHandler(async (req, res) => {
  const carreraId = parseInt(req.params.id, 10);
  const { rows: [c] } = await db.query(
    `UPDATE lb_carreras
     SET orden_cola = (SELECT MIN(orden_cola) - 1 FROM lb_carreras WHERE evento_id = (SELECT evento_id FROM lb_carreras WHERE id = $1)),
         estado = CASE WHEN estado IN ('finalizada', 'cancelada') THEN estado ELSE 'programada' END
     WHERE id = $1 RETURNING *`,
    [carreraId]
  );
  if (!c) throw Errors.notFound('Carrera no encontrada.');

  broadcast('carreras', { type: 'carreras:estado_update', estado: c.estado, carreraId: c.id });

  res.json({ success: true, data: c, mensaje: `Carrera #${c.numero_carrera} activada en pista.` });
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

// GET /api/v1/carreras/admin/resumen
router.get('/admin/resumen', authenticateOperator, asyncHandler(async (req, res) => {
  const evento = await getActiveHorsesEvent();
  if (!evento) return res.json({ success: true, data: { evento: null, carrera: null } });

  const activeOmeStreams = await getActiveOmeStreams();

  const { rows: [carrera] } = await db.query(
    `SELECT c.*,
            c1.nombre AS c1_nombre, c1.jinete AS c1_jinete, q1.nombre AS q1_nombre,
            c2.nombre AS c2_nombre, c2.jinete AS c2_jinete, q2.nombre AS q2_nombre
     FROM lb_carreras c
     LEFT JOIN lb_caballos c1 ON c1.id = c.caballo_1_id
     LEFT JOIN lb_cuadras q1 ON q1.id = c1.cuadra_id
     LEFT JOIN lb_caballos c2 ON c2.id = c.caballo_2_id
     LEFT JOIN lb_cuadras q2 ON q2.id = c2.cuadra_id
     WHERE c.evento_id = $1 AND c.estado IN ('abierta', 'partideros', 'en_carrera', 'foto_finish')
     ORDER BY c.orden_cola ASC, c.id ASC LIMIT 1`,
    [evento.id]
  );

  let cazadas = [];
  let ordenes = [];
  let bolsa = { c1: 0, c2: 0, cazado: 0 };

  if (carrera) {
    const { rows: cz } = await db.query(
      `SELECT cz.*, u1.folio AS folio_1, u2.folio AS folio_2,
              c1.nombre AS c1_nombre, c2.nombre AS c2_nombre
       FROM lb_carreras_cazadas cz
       JOIN lb_usuarios u1 ON u1.id = cz.usuario_c1_id
       JOIN lb_usuarios u2 ON u2.id = cz.usuario_c2_id
       JOIN lb_caballos c1 ON c1.id = cz.caballo_c1_id
       JOIN lb_caballos c2 ON c2.id = cz.caballo_c2_id
       WHERE cz.carrera_id = $1
       ORDER BY cz.id DESC LIMIT 50`,
      [carrera.id]
    );
    cazadas = cz;

    const { rows: ord } = await db.query(
      `SELECT o.*, u.folio, c.nombre AS caballo_nombre
       FROM lb_carreras_ordenes o
       JOIN lb_usuarios u ON u.id = o.usuario_id
       JOIN lb_caballos c ON c.id = o.caballo_id
       WHERE o.carrera_id = $1 AND o.monto_pendiente > 0 AND o.estado = 'abierta'
       ORDER BY o.id DESC LIMIT 50`,
      [carrera.id]
    );
    ordenes = ord;

    for (const item of cz) {
      bolsa.cazado += Number(item.monto_c1) + Number(item.monto_c2);
    }
  }

  res.json({
    success: true,
    data: {
      evento,
      carreraActual: carrera || null,
      bolsa,
      cazadas,
      ordenes,
      activeOmeStreams
    }
  });
}));

// POST /api/v1/carreras/admin/upload-foto-finish
router.post('/admin/upload-foto-finish', authenticateOperator, asyncHandler(async (req, res) => {
  const { carreraId, imageBase64 } = req.body;
  if (!carreraId) throw Errors.badRequest('carreraId es requerido.');
  if (!imageBase64) throw Errors.badRequest('imageBase64 es requerido.');

  const matches = imageBase64.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
  const ext = matches ? (matches[1].includes('png') ? 'png' : 'jpg') : 'jpg';
  const data = matches ? matches[2] : imageBase64;
  const buffer = Buffer.from(data, 'base64');

  const filename = `foto-finish-carrera-${carreraId}-${Date.now()}.${ext}`;
  const filepath = `/opt/genesispro/dashboard/carreras/uploads/${filename}`;
  const fs = require('fs');
  fs.writeFileSync(filepath, buffer);

  const publicUrl = `/carreras/uploads/${filename}`;

  await db.query(
    `UPDATE lb_carreras SET foto_finish_url = $1 WHERE id = $2`,
    [publicUrl, parseInt(carreraId, 10)]
  );

  broadcast('carreras', { type: 'carreras:foto_finish', estado: 'foto_finish', carreraId: parseInt(carreraId, 10), fotoFinishUrl: publicUrl });

  res.json({
    success: true,
    data: { url: publicUrl },
    mensaje: 'Fotografía de llegada Photo-Finish guardada y transmitida a los apostadores.'
  });
}));

module.exports = router;
