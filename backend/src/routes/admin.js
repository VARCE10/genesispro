/**
 * Admin Routes - Full management panel
 */
const express = require('express');
const { body, query, param } = require('express-validator');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const db = require('../config/database');
const { stripe, EMPRESARIO_CONFIG, PRICE_IDS } = require('../config/stripe');
const { authenticateJWT, requireAdmin } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errorHandler');
const { validateRequest } = require('../middleware/validator');
const logger = require('../config/logger');

// Rate limiters
const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 min
  max: 5, // 5 intentos
  message: { success: false, error: 'Demasiados intentos. Espere 15 minutos.' }
});

const trackLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 min
  max: 10,
  message: { success: false, error: 'Rate limit' }
});

// Audit log helper
async function logAdminAction(adminId, accion, entidad, entidadId, detalles, req) {
  try {
    await db.query(
      'INSERT INTO admin_audit_log (admin_id, accion, entidad, entidad_id, detalles, ip, user_agent) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [adminId, accion, entidad, entidadId, detalles ? JSON.stringify(detalles) : null, req.ip, req.headers['user-agent']]
    );
  } catch (err) {
    if (process.env.NODE_ENV !== 'production') console.error('Audit log error:', err);
  }
}

// ============================================
// PUBLIC ENDPOINTS (no auth required)
// ============================================

// Admin login
router.post('/login', adminLoginLimiter, [
  body('email').isEmail(),
  body('password').notEmpty()
], asyncHandler(async (req, res) => {
  const errors = require('express-validator').validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, error: 'Datos inválidos' });
  }

  const { email, password } = req.body;

  const { rows } = await db.query(
    'SELECT id, email, nombre, rol, password_hash FROM usuarios WHERE email = $1 AND rol = $2 AND deleted_at IS NULL',
    [email, 'admin']
  );

  if (rows.length === 0) {
    return res.status(401).json({ success: false, error: 'Credenciales inválidas' });
  }

  const user = rows[0];
  const validPassword = await bcrypt.compare(password, user.password_hash);
  if (!validPassword) {
    return res.status(401).json({ success: false, error: 'Credenciales inválidas' });
  }

  const token = jwt.sign(
    { userId: user.id, rol: user.rol },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );

  // Audit log
  await logAdminAction(user.id, 'login', 'admin', user.id, null, req);

  logger.info(`Admin login: ${user.email} from ${req.ip}`);
  res.json({
    success: true,
    data: {
      token,
      user: { id: user.id, email: user.email, nombre: user.nombre, rol: user.rol }
    }
  });
}));

// Track APK download (no auth)
router.post('/track-download', trackLimiter, asyncHandler(async (req, res) => {
  const { plataforma, version } = req.body;
  try {
    await db.query(
      'INSERT INTO descargas_apk (ip, user_agent, referer, plataforma, version) VALUES ($1, $2, $3, $4, $5)',
      [req.ip, req.headers['user-agent'], req.headers.referer, plataforma || 'android', version || 'v1.9.1']
    );
  } catch (err) {
    // Table might not exist yet, don't crash
    if (process.env.NODE_ENV !== 'production') console.error('track-download error:', err.message);
  }
  res.json({ success: true });
}));

// Track app analytics (optional auth)
router.post('/track-analytics', trackLimiter, asyncHandler(async (req, res) => {
  const { events } = req.body;
  if (!events || !Array.isArray(events) || events.length === 0) {
    return res.json({ success: true });
  }
  const batch = events.slice(0, 50);

  let userId = null;
  try {
    const authHeader = req.headers.authorization;
    if (authHeader) {
      const token = authHeader.split(' ')[1];
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      userId = decoded.userId;
    }
  } catch {}

  try {
    for (const e of batch) {
      await db.query(
        'INSERT INTO app_analytics (usuario_id, evento, pantalla, accion, datos, duracion_ms, session_id, app_version, plataforma) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [userId, e.evento, e.pantalla, e.accion, e.datos ? JSON.stringify(e.datos) : null, e.duracion_ms, e.session_id, e.app_version, e.plataforma]
      );
    }
  } catch (err) {
    if (process.env.NODE_ENV !== 'production') console.error('track-analytics error:', err.message);
  }
  res.json({ success: true });
}));

// ============================================
// PROTECTED ENDPOINTS (auth + admin required)
// ============================================
router.use(authenticateJWT);
router.use(requireAdmin);

// ============================================
// DASHBOARD STATS
// ============================================

router.get('/dashboard', asyncHandler(async (req, res) => {
  const safe = (promise, fallback) => promise.catch(() => ({ rows: [fallback] }));

  const [
    usersRes,
    empresariosRes,
    avesRes,
    eventosRes,
    suscripcionesRes,
    ingresosRes,
    recentUsersRes,
    activeStreamsRes,
    descargasRes,
    pushTokensRes,
  ] = await Promise.all([
    safe(db.query(`SELECT COUNT(*) as total,
      COUNT(*) FILTER (WHERE activo = true AND deleted_at IS NULL) as activos,
      COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '30 days') as nuevos_30d,
      COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days') as nuevos_7d
      FROM usuarios`), { total: 0, activos: 0, nuevos_30d: 0, nuevos_7d: 0 }),
    safe(db.query(`SELECT COUNT(*) as total,
      COUNT(*) FILTER (WHERE plan_empresario = 'empresario_basico') as basico,
      COUNT(*) FILTER (WHERE plan_empresario = 'empresario_pro') as pro,
      COUNT(*) FILTER (WHERE plan_empresario = 'empresario_premium') as premium
      FROM usuarios WHERE plan_empresario IS NOT NULL`), { total: 0, basico: 0, pro: 0, premium: 0 }),
    safe(db.query(`SELECT COUNT(*) as total FROM aves WHERE deleted_at IS NULL`), { total: 0 }),
    safe(db.query(`SELECT COUNT(*) as total,
      COUNT(*) FILTER (WHERE estado = 'en_curso') as en_curso,
      COUNT(*) FILTER (WHERE estado = 'programado') as programados,
      COUNT(*) FILTER (WHERE estado = 'finalizado') as finalizados
      FROM eventos_palenque WHERE deleted_at IS NULL`), { total: 0, en_curso: 0, programados: 0, finalizados: 0 }),
    safe(db.query(`SELECT COUNT(*) as total,
      COUNT(*) FILTER (WHERE estado = 'activa') as activas
      FROM suscripciones`), { total: 0, activas: 0 }),
    safe(db.query(`SELECT
      COALESCE(SUM(monto) FILTER (WHERE tipo = 'ingreso'), 0) as ingresos,
      COALESCE(SUM(monto) FILTER (WHERE tipo = 'egreso'), 0) as egresos
      FROM transacciones WHERE fecha > NOW() - INTERVAL '30 days'`), { ingresos: 0, egresos: 0 }),
    safe(db.query(`SELECT id, email, nombre, rol, plan_actual, plan_empresario, created_at
      FROM usuarios WHERE deleted_at IS NULL
      ORDER BY created_at DESC LIMIT 10`), []),
    safe(db.query(`SELECT COUNT(*) as total FROM streams_evento WHERE estado = 'activo'`), { total: 0 }),
    safe(db.query(`SELECT COUNT(*) as total FROM descargas_apk`), { total: 0 }),
    safe(db.query(`SELECT COUNT(*) as total FROM push_tokens WHERE activo = true`), { total: 0 }),
  ]);

  res.json({
    success: true,
    data: {
      usuarios: usersRes.rows[0],
      empresarios: empresariosRes.rows[0],
      aves: avesRes.rows[0],
      eventos: eventosRes.rows[0],
      suscripciones: suscripcionesRes.rows[0],
      ingresos_30d: ingresosRes.rows[0],
      usuarios_recientes: recentUsersRes.rows,
      streams_activos: parseInt(activeStreamsRes.rows[0].total),
      descargas_apk: parseInt(descargasRes.rows[0].total),
      push_tokens: parseInt(pushTokensRes.rows[0].total),
    }
  });
}));

// ============================================
// USERS MANAGEMENT
// ============================================

router.get('/usuarios', asyncHandler(async (req, res) => {
  const { page = 1, limit = 50, search, rol, plan, activo } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(limit);

  let where = 'WHERE deleted_at IS NULL';
  const params = [];
  let paramIdx = 1;

  if (search) {
    where += ` AND (email ILIKE $${paramIdx} OR nombre ILIKE $${paramIdx})`;
    params.push(`%${search}%`);
    paramIdx++;
  }
  if (rol) {
    where += ` AND rol = $${paramIdx}`;
    params.push(rol);
    paramIdx++;
  }
  if (plan) {
    where += ` AND plan_actual = $${paramIdx}`;
    params.push(plan);
    paramIdx++;
  }
  if (activo !== undefined) {
    where += ` AND activo = $${paramIdx}`;
    params.push(activo === 'true');
    paramIdx++;
  }

  const countRes = await db.query(`SELECT COUNT(*) FROM usuarios ${where}`, params);
  const total = parseInt(countRes.rows[0].count);

  const { rows } = await db.query(
    `SELECT id, email, nombre, telefono, ubicacion, rol, plan_actual, plan_empresario,
      suscripcion_activa_id, activo, email_verificado, ultimo_acceso, created_at, updated_at
    FROM usuarios ${where}
    ORDER BY created_at DESC
    LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`,
    [...params, parseInt(limit), offset]
  );

  res.json({
    success: true,
    data: rows,
    pagination: {
      total,
      page: parseInt(page),
      limit: parseInt(limit),
      pages: Math.ceil(total / parseInt(limit)),
    }
  });
}));

router.get('/usuarios/:id',
  param('id').isUUID(),
  validateRequest,
  asyncHandler(async (req, res) => {
    const uid = req.params.id;

    // User profile + counts
    const { rows } = await db.query(
      `SELECT id, email, nombre, telefono, ubicacion, rol, plan_actual, plan_empresario,
        activo, email_verificado, ultimo_acceso, nombre_gallera, created_at, updated_at,
        (SELECT COUNT(*) FROM aves WHERE usuario_id = u.id AND deleted_at IS NULL) as total_aves,
        (SELECT COUNT(*) FROM aves WHERE usuario_id = u.id AND deleted_at IS NULL AND sexo = 'M') as aves_machos,
        (SELECT COUNT(*) FROM aves WHERE usuario_id = u.id AND deleted_at IS NULL AND sexo = 'H') as aves_hembras,
        (SELECT COUNT(*) FROM combates c JOIN aves a ON c.macho_id = a.id WHERE a.usuario_id = u.id AND c.deleted_at IS NULL) as total_combates,
        (SELECT COUNT(*) FROM combates c JOIN aves a ON c.macho_id = a.id WHERE a.usuario_id = u.id AND c.deleted_at IS NULL AND c.resultado = 'victoria') as combates_ganados,
        (SELECT COUNT(*) FROM combates c JOIN aves a ON c.macho_id = a.id WHERE a.usuario_id = u.id AND c.deleted_at IS NULL AND c.resultado = 'derrota') as combates_perdidos,
        (SELECT COUNT(*) FROM vacunas v JOIN aves a ON v.ave_id = a.id WHERE a.usuario_id = u.id) as total_vacunas,
        (SELECT COUNT(*) FROM desparasitaciones d JOIN aves a ON d.ave_id = a.id WHERE a.usuario_id = u.id) as total_desparasitaciones,
        (SELECT COUNT(*) FROM consultas_veterinarias cv JOIN aves a ON cv.ave_id = a.id WHERE a.usuario_id = u.id) as total_consultas,
        (SELECT COUNT(*) FROM tratamientos t JOIN aves a ON t.ave_id = a.id WHERE a.usuario_id = u.id) as total_tratamientos,
        (SELECT COUNT(*) FROM formulas WHERE usuario_id = u.id) as total_formulas,
        (SELECT COUNT(*) FROM observaciones_gallera WHERE usuario_id = u.id) as total_observaciones,
        (SELECT COUNT(*) FROM transacciones WHERE usuario_id = u.id) as total_transacciones,
        (SELECT COUNT(*) FROM eventos_palenque WHERE organizador_id = u.id AND deleted_at IS NULL) as total_eventos
      FROM usuarios u WHERE u.id = $1 AND u.deleted_at IS NULL`,
      [uid]
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, error: { message: 'Usuario no encontrado' } });
    }

    // Recent app activity (last 20 analytics events)
    let actividad = [];
    try {
      const actRes = await db.query(
        `SELECT evento, pantalla, accion, datos, created_at
         FROM app_analytics WHERE usuario_id = $1
         ORDER BY created_at DESC LIMIT 20`,
        [uid]
      );
      actividad = actRes.rows;
    } catch {}

    // Activity summary (screens most used, last 30 days)
    let pantallas_top = [];
    try {
      const ptRes = await db.query(
        `SELECT pantalla, COUNT(*) as veces
         FROM app_analytics WHERE usuario_id = $1 AND evento = 'screen_view'
           AND created_at > NOW() - INTERVAL '30 days'
         GROUP BY pantalla ORDER BY veces DESC LIMIT 10`,
        [uid]
      );
      pantallas_top = ptRes.rows;
    } catch {}

    // Days active (unique days with activity in last 30d)
    let dias_activo = 0;
    try {
      const dRes = await db.query(
        `SELECT COUNT(DISTINCT DATE(created_at)) as dias
         FROM app_analytics WHERE usuario_id = $1
           AND created_at > NOW() - INTERVAL '30 days'`,
        [uid]
      );
      dias_activo = parseInt(dRes.rows[0]?.dias || 0);
    } catch {}

    res.json({
      success: true,
      data: {
        ...rows[0],
        dias_activo_30d: dias_activo,
        pantallas_top,
        actividad_reciente: actividad
      }
    });
  })
);

router.put('/usuarios/:id',
  param('id').isUUID(),
  validateRequest,
  asyncHandler(async (req, res) => {
    const { nombre, telefono, ubicacion, rol, plan_actual, plan_empresario, activo } = req.body;
    const updates = [];
    const params = [];
    let idx = 1;

    if (nombre !== undefined) { updates.push(`nombre = $${idx++}`); params.push(nombre); }
    if (telefono !== undefined) { updates.push(`telefono = $${idx++}`); params.push(telefono); }
    if (ubicacion !== undefined) { updates.push(`ubicacion = $${idx++}`); params.push(ubicacion); }
    if (rol !== undefined) { updates.push(`rol = $${idx++}`); params.push(rol); }
    if (plan_actual !== undefined) { updates.push(`plan_actual = $${idx++}`); params.push(plan_actual); }
    if (plan_empresario !== undefined) { updates.push(`plan_empresario = $${idx++}`); params.push(plan_empresario || null); }
    if (activo !== undefined) { updates.push(`activo = $${idx++}`); params.push(activo); }

    if (updates.length === 0) {
      return res.status(400).json({ success: false, error: { message: 'No hay campos para actualizar' } });
    }

    updates.push(`updated_at = NOW()`);
    params.push(req.params.id);

    const { rows } = await db.query(
      `UPDATE usuarios SET ${updates.join(', ')} WHERE id = $${idx} AND deleted_at IS NULL
       RETURNING id, email, nombre, rol, plan_actual, plan_empresario, activo`,
      params
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, error: { message: 'Usuario no encontrado' } });
    }

    logger.info(`Admin ${req.userId} updated user ${req.params.id}:`, req.body);
    await logAdminAction(req.userId, 'update_user', 'usuarios', req.params.id, req.body, req);
    res.json({ success: true, data: rows[0] });
  })
);

// Reset user password (admin sets new password)
router.post('/usuarios/:id/reset-password',
  param('id').isUUID(),
  body('password').isLength({ min: 6 }).withMessage('Minimo 6 caracteres'),
  validateRequest,
  asyncHandler(async (req, res) => {
    const salt = await bcrypt.genSalt(12);
    const hash = await bcrypt.hash(req.body.password, salt);

    await db.query(
      `UPDATE usuarios SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
      [hash, req.params.id]
    );

    // Revoke all refresh tokens
    await db.query(
      `UPDATE refresh_tokens SET revoked = true, revoked_at = NOW(), revoked_reason = 'admin_reset'
       WHERE usuario_id = $1 AND revoked = false`,
      [req.params.id]
    );

    logger.info(`Admin ${req.userId} reset password for user ${req.params.id}`);
    await logAdminAction(req.userId, 'reset_password', 'usuarios', req.params.id, null, req);
    res.json({ success: true, message: 'Contraseña actualizada' });
  })
);

// Soft delete user
router.delete('/usuarios/:id',
  param('id').isUUID(),
  validateRequest,
  asyncHandler(async (req, res) => {
    if (req.params.id === req.userId) {
      return res.status(400).json({ success: false, error: { message: 'No puedes eliminar tu propia cuenta de admin' } });
    }

    await db.query(
      `UPDATE usuarios SET deleted_at = NOW(), activo = false, updated_at = NOW() WHERE id = $1`,
      [req.params.id]
    );

    logger.info(`Admin ${req.userId} deleted user ${req.params.id}`);
    await logAdminAction(req.userId, 'delete_user', 'usuarios', req.params.id, null, req);
    res.json({ success: true, message: 'Usuario eliminado' });
  })
);

// ============================================
// EMPRESARIO MANAGEMENT
// ============================================

// Grant empresario access
router.post('/empresarios/grant',
  body('usuario_id').isUUID(),
  body('plan').isIn(['empresario_basico', 'empresario_pro', 'empresario_premium']),
  validateRequest,
  asyncHandler(async (req, res) => {
    const { usuario_id, plan } = req.body;

    const { rows } = await db.query(
      `UPDATE usuarios SET plan_empresario = $1, rol = 'empresario', updated_at = NOW()
       WHERE id = $2 AND deleted_at IS NULL
       RETURNING id, email, nombre, plan_empresario, rol`,
      [plan, usuario_id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, error: { message: 'Usuario no encontrado' } });
    }

    logger.info(`Admin ${req.userId} granted empresario ${plan} to user ${usuario_id}`);
    await logAdminAction(req.userId, 'grant_empresario', 'usuarios', usuario_id, { plan }, req);
    res.json({ success: true, data: rows[0], message: `Plan ${plan} asignado exitosamente` });
  })
);

// Revoke empresario access
router.post('/empresarios/revoke',
  body('usuario_id').isUUID(),
  validateRequest,
  asyncHandler(async (req, res) => {
    const { usuario_id } = req.body;

    const { rows } = await db.query(
      `UPDATE usuarios SET plan_empresario = NULL, rol = 'usuario', updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING id, email, nombre, plan_empresario, rol`,
      [usuario_id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, error: { message: 'Usuario no encontrado' } });
    }

    logger.info(`Admin ${req.userId} revoked empresario from user ${usuario_id}`);
    await logAdminAction(req.userId, 'revoke_empresario', 'usuarios', usuario_id, null, req);
    res.json({ success: true, data: rows[0], message: 'Acceso empresario revocado' });
  })
);

// List all empresarios
router.get('/empresarios', asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    `SELECT u.id, u.email, u.nombre, u.telefono, u.plan_empresario, u.rol,
      u.activo, u.created_at, u.ultimo_acceso,
      (SELECT COUNT(*) FROM eventos_palenque ep WHERE ep.organizador_id = u.id AND ep.deleted_at IS NULL) as total_eventos,
      (SELECT COUNT(*) FROM streams_evento se WHERE se.usuario_id = u.id AND se.estado = 'activo') as streams_activos
    FROM usuarios u
    WHERE u.plan_empresario IS NOT NULL AND u.deleted_at IS NULL
    ORDER BY u.created_at DESC`
  );

  res.json({ success: true, data: rows });
}));

// Empresario profile with events drill-down
router.get('/empresarios/:id',
  param('id').isUUID(),
  validateRequest,
  asyncHandler(async (req, res) => {
    const uid = req.params.id;

    // User profile
    const { rows } = await db.query(
      `SELECT id, email, nombre, telefono, ubicacion, nombre_gallera, logo_gallera_url,
        plan_actual, plan_empresario, rol, activo, created_at, ultimo_acceso
      FROM usuarios WHERE id = $1 AND deleted_at IS NULL`, [uid]
    );
    if (rows.length === 0) {
      return res.status(404).json({ success: false, error: { message: 'Empresario no encontrado' } });
    }

    // All events
    const evRes = await db.query(
      `SELECT ep.id, ep.nombre, ep.estado, ep.modo, ep.tipo_derby, ep.fecha,
        ep.lugar, ep.costo_inscripcion, ep.costo_por_pelea, ep.premio_campeon,
        ep.porcentaje_corretaje, ep.created_at,
        (SELECT COUNT(*) FROM participantes_evento pe WHERE pe.evento_id = ep.id) as participantes,
        (SELECT COUNT(*) FROM peleas pel WHERE pel.evento_id = ep.id) as peleas,
        (SELECT COUNT(DISTINCT pd.id) FROM partidos_derby pd WHERE pd.evento_id = ep.id) as partidos_derby,
        (SELECT COALESCE(SUM(monto), 0) FROM caja_evento ce WHERE ce.evento_id = ep.id AND ce.tipo = 'ingreso') as ingresos,
        (SELECT COALESCE(SUM(monto), 0) FROM caja_evento ce WHERE ce.evento_id = ep.id AND ce.tipo = 'egreso') as egresos
      FROM eventos_palenque ep
      WHERE ep.organizador_id = $1 AND ep.deleted_at IS NULL
      ORDER BY ep.created_at DESC`, [uid]
    );

    // Followers count
    let seguidores = 0;
    try {
      const segRes = await db.query(
        'SELECT COUNT(*) as total FROM empresario_seguidores WHERE empresario_id = $1', [uid]
      );
      seguidores = parseInt(segRes.rows[0]?.total || 0);
    } catch {}

    // Total streams
    let streams = 0;
    try {
      const stRes = await db.query(
        'SELECT COUNT(*) as total FROM streams_evento WHERE usuario_id = $1', [uid]
      );
      streams = parseInt(stRes.rows[0]?.total || 0);
    } catch {}

    res.json({
      success: true,
      data: {
        ...rows[0],
        seguidores,
        total_streams: streams,
        eventos: evRes.rows
      }
    });
  })
);

// Event detail with all records
router.get('/eventos/:id',
  param('id').isUUID(),
  validateRequest,
  asyncHandler(async (req, res) => {
    const eid = req.params.id;

    // Event info
    const { rows } = await db.query(
      `SELECT ep.*, u.nombre as organizador_nombre, u.email as organizador_email
      FROM eventos_palenque ep
      JOIN usuarios u ON u.id = ep.organizador_id
      WHERE ep.id = $1`, [eid]
    );
    if (rows.length === 0) {
      return res.status(404).json({ success: false, error: { message: 'Evento no encontrado' } });
    }

    // Participantes
    const partRes = await db.query(
      `SELECT pe.id, pe.evento_id, pe.usuario_id, pe.rol, pe.estado, pe.numero_partido, pe.created_at,
        u.nombre as nombre_usuario, u.email, u.nombre_gallera
      FROM participantes_evento pe
      LEFT JOIN usuarios u ON u.id = pe.usuario_id
      WHERE pe.evento_id = $1
      ORDER BY pe.numero_partido ASC NULLS LAST`, [eid]
    );

    // Peleas
    const pelRes = await db.query(
      `SELECT p.id, p.numero_pelea, p.estado, p.resultado, p.peso_rojo, p.peso_verde,
        p.anillo_rojo, p.anillo_verde, p.tipo_victoria, p.anillo, p.created_at,
        ur.nombre_gallera as gallera_rojo, uv.nombre_gallera as gallera_verde
      FROM peleas p
      LEFT JOIN participantes_evento pr ON pr.id = p.partido_rojo_id
      LEFT JOIN usuarios ur ON ur.id = pr.usuario_id
      LEFT JOIN participantes_evento pv ON pv.id = p.partido_verde_id
      LEFT JOIN usuarios uv ON uv.id = pv.usuario_id
      WHERE p.evento_id = $1
      ORDER BY p.numero_pelea ASC`, [eid]
    );

    // Derby partidos
    const derbyRes = await db.query(
      `SELECT pd.id, pd.nombre, pd.numero_partido, pd.puntos, pd.perdidas,
        pd.es_comodin, pd.estado, pd.created_at,
        u.nombre as usuario_nombre, u.nombre_gallera
      FROM partidos_derby pd
      LEFT JOIN usuarios u ON u.id = pd.usuario_id
      WHERE pd.evento_id = $1
      ORDER BY pd.numero_partido ASC`, [eid]
    );

    // Caja (finanzas)
    const cajaRes = await db.query(
      `SELECT ce.tipo, ce.concepto, ce.monto, ce.created_at,
        u.nombre as creado_por_nombre
      FROM caja_evento ce
      LEFT JOIN usuarios u ON u.id = ce.creado_por
      WHERE ce.evento_id = $1
      ORDER BY ce.created_at DESC`, [eid]
    );

    // Avisos
    let avisos = [];
    try {
      const avRes = await db.query(
        `SELECT titulo, contenido, tipo, created_at
        FROM avisos_evento WHERE evento_id = $1
        ORDER BY created_at DESC`, [eid]
      );
      avisos = avRes.rows;
    } catch {}

    // Push tokens registrados para este evento
    let pushTokens = 0;
    try {
      const ptRes = await db.query(
        'SELECT COUNT(*) as total FROM evento_push_tokens WHERE evento_id = $1', [eid]
      );
      pushTokens = parseInt(ptRes.rows[0]?.total || 0);
    } catch {}

    // Viewers (stream)
    let maxViewers = 0;
    try {
      const vRes = await db.query(
        `SELECT COUNT(DISTINCT token) as total FROM stream_viewers
         WHERE evento_id = $1`, [eid]
      );
      maxViewers = parseInt(vRes.rows[0]?.total || 0);
    } catch {}

    res.json({
      success: true,
      data: {
        evento: rows[0],
        participantes: partRes.rows,
        peleas: pelRes.rows,
        derbys: derbyRes.rows,
        caja: cajaRes.rows,
        avisos,
        push_tokens: pushTokens,
        max_viewers: maxViewers
      }
    });
  })
);

// ============================================
// EVENTS OVERVIEW
// ============================================

router.get('/eventos', asyncHandler(async (req, res) => {
  const { estado, page = 1, limit = 50 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(limit);
  let where = 'WHERE ep.deleted_at IS NULL';
  const params = [];
  let idx = 1;

  if (estado) {
    where += ` AND ep.estado = $${idx++}`;
    params.push(estado);
  }

  const { rows } = await db.query(
    `SELECT ep.*, u.nombre as organizador_nombre, u.email as organizador_email,
      (SELECT COUNT(*) FROM participantes_evento pe WHERE pe.evento_id = ep.id) as total_participantes,
      (SELECT COUNT(*) FROM peleas pel WHERE pel.evento_id = ep.id) as total_peleas_registradas
    FROM eventos_palenque ep
    JOIN usuarios u ON u.id = ep.organizador_id
    ${where}
    ORDER BY ep.created_at DESC
    LIMIT $${idx} OFFSET $${idx + 1}`,
    [...params, parseInt(limit), offset]
  );

  res.json({ success: true, data: rows });
}));

// ============================================
// SUBSCRIPTIONS
// ============================================

router.get('/suscripciones', asyncHandler(async (req, res) => {
  const safe = (p, fb) => p.catch(() => ({ rows: [fb] }));

  const [userSubsRes, empSubsRes, userDetailRes, empDetailRes, revenueRes] = await Promise.all([
    safe(db.query(`SELECT
      COUNT(*) as total,
      COUNT(*) FILTER (WHERE estado = 'activa') as activas,
      COUNT(*) FILTER (WHERE estado = 'cancelada') as canceladas,
      COUNT(*) FILTER (WHERE estado = 'vencida') as vencidas,
      COUNT(*) FILTER (WHERE estado = 'pendiente') as pendientes,
      COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '30 days') as nuevas_30d
      FROM suscripciones`), { total: 0, activas: 0, canceladas: 0, vencidas: 0, pendientes: 0, nuevas_30d: 0 }),
    safe(db.query(`SELECT
      COUNT(*) as total,
      COUNT(*) FILTER (WHERE estado = 'activa') as activas,
      COUNT(*) FILTER (WHERE estado = 'cancelada') as canceladas
      FROM suscripciones_empresario`), { total: 0, activas: 0, canceladas: 0 }),
    safe(db.query(`SELECT s.*, u.email, u.nombre, p.nombre as plan_nombre
      FROM suscripciones s
      JOIN usuarios u ON u.id = s.usuario_id
      LEFT JOIN planes p ON p.id = s.plan_id
      ORDER BY s.created_at DESC LIMIT 50`), []),
    safe(db.query(`SELECT se.*, u.email, u.nombre
      FROM suscripciones_empresario se
      JOIN usuarios u ON u.id = se.usuario_id
      ORDER BY se.created_at DESC LIMIT 50`), []),
    safe(db.query(`SELECT
      COUNT(*) FILTER (WHERE u.plan_actual = 'basico') as usuarios_basico,
      COUNT(*) FILTER (WHERE u.plan_actual = 'pro') as usuarios_pro,
      COUNT(*) FILTER (WHERE u.plan_actual = 'premium') as usuarios_premium,
      COUNT(*) FILTER (WHERE u.plan_actual = 'trial') as usuarios_trial,
      COUNT(*) FILTER (WHERE u.plan_actual IS NULL OR u.plan_actual = '') as usuarios_sin_plan
      FROM usuarios u WHERE u.deleted_at IS NULL`), { usuarios_basico: 0, usuarios_pro: 0, usuarios_premium: 0, usuarios_trial: 0, usuarios_sin_plan: 0 }),
  ]);

  res.json({
    success: true,
    data: {
      usuario_subs: userSubsRes.rows[0],
      empresario_subs: empSubsRes.rows[0],
      usuario_subs_detalle: userDetailRes.rows || [],
      empresario_subs_detalle: empDetailRes.rows || [],
      planes_distribucion: revenueRes.rows[0],
    }
  });
}));

// ============================================
// DATABASE TABLES OVERVIEW
// ============================================

router.get('/database', asyncHandler(async (req, res) => {
  const { rows } = await db.query(`
    SELECT
      schemaname, tablename,
      pg_size_pretty(pg_total_relation_size(schemaname || '.' || tablename)) as size,
      (SELECT COUNT(*) FROM information_schema.columns c WHERE c.table_name = t.tablename) as columns
    FROM pg_tables t
    WHERE schemaname = 'public'
    ORDER BY pg_total_relation_size(schemaname || '.' || tablename) DESC
  `);

  // Get row counts for key tables
  const counts = await Promise.all([
    db.query(`SELECT 'usuarios' as t, COUNT(*) as c FROM usuarios WHERE deleted_at IS NULL`),
    db.query(`SELECT 'aves' as t, COUNT(*) as c FROM aves WHERE deleted_at IS NULL`),
    db.query(`SELECT 'combates' as t, COUNT(*) as c FROM combates WHERE deleted_at IS NULL`),
    db.query(`SELECT 'eventos_palenque' as t, COUNT(*) as c FROM eventos_palenque WHERE deleted_at IS NULL`),
    db.query(`SELECT 'peleas' as t, COUNT(*) as c FROM peleas`),
    db.query(`SELECT 'vacunas' as t, COUNT(*) as c FROM vacunas`),
    db.query(`SELECT 'transacciones' as t, COUNT(*) as c FROM transacciones`),
    db.query(`SELECT 'suscripciones' as t, COUNT(*) as c FROM suscripciones`),
    db.query(`SELECT 'push_tokens' as t, COUNT(*) as c FROM push_tokens WHERE activo = true`),
    db.query(`SELECT 'chat_mensajes' as t, COUNT(*) as c FROM chat_mensajes`),
    db.query(`SELECT 'alimentos' as t, COUNT(*) as c FROM alimentos`),
    db.query(`SELECT 'streams_evento' as t, COUNT(*) as c FROM streams_evento`),
  ].map(p => p.catch(() => ({ rows: [{ t: '?', c: 0 }] }))));

  const rowCounts = {};
  counts.forEach(r => { rowCounts[r.rows[0].t] = parseInt(r.rows[0].c); });

  res.json({ success: true, data: { tables: rows, row_counts: rowCounts } });
}));

// ============================================
// SYSTEM LOGS / ACTIVITY
// ============================================

router.get('/activity', asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    `(SELECT 'registro' as tipo, u.nombre as detalle, u.email, u.created_at as fecha
     FROM usuarios u WHERE u.deleted_at IS NULL ORDER BY u.created_at DESC LIMIT 15)
     UNION ALL
     (SELECT 'evento' as tipo, ep.nombre as detalle, u.email, ep.created_at as fecha
     FROM eventos_palenque ep JOIN usuarios u ON u.id = ep.organizador_id
     WHERE ep.deleted_at IS NULL ORDER BY ep.created_at DESC LIMIT 15)
     UNION ALL
     (SELECT 'combate' as tipo, CONCAT('Pelea #', p.numero_pelea) as detalle, ep.nombre as email, p.created_at as fecha
     FROM peleas p JOIN eventos_palenque ep ON ep.id = p.evento_id
     ORDER BY p.created_at DESC LIMIT 15)
     UNION ALL
     (SELECT 'stream' as tipo, CONCAT(ep.nombre, ' - ', se.estado) as detalle, u.email, se.created_at as fecha
     FROM streams_evento se JOIN eventos_palenque ep ON ep.id = se.evento_id JOIN usuarios u ON u.id = se.usuario_id
     ORDER BY se.created_at DESC LIMIT 10)
     ORDER BY fecha DESC LIMIT 50`
  );

  res.json({ success: true, data: rows });
}));

// ============================================
// SEND EMAIL (admin utility)
// ============================================

router.post('/send-email', asyncHandler(async (req, res) => {
  const { to, subject, html } = req.body;
  if (!to || !subject || !html) {
    return res.status(400).json({ success: false, error: { message: 'to, subject y html requeridos' } });
  }

  const resendKey = process.env.RESEND_API_KEY;
  if (!resendKey) {
    return res.status(500).json({ success: false, error: { message: 'RESEND_API_KEY no configurada' } });
  }

  const resendRes = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.RESEND_FROM || 'GenesisPro <noreply@genesispro.vip>',
      to: Array.isArray(to) ? to : [to],
      subject,
      html,
    }),
  });
  const data = await resendRes.json();

  if (!resendRes.ok) throw new Error(data.message || 'Error enviando email');
  logger.info(`Admin ${req.userId} sent email to ${to}: ${subject}`);
  await logAdminAction(req.userId, 'send_email', 'email', null, { to, subject }, req);
  res.json({ success: true, data });
}));

// ============================================
// EMPRESARIO PAYMENT LINKS
// ============================================

router.post('/empresario-payment-link',
  body('empresarioId').isUUID().withMessage('empresarioId debe ser UUID válido'),
  body('plan').isIn(['empresario_basico', 'empresario_pro', 'empresario_premium']).withMessage('Plan no válido'),
  body('precioCustom').optional().isInt({ min: 100 }).withMessage('Precio mínimo $100 MXN'),
  body('descripcion').optional().isString().trim(),
  validateRequest,
  asyncHandler(async (req, res) => {
    const { empresarioId, plan, precioCustom, descripcion } = req.body;

    // Get empresario user
    const { rows: [user] } = await db.query(
      'SELECT id, email, nombre, stripe_customer_id_empresario FROM usuarios WHERE id = $1 AND deleted_at IS NULL',
      [empresarioId]
    );

    if (!user) {
      return res.status(404).json({ success: false, error: { message: 'Usuario no encontrado' } });
    }

    const config = EMPRESARIO_CONFIG[plan];
    const precioFinal = precioCustom || config.precio;
    const priceId = PRICE_IDS[plan];

    let lineItems;

    if (priceId && !precioCustom) {
      // Use existing Stripe price (recurring subscription)
      lineItems = [{ price: priceId, quantity: 1 }];
    } else {
      // Create ad-hoc price (custom amount or no priceId configured)
      lineItems = [{
        price_data: {
          currency: 'mxn',
          product_data: {
            name: `${config.nombre} - GenesisPro`,
            description: descripcion || `Membresía ${config.nombre} para organizadores de eventos`,
          },
          unit_amount: precioFinal * 100, // centavos
          recurring: { interval: 'month' },
        },
        quantity: 1,
      }];
    }

    // Create payment link
    const paymentLink = await stripe.paymentLinks.create({
      line_items: lineItems,
      metadata: {
        userId: empresarioId,
        type: 'empresario',
        plan,
        createdBy: req.userId,
      },
      subscription_data: {
        metadata: {
          userId: empresarioId,
          type: 'empresario',
        },
      },
      after_completion: {
        type: 'redirect',
        redirect: { url: `${process.env.APP_BASE_URL || 'https://genesispro.vip/'}empresario/success` },
      },
      // Pre-fill email if possible
      ...(user.email ? { custom_fields: [] } : {}),
    });

    logger.info(`Admin ${req.userId} created payment link for empresario ${empresarioId} (${plan}, $${precioFinal} MXN): ${paymentLink.url}`);

    res.json({
      success: true,
      data: {
        url: paymentLink.url,
        id: paymentLink.id,
        plan,
        precio: precioFinal,
        empresario: {
          id: user.id,
          email: user.email,
          nombre: user.nombre,
        },
      },
    });
  })
);

// ============================================
// ANALYTICS DASHBOARD
// ============================================

router.get('/analytics', asyncHandler(async (req, res) => {
  const { periodo = '7d' } = req.query;
  let interval = '7 days';
  if (periodo === '24h') interval = '24 hours';
  if (periodo === '30d') interval = '30 days';
  if (periodo === 'all') interval = '365 days';

  const safe = (promise, fallback) => promise.catch(() => ({ rows: Array.isArray(fallback) ? fallback : [fallback] }));

  const [
    descargas,
    descargasPorDia,
    registrosPorDia,
    pantallasPopulares,
    accionesPopulares,
    usuariosActivos,
    visitasWeb,
    appOpens
  ] = await Promise.all([
    safe(db.query(`SELECT COUNT(*) as total FROM descargas_apk WHERE created_at > NOW() - INTERVAL '${interval}'`), { total: 0 }),
    safe(db.query(`SELECT DATE(created_at) as fecha, COUNT(*) as total FROM descargas_apk WHERE created_at > NOW() - INTERVAL '${interval}' GROUP BY DATE(created_at) ORDER BY fecha`), []),
    safe(db.query(`SELECT DATE(created_at) as fecha, COUNT(*) as total FROM usuarios WHERE deleted_at IS NULL AND created_at > NOW() - INTERVAL '${interval}' GROUP BY DATE(created_at) ORDER BY fecha`), []),
    safe(db.query(`SELECT pantalla, COUNT(*) as total FROM app_analytics WHERE evento = 'screen_view' AND created_at > NOW() - INTERVAL '${interval}' GROUP BY pantalla ORDER BY total DESC LIMIT 15`), []),
    safe(db.query(`SELECT accion, COUNT(*) as total FROM app_analytics WHERE evento IN ('button_tap','feature_use') AND accion IS NOT NULL AND created_at > NOW() - INTERVAL '${interval}' GROUP BY accion ORDER BY total DESC LIMIT 15`), []),
    safe(db.query(`SELECT COUNT(DISTINCT usuario_id) as total FROM app_analytics WHERE usuario_id IS NOT NULL AND created_at > NOW() - INTERVAL '${interval}'`), { total: 0 }),
    safe(db.query(`SELECT pagina, COUNT(*) as total FROM visitas_web WHERE created_at > NOW() - INTERVAL '${interval}' GROUP BY pagina ORDER BY total DESC`), []),
    safe(db.query(`SELECT DATE(created_at) as fecha, COUNT(*) as total FROM app_analytics WHERE evento = 'app_open' AND created_at > NOW() - INTERVAL '${interval}' GROUP BY DATE(created_at) ORDER BY fecha`), [])
  ]);

  res.json({
    success: true,
    data: {
      periodo,
      descargas_total: parseInt(descargas.rows[0]?.total || 0),
      descargas_por_dia: descargasPorDia.rows,
      registros_por_dia: registrosPorDia.rows,
      pantallas_populares: pantallasPopulares.rows,
      acciones_populares: accionesPopulares.rows,
      usuarios_activos: parseInt(usuariosActivos.rows[0]?.total || 0),
      visitas_web: visitasWeb.rows,
      app_opens_por_dia: appOpens.rows
    }
  });
}));

// ============================================
// ANALYTICS FUNNEL (user journey)
// ============================================

router.get('/analytics/funnel', asyncHandler(async (req, res) => {
  const safe = (promise, fallback) => promise.catch(() => ({ rows: Array.isArray(fallback) ? fallback : [fallback] }));

  const [
    descargasRes,
    pushTokensRes,
    registradosRes,
    conAvesRes,
    conCombatesRes,
    conEventosRes,
    activosRes,
    retencionRes,
    ultimaActividadRes,
    featureUsageRes,
    registrosPorSemanaRes,
    pushPorPlataformaRes
  ] = await Promise.all([
    // 1. Descargas APK
    safe(db.query(`SELECT COUNT(*) as total FROM descargas_apk`), { total: 0 }),
    // 2. Push tokens (abrieron la app)
    safe(db.query(`SELECT COUNT(*) as total FROM push_tokens WHERE activo = true`), { total: 0 }),
    // 3. Registrados
    safe(db.query(`SELECT COUNT(*) as total FROM usuarios WHERE deleted_at IS NULL`), { total: 0 }),
    // 4. Con aves registradas
    safe(db.query(`SELECT COUNT(DISTINCT usuario_id) as total FROM aves WHERE deleted_at IS NULL`), { total: 0 }),
    // 5. Con combates registrados
    safe(db.query(`SELECT COUNT(DISTINCT a.usuario_id) as total FROM combates c JOIN aves a ON c.macho_id = a.id WHERE c.deleted_at IS NULL`), { total: 0 }),
    // 6. Organizaron evento
    safe(db.query(`SELECT COUNT(DISTINCT organizador_id) as total FROM eventos_palenque WHERE deleted_at IS NULL`), { total: 0 }),
    // 7. Activos ultimos 7d y 30d
    safe(db.query(`SELECT
      COUNT(*) FILTER (WHERE ultimo_acceso > NOW() - INTERVAL '7 days') as activos_7d,
      COUNT(*) FILTER (WHERE ultimo_acceso > NOW() - INTERVAL '30 days') as activos_30d,
      COUNT(*) FILTER (WHERE ultimo_acceso > NOW() - INTERVAL '24 hours') as activos_24h
      FROM usuarios WHERE deleted_at IS NULL`), { activos_7d: 0, activos_30d: 0, activos_24h: 0 }),
    // 8. Retencion: registrados hace >7d que volvieron en ultimos 7d
    safe(db.query(`SELECT
      COUNT(*) as registrados_antiguos,
      COUNT(*) FILTER (WHERE ultimo_acceso > NOW() - INTERVAL '7 days') as retornaron
      FROM usuarios WHERE deleted_at IS NULL AND created_at < NOW() - INTERVAL '7 days'`), { registrados_antiguos: 0, retornaron: 0 }),
    // 9. Ultimos usuarios activos (top 20 por ultimo_acceso)
    safe(db.query(`SELECT id, email, nombre, nombre_gallera, plan_actual, plan_empresario, rol,
      ultimo_acceso, created_at,
      (SELECT COUNT(*) FROM aves WHERE usuario_id = u.id AND deleted_at IS NULL) as aves,
      (SELECT COUNT(*) FROM combates c JOIN aves a ON c.macho_id = a.id WHERE a.usuario_id = u.id AND c.deleted_at IS NULL) as combates,
      (SELECT COUNT(*) FROM eventos_palenque WHERE organizador_id = u.id AND deleted_at IS NULL) as eventos
      FROM usuarios u WHERE u.deleted_at IS NULL AND u.ultimo_acceso IS NOT NULL
      ORDER BY u.ultimo_acceso DESC LIMIT 20`), []),
    // 10. Feature usage (cuantos usuarios usan cada feature)
    safe(db.query(`SELECT
      (SELECT COUNT(DISTINCT usuario_id) FROM aves WHERE deleted_at IS NULL) as usan_aves,
      (SELECT COUNT(DISTINCT a.usuario_id) FROM combates c JOIN aves a ON c.macho_id = a.id WHERE c.deleted_at IS NULL) as usan_combates,
      (SELECT COUNT(DISTINCT usuario_id) FROM vacunas v JOIN aves a ON v.ave_id = a.id) as usan_salud,
      (SELECT COUNT(DISTINCT usuario_id) FROM transacciones) as usan_finanzas,
      (SELECT COUNT(DISTINCT usuario_id) FROM formulas) as usan_formulas,
      (SELECT COUNT(DISTINCT usuario_id) FROM observaciones_gallera) as usan_observaciones,
      (SELECT COUNT(DISTINCT organizador_id) FROM eventos_palenque WHERE deleted_at IS NULL) as usan_eventos,
      (SELECT COUNT(DISTINCT usuario_id) FROM push_tokens WHERE activo = true) as tienen_push`), { usan_aves: 0, usan_combates: 0, usan_salud: 0, usan_finanzas: 0, usan_formulas: 0, usan_observaciones: 0, usan_eventos: 0, tienen_push: 0 }),
    // 11. Registros por semana (ultimas 8 semanas)
    safe(db.query(`SELECT
      DATE_TRUNC('week', created_at)::date as semana,
      COUNT(*) as total
      FROM usuarios WHERE deleted_at IS NULL AND created_at > NOW() - INTERVAL '8 weeks'
      GROUP BY DATE_TRUNC('week', created_at)
      ORDER BY semana`), []),
    // 12. Push tokens por plataforma
    safe(db.query(`SELECT plataforma, COUNT(*) as total FROM push_tokens WHERE activo = true GROUP BY plataforma`), []),
  ]);

  const registrados = parseInt(registradosRes.rows[0]?.total || 0);
  const antiguos = parseInt(retencionRes.rows[0]?.registrados_antiguos || 0);
  const retornaron = parseInt(retencionRes.rows[0]?.retornaron || 0);

  res.json({
    success: true,
    data: {
      funnel: {
        descargas: parseInt(descargasRes.rows[0]?.total || 0),
        push_tokens: parseInt(pushTokensRes.rows[0]?.total || 0),
        registrados,
        con_aves: parseInt(conAvesRes.rows[0]?.total || 0),
        con_combates: parseInt(conCombatesRes.rows[0]?.total || 0),
        con_eventos: parseInt(conEventosRes.rows[0]?.total || 0),
      },
      actividad: {
        activos_24h: parseInt(activosRes.rows[0]?.activos_24h || 0),
        activos_7d: parseInt(activosRes.rows[0]?.activos_7d || 0),
        activos_30d: parseInt(activosRes.rows[0]?.activos_30d || 0),
      },
      retencion: {
        registrados_antiguos: antiguos,
        retornaron,
        tasa: antiguos > 0 ? Math.round((retornaron / antiguos) * 100) : 0,
      },
      feature_usage: featureUsageRes.rows[0] || {},
      usuarios_activos_recientes: ultimaActividadRes.rows || [],
      registros_por_semana: registrosPorSemanaRes.rows || [],
      push_por_plataforma: pushPorPlataformaRes.rows || [],
    }
  });
}));

// ============================================
// AUDIT LOG
// ============================================

router.get('/audit-log', asyncHandler(async (req, res) => {
  const { page = 1, limit = 50, accion } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(limit);

  let where = '';
  const params = [parseInt(limit), offset];
  if (accion) {
    where = 'WHERE a.accion = $3';
    params.push(accion);
  }

  const result = await db.query(
    `SELECT a.*, u.email as admin_email, u.nombre as admin_nombre
     FROM admin_audit_log a
     LEFT JOIN usuarios u ON a.admin_id = u.id
     ${where}
     ORDER BY a.created_at DESC
     LIMIT $1 OFFSET $2`,
    params
  );

  const countResult = await db.query(
    `SELECT COUNT(*) FROM admin_audit_log ${accion ? 'WHERE accion = $1' : ''}`,
    accion ? [accion] : []
  );

  res.json({
    success: true,
    data: {
      logs: result.rows,
      total: parseInt(countResult.rows[0].count),
      page: parseInt(page),
      pages: Math.ceil(countResult.rows[0].count / parseInt(limit))
    }
  });
}));

// ─── POST /audiencia/geo - Save geolocation for a viewer ───
router.post('/audiencia/geo', authenticateJWT, requireAdmin, asyncHandler(async (req, res) => {
  const { viewerId, streamIp, ciudad, region, pais } = req.body;
  if (!viewerId || !streamIp) return res.status(400).json({ success: false, error: 'viewerId y streamIp requeridos' });
  await db.query(
    `UPDATE stream_viewers SET ciudad = $1, region = $2, pais = $3 WHERE viewer_id = $4 AND ip = $5`,
    [ciudad, region, pais, viewerId, streamIp]
  );
  // Also update audiencia_historica
  await db.query(
    `UPDATE audiencia_historica SET ciudad = $1, region = $2, pais = $3 WHERE viewer_id = $4 AND ip = $5`,
    [ciudad, region, pais, viewerId, streamIp]
  );
  res.json({ success: true });
}));

// ─── GET /audiencia - Live viewer stats with IP geolocation ───
router.get('/audiencia', authenticateJWT, requireAdmin, asyncHandler(async (req, res) => {
  // Active viewers (pinged in last 60s for broader view)
  const { rows: viewers } = await db.query(
    `SELECT sv.viewer_id, sv.ip, sv.user_agent, sv.last_ping, sv.ciudad, sv.region, sv.pais,
            se.evento_id, ep.nombre as evento_nombre
     FROM stream_viewers sv
     JOIN streams_evento se ON se.id = sv.stream_id
     JOIN eventos_palenque ep ON ep.id = se.evento_id
     WHERE sv.last_ping > NOW() - INTERVAL '60 seconds'
     ORDER BY sv.last_ping DESC`
  );

  // Historical stats
  const { rows: [stats] } = await db.query(
    `SELECT
       COUNT(DISTINCT sv.viewer_id) as total_unique_viewers,
       MAX(se.viewers_peak) as max_peak,
       COUNT(DISTINCT sv.ip) FILTER (WHERE sv.last_ping > NOW() - INTERVAL '30 seconds') as active_now
     FROM stream_viewers sv
     JOIN streams_evento se ON se.id = sv.stream_id
     JOIN eventos_palenque ep ON ep.id = se.evento_id
     WHERE ep.deleted_at IS NULL`
  );

  // Per-event breakdown (with audiencia_historica stats)
  const { rows: perEvento } = await db.query(
    `SELECT ep.id, ep.nombre, ep.fecha,
       COALESCE(ep.audiencia_total, 0) as audiencia_total,
       COALESCE(ep.audiencia_pico, 0) as audiencia_pico,
       se.viewers_count, se.viewers_peak, se.estado as stream_estado,
       COUNT(DISTINCT sv.viewer_id) FILTER (WHERE sv.last_ping > NOW() - INTERVAL '30 seconds') as activos_ahora,
       (SELECT COUNT(*) FROM audiencia_historica ah WHERE ah.evento_id = ep.id) as total_historico,
       (SELECT COUNT(DISTINCT ah.ip) FROM audiencia_historica ah WHERE ah.evento_id = ep.id) as ips_unicos,
       (SELECT json_agg(json_build_object('ciudad', sub.ciudad, 'region', sub.region, 'pais', sub.pais, 'count', sub.cnt))
        FROM (SELECT ah2.ciudad, ah2.region, ah2.pais, COUNT(*) as cnt
              FROM audiencia_historica ah2
              WHERE ah2.evento_id = ep.id AND ah2.ciudad IS NOT NULL
              GROUP BY ah2.ciudad, ah2.region, ah2.pais ORDER BY cnt DESC LIMIT 10) sub
       ) as top_ciudades
     FROM eventos_palenque ep
     JOIN streams_evento se ON se.evento_id = ep.id
     LEFT JOIN stream_viewers sv ON sv.stream_id = se.id
     WHERE ep.deleted_at IS NULL
     GROUP BY ep.id, ep.nombre, ep.fecha, se.viewers_count, se.viewers_peak, se.estado
     ORDER BY ep.fecha DESC
     LIMIT 10`
  );

  res.json({
    success: true,
    data: {
      activos: viewers,
      stats: {
        activeNow: parseInt(stats.active_now) || 0,
        totalUniqueViewers: parseInt(stats.total_unique_viewers) || 0,
        maxPeak: parseInt(stats.max_peak) || 0
      },
      porEvento: perEvento
    }
  });
}));

module.exports = router;
