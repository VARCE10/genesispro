const express = require('express');
const router = express.Router();
const { authenticateJWT, optionalAuth } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errorHandler');
const db = require('../config/database');
const logger = require('../config/logger');

// Register global push token (NO auth required — for ads/publicity to all app users)
router.post('/register-token-global', asyncHandler(async (req, res) => {
  const { token, platform, app_version } = req.body;
  if (!token) {
    return res.status(400).json({ success: false, error: { message: 'Token requerido' } });
  }

  await db.query(`
    INSERT INTO push_tokens_global (token, plataforma, activo, app_version, last_seen_at, updated_at)
    VALUES ($1, $2, true, $3, NOW(), NOW())
    ON CONFLICT (token) DO UPDATE SET
      plataforma = COALESCE($2, push_tokens_global.plataforma),
      app_version = COALESCE($3, push_tokens_global.app_version),
      activo = true,
      last_seen_at = NOW(),
      updated_at = NOW()
  `, [token, platform || 'expo', app_version || null]);

  res.json({ success: true, message: 'Token global registrado' });
}));

// Register push token (requires auth since usuario_id is NOT NULL)
router.post('/register-token', authenticateJWT, asyncHandler(async (req, res) => {
  const { token, platform, app_version } = req.body;

  if (!token) {
    return res.status(400).json({ success: false, error: { message: 'Token requerido' } });
  }

  // Upsert token
  await db.query(`
    INSERT INTO push_tokens (usuario_id, token, plataforma, activo, app_version, last_seen_at, updated_at)
    VALUES ($1, $2, $3, true, $4, NOW(), NOW())
    ON CONFLICT (token) DO UPDATE SET
      usuario_id = $1,
      plataforma = COALESCE($3, push_tokens.plataforma),
      app_version = COALESCE($4, push_tokens.app_version),
      activo = true,
      last_seen_at = NOW(),
      updated_at = NOW()
  `, [req.userId, token, platform || 'expo', app_version || null]);

  res.json({ success: true, message: 'Token registrado' });
}));

// Unregister token (requires auth to prevent disabling others' tokens)
router.post('/unregister-token', authenticateJWT, asyncHandler(async (req, res) => {
  const { token } = req.body;
  if (!token) {
    return res.status(400).json({ success: false, error: { message: 'Token requerido' } });
  }

  await db.query('UPDATE push_tokens SET activo = false, updated_at = NOW() WHERE token = $1 AND usuario_id = $2', [token, req.userId]);
  res.json({ success: true, message: 'Token desactivado' });
}));

// Get/update notification preferences (requires auth)
router.get('/preferences', authenticateJWT, asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    'SELECT * FROM preferencias_notificacion WHERE usuario_id = $1',
    [req.userId]
  );

  res.json({
    success: true,
    data: rows[0] || {
      push_habilitado: true,
      alerta_vacunas: true,
      recordatorio_combates: false,
      avisos_evento: true
    }
  });
}));

router.put('/preferences', authenticateJWT, asyncHandler(async (req, res) => {
  const { push_habilitado, alerta_vacunas, recordatorio_combates, avisos_evento } = req.body;

  const { rows } = await db.query(`
    INSERT INTO preferencias_notificacion (usuario_id, push_habilitado, alerta_vacunas, recordatorio_combates, avisos_evento, updated_at)
    VALUES ($1, $2, $3, $4, $5, NOW())
    ON CONFLICT (usuario_id) DO UPDATE SET
      push_habilitado = COALESCE($2, preferencias_notificacion.push_habilitado),
      alerta_vacunas = COALESCE($3, preferencias_notificacion.alerta_vacunas),
      recordatorio_combates = COALESCE($4, preferencias_notificacion.recordatorio_combates),
      avisos_evento = COALESCE($5, preferencias_notificacion.avisos_evento),
      updated_at = NOW()
    RETURNING *
  `, [req.userId, push_habilitado, alerta_vacunas, recordatorio_combates, avisos_evento]);

  res.json({ success: true, data: rows[0] });
}));

// Send push notification (internal helper, exported for use by other routes)
async function sendPushNotification(tokens, title, body, data = {}) {
  if (!tokens || tokens.length === 0) return;

  const isFightAlert = data?.tipo === 'pelea_proxima' || data?.tipo === 'pelea_urgente_salto';
  const messages = tokens.map(token => ({
    to: token,
    sound: isFightAlert ? 'fight_bell.wav' : 'default',
    title,
    body,
    data,
    priority: isFightAlert ? 'high' : 'default',
    channelId: isFightAlert ? 'fight-alerts-v2' : 'default',
    categoryId: isFightAlert ? 'fight_alert' : undefined,
  }));

  try {
    const response = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(messages),
    });

    const result = await response.json();
    logger.info(`Push sent to ${tokens.length} devices`, result);
    return result;
  } catch (error) {
    logger.error('Push notification error:', error);
  }
}

// Send notification to all participants of an evento
async function notifyEventoParticipants(eventoId, title, body, data = {}) {
  const { rows } = await db.query(`
    SELECT DISTINCT pt.token
    FROM push_tokens pt
    JOIN participantes_evento pe ON pe.usuario_id = pt.usuario_id
    WHERE pe.evento_id = $1
      AND pt.activo = true
  `, [eventoId]);

  const tokens = rows.map(r => r.token);
  if (tokens.length > 0) {
    return sendPushNotification(tokens, title, body, { ...data, eventoId });
  }
}

// Send notification to a specific user
async function notifyUser(userId, title, body, data = {}) {
  const { rows } = await db.query(
    'SELECT token FROM push_tokens WHERE usuario_id = $1 AND activo = true',
    [userId]
  );

  const tokens = rows.map(r => r.token);
  if (tokens.length > 0) {
    return sendPushNotification(tokens, title, body, data);
  }
}

// ============================================
// Push ACK System — re-send fight alerts until acknowledged
// ============================================

// In-memory map of pending re-sends: ackId → timeoutId
const pendingResends = new Map();

// Schedule re-sends at 2min and 4min after initial send
function scheduleResends(ackId, userId, title, body, data) {
  const delays = [2 * 60 * 1000, 4 * 60 * 1000]; // 2min, 4min

  delays.forEach((delay, idx) => {
    const envioNum = idx + 2; // envio 2 and 3
    const timeoutId = setTimeout(async () => {
      try {
        // Check if already acknowledged
        const { rows } = await db.query(
          'SELECT acknowledged, envios FROM push_notif_ack WHERE id = $1',
          [ackId]
        );
        if (!rows[0] || rows[0].acknowledged) {
          pendingResends.delete(`${ackId}_${envioNum}`);
          return;
        }

        // Re-send
        const { rows: tokenRows } = await db.query(
          'SELECT token FROM push_tokens WHERE usuario_id = $1 AND activo = true',
          [userId]
        );
        const tokens = tokenRows.map(r => r.token);
        if (tokens.length > 0) {
          const reTitle = envioNum === 3
            ? `🚨 ÚLTIMA ALERTA: ${title}`
            : `⏰ RECORDATORIO: ${title}`;
          await sendPushNotification(tokens, reTitle, body, {
            ...data,
            ackId,
            reenvio: envioNum,
          });
        }

        await db.query(
          'UPDATE push_notif_ack SET envios = $1 WHERE id = $2',
          [envioNum, ackId]
        );
        logger.info(`Push re-send #${envioNum} for ack ${ackId}`);
      } catch (err) {
        logger.error(`Push re-send error for ack ${ackId}:`, err);
      }
      pendingResends.delete(`${ackId}_${envioNum}`);
    }, delay);

    pendingResends.set(`${ackId}_${envioNum}`, timeoutId);
  });
}

// Cancel pending re-sends for an ackId
function cancelResends(ackId) {
  for (const [key, timeoutId] of pendingResends.entries()) {
    if (key.startsWith(ackId)) {
      clearTimeout(timeoutId);
      pendingResends.delete(key);
    }
  }
}

// Send a fight alert with ACK tracking (called from peleas.js)
async function sendFightAlertWithAck(userId, eventoId, peleaId, numeroPelea, title, body, extraData = {}) {
  // Create ACK record
  const { rows } = await db.query(`
    INSERT INTO push_notif_ack (usuario_id, evento_id, pelea_id, numero_pelea)
    VALUES ($1, $2, $3, $4)
    RETURNING id
  `, [userId, eventoId, peleaId, numeroPelea]);

  const ackId = rows[0].id;

  const data = {
    ...extraData,
    tipo: extraData.tipo || 'pelea_proxima',
    eventoId,
    peleaNumero: numeroPelea,
    ackId,
  };

  // Send initial notification
  await notifyUser(userId, title, body, data);

  // Schedule re-sends
  scheduleResends(ackId, userId, title, body, data);

  return ackId;
}

// ACK endpoint — user confirms they saw the notification
router.post('/ack', authenticateJWT, asyncHandler(async (req, res) => {
  const { ackId, eventoId } = req.body;

  if (ackId) {
    // ACK specific notification
    await db.query(
      `UPDATE push_notif_ack SET acknowledged = true, acknowledged_at = NOW()
       WHERE id = $1 AND usuario_id = $2`,
      [ackId, req.userId]
    );
    cancelResends(ackId);
  } else if (eventoId) {
    // ACK all pending for this evento (auto-ACK when opening live screen)
    const { rows } = await db.query(
      `UPDATE push_notif_ack SET acknowledged = true, acknowledged_at = NOW()
       WHERE usuario_id = $1 AND evento_id = $2 AND acknowledged = false
       RETURNING id`,
      [req.userId, eventoId]
    );
    rows.forEach(r => cancelResends(r.id));
  }

  res.json({ success: true });
}));

// ============================================
// Broadcast push to ALL active tokens (event advertising)
// ============================================
router.post('/broadcast', authenticateJWT, asyncHandler(async (req, res) => {
  const { titulo, mensaje, imagen_url, eventoId, url } = req.body;

  if (!titulo || !mensaje) {
    return res.status(400).json({ success: false, error: { message: 'Titulo y mensaje requeridos' } });
  }

  // Get tokens from all 3 sources: global, registered users, evento subscribers
  const { rows: globalRows } = await db.query(
    'SELECT DISTINCT token FROM push_tokens_global WHERE activo = true'
  );
  const { rows: userRows } = await db.query(
    'SELECT DISTINCT token FROM push_tokens WHERE activo = true'
  );
  let eventoTokens = [];
  if (eventoId) {
    const { rows: evtRows } = await db.query(
      'SELECT DISTINCT token FROM evento_push_tokens WHERE evento_id = $1 AND activo = true',
      [eventoId]
    );
    eventoTokens = evtRows.map(r => r.token);
  }
  // Merge and deduplicate all sources
  const allTokens = [...new Set([
    ...globalRows.map(r => r.token),
    ...userRows.map(r => r.token),
    ...eventoTokens,
  ])];
  const tokens = allTokens.filter(t => !t.includes('SMOKE'));
  if (tokens.length === 0) {
    return res.json({ success: true, data: { enviados: 0 } });
  }

  const messages = tokens.map(token => ({
    to: token,
    title: titulo,
    body: mensaje,
    sound: 'default',
    priority: 'high',
    channelId: 'default',
    data: {
      tipo: 'publicidad',
      eventoId: eventoId || null,
      imagen_url: imagen_url || null,
      url: url || null,
    },
  }));

  const response = await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST',
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(messages),
  });

  const result = await response.json();
  logger.info(`Broadcast push sent to ${tokens.length} devices`, result);

  res.json({ success: true, data: { enviados: tokens.length } });
}));

// ============================================
// Admin: App version stats
// ============================================
router.get('/admin/version-stats', authenticateJWT, asyncHandler(async (req, res) => {
  if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') {
    return res.status(403).json({ success: false, error: { message: 'Solo admin' } });
  }

  // Combine both token tables, deduplicate by token
  const { rows: stats } = await db.query(`
    WITH all_tokens AS (
      SELECT token, app_version, last_seen_at, plataforma FROM push_tokens WHERE activo = true
      UNION
      SELECT token, app_version, last_seen_at, plataforma FROM push_tokens_global WHERE activo = true
    ),
    deduped AS (
      SELECT DISTINCT ON (token) token, app_version, last_seen_at, plataforma
      FROM all_tokens
      ORDER BY token, last_seen_at DESC NULLS LAST
    )
    SELECT
      COALESCE(app_version, 'desconocida') AS version,
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE last_seen_at > NOW() - INTERVAL '24 hours') AS activos_24h,
      COUNT(*) FILTER (WHERE last_seen_at > NOW() - INTERVAL '7 days') AS activos_7d
    FROM deduped
    GROUP BY COALESCE(app_version, 'desconocida')
    ORDER BY total DESC
  `);

  const { rows: [totals] } = await db.query(`
    WITH all_tokens AS (
      SELECT token FROM push_tokens WHERE activo = true
      UNION
      SELECT token FROM push_tokens_global WHERE activo = true
    )
    SELECT COUNT(DISTINCT token) AS total_dispositivos FROM all_tokens
  `);

  res.json({
    success: true,
    data: {
      total_dispositivos: parseInt(totals.total_dispositivos),
      version_actual: '2.0.0',
      versiones: stats.map(s => ({
        version: s.version,
        total: parseInt(s.total),
        activos_24h: parseInt(s.activos_24h),
        activos_7d: parseInt(s.activos_7d),
      })),
    }
  });
}));

router.sendPushNotification = sendPushNotification;
router.notifyEventoParticipants = notifyEventoParticipants;
router.notifyUser = notifyUser;
router.sendFightAlertWithAck = sendFightAlertWithAck;

module.exports = router;
