/**
 * GenesisPro — Semillas Routes
 * Virtual currency betting system for live events
 */

const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const db = require('../config/database');
const { authenticateJWT } = require('../middleware/auth');
const { Errors, asyncHandler } = require('../middleware/errorHandler');
const logger = require('../config/logger');
const { broadcast } = require('../websocket');

// ─── Helper: broadcast pool update ───
async function broadcastPool(eventoId, peleaId) {
  const { rows: [pool] } = await db.query(
    `SELECT id, total_verde, total_rojo, estado FROM semillas_pool WHERE pelea_id = $1`,
    [peleaId]
  );
  if (pool) {
    broadcast(eventoId, {
      type: 'pool_update',
      peleaId,
      totalVerde: Number(pool.total_verde),
      totalRojo: Number(pool.total_rojo),
      estado: pool.estado,
    });
  }
}

// ════════════════════════════════════════════════════════════
// CONFIGURACION — Empresario/Admin
// ════════════════════════════════════════════════════════════

// POST /semillas/config — Inicializar semillas para un evento
router.post('/config', authenticateJWT, asyncHandler(async (req, res) => {
  const { eventoId, semillasEmitidas, comisionTotalPct, comisionEmpresarioPct, comisionGenesisProPct, apuestaMinima, apuestaMaxima } = req.body;
  if (!eventoId) throw Errors.badRequest('eventoId requerido');

  // Verify user is organizer
  const { rows: [evento] } = await db.query(
    `SELECT id FROM eventos_palenque WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL`,
    [eventoId, req.userId]
  );
  if (!evento) throw Errors.forbidden('No eres el organizador de este evento');

  const { rows: [config] } = await db.query(
    `INSERT INTO semillas_config (evento_id, semillas_emitidas, comision_total_pct, comision_empresario_pct, comision_genesispro_pct, apuesta_minima, apuesta_maxima)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (evento_id) DO UPDATE SET
       semillas_emitidas = EXCLUDED.semillas_emitidas,
       comision_total_pct = EXCLUDED.comision_total_pct,
       comision_empresario_pct = EXCLUDED.comision_empresario_pct,
       comision_genesispro_pct = EXCLUDED.comision_genesispro_pct,
       apuesta_minima = EXCLUDED.apuesta_minima,
       apuesta_maxima = EXCLUDED.apuesta_maxima,
       updated_at = NOW()
     RETURNING *`,
    [
      eventoId,
      semillasEmitidas || 0,
      comisionTotalPct || 10,
      comisionEmpresarioPct || 7,
      comisionGenesisProPct || 3,
      apuestaMinima || null,
      apuestaMaxima || null,
    ]
  );

  res.json({ success: true, data: config });
}));

// GET /semillas/config/:eventoId
router.get('/config/:eventoId', asyncHandler(async (req, res) => {
  const { rows: [config] } = await db.query(
    `SELECT * FROM semillas_config WHERE evento_id = $1`,
    [req.params.eventoId]
  );
  res.json({ success: true, data: config || null });
}));

// ════════════════════════════════════════════════════════════
// WALLETS — Distribucion de semillas
// ════════════════════════════════════════════════════════════

// POST /semillas/wallet — Crear wallet para un usuario en un evento
router.post('/wallet', asyncHandler(async (req, res) => {
  const { eventoId, nombre, tokenId, usuarioId } = req.body;
  if (!eventoId) throw Errors.badRequest('eventoId requerido');
  if (!nombre) throw Errors.badRequest('nombre requerido');
  if (!tokenId && !usuarioId) throw Errors.badRequest('tokenId o usuarioId requerido');

  const { rows: [wallet] } = await db.query(
    `INSERT INTO semillas_wallet (evento_id, usuario_id, token_id, nombre)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [eventoId, usuarioId || null, tokenId || null, nombre]
  );

  if (!wallet) {
    // Already exists — fetch it
    const q = usuarioId
      ? `SELECT * FROM semillas_wallet WHERE evento_id = $1 AND usuario_id = $2`
      : `SELECT * FROM semillas_wallet WHERE evento_id = $1 AND token_id = $2`;
    const { rows: [existing] } = await db.query(q, [eventoId, usuarioId || tokenId]);
    return res.json({ success: true, data: existing });
  }

  res.json({ success: true, data: wallet });
}));

// GET /semillas/wallet/:eventoId/:walletId — Get wallet balance
router.get('/wallet/:eventoId/:walletId', asyncHandler(async (req, res) => {
  const { rows: [wallet] } = await db.query(
    `SELECT * FROM semillas_wallet WHERE id = $1 AND evento_id = $2`,
    [req.params.walletId, req.params.eventoId]
  );
  if (!wallet) throw Errors.notFound('Wallet no encontrada');
  res.json({ success: true, data: wallet });
}));

// GET /semillas/wallet-by-token/:eventoId/:tokenId — Get wallet by token
router.get('/wallet-by-token/:eventoId/:tokenId', asyncHandler(async (req, res) => {
  const { rows: [wallet] } = await db.query(
    `SELECT * FROM semillas_wallet WHERE evento_id = $1 AND token_id = $2`,
    [req.params.eventoId, req.params.tokenId]
  );
  res.json({ success: true, data: wallet || null });
}));

// POST /semillas/distribuir — Empresario distribuye semillas a un wallet
router.post('/distribuir', authenticateJWT, asyncHandler(async (req, res) => {
  const { eventoId, walletId, monto } = req.body;
  if (!eventoId || !walletId || !monto || monto <= 0) {
    throw Errors.badRequest('eventoId, walletId y monto positivo requeridos');
  }

  // Verify organizer
  const { rows: [evento] } = await db.query(
    `SELECT id FROM eventos_palenque WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL`,
    [eventoId, req.userId]
  );
  if (!evento) throw Errors.forbidden('No eres el organizador');

  const client = await db.getClient();
  try {
    await client.query('BEGIN');

    // Update wallet balance
    const { rows: [wallet] } = await client.query(
      `UPDATE semillas_wallet SET balance = balance + $1, total_depositado = total_depositado + $1, updated_at = NOW()
       WHERE id = $2 AND evento_id = $3
       RETURNING *`,
      [monto, walletId, eventoId]
    );
    if (!wallet) throw Errors.notFound('Wallet no encontrada');

    // Update config distributed count
    await client.query(
      `UPDATE semillas_config SET semillas_distribuidas = semillas_distribuidas + $1, updated_at = NOW()
       WHERE evento_id = $2`,
      [monto, eventoId]
    );

    // Log transaction
    await client.query(
      `INSERT INTO semillas_tx (evento_id, wallet_id, tipo, monto, balance_despues, descripcion)
       VALUES ($1, $2, 'distribucion', $3, $4, $5)`,
      [eventoId, walletId, monto, wallet.balance, `Distribucion de ${monto} semillas`]
    );

    await client.query('COMMIT');

    broadcast(eventoId, { type: 'wallet_update', walletId, balance: Number(wallet.balance) });

    res.json({ success: true, data: wallet });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

// POST /semillas/retirar — Empresario retira semillas de un wallet
router.post('/retirar', authenticateJWT, asyncHandler(async (req, res) => {
  const { eventoId, walletId, monto } = req.body;
  if (!eventoId || !walletId || !monto || monto <= 0) {
    throw Errors.badRequest('eventoId, walletId y monto positivo requeridos');
  }

  const { rows: [evento] } = await db.query(
    `SELECT id FROM eventos_palenque WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL`,
    [eventoId, req.userId]
  );
  if (!evento) throw Errors.forbidden('No eres el organizador');

  const client = await db.getClient();
  try {
    await client.query('BEGIN');

    const { rows: [wallet] } = await client.query(
      `UPDATE semillas_wallet SET balance = balance - $1, total_retirado = total_retirado + $1, updated_at = NOW()
       WHERE id = $2 AND evento_id = $3 AND balance >= $1
       RETURNING *`,
      [monto, walletId, eventoId]
    );
    if (!wallet) throw Errors.badRequest('Balance insuficiente o wallet no encontrada');

    await client.query(
      `INSERT INTO semillas_tx (evento_id, wallet_id, tipo, monto, balance_despues, descripcion)
       VALUES ($1, $2, 'retiro', $3, $4, $5)`,
      [eventoId, walletId, monto, wallet.balance, `Retiro de ${monto} semillas`]
    );

    await client.query('COMMIT');

    broadcast(eventoId, { type: 'wallet_update', walletId, balance: Number(wallet.balance) });

    res.json({ success: true, data: wallet });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

// GET /semillas/wallets/:eventoId — Listar todos los wallets de un evento (empresario)
router.get('/wallets/:eventoId', authenticateJWT, asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    `SELECT id, nombre, balance, total_depositado, total_retirado, total_apostado, total_ganado, usuario_id, token_id, created_at
     FROM semillas_wallet WHERE evento_id = $1 AND activo = true
     ORDER BY nombre ASC`,
    [req.params.eventoId]
  );
  res.json({ success: true, data: rows });
}));

// ════════════════════════════════════════════════════════════
// POOLS — Operador abre/cierra apuestas
// ════════════════════════════════════════════════════════════

// POST /semillas/pool/abrir — Abrir apuestas para una pelea
router.post('/pool/abrir', authenticateJWT, asyncHandler(async (req, res) => {
  const { eventoId, peleaId } = req.body;
  if (!eventoId || !peleaId) throw Errors.badRequest('eventoId y peleaId requeridos');

  // Operador de apuestas no es FK a usuarios — pasar null
  const abiertaPor = req.operadorApuestas ? null : req.userId;

  const { rows: [pool] } = await db.query(
    `INSERT INTO semillas_pool (evento_id, pelea_id, estado, abierta_por, abierta_at)
     VALUES ($1, $2, 'abierta', $3, NOW())
     ON CONFLICT (pelea_id) DO UPDATE SET estado = 'abierta', abierta_por = $3, abierta_at = NOW()
     RETURNING *`,
    [eventoId, peleaId, abiertaPor]
  );

  broadcast(eventoId, { type: 'pool_abierta', peleaId, pool });
  logger.info(`[Semillas] Pool opened: pelea=${peleaId}, evento=${eventoId}`);

  res.json({ success: true, data: pool });
}));

// POST /semillas/pool/cerrar — Cerrar apuestas
router.post('/pool/cerrar', authenticateJWT, asyncHandler(async (req, res) => {
  const { eventoId, peleaId } = req.body;
  if (!eventoId || !peleaId) throw Errors.badRequest('eventoId y peleaId requeridos');

  const cerradaPor = req.operadorApuestas ? null : req.userId;

  const { rows: [pool] } = await db.query(
    `UPDATE semillas_pool SET estado = 'cerrada', cerrada_por = $1, cerrada_at = NOW()
     WHERE pelea_id = $2 AND evento_id = $3 AND estado = 'abierta'
     RETURNING *`,
    [cerradaPor, peleaId, eventoId]
  );
  if (!pool) throw Errors.badRequest('No hay pool abierta para esta pelea');

  broadcast(eventoId, {
    type: 'pool_cerrada',
    peleaId,
    totalVerde: Number(pool.total_verde),
    totalRojo: Number(pool.total_rojo),
  });
  logger.info(`[Semillas] Pool closed: pelea=${peleaId}, verde=${pool.total_verde}, rojo=${pool.total_rojo}`);

  res.json({ success: true, data: pool });
}));

// GET /semillas/pool/:peleaId — Get pool status
router.get('/pool/:peleaId', asyncHandler(async (req, res) => {
  const { rows: [pool] } = await db.query(
    `SELECT * FROM semillas_pool WHERE pelea_id = $1`,
    [req.params.peleaId]
  );
  res.json({ success: true, data: pool || null });
}));

// ════════════════════════════════════════════════════════════
// APUESTAS — Usuarios apuestan
// ════════════════════════════════════════════════════════════

// POST /semillas/apostar — Realizar apuesta
router.post('/apostar', asyncHandler(async (req, res) => {
  const { eventoId, peleaId, walletId, color, monto } = req.body;

  if (!eventoId || !peleaId || !walletId || !color || !monto) {
    throw Errors.badRequest('Todos los campos son requeridos');
  }
  if (!['verde', 'rojo'].includes(color)) {
    throw Errors.badRequest('Color debe ser verde o rojo');
  }
  if (monto <= 0) throw Errors.badRequest('Monto debe ser positivo');

  // Check config limits
  const { rows: [config] } = await db.query(
    `SELECT apuesta_minima, apuesta_maxima FROM semillas_config WHERE evento_id = $1`,
    [eventoId]
  );
  if (config) {
    if (config.apuesta_minima && monto < Number(config.apuesta_minima)) {
      throw Errors.badRequest(`Apuesta minima: ${config.apuesta_minima} puntos`);
    }
    if (config.apuesta_maxima && monto > Number(config.apuesta_maxima)) {
      throw Errors.badRequest(`Apuesta maxima: ${config.apuesta_maxima} puntos`);
    }
  }

  const client = await db.getClient();
  try {
    await client.query('BEGIN');

    // 1. Verify pool is open
    const { rows: [pool] } = await client.query(
      `SELECT id, estado FROM semillas_pool WHERE pelea_id = $1 AND evento_id = $2 FOR UPDATE`,
      [peleaId, eventoId]
    );
    if (!pool || pool.estado !== 'abierta') {
      throw Errors.badRequest('Las apuestas estan cerradas para esta pelea');
    }

    // 2. Lock wallet and check balance
    const { rows: [wallet] } = await client.query(
      `SELECT id, balance, nombre FROM semillas_wallet WHERE id = $1 AND evento_id = $2 FOR UPDATE`,
      [walletId, eventoId]
    );
    if (!wallet) throw Errors.notFound('Wallet no encontrada');
    if (Number(wallet.balance) < monto) {
      throw Errors.badRequest('Balance insuficiente');
    }

    // 3. Deduct from wallet
    const newBalance = Number(wallet.balance) - monto;
    await client.query(
      `UPDATE semillas_wallet SET balance = $1, total_apostado = total_apostado + $2, updated_at = NOW()
       WHERE id = $3`,
      [newBalance, monto, walletId]
    );

    // 4. Create bet
    const { rows: [apuesta] } = await client.query(
      `INSERT INTO semillas_apuesta (pool_id, wallet_id, evento_id, pelea_id, color, monto)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [pool.id, walletId, eventoId, peleaId, color, monto]
    );

    // 5. Update pool totals
    const colField = color === 'verde' ? 'total_verde' : 'total_rojo';
    await client.query(
      `UPDATE semillas_pool SET ${colField} = ${colField} + $1 WHERE id = $2`,
      [monto, pool.id]
    );

    // 6. Log transaction
    await client.query(
      `INSERT INTO semillas_tx (evento_id, wallet_id, tipo, monto, balance_despues, referencia_id, descripcion)
       VALUES ($1, $2, 'apuesta', $3, $4, $5, $6)`,
      [eventoId, walletId, monto, newBalance, apuesta.id, `Apuesta ${monto} al ${color}`]
    );

    await client.query('COMMIT');

    // Broadcast pool update
    await broadcastPool(eventoId, peleaId);

    // Broadcast wallet update to specific user
    broadcast(eventoId, { type: 'wallet_update', walletId, balance: newBalance });

    // Broadcast bet notification
    broadcast(eventoId, {
      type: 'nueva_apuesta',
      peleaId,
      color,
      monto,
      nombre: wallet.nombre,
    });

    logger.info(`[Semillas] Bet placed: wallet=${walletId}, ${monto} al ${color}, pelea=${peleaId}`);

    res.json({
      success: true,
      data: {
        apuesta,
        balance: newBalance,
        mensaje: `Apuesta de ${monto} puntos al ${color} registrada`,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

// ════════════════════════════════════════════════════════════
// RESULTADO — Operador marca resultado y liquida
// ════════════════════════════════════════════════════════════

// POST /semillas/resultado — Liquidar pool con resultado (operador o empresario)
router.post('/resultado', authenticateJWT, asyncHandler(async (req, res) => {
  const { eventoId, peleaId, resultado } = req.body;
  if (!eventoId || !peleaId || !resultado) throw Errors.badRequest('eventoId, peleaId y resultado requeridos');
  if (!['verde', 'rojo', 'tabla', 'cancelada'].includes(resultado)) {
    throw Errors.badRequest('Resultado debe ser verde, rojo, tabla o cancelada');
  }

  const client = await db.getClient();
  try {
    await client.query('BEGIN');

    // Lock pool
    const { rows: [pool] } = await client.query(
      `SELECT * FROM semillas_pool WHERE pelea_id = $1 AND evento_id = $2 FOR UPDATE`,
      [peleaId, eventoId]
    );
    if (!pool) throw Errors.notFound('Pool no encontrada');
    if (pool.liquidada) throw Errors.badRequest('Esta pelea ya fue liquidada');

    const totalVerde = Number(pool.total_verde);
    const totalRojo = Number(pool.total_rojo);
    const totalPool = totalVerde + totalRojo;

    // Get config for commission percentages
    const { rows: [config] } = await client.query(
      `SELECT comision_total_pct, comision_empresario_pct, comision_genesispro_pct FROM semillas_config WHERE evento_id = $1`,
      [eventoId]
    );
    const comisionPct = config ? Number(config.comision_total_pct) : 10;
    const comisionEmpPct = config ? Number(config.comision_empresario_pct) : 7;
    const comisionGpPct = config ? Number(config.comision_genesispro_pct) : 3;

    if (resultado === 'tabla' || resultado === 'cancelada') {
      // ── DEVOLUCION TOTAL SIN COMISION ──
      const { rows: apuestas } = await client.query(
        `SELECT id, wallet_id, monto FROM semillas_apuesta WHERE pool_id = $1 AND estado = 'activa'`,
        [pool.id]
      );

      for (const ap of apuestas) {
        await client.query(
          `UPDATE semillas_wallet SET balance = balance + $1, updated_at = NOW() WHERE id = $2`,
          [ap.monto, ap.wallet_id]
        );
        await client.query(
          `UPDATE semillas_apuesta SET estado = 'devuelta', ganancia = 0 WHERE id = $1`,
          [ap.id]
        );

        const { rows: [w] } = await client.query(`SELECT balance FROM semillas_wallet WHERE id = $1`, [ap.wallet_id]);
        await client.query(
          `INSERT INTO semillas_tx (evento_id, wallet_id, tipo, monto, balance_despues, referencia_id, descripcion)
           VALUES ($1, $2, 'devolucion', $3, $4, $5, $6)`,
          [eventoId, ap.wallet_id, ap.monto, w.balance, ap.id, `Devolucion por ${resultado}`]
        );
      }

      await client.query(
        `UPDATE semillas_pool SET estado = 'devuelta', resultado = $1, liquidada = true, liquidada_at = NOW()
         WHERE id = $2`,
        [resultado, pool.id]
      );
    } else {
      // ── LIQUIDACION CON COMISION ──
      const comisionTotal = Math.floor(totalPool * comisionPct / 100);
      const comisionEmpresario = Math.floor(totalPool * comisionEmpPct / 100);
      const comisionGenesispro = Math.floor(totalPool * comisionGpPct / 100);
      const boteGanador = totalPool - comisionTotal;

      const colorGanador = resultado; // 'verde' o 'rojo'
      const totalGanador = colorGanador === 'verde' ? totalVerde : totalRojo;

      // Mark losing bets
      await client.query(
        `UPDATE semillas_apuesta SET estado = 'perdida', ganancia = 0 WHERE pool_id = $1 AND color != $2 AND estado = 'activa'`,
        [pool.id, colorGanador]
      );

      // Distribute to winners proportionally
      if (totalGanador > 0) {
        const { rows: ganadores } = await client.query(
          `SELECT id, wallet_id, monto FROM semillas_apuesta WHERE pool_id = $1 AND color = $2 AND estado = 'activa'`,
          [pool.id, colorGanador]
        );

        for (const g of ganadores) {
          const proporcion = Number(g.monto) / totalGanador;
          const ganancia = Math.floor(boteGanador * proporcion);

          await client.query(
            `UPDATE semillas_wallet SET balance = balance + $1, total_ganado = total_ganado + $1, updated_at = NOW()
             WHERE id = $2`,
            [ganancia, g.wallet_id]
          );
          await client.query(
            `UPDATE semillas_apuesta SET estado = 'ganada', ganancia = $1 WHERE id = $2`,
            [ganancia, g.id]
          );

          const { rows: [w] } = await client.query(`SELECT balance FROM semillas_wallet WHERE id = $1`, [g.wallet_id]);
          await client.query(
            `INSERT INTO semillas_tx (evento_id, wallet_id, tipo, monto, balance_despues, referencia_id, descripcion)
             VALUES ($1, $2, 'ganancia', $3, $4, $5, $6)`,
            [eventoId, g.wallet_id, ganancia, w.balance, g.id, `Ganancia pelea: aposto ${g.monto}, gano ${ganancia}`]
          );
        }
      }

      // Log commissions
      await client.query(
        `INSERT INTO semillas_tx (evento_id, tipo, monto, descripcion)
         VALUES ($1, 'comision_empresario', $2, $3)`,
        [eventoId, comisionEmpresario, `Comision empresario ${comisionEmpPct}% pelea`]
      );
      await client.query(
        `INSERT INTO semillas_tx (evento_id, tipo, monto, descripcion)
         VALUES ($1, 'comision_genesispro', $2, $3)`,
        [eventoId, comisionGenesispro, `Comision GenesisPro ${comisionGpPct}% pelea`]
      );

      // Update pool
      await client.query(
        `UPDATE semillas_pool SET estado = 'liquidada', resultado = $1, liquidada = true, liquidada_at = NOW(),
         comision_empresario = $2, comision_genesispro = $3
         WHERE id = $4`,
        [resultado, comisionEmpresario, comisionGenesispro, pool.id]
      );
    }

    await client.query('COMMIT');

    // Broadcast result
    broadcast(eventoId, {
      type: 'resultado',
      peleaId,
      resultado,
      totalVerde,
      totalRojo,
    });

    logger.info(`[Semillas] Pool settled: pelea=${peleaId}, resultado=${resultado}, pool=${totalPool}`);

    res.json({
      success: true,
      data: {
        resultado,
        totalPool,
        totalVerde,
        totalRojo,
        mensaje: resultado === 'tabla' || resultado === 'cancelada'
          ? `Pelea ${resultado} — todas las apuestas devueltas`
          : `Gana ${resultado} — pool de ${totalPool} puntos liquidado`,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

// ════════════════════════════════════════════════════════════
// RESUMEN — Estadisticas del evento
// ════════════════════════════════════════════════════════════

// GET /semillas/resumen/:eventoId
router.get('/resumen/:eventoId', asyncHandler(async (req, res) => {
  const eventoId = req.params.eventoId;

  const { rows: [stats] } = await db.query(
    `SELECT
       COALESCE(SUM(total_verde + total_rojo) FILTER (WHERE liquidada), 0) AS total_apostado,
       COALESCE(SUM(comision_empresario) FILTER (WHERE liquidada), 0) AS comision_empresario_total,
       COALESCE(SUM(comision_genesispro) FILTER (WHERE liquidada), 0) AS comision_genesispro_total,
       COUNT(*) FILTER (WHERE liquidada) AS peleas_liquidadas,
       COUNT(*) FILTER (WHERE estado = 'abierta') AS peleas_abiertas
     FROM semillas_pool WHERE evento_id = $1`,
    [eventoId]
  );

  const { rows: [walletStats] } = await db.query(
    `SELECT COUNT(*) AS total_wallets, COALESCE(SUM(balance), 0) AS semillas_en_circulacion
     FROM semillas_wallet WHERE evento_id = $1 AND activo = true`,
    [eventoId]
  );

  res.json({
    success: true,
    data: {
      ...stats,
      ...walletStats,
    },
  });
}));

// GET /semillas/historial/:eventoId/:walletId — Historial de apuestas de un wallet
router.get('/historial/:eventoId/:walletId', asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    `SELECT a.id, a.color, a.monto, a.ganancia, a.estado, a.created_at,
            p.numero_pelea, p.placa_verde, p.placa_rojo
     FROM semillas_apuesta a
     JOIN peleas p ON p.id = a.pelea_id
     WHERE a.wallet_id = $1 AND a.evento_id = $2
     ORDER BY a.created_at DESC`,
    [req.params.walletId, req.params.eventoId]
  );
  res.json({ success: true, data: rows });
}));

// DELETE /semillas/wallet/:eventoId/:walletId — Eliminar wallet y sus apuestas
router.delete('/wallet/:eventoId/:walletId', authenticateJWT, asyncHandler(async (req, res) => {
  const { eventoId, walletId } = req.params;
  // Verify ownership
  const { rows: [evento] } = await db.query(
    `SELECT id FROM eventos_palenque WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL`,
    [eventoId, req.userId]
  );
  if (!evento) throw Errors.forbidden('No eres el organizador');

  const { rows: [wallet] } = await db.query(
    `SELECT id, nombre FROM semillas_wallet WHERE id = $1 AND evento_id = $2`,
    [walletId, eventoId]
  );
  if (!wallet) throw Errors.notFound('Wallet no encontrado');

  // Delete apuestas first, then wallet
  await db.query(`DELETE FROM semillas_apuesta WHERE wallet_id = $1 AND evento_id = $2`, [walletId, eventoId]);
  await db.query(`DELETE FROM semillas_tx WHERE wallet_id = $1 AND evento_id = $2`, [walletId, eventoId]);
  await db.query(`DELETE FROM semillas_wallet WHERE id = $1`, [walletId]);

  res.json({ success: true, data: { message: 'Wallet eliminado: ' + wallet.nombre } });
}));

// GET /semillas/wallet-detalle/:eventoId/:walletId — Detalle completo de un wallet
router.get('/wallet-detalle/:eventoId/:walletId', authenticateJWT, asyncHandler(async (req, res) => {
  const { eventoId, walletId } = req.params;

  const { rows: [wallet] } = await db.query(
    `SELECT * FROM semillas_wallet WHERE id = $1 AND evento_id = $2`,
    [walletId, eventoId]
  );
  if (!wallet) throw Errors.notFound('Wallet no encontrado');

  // Transacciones (depósitos, retiros)
  const { rows: transacciones } = await db.query(
    `SELECT * FROM semillas_tx WHERE wallet_id = $1 AND evento_id = $2 ORDER BY created_at DESC`,
    [walletId, eventoId]
  );

  // Apuestas con detalle de pelea
  const { rows: apuestas } = await db.query(
    `SELECT a.*, p.numero_pelea, p.placa_verde, p.placa_rojo, p.resultado
     FROM semillas_apuesta a
     JOIN peleas p ON p.id = a.pelea_id
     WHERE a.wallet_id = $1 AND a.evento_id = $2
     ORDER BY a.created_at DESC`,
    [walletId, eventoId]
  );

  // Resumen
  const totalDepositado = transacciones.filter(t => t.tipo === 'deposito').reduce((s, t) => s + Number(t.monto), 0);
  const totalRetirado = transacciones.filter(t => t.tipo === 'retiro').reduce((s, t) => s + Number(t.monto), 0);
  const totalApostado = apuestas.reduce((s, a) => s + Number(a.monto), 0);
  const totalGanado = apuestas.filter(a => a.estado === 'ganada').reduce((s, a) => s + Number(a.ganancia || 0), 0);
  const totalPerdido = apuestas.filter(a => a.estado === 'perdida').reduce((s, a) => s + Number(a.monto), 0);
  const totalDevuelto = apuestas.filter(a => a.estado === 'devuelta').reduce((s, a) => s + Number(a.monto), 0);
  const apuestasActivas = apuestas.filter(a => a.estado === 'activa').length;

  res.json({
    success: true,
    data: {
      wallet,
      resumen: { totalDepositado, totalRetirado, totalApostado, totalGanado, totalPerdido, totalDevuelto, apuestasActivas, balance: Number(wallet.balance) },
      transacciones,
      apuestas
    }
  });
}));

// ════════════════════════════════════════════════════════════
// OPERADOR DE APUESTAS — Auth y management
// ════════════════════════════════════════════════════════════

// POST /semillas/operador — Crear operador de apuestas
router.post('/operador', authenticateJWT, asyncHandler(async (req, res) => {
  const { eventoId, nombre } = req.body;
  if (!eventoId || !nombre) throw Errors.badRequest('eventoId y nombre requeridos');

  const { rows: [evento] } = await db.query(
    `SELECT id FROM eventos_palenque WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL`,
    [eventoId, req.userId]
  );
  if (!evento) throw Errors.forbidden('No eres el organizador');

  const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let codigo = '';
  const randomBytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    codigo += charset[randomBytes[i] % charset.length];
  }

  const { rows: [op] } = await db.query(
    `INSERT INTO operadores_apuestas (evento_id, nombre, codigo)
     VALUES ($1, $2, $3) RETURNING *`,
    [eventoId, nombre, codigo]
  );

  logger.info(`[Semillas] Operator created: ${nombre}, code=${codigo}, evento=${eventoId}`);
  res.json({ success: true, data: op });
}));

// POST /semillas/auth-operador — Operador login
router.post('/auth-operador', asyncHandler(async (req, res) => {
  const { codigoEvento, codigoOperador } = req.body;
  if (!codigoEvento || !codigoOperador) throw Errors.badRequest('Codigos requeridos');

  const { rows: [evento] } = await db.query(
    `SELECT id, nombre FROM eventos_palenque WHERE codigo_acceso = $1 AND deleted_at IS NULL`,
    [codigoEvento.toUpperCase().trim()]
  );
  if (!evento) throw Errors.notFound('Evento no encontrado');

  const { rows: [op] } = await db.query(
    `SELECT id, nombre FROM operadores_apuestas WHERE evento_id = $1 AND codigo = $2 AND activo = true`,
    [evento.id, codigoOperador.toUpperCase().trim()]
  );
  if (!op) throw Errors.notFound('Operador no encontrado o codigo invalido');

  const jwt = require('jsonwebtoken');
  const token = jwt.sign(
    { operadorApuestasId: op.id, eventoId: evento.id, nombre: op.nombre, type: 'operador_apuestas' },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );

  await db.query(`UPDATE operadores_apuestas SET ultimo_acceso = NOW() WHERE id = $1`, [op.id]);

  res.json({
    success: true,
    data: { token, evento: { id: evento.id, nombre: evento.nombre }, operador: { id: op.id, nombre: op.nombre } },
  });
}));

// GET /semillas/peleas/:eventoId — Get peleas with pool status for operador
router.get('/peleas/:eventoId', asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    `SELECT p.id, p.numero_pelea, p.placa_verde, p.placa_rojo, p.peso_verde, p.peso_rojo, p.estado, p.resultado,
            sp.estado AS pool_estado, sp.total_verde, sp.total_rojo, sp.liquidada
     FROM peleas p
     LEFT JOIN semillas_pool sp ON sp.pelea_id = p.id
     WHERE p.evento_id = $1
     ORDER BY p.numero_pelea ASC`,
    [req.params.eventoId]
  );
  res.json({ success: true, data: rows });
}));

module.exports = router;
