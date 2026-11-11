/**
 * GenesisPro - Streaming Routes
 * Live streaming management for palenque events via OvenMediaEngine
 */

const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const db = require('../config/database');
const { EMPRESARIO_CONFIG } = require('../config/stripe');
const { authenticateJWT } = require('../middleware/auth');
const { Errors, asyncHandler } = require('../middleware/errorHandler');
const logger = require('../config/logger');

const RTMP_URL = process.env.RTMP_URL || 'rtmp://live.genesispro.vip/live';
const HLS_BASE_URL = process.env.HLS_BASE_URL || 'https://live.genesispro.vip/live';
const WEBRTC_SIGNALING_URL = process.env.WEBRTC_SIGNALING_URL || 'wss://live.genesispro.vip/ws';

// Quality tiers based on app subscription plan
const QUALITY_TIERS = {
  free: { calidad: '360p', previewMinutos: 5, maxHeight: 360 },
  basico: { calidad: '480p', previewMinutos: null, maxHeight: 480 },
  pro: { calidad: '720p', previewMinutos: null, maxHeight: 720 },
  premium: { calidad: '1080p', previewMinutos: null, maxHeight: 1080 },
};

// In-memory store for main camera preference per event (A or B)
const mainAnilloStore = {};

// Slot assignments: maps event → { A: { streamKey, label }, B: { streamKey, label } }
// Eduardo assigns any source to any output slot from the panel
const slotAssignments = {};

// StreamPack pins its encoder orientation when RTMP starts. Subsequent physical
// quarter turns are persisted on the stream row so every web player can apply
// one display-only compensation, even after an API container restart.

// Viewer quality samples are deliberately lightweight and rate-limited. They
// are used to correlate Starlink jitter/loss with playback incidents without
// writing every WebRTC stat sample to PostgreSQL.
const qualitySampleLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Demasiadas muestras de calidad' },
});
const qualitySampleLastSeen = new Map();

// OvenMediaEngine rendition suffixes for ABR streams
// OME LLHLS outputs renditions as separate playlists when transcoding is enabled:
//   /live/{key}/llhls.m3u8       -> master (ABR)
//   /live/{key}/llhls.m3u8?rendition=480p  -> capped rendition (when supported)
// If OME is single-bitrate, the master URL is used and the frontend caps display.
const RENDITION_MAP = {
  360: 'low',
  480: 'mid',
  720: 'high',
  1080: 'source',
};

// Authorizes event-scoped operational staff without ever granting owner scope.
async function verifyEventStaff(eventoId, req, permission = 'puede_colaboradores') {
  const { rows: [event] } = await db.query(
    `SELECT id, organizador_id, estado FROM eventos_palenque WHERE id=$1 AND deleted_at IS NULL`, [eventoId]
  );
  if (!event) throw Errors.notFound('Evento');
  if (event.organizador_id === req.userId) return event;
  if (req.personalConfianza) {
    const { rows: [assignment] } = await db.query(
      `SELECT puede_colaboradores, puede_finanzas, solo_lectura, activo
         FROM personal_confianza_eventos
        WHERE personal_id=$1 AND evento_id=$2 AND activo=true`,
      [req.personalConfianza.id, eventoId]
    );
    if (!assignment || !assignment[permission] || assignment.solo_lectura || ['finalizado', 'cancelado'].includes(event.estado)) {
      throw Errors.forbidden('Este acceso no puede modificar este evento');
    }
    return event;
  }
  throw Errors.forbidden('No tienes permisos para este evento');
}

// ─── POST /start - Start a stream for an event (empresario premium only) ───
router.post('/start', authenticateJWT, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const { eventoId } = req.body;

  if (!eventoId) throw Errors.badRequest('eventoId es requerido');

  // Camera operators and delegated staff inherit only event-scoped permission.
  let evento;
  if (req.personalConfianza) {
    evento = await verifyEventStaff(eventoId, req, 'puede_colaboradores');
  } else if (req.operadorCamara) {
    if (req.operadorCamara.eventoId !== eventoId) {
      throw Errors.forbidden('Este operador no tiene acceso a este evento');
    }

    const { rows: [ownedEvento] } = await db.query(
      `SELECT id, nombre, estado, organizador_id FROM eventos_palenque
       WHERE id = $1 AND deleted_at IS NULL`,
      [eventoId]
    );

    if (!ownedEvento) throw Errors.notFound('Evento no encontrado');
    evento = ownedEvento;
    // Skip plan and organizer checks — operator is pre-authorized
  } else {
    // Verify user has empresario premium plan
    const { rows: [user] } = await db.query(
      'SELECT id, plan_empresario FROM usuarios WHERE id = $1 AND deleted_at IS NULL',
      [userId]
    );

    if (!user) throw Errors.notFound('Usuario');

    if (user.plan_empresario !== 'empresario_premium') {
      throw Errors.forbidden('Streaming en vivo solo esta disponible para el plan Empresario Premium');
    }

    // Verify the event belongs to this user OR user is an authorized operator
    const { rows: [ownedEvento] } = await db.query(
      `SELECT id, nombre, estado, organizador_id FROM eventos_palenque
       WHERE id = $1 AND deleted_at IS NULL`,
      [eventoId]
    );

    if (!ownedEvento) throw Errors.notFound('Evento no encontrado');

    const isOrganizer = ownedEvento.organizador_id === userId;

    if (!isOrganizer) {
      // Check if user is an authorized operator
      const { rows: [operador] } = await db.query(
        `SELECT id FROM operadores_evento
         WHERE evento_id = $1 AND usuario_id = $2 AND activo = true`,
        [eventoId, userId]
      );
      if (!operador) throw Errors.forbidden('No eres el organizador ni un operador autorizado de este evento');
    }

    evento = ownedEvento;
  }

  // Block streaming for finalized/cancelled events
  if (evento.estado === 'finalizado' || evento.estado === 'cancelado') {
    throw Errors.badRequest(`No se puede transmitir un evento ${evento.estado}. El evento debe estar en curso o programado.`);
  }

  // For operators, use the event organizer as the stream owner (usuario_id FK)
  // but track the operator separately via operador_id
  const streamOwnerId = (req.operadorCamara || req.personalConfianza) ? evento.organizador_id : userId;
  const operadorCamaraId = req.operadorCamara ? req.operadorCamara.id : null;

  // Check if THIS USER/OPERATOR already has an active stream for this event
  const streamLookup = operadorCamaraId
    ? `SELECT id, stream_key, es_principal, es_director, nombre_camara FROM streams_evento
       WHERE evento_id = $1 AND operador_id = $2 AND estado = 'activo'`
    : `SELECT id, stream_key, es_principal, es_director, nombre_camara FROM streams_evento
       WHERE evento_id = $1 AND usuario_id = $2 AND operador_id IS NULL AND estado = 'activo'`;
  const { rows: [existingStream] } = await db.query(
    streamLookup,
    [eventoId, operadorCamaraId || userId]
  );

  if (existingStream) {
    // Update camera name if provided and different
    if (req.body.nombreCamara && req.body.nombreCamara !== existingStream.nombre_camara) {
      await db.query(
        'UPDATE streams_evento SET nombre_camara = $1 WHERE id = $2',
        [req.body.nombreCamara, existingStream.id]
      );
      existingStream.nombre_camara = req.body.nombreCamara;
    }
    return res.json({
      success: true,
      data: {
        streamKey: existingStream.stream_key,
        rtmpUrl: RTMP_URL,
        streamName: existingStream.stream_key,
        esPrincipal: existingStream.es_principal,
        esDirector: existingStream.es_director || false,
        nombreCamara: existingStream.nombre_camara,
        message: 'Stream ya activo para este evento',
      },
    });
  }

  // Check if there are any other active streams for this event (determines principal/director)
  const { rows: activeStreams } = await db.query(
    `SELECT id FROM streams_evento WHERE evento_id = $1 AND estado = 'activo'`,
    [eventoId]
  );
  const isFirstStream = activeStreams.length === 0;
  const nombreCamara = req.body.nombreCamara || `Cámara ${activeStreams.length + 1}`;

  // Reuse the last stream key if one exists (so Larix doesn't need reconfiguring)
  const lastKeyQuery = operadorCamaraId
    ? `SELECT stream_key FROM streams_evento WHERE evento_id = $1 AND operador_id = $2 ORDER BY created_at DESC LIMIT 1`
    : `SELECT stream_key FROM streams_evento WHERE evento_id = $1 AND usuario_id = $2 AND operador_id IS NULL ORDER BY created_at DESC LIMIT 1`;
  const { rows: [lastStream] } = await db.query(
    lastKeyQuery,
    [eventoId, operadorCamaraId || userId]
  );
  const streamKey = lastStream ? lastStream.stream_key : crypto.randomUUID();

  // Operators are never principal or director
  const isPrincipal = operadorCamaraId ? false : isFirstStream;
  const isDirector = operadorCamaraId ? false : isFirstStream;

  // Store in DB — first stream from empresario becomes principal and director
  const { rows: [stream] } = await db.query(
    `INSERT INTO streams_evento (evento_id, usuario_id, stream_key, estado, calidad_max, es_principal, es_director, nombre_camara, operador_id)
     VALUES ($1, $2, $3, 'activo', '1080p', $4, $5, $6, $7)
     ON CONFLICT (stream_key) DO UPDATE SET estado = 'activo', ended_at = NULL, started_at = NOW(),
       es_principal = $4, es_director = $5, nombre_camara = $6, operador_id = $7
     RETURNING id, stream_key, started_at, es_principal, es_director, nombre_camara`,
    [eventoId, streamOwnerId, streamKey, isPrincipal, isDirector, nombreCamara, operadorCamaraId]
  );

  logger.info(`[Streaming] Stream started: evento=${eventoId}, user=${streamOwnerId}, operator=${operadorCamaraId || 'none'}, key=${streamKey.slice(0, 8)}..., principal=${isPrincipal}`);

  res.json({
    success: true,
    data: {
      streamKey: stream.stream_key,
      rtmpUrl: RTMP_URL,
      streamName: stream.stream_key,
      startedAt: stream.started_at,
      esPrincipal: stream.es_principal,
      esDirector: stream.es_director,
      nombreCamara: stream.nombre_camara,
    },
  });
}));

// ─── POST /stop - Stop a stream ───
router.post('/stop', authenticateJWT, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const { eventoId } = req.body;

  if (!eventoId) throw Errors.badRequest('eventoId es requerido');

  // Find the active stream for this event owned by this user/operator
  const operadorId = req.operadorCamara ? req.operadorCamara.id : null;
  const stopQuery = operadorId
    ? `UPDATE streams_evento SET estado = 'finalizado', ended_at = NOW()
       WHERE evento_id = $1 AND operador_id = $2 AND estado = 'activo'
       RETURNING id, stream_key, es_principal`
    : `UPDATE streams_evento SET estado = 'finalizado', ended_at = NOW()
       WHERE evento_id = $1 AND usuario_id = $2 AND operador_id IS NULL AND estado = 'activo'
       RETURNING id, stream_key, es_principal`;
  const { rows: [stream] } = await db.query(
    stopQuery,
    [eventoId, operadorId || userId]
  );

  if (!stream) {
    throw Errors.notFound('No hay stream activo para este evento');
  }

  // If the stopped stream was principal, promote another active stream if available
  if (stream.es_principal) {
    await db.query(
      `UPDATE streams_evento SET es_principal = true
       WHERE id = (
         SELECT id FROM streams_evento
         WHERE evento_id = $1 AND estado = 'activo'
         ORDER BY es_director DESC, created_at ASC
         LIMIT 1
       )`,
      [eventoId]
    );
  }

  logger.info(`[Streaming] Stream stopped: evento=${eventoId}, user=${userId}, key=${stream.stream_key}`);

  res.json({
    success: true,
    data: {
      message: 'Stream finalizado',
      stream_key: stream.stream_key,
    },
  });
}));

// ─── GET /evento/:eventoId - Get stream info for an event (public, optional auth) ───
router.get('/evento/:eventoId', asyncHandler(async (req, res) => {
  const { eventoId } = req.params;

  // Get the principal active stream for this event, or fall back to latest stream
  const { rows: [stream] } = await db.query(
    `SELECT s.id, s.stream_key, s.estado, s.calidad_max, s.viewers_count, s.viewers_peak, s.started_at, s.ended_at,
            s.es_principal, s.nombre_camara
     FROM streams_evento s
     JOIN eventos_palenque e ON e.id = s.evento_id
     WHERE s.evento_id = $1
       AND s.estado = 'activo'
       AND e.deleted_at IS NULL
       AND e.estado IN ('programado', 'en_curso', 'pausado')
     -- A principal flag can belong to a previous phone session. Prefer the
     -- freshest active publisher so the panel follows the current camera.
     ORDER BY s.started_at DESC NULLS LAST,
              s.es_principal DESC,
              s.created_at DESC
     LIMIT 1`,
    [eventoId]
  );

  if (!stream) {
    return res.json({
      success: true,
      data: { stream: null, message: 'No hay stream para este evento' },
    });
  }

  // Optional auth - try to get user plan but don't require it
  let userPlan = 'free';
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    try {
      const jwt = require('jsonwebtoken');
      const token = authHeader.split(' ')[1];
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const { rows: [user] } = await db.query(
        'SELECT plan_actual FROM usuarios WHERE id = $1', [decoded.userId]
      );
      if (user) userPlan = user.plan_actual || 'free';
    } catch { /* ignore - use free tier */ }
  }

  const qualityTier = QUALITY_TIERS[userPlan] || QUALITY_TIERS.free;
  const renditionSuffix = RENDITION_MAP[qualityTier.maxHeight] || 'source';

  const isLive = stream.estado === 'activo';
  const masterHlsUrl = `${HLS_BASE_URL}/${stream.stream_key}/llhls.m3u8`;

  // Count active viewers in real-time (pinged within last 30s), not stale DB field
  let liveViewersCount = stream.viewers_count || 0;
  if (isLive) {
    const { rows: [{ count }] } = await db.query(
      `SELECT COUNT(*)::int AS count FROM stream_viewers
       WHERE stream_id = $1 AND last_ping > NOW() - INTERVAL '30 seconds'`,
      [stream.id]
    );
    liveViewersCount = count;
    // Also update the stored count so it stays fresh
    if (count !== stream.viewers_count) {
      await db.query('UPDATE streams_evento SET viewers_count = $1 WHERE id = $2', [count, stream.id]);
    }
  }

  // Lista de todos los streams activos del evento (para multi-cámara / dual-ring)
  const { rows: activeStreams } = await db.query(
    `SELECT s.stream_key, s.nombre_camara, s.es_principal, s.es_director
     FROM streams_evento s
     JOIN eventos_palenque e ON e.id = s.evento_id
     WHERE s.evento_id = $1 AND s.estado = 'activo'
       AND e.deleted_at IS NULL
       AND e.estado IN ('programado', 'en_curso', 'pausado')
     ORDER BY s.started_at DESC NULLS LAST, s.es_principal DESC, s.created_at DESC`,
    [eventoId]
  );

  const camaras = activeStreams.map(s => ({
    streamKey: s.stream_key,
    nombreCamara: s.nombre_camara,
    esPrincipal: s.es_principal,
    esDirector: s.es_director,
    webrtcUrl: `${WEBRTC_SIGNALING_URL}/live/${s.stream_key}`,
  }));

  const data = {
    isLive,
    hlsUrl: isLive ? masterHlsUrl : null,
    webrtcUrl: isLive ? `${WEBRTC_SIGNALING_URL}/live/${stream.stream_key}` : null,
    webrtcSignaling: isLive ? WEBRTC_SIGNALING_URL : null,
    streamName: isLive ? stream.stream_key : null,
    calidad: qualityTier.calidad,
    calidadMaxHeight: qualityTier.maxHeight,
    rendition: renditionSuffix,
    planActual: userPlan,
    previewMinutos: qualityTier.previewMinutos,
    viewersCount: liveViewersCount,
    viewersPeak: stream.viewers_peak,
    startedAt: stream.started_at,
    endedAt: stream.ended_at,
    camaras, // lista de todos los streams activos (multi-cámara / dual-ring)
  };

  res.json({ success: true, data });
}));

// ─── GET /camaras/:eventoId - List all active cameras for an event ───
router.get('/camaras/:eventoId', asyncHandler(async (req, res) => {
  const { eventoId } = req.params;

  const { rows: camaras } = await db.query(
    `SELECT s.id, s.stream_key, s.nombre_camara, s.es_principal, s.es_director,
            s.viewers_count, s.estado, s.started_at,
            COALESCE(oc.nombre, u.nombre) as operador_nombre
     FROM streams_evento s
     JOIN eventos_palenque e ON e.id = s.evento_id
     LEFT JOIN usuarios u ON s.usuario_id = u.id
     LEFT JOIN operadores_camara oc ON s.operador_id = oc.id
     WHERE s.evento_id = $1 AND s.estado = 'activo'
       AND e.deleted_at IS NULL
       AND e.estado IN ('programado', 'en_curso', 'pausado')
     ORDER BY s.es_principal DESC, s.created_at ASC`,
    [eventoId]
  );

  res.json({
    success: true,
    data: {
      camaras: camaras.map(c => ({
        id: c.id,
        streamKey: c.stream_key,
        nombreCamara: c.nombre_camara,
        esPrincipal: c.es_principal,
        esDirector: c.es_director,
        viewersCount: c.viewers_count,
        estado: c.estado,
        startedAt: c.started_at,
        operadorNombre: c.operador_nombre,
      })),
      total: camaras.length,
    },
  });
}));

// ─── POST /set-principal - Director switches principal camera ───
router.post('/set-principal', authenticateJWT, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const { eventoId, streamId } = req.body;

  if (!eventoId || !streamId) throw Errors.badRequest('eventoId y streamId son requeridos');

  // Verify the user is the director or the event creator
  const { rows: [evento] } = await db.query(
    `SELECT id, organizador_id FROM eventos_palenque
     WHERE id = $1 AND deleted_at IS NULL`,
    [eventoId]
  );

  if (!evento) throw Errors.notFound('Evento no encontrado');

  const isOrganizer = evento.organizador_id === userId;

  // Check if user is the director of any active stream for this event
  const { rows: [directorStream] } = await db.query(
    `SELECT id FROM streams_evento
     WHERE evento_id = $1 AND usuario_id = $2 AND es_director = true AND estado = 'activo'`,
    [eventoId, userId]
  );

  if (!isOrganizer && !directorStream) {
    throw Errors.forbidden('Solo el director o el organizador pueden cambiar la cámara principal');
  }

  // Verify the target stream exists and is active
  const { rows: [targetStream] } = await db.query(
    `SELECT id, stream_key, nombre_camara FROM streams_evento
     WHERE id = $1 AND evento_id = $2 AND estado = 'activo'`,
    [streamId, eventoId]
  );

  if (!targetStream) throw Errors.notFound('Stream no encontrado o no está activo');

  // Set all streams for this event to non-principal, then set the chosen one
  await db.query(
    `UPDATE streams_evento SET es_principal = false WHERE evento_id = $1 AND estado = 'activo'`,
    [eventoId]
  );

  await db.query(
    `UPDATE streams_evento SET es_principal = true WHERE id = $1`,
    [streamId]
  );

  logger.info(`[Streaming] Principal camera switched: evento=${eventoId}, stream=${streamId}, by=${userId}`);

  res.json({
    success: true,
    data: {
      message: 'Cámara principal actualizada',
      streamId: targetStream.id,
      streamKey: targetStream.stream_key,
      nombreCamara: targetStream.nombre_camara,
    },
  });
}));

// ─── POST /takeover-director - Overtake the director role ───
router.post('/takeover-director', authenticateJWT, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const { eventoId, streamKey } = req.body;

  if (!eventoId || !streamKey) throw Errors.badRequest('eventoId y streamKey son requeridos');

  // Verify the event and the caller's authorization before changing control.
  const { rows: [evento] } = await db.query(
    `SELECT id, organizador_id FROM eventos_palenque
     WHERE id = $1 AND deleted_at IS NULL`,
    [eventoId]
  );
  if (!evento) throw Errors.notFound('Evento no encontrado');

  const isOrganizer = evento.organizador_id === userId;

  // Verify the stream exists and is active for this event. The target must belong
  // to the organizer or to the authenticated camera operator; knowing a stream
  // key alone is never sufficient to seize director control.
  const { rows: [targetStream] } = await db.query(
    `SELECT id, stream_key, usuario_id, operador_id FROM streams_evento
     WHERE stream_key = $1 AND evento_id = $2 AND estado = 'activo'`,
    [streamKey, eventoId]
  );

  if (!targetStream) throw Errors.notFound('Tu stream no se encontró o no está activo');

  const ownsTarget = req.operadorCamara
    ? targetStream.operador_id === req.operadorCamara.id
    : targetStream.usuario_id === userId;
  if (!isOrganizer && !ownsTarget) {
    throw Errors.forbidden('Sólo el organizador o el operador dueño del stream pueden tomar el control');
  }

  // Change director and principal atomically. This prevents two simultaneous
  // takeover requests from leaving multiple directors/principal cameras.
  await db.transaction(async (client) => {
    await client.query(
      `UPDATE streams_evento SET es_director = false WHERE evento_id = $1`,
      [eventoId]
    );
    await client.query(
      `UPDATE streams_evento SET es_director = true WHERE id = $1`,
      [targetStream.id]
    );
    await client.query(
      `UPDATE streams_evento SET es_principal = false WHERE evento_id = $1 AND estado = 'activo'`,
      [eventoId]
    );
    await client.query(
      `UPDATE streams_evento SET es_principal = true WHERE id = $1`,
      [targetStream.id]
    );
  });

  logger.info(`[Streaming] Director overtaken: evento=${eventoId}, stream_key=${streamKey.slice(0, 8)}..., by=${req.operadorCamara ? req.operadorCamara.id : userId}`);

  res.json({
    success: true,
    data: { message: 'Ahora tienes el rol de director' },
  });
}));


// ─── POST /operadores - Add an operator to an event ───
router.post('/operadores', authenticateJWT, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const { eventoId, email } = req.body;

  if (!eventoId || !email) throw Errors.badRequest('eventoId y email son requeridos');

  // Verify the user is the event organizer
  const { rows: [evento] } = await db.query(
    `SELECT id FROM eventos_palenque
     WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL`,
    [eventoId, userId]
  );

  if (!evento) throw Errors.notFound('Evento no encontrado o no eres el organizador');

  // Look up the operator user by email
  const { rows: [operadorUser] } = await db.query(
    `SELECT id, nombre FROM usuarios WHERE email = $1 AND deleted_at IS NULL`,
    [email.toLowerCase().trim()]
  );

  if (!operadorUser) throw Errors.notFound('No se encontró un usuario con ese email');

  // Insert operator (upsert in case they were previously removed)
  const { rows: [operador] } = await db.query(
    `INSERT INTO operadores_evento (evento_id, usuario_id, nombre, autorizado_por, activo)
     VALUES ($1, $2, $3, $4, true)
     ON CONFLICT (evento_id, usuario_id)
     DO UPDATE SET activo = true, autorizado_por = $4, nombre = $3
     RETURNING id, usuario_id, nombre, created_at`,
    [eventoId, operadorUser.id, operadorUser.nombre, userId]
  );

  logger.info(`[Streaming] Operator added: evento=${eventoId}, operador=${operadorUser.id}, by=${userId}`);

  res.json({
    success: true,
    data: {
      id: operador.id,
      usuarioId: operador.usuario_id,
      nombre: operador.nombre,
      createdAt: operador.created_at,
    },
  });
}));

// ─── GET /operadores/:eventoId - List operators for an event ───
router.get('/operadores/:eventoId', authenticateJWT, asyncHandler(async (req, res) => {
  const { eventoId } = req.params;

  const { rows: operadores } = await db.query(
    `SELECT o.id, o.usuario_id, o.nombre, o.activo, o.created_at,
            u.email, a.nombre as autorizado_por_nombre
     FROM operadores_evento o
     JOIN usuarios u ON o.usuario_id = u.id
     LEFT JOIN usuarios a ON o.autorizado_por = a.id
     WHERE o.evento_id = $1 AND o.activo = true
     ORDER BY o.created_at ASC`,
    [eventoId]
  );

  res.json({
    success: true,
    data: {
      operadores: operadores.map(o => ({
        id: o.id,
        usuarioId: o.usuario_id,
        nombre: o.nombre,
        email: o.email,
        autorizadoPor: o.autorizado_por_nombre,
        createdAt: o.created_at,
      })),
      total: operadores.length,
    },
  });
}));

// ─── DELETE /operadores/:operadorId - Remove an operator ───
router.delete('/operadores/:operadorId', authenticateJWT, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const { operadorId } = req.params;

  // Verify the operator exists and the requester is the event organizer
  const { rows: [operador] } = await db.query(
    `SELECT o.id, o.evento_id, o.usuario_id, o.nombre
     FROM operadores_evento o
     JOIN eventos_palenque e ON o.evento_id = e.id
     WHERE o.id = $1 AND e.organizador_id = $2`,
    [operadorId, userId]
  );

  if (!operador) throw Errors.notFound('Operador no encontrado o no tienes permisos');

  await db.query(
    `UPDATE operadores_evento SET activo = false WHERE id = $1`,
    [operadorId]
  );

  logger.info(`[Streaming] Operator removed: id=${operadorId}, evento=${operador.evento_id}, by=${userId}`);

  res.json({
    success: true,
    data: { message: 'Operador removido', id: operadorId },
  });
}));

// ─── GET /active - List all currently active streams ───
router.get('/active', asyncHandler(async (req, res) => {
  const { rows: streams } = await db.query(
    `SELECT s.id, s.evento_id, s.estado, s.viewers_count, s.started_at,
            e.nombre as evento_nombre, e.fecha, e.lugar,
            u.nombre as organizador_nombre
     FROM streams_evento s
     JOIN eventos_palenque e ON s.evento_id = e.id
     JOIN usuarios u ON s.usuario_id = u.id
     WHERE s.estado = 'activo'
       AND e.deleted_at IS NULL
       AND e.estado IN ('programado', 'en_curso', 'pausado')
     ORDER BY s.started_at DESC`
  );

  res.json({
    success: true,
    data: {
      streams: streams.map(s => ({
        id: s.id,
        evento_id: s.evento_id,
        evento_nombre: s.evento_nombre,
        fecha: s.fecha,
        lugar: s.lugar,
        organizador: s.organizador_nombre,
        viewers_count: s.viewers_count,
        started_at: s.started_at,
      })),
      total: streams.length,
    },
  });
}));

// ─── POST /viewer-ping - Register/heartbeat viewer for an event stream ───
// Called every 15s by the viewer app. Tracks active viewers via timestamp.
router.post('/viewer-ping', asyncHandler(async (req, res) => {
  const { eventoId } = req.body;
  if (!eventoId) return res.status(400).json({ success: false, error: 'eventoId requerido' });

  // Get active stream for this event
  const { rows: [stream] } = await db.query(
    `SELECT id, viewers_count, viewers_peak FROM streams_evento
     WHERE evento_id = $1 AND estado = 'activo'
     ORDER BY es_principal DESC, created_at DESC LIMIT 1`,
    [eventoId]
  );

  if (!stream) return res.json({ success: true, viewersCount: 0 });

  // Use a simple counter approach: increment on first ping, track via header/body
  // For now, use a lightweight in-memory approach with DB update
  const viewerId = req.body.viewerId || req.ip;
  const viewerIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip;
  const userAgent = req.headers['user-agent'] || '';

  await db.query(
    `INSERT INTO stream_viewers (stream_id, viewer_id, last_ping, ip, user_agent)
     VALUES ($1, $2, NOW(), $3, $4)
     ON CONFLICT (stream_id, viewer_id) DO UPDATE SET last_ping = NOW(), ip = $3, user_agent = $4`,
    [stream.id, viewerId, viewerIp, userAgent]
  );

  // Audiencia historica: registro persistente por evento
  const eventoIdSafe = req.body.eventoId;
  await db.query(
    `INSERT INTO audiencia_historica (evento_id, viewer_id, ip, user_agent, primera_conexion, ultima_conexion, total_pings)
     VALUES ($1, $2, $3, $4, NOW(), NOW(), 1)
     ON CONFLICT (evento_id, viewer_id) DO UPDATE SET
       ultima_conexion = NOW(),
       total_pings = audiencia_historica.total_pings + 1,
       ip = COALESCE($3, audiencia_historica.ip),
       user_agent = COALESCE($4, audiencia_historica.user_agent)`,
    [eventoIdSafe, viewerId, viewerIp, userAgent]
  );

  // Count active viewers (pinged in last 30 seconds)
  const { rows: [{ count }] } = await db.query(
    `SELECT COUNT(*)::int AS count FROM stream_viewers
     WHERE stream_id = $1 AND last_ping > NOW() - INTERVAL '30 seconds'`,
    [stream.id]
  );

  // Update stream record + evento stats
  const newPeak = Math.max(stream.viewers_peak || 0, count);
  await db.query(
    `UPDATE streams_evento SET viewers_count = $1, viewers_peak = $2 WHERE id = $3`,
    [count, newPeak, stream.id]
  );
  // Update evento audience totals
  await db.query(
    `UPDATE eventos_palenque SET
       audiencia_total = (SELECT COUNT(DISTINCT viewer_id) FROM audiencia_historica WHERE evento_id = $1),
       audiencia_pico = GREATEST(COALESCE(audiencia_pico, 0), $2)
     WHERE id = $1`,
    [eventoIdSafe, count]
  );

  res.json({ success: true, viewersCount: count });
}));

// ─── POST /quality - Receive sampled WebRTC receiver quality ───
// Public by design: event viewers may be guests. No raw IP or user identity
// is stored here; the HTTP access log already provides operational context.
router.post('/quality', qualitySampleLimiter, (req, res) => {
  const { eventoId, streamName, metrics } = req.body || {};
  if (!eventoId || typeof eventoId !== 'string' || !streamName || typeof streamName !== 'string') {
    return res.status(400).json({ success: false, error: 'eventoId y streamName son requeridos' });
  }
  if (!metrics || typeof metrics !== 'object') {
    return res.status(400).json({ success: false, error: 'metrics es requerido' });
  }

  const sampleKey = `${req.ip}:${eventoId}:${streamName}`;
  const now = Date.now();
  const previous = qualitySampleLastSeen.get(sampleKey) || 0;
  if (now - previous < 5000) return res.status(202).json({ success: true, sampled: false });
  if (qualitySampleLastSeen.size > 10000) qualitySampleLastSeen.clear();
  qualitySampleLastSeen.set(sampleKey, now);

  const finite = (value, fallback = 0) => {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  };
  const sample = {
    eventoId: eventoId.slice(0, 80),
    streamName: streamName.slice(0, 120),
    rttMs: Math.max(0, Math.min(60000, finite(metrics.rttMs))),
    jitterMs: Math.max(0, Math.min(60000, finite(metrics.jitterMs))),
    packetLossPct: Math.max(0, Math.min(100, finite(metrics.packetLossPct))),
    bitrateKbps: Math.max(0, Math.min(100000, finite(metrics.bitrateKbps))),
    framesDecoded: Math.max(0, finite(metrics.framesDecoded)),
    framesDropped: Math.max(0, finite(metrics.framesDropped)),
    transport: ['host', 'srflx', 'relay', 'unknown'].includes(metrics.transport) ? metrics.transport : 'unknown',
  };
  logger.info(`[STREAM-QUALITY] ${JSON.stringify(sample)}`);
  return res.json({ success: true, sampled: true });
});

// ─── POST /debug-log - Receive debug logs from mobile app ───
router.post('/debug-log', (req, res) => {
  const { log: logMsg, device, version } = req.body;
  logger.info(`[MOBILE-DEBUG] [${version}] [${device}] ${logMsg}`);
  res.json({ success: true });
});

// ─── POST /operadores-camara - Create a camera operator with access code ───
router.post('/operadores-camara', authenticateJWT, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const { eventoId, nombre } = req.body;

  if (!eventoId || !nombre) throw Errors.badRequest('eventoId y nombre son requeridos');

  await verifyEventStaff(eventoId, req, 'puede_colaboradores');

  // Generate 6-char code (no O/0, I/1 to avoid confusion)
  const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let codigo = '';
  const randomBytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    codigo += charset[randomBytes[i] % charset.length];
  }

  const { rows: [operador] } = await db.query(
    `INSERT INTO operadores_camara (evento_id, nombre, codigo, activo)
     VALUES ($1, $2, $3, true)
     RETURNING id, nombre, codigo`,
    [eventoId, nombre, codigo]
  );

  logger.info(`[Streaming] Camera operator created: evento=${eventoId}, nombre=${nombre}, codigo=${codigo}, by=${userId}`);

  res.json({
    success: true,
    data: {
      id: operador.id,
      nombre: operador.nombre,
      codigo: operador.codigo,
    },
  });
}));

// ─── GET /operadores-camara/:eventoId - List camera operators for an event ───
router.get('/operadores-camara/:eventoId', authenticateJWT, asyncHandler(async (req, res) => {
  const { eventoId } = req.params;

  // Read access is still event-scoped for delegated staff.
  if (req.personalConfianza) {
    const { rows: [access] } = await db.query(
      `SELECT 1 FROM personal_confianza_eventos WHERE personal_id=$1 AND evento_id=$2 AND activo=true`,
      [req.personalConfianza.id, eventoId]
    );
    if (!access) throw Errors.forbidden('No tienes acceso a este evento');
  }

  const { rows: operadores } = await db.query(
    `SELECT id, nombre, codigo, activo, ultimo_acceso, created_at
     FROM operadores_camara
     WHERE evento_id = $1 AND activo = true
     ORDER BY created_at ASC`,
    [eventoId]
  );

  res.json({
    success: true,
    data: {
      operadores: operadores.map(o => ({
        id: o.id,
        nombre: o.nombre,
        codigo: o.codigo,
        ultimoAcceso: o.ultimo_acceso,
        createdAt: o.created_at,
      })),
      total: operadores.length,
    },
  });
}));

// ─── DELETE /operadores-camara/:operadorId - Deactivate a camera operator ───
router.delete('/operadores-camara/:operadorId', authenticateJWT, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const { operadorId } = req.params;

  // Resolve event first, then apply owner/delegated event permission.
  const { rows: [operador] } = await db.query(
    `SELECT oc.id, oc.evento_id, oc.nombre
     FROM operadores_camara oc
     JOIN eventos_palenque e ON oc.evento_id = e.id AND e.deleted_at IS NULL
     WHERE oc.id = $1`,
    [operadorId]
  );

  if (!operador) throw Errors.notFound('Operador no encontrado o no tienes permisos');
  await verifyEventStaff(operador.evento_id, req, 'puede_colaboradores');

  await db.query(
    `UPDATE operadores_camara SET activo = false WHERE id = $1`,
    [operadorId]
  );

  logger.info(`[Streaming] Camera operator deactivated: id=${operadorId}, evento=${operador.evento_id}, by=${userId}`);

  res.json({
    success: true,
    data: { message: 'Operador de cámara desactivado', id: operadorId },
  });
}));

// ─── POST /auth-operador - Camera operator login (no auth required) ───
router.post('/auth-operador', asyncHandler(async (req, res) => {
  const { codigoEvento, codigoOperador } = req.body;

  if (!codigoEvento || !codigoOperador) {
    throw Errors.badRequest('codigoEvento y codigoOperador son requeridos');
  }

  // Find event by access code
  const { rows: [evento] } = await db.query(
    `SELECT id, nombre FROM eventos_palenque
     WHERE codigo_acceso = $1 AND deleted_at IS NULL`,
    [codigoEvento.toUpperCase().trim()]
  );

  if (!evento) throw Errors.notFound('Evento no encontrado con ese código');

  // Find operator by event + code + active
  const { rows: [operador] } = await db.query(
    `SELECT id, nombre FROM operadores_camara
     WHERE evento_id = $1 AND codigo = $2 AND activo = true`,
    [evento.id, codigoOperador.toUpperCase().trim()]
  );

  if (!operador) throw Errors.notFound('Operador no encontrado o código inválido');

  // Generate limited JWT for camera operator
  const jwt = require('jsonwebtoken');
  const token = jwt.sign(
    {
      operadorCamaraId: operador.id,
      eventoId: evento.id,
      nombre: operador.nombre,
      type: 'operador_camara',
    },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );

  // Update last access
  await db.query(
    `UPDATE operadores_camara SET ultimo_acceso = NOW() WHERE id = $1`,
    [operador.id]
  );

  logger.info(`[Streaming] Camera operator authenticated: operador=${operador.id}, evento=${evento.id}`);

  res.json({
    success: true,
    data: {
      token,
      evento: { id: evento.id, nombre: evento.nombre },
      operador: { id: operador.id, nombre: operador.nombre },
    },
  });
}));

// ─── GET /main-anillo/:eventoId — Get current main camera for pantalla ───
router.get('/main-anillo/:eventoId', asyncHandler(async (req, res) => {
  const anillo = mainAnilloStore[req.params.eventoId] || 'A';
  res.json({ success: true, data: { anillo } });
}));

// ─── PUT /main-anillo/:eventoId — Set main camera from panel ───
router.put('/main-anillo/:eventoId', authenticateJWT, asyncHandler(async (req, res) => {
  const { anillo } = req.body;
  if (!anillo || !['A', 'B'].includes(anillo)) {
    return res.status(400).json({ success: false, error: 'anillo debe ser A o B' });
  }
  mainAnilloStore[req.params.eventoId] = anillo;

  // Sync es_principal in DB so /streaming/evento/:id reflects the change
  const pattern = anillo === 'A' ? '%anillo%a%' : '%anillo%b%';
  await db.query(
    `UPDATE streams_evento SET es_principal = false WHERE evento_id = $1 AND estado = 'activo'`,
    [req.params.eventoId]
  );
  await db.query(
    `UPDATE streams_evento SET es_principal = true
     WHERE evento_id = $1 AND estado = 'activo' AND LOWER(nombre_camara) LIKE $2`,
    [req.params.eventoId, pattern]
  );

  logger.info(`[Streaming] Main anillo set to ${anillo} for evento ${req.params.eventoId}`);
  res.json({ success: true, data: { anillo } });
}));

// ── Pantalla commands (in-memory, ephemeral) ──
const pantallaCommands = {};
const pantallaCartel = {}; // { eventoId: { activo: true, url: '/palenque/cartel-dia5.html' } }

// POST — send command to pantalla
router.post('/pantalla-cmd/:eventoId', authenticateJWT, asyncHandler(async (req, res) => {
  const { eventoId } = req.params;
  const { tipo, mensaje } = req.body; // tipo: 'publicidad' | 'aviso'

  if (!tipo) {
    return res.status(400).json({ success: false, error: { message: 'tipo requerido' } });
  }

  pantallaCommands[eventoId] = {
    tipo,
    mensaje: mensaje || null,
    timestamp: Date.now(),
  };

  res.json({ success: true });
}));

// GET — pantalla polls for commands
router.get('/pantalla-cmd/:eventoId', asyncHandler(async (req, res) => {
  const { eventoId } = req.params;
  const cmd = pantallaCommands[eventoId];

  if (!cmd) {
    return res.json({ success: true, data: null });
  }

  // Command expires after 10 seconds (prevent stale replays)
  if (Date.now() - cmd.timestamp > 10000) {
    delete pantallaCommands[eventoId];
    return res.json({ success: true, data: null });
  }

  // Return and clear (one-time delivery)
  delete pantallaCommands[eventoId];
  res.json({ success: true, data: cmd });
}));

// ── Cartel state (persistent in DB via imagen_cartel_url) ──
router.post('/cartel/:eventoId', authenticateJWT, asyncHandler(async (req, res) => {
  const { eventoId } = req.params;
  const { activo, url } = req.body;
  const cartelUrl = activo ? (url || '/palenque/cartel-dia6.html') : null;
  await db.query(
    'UPDATE eventos_palenque SET imagen_cartel_url = $1, updated_at = NOW() WHERE id = $2',
    [cartelUrl, eventoId]
  );
  res.json({ success: true, data: { activo: !!cartelUrl, url: cartelUrl } });
}));

router.get('/cartel/:eventoId', asyncHandler(async (req, res) => {
  const { eventoId } = req.params;
  const { rows } = await db.query(
    'SELECT imagen_cartel_url FROM eventos_palenque WHERE id = $1',
    [eventoId]
  );
  const url = rows[0]?.imagen_cartel_url;
  res.json({ success: true, data: { activo: !!url, url: url || null } });
}));

// ── YouTube Search Proxy (avoid CORS + API key exposure) ──
router.get('/youtube-search', authenticateJWT, asyncHandler(async (req, res) => {
  const q = req.query.q;
  if (!q || q.length < 2) {
    return res.json({ success: true, data: [] });
  }

  const YT_API_KEY = process.env.YOUTUBE_API_KEY || process.env.GOOGLE_API_KEY;
  if (!YT_API_KEY) {
    return res.status(500).json({ success: false, error: { message: 'YouTube API key no configurada' } });
  }

  try {
    const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10&maxResults=15&q=${encodeURIComponent(q)}&key=${YT_API_KEY}`;
    const response = await fetch(url);
    const data = await response.json();

    if (data.error) {
      logger.error('YouTube API error:', data.error.message);
      return res.status(500).json({ success: false, error: { message: data.error.message } });
    }

    const items = (data.items || []).map(v => ({
      videoId: v.id?.videoId,
      title: v.snippet?.title || 'Sin título',
      channel: v.snippet?.channelTitle || '',
      thumbnail: v.snippet?.thumbnails?.medium?.url || v.snippet?.thumbnails?.default?.url || '',
      duration: '',
    })).filter(v => v.videoId);

    res.json({ success: true, data: items });
  } catch (err) {
    logger.error('YouTube search error:', err.message);
    res.status(500).json({ success: false, error: { message: 'Error buscando música' } });
  }
}));

// ─── GET /slots/:eventoId — Get current slot assignments (public, pantalla polls this) ───
router.get('/slots/:eventoId', asyncHandler(async (req, res) => {
  const { eventoId } = req.params;
  let assigned = slotAssignments[eventoId];

  // Auto-assign from DB if no manual assignment yet
  if (!assigned || (!assigned.A && !assigned.B)) {
    const { rows } = await db.query(
      `SELECT stream_key, nombre_camara FROM streams_evento
       WHERE evento_id = $1 AND estado = 'activo'
       ORDER BY es_principal DESC, created_at ASC`,
      [eventoId]
    );
    assigned = {};
    if (rows.length >= 1) {
      assigned.A = { streamKey: rows[0].stream_key, label: rows[0].nombre_camara || 'Fuente 1' };
    }
    if (rows.length >= 2) {
      assigned.B = { streamKey: rows[1].stream_key, label: rows[1].nombre_camara || 'Fuente 2' };
    }
  }

  res.json({
    success: true,
    data: {
      A: assigned.A || null,
      B: assigned.B || null,
    },
  });
}));

// ─── PUT /slots/:eventoId — Assign a source stream to an output slot ───
router.put('/slots/:eventoId', authenticateJWT, asyncHandler(async (req, res) => {
  const { eventoId } = req.params;
  const { slot, streamKey } = req.body;

  if (!slot || !['A', 'B'].includes(slot)) {
    throw Errors.badRequest('slot debe ser A o B');
  }
  if (!streamKey) throw Errors.badRequest('streamKey es requerido');

  // Verify the stream exists and is active for this event
  const { rows: [stream] } = await db.query(
    `SELECT stream_key, nombre_camara FROM streams_evento
     WHERE stream_key = $1 AND evento_id = $2 AND estado = 'activo'`,
    [streamKey, eventoId]
  );

  if (!stream) throw Errors.notFound('Stream no encontrado o no está activo');

  if (!slotAssignments[eventoId]) slotAssignments[eventoId] = {};
  slotAssignments[eventoId][slot] = {
    streamKey: stream.stream_key,
    label: stream.nombre_camara || streamKey,
  };

  // Sync mainAnilloStore for backward compat with old panel/pantalla
  mainAnilloStore[eventoId] = slot === 'A'
    ? (slotAssignments[eventoId].A ? 'A' : 'B')
    : (slotAssignments[eventoId].B ? 'B' : 'A');

  logger.info(`[Streaming] Slot ${slot} assigned to ${streamKey} (${stream.nombre_camara}) for evento ${eventoId}`);

  res.json({
    success: true,
    data: {
      slot,
      streamKey: stream.stream_key,
      label: stream.nombre_camara,
    },
  });
}));

// ─── GET /fuentes/:eventoId — List all active sources for the switcher panel ───
router.get('/fuentes/:eventoId', asyncHandler(async (req, res) => {
  const { eventoId } = req.params;

  const { rows: streams } = await db.query(
    `SELECT s.id, s.stream_key, s.nombre_camara, s.es_principal, s.started_at,
            COALESCE(oc.nombre, 'Organizador') as origen
     FROM streams_evento s
     JOIN eventos_palenque e ON e.id = s.evento_id
     LEFT JOIN operadores_camara oc ON s.operador_id = oc.id
     WHERE s.evento_id = $1 AND s.estado = 'activo'
       AND e.deleted_at IS NULL
       AND e.estado IN ('programado', 'en_curso', 'pausado')
     ORDER BY s.created_at ASC`,
    [eventoId]
  );

  // Current slot assignments
  const assigned = slotAssignments[eventoId] || {};

  res.json({
    success: true,
    data: {
      fuentes: streams.map(s => ({
        id: s.id,
        streamKey: s.stream_key,
        label: s.nombre_camara || 'Sin nombre',
        origen: s.origen,
        startedAt: s.started_at,
        assignedSlot: (assigned.A && assigned.A.streamKey === s.stream_key) ? 'A'
                    : (assigned.B && assigned.B.streamKey === s.stream_key) ? 'B'
                    : null,
      })),
      slots: {
        A: assigned.A || null,
        B: assigned.B || null,
      },
    },
  });
}));

function formatDuration(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

module.exports = router;
