/**
 * Eventos (Palenque) Routes
 * Manages: eventos, participantes, control de peleas
 */

const express = require('express');
const router = express.Router();
const { authenticateJWT } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errorHandler');
const { Errors } = require('../middleware/errorHandler');
const { validateRequest: validate } = require('../middleware/validator');
const { body, param, query } = require('express-validator');
const db = require('../config/database');
const logger = require('../config/logger');
const { EMPRESARIO_CONFIG } = require('../config/stripe');
const notificationsRouter = require('./notifications');
const { sendPushNotification } = notificationsRouter;
const peleasModule = require('./peleas');
const { notifyUpcomingFighters } = peleasModule;
const gamingRouter = require('./gaming');

/**
 * Verify user has active empresario subscription and hasn't exceeded event limit
 */
async function verificarMembresiaEmpresario(userId) {
  const { rows: [user] } = await db.query(
    `SELECT u.plan_empresario, u.rol, u.estado_cuenta, se.estado
     FROM usuarios u
     LEFT JOIN suscripciones_empresario se ON u.suscripcion_empresario_id = se.id
     WHERE u.id = $1 AND u.deleted_at IS NULL`,
    [userId]
  );

  if (!user?.plan_empresario) {
    throw Errors.forbidden('Necesitas una membresía de Empresario para crear eventos. Suscríbete desde tu perfil.');
  }

  // Allow: active subscription, admin role, or manually activated accounts
  const suscripcionValida = user.estado === 'activa'
    || user.rol === 'admin'
    || user.estado_cuenta === 'activa'
    || user.estado_cuenta === 'activo';

  if (!suscripcionValida) {
    throw Errors.forbidden('Necesitas una membresía de Empresario para crear eventos. Suscríbete desde tu perfil.');
  }

  const config = EMPRESARIO_CONFIG[user.plan_empresario];
  if (!config) {
    throw Errors.forbidden('Plan empresario no válido');
  }

  // Check monthly event limit
  if (config.maxEventosMes !== null) {
    const { rows: [count] } = await db.query(
      `SELECT COUNT(*) FROM eventos_palenque
       WHERE organizador_id = $1
         AND deleted_at IS NULL
         AND date_trunc('month', created_at) = date_trunc('month', NOW())`,
      [userId]
    );

    if (parseInt(count.count) >= config.maxEventosMes) {
      throw Errors.forbidden(`Has alcanzado el límite de ${config.maxEventosMes} eventos este mes. Actualiza a Empresario Pro para eventos ilimitados.`);
    }
  }

  return config;
}

// ============================================
// Validation Schemas
// ============================================

const uuidParam = (field) => param(field).isUUID().withMessage(`${field} inválido`);

const eventoValidation = [
  body('nombre').notEmpty().isLength({ max: 200 }).withMessage('Nombre del evento requerido'),
  body('descripcion').optional({ nullable: true }).isLength({ max: 1000 }).withMessage('Descripción muy larga'),
  body('fecha').notEmpty().isDate().withMessage('Fecha requerida'),
  body('hora_inicio').optional({ nullable: true }).matches(/^\d{2}:\d{2}(:\d{2})?$/).withMessage('Hora inválida (HH:MM)'),
  body('lugar').optional({ nullable: true }).isLength({ max: 200 }).withMessage('Lugar muy largo'),
  body('direccion').optional({ nullable: true }).isLength({ max: 500 }).withMessage('Dirección muy larga'),
  body('tipo_derby').optional({ nullable: true }).isLength({ max: 100 }).withMessage('Tipo de derby muy largo'),
  body('reglas').optional({ nullable: true }).isLength({ max: 2000 }).withMessage('Reglas muy largas'),
  body('total_peleas').optional({ nullable: true }).isInt({ min: 0 }).withMessage('Total de peleas debe ser un número positivo'),
  body('es_publico').optional({ nullable: true }).isBoolean().withMessage('es_publico debe ser booleano'),
  body('entrada_costo').optional({ nullable: true }).isFloat({ min: 0 }).withMessage('Costo de entrada debe ser positivo'),
  body('imagen_url').optional({ nullable: true }).isLength({ max: 500 }).withMessage('URL de imagen muy larga'),
  body('pesaje_abre').optional({ nullable: true }).matches(/^\d{2}:\d{2}(:\d{2})?$/).withMessage('Hora de pesaje inválida (HH:MM)'),
  body('pesaje_cierra').optional({ nullable: true }).matches(/^\d{2}:\d{2}(:\d{2})?$/).withMessage('Hora de pesaje inválida (HH:MM)'),
  body('programa').optional({ nullable: true }).isLength({ max: 100 }).withMessage('Programa muy largo'),
  body('costo_inscripcion').optional({ nullable: true }).isInt({ min: 0 }).withMessage('Costo de inscripción debe ser positivo'),
  body('costo_por_pelea').optional({ nullable: true }).isInt({ min: 0 }).withMessage('Costo por pelea debe ser positivo'),
  body('premio_campeon').optional({ nullable: true }).isInt({ min: 0 }).withMessage('Premio debe ser positivo'),
  body('costos_extra').optional({ nullable: true }).isArray().withMessage('Costos extra debe ser un array'),
  body('aves_por_partido').optional({ nullable: true }).isInt({ min: 1, max: 20 }).withMessage('Aves por partido: 1-20'),
  body('reglas_navaja').optional({ nullable: true }).isLength({ max: 500 }).withMessage('Reglas de navaja muy largas'),
  body('contacto_organizador').optional({ nullable: true }).isLength({ max: 300 }).withMessage('Contacto muy largo'),
  body('hora_peleas').optional({ nullable: true }).matches(/^\d{2}:\d{2}(:\d{2})?$/).withMessage('Hora de peleas inválida (HH:MM)'),
  body('ubicacion').optional({ nullable: true }).isLength({ max: 500 }).withMessage('Ubicación muy larga'),
  body('latitud').optional({ nullable: true }).isFloat({ min: -90, max: 90 }).withMessage('Latitud inválida'),
  body('longitud').optional({ nullable: true }).isFloat({ min: -180, max: 180 }).withMessage('Longitud inválida'),
  body('modo').optional({ nullable: true }).isIn(['genesispro', 'manual']).withMessage('Modo debe ser genesispro o manual'),
  body('pesos_obligatorios').optional({ nullable: true }).isArray().withMessage('pesos_obligatorios debe ser un array')
];

const updateEventoValidation = [
  body('nombre').optional({ nullable: true }).isLength({ max: 200 }).withMessage('Nombre muy largo'),
  body('descripcion').optional({ nullable: true }).isLength({ max: 1000 }).withMessage('Descripción muy larga'),
  body('fecha').optional({ nullable: true }).isDate().withMessage('Fecha inválida'),
  body('hora_inicio').optional({ nullable: true }).matches(/^\d{2}:\d{2}(:\d{2})?$/).withMessage('Hora inválida (HH:MM)'),
  body('lugar').optional({ nullable: true }).isLength({ max: 200 }).withMessage('Lugar muy largo'),
  body('direccion').optional({ nullable: true }).isLength({ max: 500 }).withMessage('Dirección muy larga'),
  body('tipo_derby').optional({ nullable: true }).isLength({ max: 100 }).withMessage('Tipo de derby muy largo'),
  body('reglas').optional({ nullable: true }).isLength({ max: 2000 }).withMessage('Reglas muy largas'),
  body('total_peleas').optional({ nullable: true }).isInt({ min: 0 }).withMessage('Total de peleas debe ser un número positivo'),
  body('es_publico').optional({ nullable: true }).isBoolean().withMessage('es_publico debe ser booleano'),
  body('entrada_costo').optional({ nullable: true }).isFloat({ min: 0 }).withMessage('Costo de entrada debe ser positivo'),
  body('imagen_url').optional({ nullable: true }).isLength({ max: 500 }).withMessage('URL de imagen muy larga'),
  body('pesaje_abre').optional({ nullable: true }).matches(/^\d{2}:\d{2}(:\d{2})?$/).withMessage('Hora de pesaje inválida (HH:MM)'),
  body('pesaje_cierra').optional({ nullable: true }).matches(/^\d{2}:\d{2}(:\d{2})?$/).withMessage('Hora de pesaje inválida (HH:MM)'),
  body('programa').optional({ nullable: true }).isLength({ max: 100 }).withMessage('Programa muy largo'),
  body('costo_inscripcion').optional({ nullable: true }).isInt({ min: 0 }).withMessage('Costo de inscripción debe ser positivo'),
  body('costo_por_pelea').optional({ nullable: true }).isInt({ min: 0 }).withMessage('Costo por pelea debe ser positivo'),
  body('premio_campeon').optional({ nullable: true }).isInt({ min: 0 }).withMessage('Premio debe ser positivo'),
  body('costos_extra').optional({ nullable: true }).isArray().withMessage('Costos extra debe ser un array'),
  body('aves_por_partido').optional({ nullable: true }).isInt({ min: 1, max: 20 }).withMessage('Aves por partido: 1-20'),
  body('reglas_navaja').optional({ nullable: true }).isLength({ max: 500 }).withMessage('Reglas de navaja muy largas'),
  body('contacto_organizador').optional({ nullable: true }).isLength({ max: 300 }).withMessage('Contacto muy largo'),
  body('hora_peleas').optional({ nullable: true }).matches(/^\d{2}:\d{2}(:\d{2})?$/).withMessage('Hora de peleas inválida (HH:MM)'),
  body('ubicacion').optional({ nullable: true }).isLength({ max: 500 }).withMessage('Ubicación muy larga'),
  body('latitud').optional({ nullable: true }).isFloat({ min: -90, max: 90 }).withMessage('Latitud inválida'),
  body('longitud').optional({ nullable: true }).isFloat({ min: -180, max: 180 }).withMessage('Longitud inválida'),
  body('modo').optional({ nullable: true }).isIn(['genesispro', 'manual']).withMessage('Modo debe ser genesispro o manual'),
  body('num_anillos').optional({ nullable: true }).isInt({ min: 1, max: 2 }).withMessage('num_anillos debe ser 1 o 2'),
  body('pesos_obligatorios').optional({ nullable: true }).isArray().withMessage('pesos_obligatorios debe ser un array'),
  body('estado').optional({ nullable: true }).isIn(['programado', 'en_curso', 'finalizado', 'cancelado', 'pausado']).withMessage('Estado inválido')
];

// ============================================
// PUBLIC ROUTES (no auth required)
// ============================================

/**
 * @route   GET /api/v1/eventos/activo
 * @desc    Get current active event (en_curso first, then closest programado)
 * @access  Public — used by signage screen
 */
router.get('/activo',
  asyncHandler(async (req, res) => {
    // First try en_curso, then closest upcoming programado
    const { rows } = await db.query(
      `SELECT id, nombre, codigo_acceso, fecha, lugar, estado, imagen_cartel_url,
              organizador_id
       FROM eventos_palenque
       WHERE deleted_at IS NULL AND estado IN ('en_curso', 'programado')
       ORDER BY
         CASE estado WHEN 'en_curso' THEN 0 ELSE 1 END,
         fecha ASC
       LIMIT 1`
    );

    if (!rows.length) {
      return res.json({ success: true, data: null });
    }

    res.json({ success: true, data: rows[0] });
  })
);

/**
 * @route   GET /api/v1/eventos/publicos
 * @desc    List public events
 * @access  Public
 */
router.get('/publicos',
  query('page').optional().isInt({ min: 1 }),
  query('limit').optional().isInt({ min: 1, max: 100 }),
  validate,
  asyncHandler(async (req, res) => {
    const { page = 1, limit = 20 } = req.query;
    const offset = (page - 1) * limit;

    const countResult = await db.query(
      `SELECT COUNT(*) FROM eventos_palenque
       WHERE es_publico = true AND deleted_at IS NULL AND estado != 'cancelado'`
    );
    const total = parseInt(countResult.rows[0].count);

    const { rows } = await db.query(
      `SELECT e.*,
              u.nombre AS organizador_nombre,
              (SELECT COUNT(*) FROM participantes_evento pe WHERE pe.evento_id = e.id) AS total_participantes
       FROM eventos_palenque e
       JOIN usuarios u ON e.organizador_id = u.id
       WHERE e.es_publico = true AND e.deleted_at IS NULL AND e.estado != 'cancelado'
       ORDER BY e.fecha DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    res.json({
      success: true,
      data: rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        totalPages: Math.ceil(total / limit)
      }
    });
  })
);

/**
 * @route   GET /api/v1/eventos/por-codigo/:codigo
 * @desc    Get event info by access code (public, read-only for visitors)
 * @access  Public
 */
router.get('/por-codigo/:codigo',
  param('codigo').isLength({ min: 4, max: 12 }).withMessage('Código de acceso inválido'),
  validate,
  asyncHandler(async (req, res) => {
    const { codigo } = req.params;

    const { rows } = await db.query(
      `SELECT e.id, e.nombre, e.fecha, e.hora_inicio, e.lugar, e.estado,
              e.total_peleas, e.pelea_actual, e.tipo_derby, e.formato_derby,
              e.modo, e.costo_inscripcion, e.costo_por_pelea, e.premio_campeon,
              e.num_anillos, e.aves_por_partido, e.pelea_cargada_at,
              u.nombre AS organizador_nombre
       FROM eventos_palenque e
       JOIN usuarios u ON e.organizador_id = u.id
       WHERE e.codigo_acceso = $1 AND e.deleted_at IS NULL`,
      [codigo.toUpperCase()]
    );

    if (rows.length === 0) {
      throw Errors.notFound('Evento con ese código');
    }

    const evento = rows[0];

    if (evento.estado === 'cancelado') {
      throw Errors.badRequest('Este evento ha sido cancelado');
    }

    if (evento.estado === 'finalizado') {
      throw Errors.badRequest('Este evento ya finalizó. Solo el organizador puede consultar los resultados.');
    }

    res.json({ success: true, data: evento });
  })
);

/**
 * @route   GET /api/v1/eventos/:id/avisos
 * @desc    Public: get announcements for an event
 * @access  Public
 */
router.get('/:id/avisos',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { rows } = await db.query(
      `SELECT id, mensaje, tipo, created_at FROM avisos_evento
       WHERE evento_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [req.params.id]
    );
    res.json({ success: true, data: rows });
  })
);

// ============================================
// ACCESO TEMPORAL PARTIDO (sin registro — MUST be before authenticateJWT)
// ============================================

/**
 * @route   POST /api/v1/eventos/acceso-partido
 * @desc    Acceso temporal para galleros sin registro. Recibe código de evento +
 *          código de partido, devuelve JWT de 12hrs vinculado al partido.
 *          Permite recibir push notifications de pelea próxima.
 * @access  Public (no auth required)
 */
router.post('/acceso-partido',
  body('codigo_evento').notEmpty().withMessage('Código de evento requerido'),
  body('codigo_partido').notEmpty().withMessage('Código de partido requerido'),
  validate,
  asyncHandler(async (req, res) => {
    const { codigo_evento, codigo_partido } = req.body;

    const { rows: eventos } = await db.query(
      `SELECT id, nombre, estado, organizador_id FROM eventos_palenque
       WHERE codigo_acceso = $1 AND deleted_at IS NULL`,
      [codigo_evento.toUpperCase()]
    );

    if (eventos.length === 0) {
      throw Errors.notFound('Evento con ese código');
    }

    const evento = eventos[0];

    if (['cancelado', 'finalizado'].includes(evento.estado)) {
      throw Errors.badRequest('Este evento ya no está activo');
    }

    const { rows: partidos } = await db.query(
      `SELECT id, nombre, numero_partido, codigo_acceso, usuario_id
       FROM partidos_derby
       WHERE evento_id = $1 AND UPPER(codigo_acceso) = UPPER($2) AND estado = 'activo'`,
      [evento.id, codigo_partido]
    );

    if (partidos.length === 0) {
      throw Errors.badRequest('Código de partido no válido para este evento');
    }

    const partido = partidos[0];

    const jwt = require('jsonwebtoken');
    const tokenTemporal = jwt.sign(
      {
        type: 'partido_temporal',
        partidoId: partido.id,
        eventoId: evento.id,
        nombre: partido.nombre,
      },
      process.env.JWT_SECRET,
      { expiresIn: '12h' }
    );

    // Link partido to the user who is claiming it
    // If caller has a valid JWT, use their real userId; otherwise self-reference for guests
    let linkedUserId = partido.id; // Default: self-reference for guests
    try {
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const decoded = jwt.verify(authHeader.substring(7), process.env.JWT_SECRET);
        if (decoded.id && decoded.type !== 'partido_temporal') {
          linkedUserId = decoded.id; // Real user ID from JWT
        }
      }
    } catch (_) { /* ignore invalid tokens */ }

    if (!partido.usuario_id || partido.usuario_id === partido.id) {
      await db.query(
        `UPDATE partidos_derby SET usuario_id = $1, updated_at = NOW() WHERE id = $2`,
        [linkedUserId, partido.id]
      );
    }

    logger.info(`Acceso temporal: partido "${partido.nombre}" (${partido.codigo_acceso}) en evento "${evento.nombre}"`);

    res.json({
      success: true,
      data: {
        token: tokenTemporal,
        expires_in: 12 * 60 * 60,
        partido: {
          id: partido.id,
          nombre: partido.nombre,
          numero: partido.numero_partido,
          codigo: partido.codigo_acceso,
        },
        evento: {
          id: evento.id,
          nombre: evento.nombre,
        }
      }
    });
  })
);

// ============================================
// SUSCRIBIR PUSH TOKEN A EVENTO (sin auth — cualquier dispositivo)
// ============================================

/**
 * @route   POST /api/v1/eventos/suscribir-push
 * @desc    Registra un push token para recibir notificaciones de un evento.
 *          Si incluye codigo_partido, también recibe alertas de pelea.
 *          NO requiere cuenta de usuario.
 * @access  Public
 */
router.post('/suscribir-push',
  body('token').notEmpty().withMessage('Push token requerido'),
  body('codigo_evento').notEmpty().withMessage('Código de evento requerido'),
  body('codigo_partido').optional().trim(),
  validate,
  asyncHandler(async (req, res) => {
    const { token, codigo_evento, codigo_partido } = req.body;

    // Buscar evento con organizador
    const { rows: eventos } = await db.query(
      `SELECT id, nombre, organizador_id FROM eventos_palenque
       WHERE codigo_acceso = $1 AND deleted_at IS NULL`,
      [codigo_evento.toUpperCase()]
    );

    if (eventos.length === 0) {
      throw Errors.notFound('Evento con ese código');
    }

    const evento = eventos[0];
    let partidoId = null;
    let partidoInfo = null;

    // Si viene codigo_partido, buscar y vincular
    if (codigo_partido && codigo_partido.trim()) {
      const { rows: partidos } = await db.query(
        `SELECT id, nombre, numero_partido, codigo_acceso
         FROM partidos_derby
         WHERE evento_id = $1 AND UPPER(codigo_acceso) = UPPER($2) AND estado = 'activo'`,
        [evento.id, codigo_partido.trim()]
      );

      if (partidos.length === 0) {
        throw Errors.badRequest('Código de partido no válido para este evento');
      }

      partidoId = partidos[0].id;
      partidoInfo = {
        id: partidos[0].id,
        nombre: partidos[0].nombre,
        numero: partidos[0].numero_partido,
      };
    }

    // Upsert: un token por evento+partido
    await db.query(`
      INSERT INTO evento_push_tokens (token, evento_id, partido_id, plataforma, activo, updated_at)
      VALUES ($1, $2, $3, 'expo', true, NOW())
      ON CONFLICT (token, evento_id, COALESCE(partido_id, '00000000-0000-0000-0000-000000000000'))
      DO UPDATE SET activo = true, updated_at = NOW()
    `, [token, evento.id, partidoId]);

    // Auto-follow empresario: el usuario ahora sigue al organizador de este evento
    if (evento.organizador_id) {
      await db.query(`
        INSERT INTO empresario_seguidores (token, empresario_id)
        VALUES ($1, $2)
        ON CONFLICT (token, empresario_id) DO NOTHING
      `, [token, evento.organizador_id]).catch(() => {});
    }

    logger.info(`Push suscrito a evento "${evento.nombre}"${partidoId ? ` partido ${partidoInfo.nombre}` : ' (general)'}`);

    res.json({
      success: true,
      data: {
        evento: { id: evento.id, nombre: evento.nombre },
        partido: partidoInfo,
        notificaciones: partidoId ? 'peleas + avisos generales' : 'avisos generales',
      }
    });
  })
);

// ============================================
// AUTHENTICATED ROUTES
// ============================================

// All remaining routes require authentication
router.use(authenticateJWT);

// ============================================
// EVENTOS CRUD
// ============================================

/**
 * @route   GET /api/v1/eventos
 * @desc    List events for authenticated user (organizer or participant)
 * @access  Private
 */
router.get('/',
  query('page').optional().isInt({ min: 1 }),
  query('limit').optional().isInt({ min: 1, max: 100 }),
  query('estado').optional().isIn(['programado', 'en_curso', 'finalizado', 'cancelado', 'pausado']),
  validate,
  asyncHandler(async (req, res) => {
    const { page = 1, limit = 20, estado } = req.query;
    const offset = (page - 1) * limit;

    const conditions = [
      'e.deleted_at IS NULL',
      '(e.organizador_id = $1 OR pe.usuario_id = $1)'
    ];
    const params = [req.userId];
    let paramIndex = 2;

    if (estado) {
      conditions.push(`e.estado = $${paramIndex++}`);
      params.push(estado);
    }

    const whereClause = conditions.join(' AND ');

    const countResult = await db.query(
      `SELECT COUNT(DISTINCT e.id) FROM eventos_palenque e
       LEFT JOIN participantes_evento pe ON pe.evento_id = e.id
       WHERE ${whereClause}`,
      params
    );
    const total = parseInt(countResult.rows[0].count);

    const { rows } = await db.query(
      `SELECT DISTINCT e.*,
              u.nombre AS organizador_nombre,
              (SELECT COUNT(*) FROM participantes_evento p2 WHERE p2.evento_id = e.id) AS total_participantes
       FROM eventos_palenque e
       JOIN usuarios u ON e.organizador_id = u.id
       LEFT JOIN participantes_evento pe ON pe.evento_id = e.id
       WHERE ${whereClause}
       ORDER BY e.fecha DESC
       LIMIT $${paramIndex++} OFFSET $${paramIndex}`,
      [...params, limit, offset]
    );

    res.json({
      success: true,
      data: rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        totalPages: Math.ceil(total / limit)
      }
    });
  })
);

/**
 * @route   GET /api/v1/eventos/:id
 * @desc    Get event details with participants count and peleas summary
 * @access  Private
 */
router.get('/:id',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    if (req.personalConfianza) {
      const { rows: access } = await db.query(
        `SELECT 1 FROM personal_confianza_eventos a
          JOIN personal_confianza p ON p.id=a.personal_id AND p.activo=true
         WHERE a.personal_id=$1 AND a.evento_id=$2 AND a.activo=true`,
        [req.personalConfianza.id, id]
      );
      if (!access.length) throw Errors.forbidden('No tienes acceso a este evento');
    }

    const { rows } = await db.query(
      `SELECT e.*,
              u.nombre AS organizador_nombre,
              u.email AS organizador_email
       FROM eventos_palenque e
       JOIN usuarios u ON e.organizador_id = u.id
       WHERE e.id = $1 AND e.deleted_at IS NULL`,
      [id]
    );

    if (rows.length === 0) {
      throw Errors.notFound('Evento');
    }

    const evento = rows[0];

    // Get participants count by role
    const { rows: participantesCount } = await db.query(
      `SELECT rol, estado, COUNT(*) as cantidad
       FROM participantes_evento
       WHERE evento_id = $1
       GROUP BY rol, estado`,
      [id]
    );

    // Get peleas summary (pelea_actual vs total_peleas)
    const peleasSummary = {
      pelea_actual: evento.pelea_actual,
      total_peleas: evento.total_peleas,
      progreso: evento.total_peleas > 0
        ? Math.round((evento.pelea_actual / evento.total_peleas) * 100)
        : 0
    };

    res.json({
      success: true,
      data: {
        ...evento,
        participantes_resumen: participantesCount,
        peleas_resumen: peleasSummary
      }
    });
  })
);

/**
 * @route   POST /api/v1/eventos
 * @desc    Create event
 * @access  Private
 */
router.post('/',
  eventoValidation,
  validate,
  asyncHandler(async (req, res) => {
    // Verify empresario membership
    const config = await verificarMembresiaEmpresario(req.userId);

    // Check simultaneous active events limit
    if (config.maxEventosSimultaneos !== null) {
      const { rows: [activeCount] } = await db.query(
        `SELECT COUNT(*) FROM eventos_palenque
         WHERE organizador_id = $1
           AND deleted_at IS NULL
           AND estado IN ('programado', 'en_curso')`,
        [req.userId]
      );

      const activeEvents = parseInt(activeCount.count);

      if (activeEvents >= config.maxEventosSimultaneos) {
        // Check if user has extra events available
        const { rows: [userData] } = await db.query(
          'SELECT COALESCE(eventos_extra_disponibles, 0) AS extras FROM usuarios WHERE id = $1',
          [req.userId]
        );

        if (parseInt(userData.extras) > 0) {
          // Consume one extra event credit
          await db.query(
            'UPDATE usuarios SET eventos_extra_disponibles = eventos_extra_disponibles - 1 WHERE id = $1',
            [req.userId]
          );
          logger.info(`User ${req.userId} used an extra event credit. Remaining: ${parseInt(userData.extras) - 1}`);
        } else {
          throw Errors.forbidden(
            `Has alcanzado el limite de ${config.maxEventosSimultaneos} eventos simultaneos activos. ` +
            `Finaliza un evento existente o compra un evento extra ($299 MXN).`
          );
        }
      }
    }

    const {
      nombre, descripcion, fecha, hora_inicio, lugar, direccion, ubicacion,
      tipo_derby, formato_derby, reglas, total_peleas, es_publico, entrada_costo, imagen_url,
      pesaje_abre, pesaje_cierra, programa,
      costo_inscripcion, costo_por_pelea, premio_campeon, costos_extra,
      aves_por_partido, reglas_navaja, contacto_organizador, hora_peleas,
      latitud, longitud,
      pesos_obligatorios
    } = req.body;

    // Generate access code
    const { rows: codigoRows } = await db.query('SELECT generar_codigo_acceso()');
    const codigo_acceso = codigoRows[0].generar_codigo_acceso;

    // Create event
    const { rows } = await db.query(
      `INSERT INTO eventos_palenque (
        organizador_id, nombre, descripcion, fecha, hora_inicio, lugar, direccion,
        tipo_derby, formato_derby, reglas, total_peleas, es_publico, entrada_costo, imagen_url,
        pesaje_abre, pesaje_cierra, codigo_acceso, estado,
        costo_inscripcion, costo_por_pelea, premio_campeon, costos_extra,
        aves_por_partido, reglas_navaja, contacto_organizador, hora_peleas,
        latitud, longitud,
        pesos_obligatorios
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'programado',
        $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28)
      RETURNING *`,
      [
        req.userId, nombre, descripcion || null, fecha, hora_inicio || null,
        lugar || null, ubicacion || direccion || null, tipo_derby || programa || null,
        formato_derby || 'normal', reglas || null,
        total_peleas || 0, es_publico || false, entrada_costo || null,
        imagen_url || null, pesaje_abre || null, pesaje_cierra || null, codigo_acceso,
        costo_inscripcion || 0, costo_por_pelea || 0, premio_campeon || 0,
        costos_extra ? JSON.stringify(costos_extra) : '[]',
        aves_por_partido || 3, reglas_navaja || null, contacto_organizador || null, hora_peleas || null,
        latitud || null, longitud || null,
        pesos_obligatorios ? JSON.stringify(pesos_obligatorios) : '[]'
      ]
    );

    const evento = rows[0];

    // Insert creator as participant with rol='organizador'
    await db.query(
      `INSERT INTO participantes_evento (evento_id, usuario_id, rol, estado)
       VALUES ($1, $2, 'organizador', 'confirmado')`,
      [evento.id, req.userId]
    );

    logger.info(`Evento created: ${evento.id} by user ${req.userId}`);

    // Fire-and-forget: notify referred users + empresario followers about the new event
    (async () => {
      try {
        // Get empresario name
        const { rows: [empresario] } = await db.query(
          'SELECT nombre FROM usuarios WHERE id = $1',
          [req.userId]
        );
        const empresarioNombre = empresario?.nombre || 'Un empresario';

        // Collect tokens from two sources and deduplicate
        const allTokens = new Set();

        // Source 1: push tokens for users referred by this empresario
        const { rows: referredRows } = await db.query(
          `SELECT DISTINCT pt.token
           FROM push_tokens pt
           JOIN usuarios u ON u.id = pt.usuario_id
           WHERE u.referido_por = $1
             AND u.deleted_at IS NULL
             AND pt.activo = true`,
          [req.userId]
        );
        referredRows.forEach(r => allTokens.add(r.token));

        // Source 2: empresario_seguidores (auto-follow from previous events)
        const { rows: seguidorRows } = await db.query(
          'SELECT token FROM empresario_seguidores WHERE empresario_id = $1',
          [req.userId]
        );
        seguidorRows.forEach(r => allTokens.add(r.token));

        const tokens = [...allTokens];
        if (tokens.length > 0) {
          await sendPushNotification(
            tokens,
            '¡Nuevo evento!',
            `${empresarioNombre} creó un nuevo evento: ${evento.nombre}`,
            { tipo: 'nuevo_evento', eventoId: evento.id }
          );
          logger.info(`Notified ${tokens.length} followers about new evento ${evento.id}`);
        }
      } catch (err) {
        logger.error(`Error notifying followers for evento ${evento.id}:`, err);
      }
    })();

    res.status(201).json({
      success: true,
      data: evento
    });
  })
);

/**
 * @route   PUT /api/v1/eventos/:id
 * @desc    Update event (only organizador)
 * @access  Private
 */
router.put('/:id',
  uuidParam('id'),
  updateEventoValidation,
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    // Personal de confianza may adjust only operational event metadata for its
    // assigned event. Account ownership, visibility, state and financial
    // configuration remain empresario-only.
    if (req.personalConfianza) {
      const { rows: [access] } = await db.query(
        `SELECT a.solo_lectura, a.activo, e.estado
           FROM personal_confianza_eventos a
           JOIN personal_confianza p ON p.id=a.personal_id AND p.activo=true
           JOIN eventos_palenque e ON e.id=a.evento_id AND e.deleted_at IS NULL
          WHERE a.personal_id=$1 AND a.evento_id=$2 AND a.activo=true`,
        [req.personalConfianza.id, id]
      );
      if (!access) throw Errors.forbidden('No tienes acceso a este evento');
      if (access.solo_lectura || ['finalizado', 'cancelado'].includes(access.estado)) {
        throw Errors.forbidden('El evento está cerrado y solo permite consulta');
      }
      const operationalFields = [
        'nombre', 'descripcion', 'fecha', 'hora_inicio', 'lugar', 'direccion',
        'tipo_derby', 'reglas', 'total_peleas', 'formato_derby', 'aves_por_partido',
        'reglas_navaja', 'hora_peleas', 'ubicacion', 'latitud', 'longitud', 'num_anillos',
        'pesos_obligatorios', 'programa'
      ];
      const jsonFields = ['pesos_obligatorios'];
      const updates = [];
      const params = [];
      let paramIndex = 1;
      for (const field of operationalFields) {
        if (req.body[field] !== undefined) {
          updates.push(`${field} = $${paramIndex++}`);
          params.push(jsonFields.includes(field) ? JSON.stringify(req.body[field]) : req.body[field]);
        }
      }
      if (!updates.length) throw Errors.badRequest('No hay campos operativos para actualizar');
      updates.push('updated_at = NOW()');
      params.push(id);
      const { rows: [updated] } = await db.query(
        `UPDATE eventos_palenque SET ${updates.join(', ')} WHERE id=$${paramIndex} AND deleted_at IS NULL RETURNING *`,
        params
      );
      return res.json({ success: true, data: updated });
    }

    // Verify ownership
    const { rows: existing } = await db.query(
      'SELECT id FROM eventos_palenque WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL',
      [id, req.userId]
    );

    if (existing.length === 0) {
      throw Errors.notFound('Evento');
    }

    const allowedFields = [
      'nombre', 'descripcion', 'fecha', 'hora_inicio', 'lugar', 'direccion',
      'tipo_derby', 'reglas', 'total_peleas', 'es_publico', 'entrada_costo', 'imagen_url',
      'pesaje_abre', 'pesaje_cierra', 'programa', 'formato_derby',
      'costo_inscripcion', 'costo_por_pelea', 'premio_campeon', 'costos_extra',
      'aves_por_partido', 'reglas_navaja', 'contacto_organizador', 'hora_peleas', 'ubicacion', 'modo',
      'latitud', 'longitud', 'num_anillos',
      'pesos_obligatorios', 'estado'
    ];

    const updates = [];
    const params = [];
    let paramIndex = 1;

    const jsonFields = ['pesos_obligatorios', 'costos_extra'];
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updates.push(`${field} = $${paramIndex++}`);
        const val = req.body[field];
        params.push(jsonFields.includes(field) ? JSON.stringify(val) : val);
      }
    }

    if (updates.length === 0) {
      throw Errors.badRequest('No hay campos para actualizar');
    }

    updates.push(`updated_at = NOW()`);
    params.push(id);

    const { rows } = await db.query(
      `UPDATE eventos_palenque SET ${updates.join(', ')} WHERE id = $${paramIndex} RETURNING *`,
      params
    );

    logger.info(`Evento updated: ${id} by user ${req.userId}`);

    res.json({
      success: true,
      data: rows[0]
    });
  })
);

/**
 * @route   DELETE /api/v1/eventos/:id
 * @desc    Soft delete event (only organizador)
 * @access  Private
 */
router.delete('/:id',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows } = await db.query(
      'UPDATE eventos_palenque SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL RETURNING id',
      [id, req.userId]
    );

    if (rows.length === 0) {
      throw Errors.notFound('Evento');
    }

    logger.info(`Evento soft-deleted: ${id} by user ${req.userId}`);

    res.json({
      success: true,
      message: 'Evento eliminado correctamente'
    });
  })
);

// ============================================
// EVENT FLOW CONTROL
// ============================================

/**
 * @route   POST /api/v1/eventos/:id/iniciar
 * @desc    Start event (estado='en_curso', pelea_actual=1)
 * @access  Private (organizador only)
 */
router.post('/:id/iniciar',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows: existing } = await db.query(
      `SELECT id, estado, total_peleas FROM eventos_palenque
       WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL`,
      [id, req.userId]
    );

    if (existing.length === 0) {
      throw Errors.notFound('Evento');
    }

    if (existing[0].estado !== 'programado') {
      throw Errors.badRequest('Solo se puede iniciar un evento programado');
    }

    const { rows } = await db.query(
      `UPDATE eventos_palenque SET estado = 'en_curso', pelea_actual = 1, updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [id]
    );

    logger.info(`Evento started: ${id} by user ${req.userId}`);

    // Notificar galleros con peleas próximas (umbrales 8/5/3/2)
    if (typeof notifyUpcomingFighters === 'function') {
      notifyUpcomingFighters(id, 1, rows[0].nombre || 'Evento')
        .catch(err => logger.error('Error notificando peleas proximas (iniciar):', err));
    }

    res.json({
      success: true,
      data: rows[0]
    });
  })
);

/**
 * @route   POST /api/v1/eventos/:id/siguiente-pelea
 * @desc    Advance pelea_actual. If > total_peleas, finalize event.
 * @access  Private (organizador only)
 */
router.post('/:id/siguiente-pelea',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows: existing } = await db.query(
      `SELECT id, estado, pelea_actual, total_peleas FROM eventos_palenque
       WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL`,
      [id, req.userId]
    );

    if (existing.length === 0) {
      throw Errors.notFound('Evento');
    }

    if (existing[0].estado !== 'en_curso') {
      throw Errors.badRequest('El evento debe estar en curso');
    }

    const evento = existing[0];

    // Check how many rings are currently active
    const { rows: activeFights } = await db.query(
      `SELECT id, numero_pelea, anillo FROM peleas
       WHERE evento_id = $1 AND estado = 'en_curso'`,
      [id]
    );

    const { rows: [{ num_anillos }] } = await db.query(
      `SELECT num_anillos FROM eventos_palenque WHERE id = $1`, [id]
    );
    const totalAnillos = num_anillos || 1;

    // Determine which ring is free
    const ringABusy = activeFights.some(f => (f.anillo || 'A') === 'A');
    const ringBBusy = activeFights.some(f => (f.anillo || 'A') === 'B');

    if (totalAnillos === 1 && activeFights.length > 0) {
      throw Errors.badRequest('La pelea actual está en curso. Registra el resultado antes de avanzar.');
    }

    if (totalAnillos >= 2 && ringABusy && ringBBusy) {
      throw Errors.badRequest('Ambos anillos están en curso. Registra un resultado antes de iniciar la siguiente.');
    }

    // For single-ring: validate current fight was at least initiated
    if (totalAnillos === 1) {
      const { rows: peleaActual } = await db.query(
        `SELECT estado FROM peleas WHERE evento_id = $1 AND numero_pelea = $2`,
        [id, evento.pelea_actual]
      );
      if (peleaActual.length > 0 && peleaActual[0].estado === 'programada') {
        throw Errors.badRequest('La pelea actual no se ha iniciado aún.');
      }
    } else {
      // For dual-ring: validate the LOWEST active round fight was initiated
      const lowestUnfinished = activeFights.sort((a,b) => a.numero_pelea - b.numero_pelea)[0];
      if (lowestUnfinished && lowestUnfinished.estado === 'programada') {
         // Allow skipping if it's dual ring, the user specifically pressed Next Fight
      }
    }

    // Find next programada fight
    const { rows: siguientes } = await db.query(
      `SELECT id, numero_pelea FROM peleas
       WHERE evento_id = $1 AND estado = 'programada'
       ORDER BY numero_pelea ASC LIMIT 1`,
      [id]
    );

    if (siguientes.length === 0) {
      throw Errors.badRequest('No hay más peleas programadas. Genera un nuevo sorteo o finaliza el evento manualmente.');
    }

    const siguientePelea = siguientes[0];

    // Advance pelea_actual — fight stays programada, empresario initiates manually
    const nuevaPelea = Math.max(evento.pelea_actual, siguientePelea.numero_pelea);
    const { rows } = await db.query(
      `UPDATE eventos_palenque SET pelea_actual = $1, updated_at = NOW()
       WHERE id = $2 RETURNING *`,
      [nuevaPelea, id]
    );

    logger.info(`Evento siguiente pelea: ${id} -> pelea_actual=${nuevaPelea} (programada, pendiente de iniciar)`);

    // Notificar galleros con peleas próximas (idempotente, detecta saltos)
    if (typeof notifyUpcomingFighters === 'function') {
      notifyUpcomingFighters(id, nuevaPelea, rows[0].nombre || 'Evento')
        .catch(err => logger.error('Error notificando peleas proximas (siguiente):', err));
    }

    res.json({
      success: true,
      data: rows[0],
      meta: { numeroPelea: siguientePelea.numero_pelea, peleaId: siguientePelea.id }
    });
  })
);

/**
 * @route   POST /api/v1/eventos/:id/cargar-pelea
 * @desc    Load a fight into the control panel (set pelea_actual) without starting it
 * @access  Private (organizador only)
 */
router.post('/:id/cargar-pelea',
  uuidParam('id'),
  body('numero_pelea').isInt({ min: 1 }),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { numero_pelea } = req.body;

    // Permitir operador de apuestas (verificar por evento_id del JWT)
    if (req.operadorApuestas) {
      if (req.operadorApuestas.eventoId !== id) throw Errors.forbidden('Operador no pertenece a este evento');
    } else {
      const { rows: existing } = await db.query(
        `SELECT id FROM eventos_palenque WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL`,
        [id, req.userId]
      );
      if (existing.length === 0) throw Errors.notFound('Evento');
    }

    const { rows } = await db.query(
      `UPDATE eventos_palenque SET pelea_actual = $1, pelea_cargada_at = NOW(), updated_at = NOW()
       WHERE id = $2 RETURNING *`,
      [numero_pelea, id]
    );

    // Notificar galleros con peleas próximas — CRÍTICO para detectar saltos
    // (cargar-pelea es el camino usado por el dashboard para saltar a una pelea específica)
    if (typeof notifyUpcomingFighters === 'function') {
      notifyUpcomingFighters(id, numero_pelea, rows[0].nombre || 'Evento')
        .catch(err => logger.error('Error notificando peleas proximas (cargar):', err));
    }

    // Auto-abrir pool de apuestas gaming (fire-and-forget)
    try {
      const { rows: [pelea] } = await db.query(
        `SELECT id FROM peleas WHERE evento_id = $1 AND numero_pelea = $2 AND estado != 'cancelada' LIMIT 1`,
        [id, numero_pelea]
      );
      if (pelea) {
        const poolDb = require('../config/database');
        const { rows: [existingPool] } = await poolDb.query(
          `SELECT estado FROM pools_gaming WHERE pelea_id = $1`, [pelea.id]
        );
        // Solo abrir si no hay pool o si ya fue resuelta/cancelada (re-abrir)
        if (!existingPool || existingPool.estado === 'resuelta' || existingPool.estado === 'cancelada') {
          await poolDb.query(
            `INSERT INTO pools_gaming (pelea_id, evento_id, estado, comision_pct, opened_at)
             VALUES ($1, $2, 'abierta', 10, NOW())
             ON CONFLICT (pelea_id) DO UPDATE SET
               estado = 'abierta', opened_at = NOW(), closed_at = NULL, resolved_at = NULL,
               resultado = NULL, comision_total = 0, pool_neto = 0,
               total_verde = 0, total_rojo = 0, apostadores_count = 0
             RETURNING id`,
            [pelea.id, id]
          );
          logger.info(`[gaming] Auto-opened pool for pelea ${numero_pelea} (cargar-pelea)`);
        }
      }
    } catch (gamingErr) {
      logger.error('[gaming] Error auto-opening pool on cargar-pelea:', gamingErr);
    }

    res.json({ success: true, data: rows[0] });
  })
);

/**
 * @route   POST /api/v1/eventos/:id/descargar-pelea
 * @desc    Clear pelea_cargada_at — removes overlay from pantalla
 * @access  Private (organizador only)
 */
router.post('/:id/descargar-pelea',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    // Permitir operador de apuestas
    const ownerFilter = req.operadorApuestas ? '' : ' AND organizador_id = $2';
    const params = req.operadorApuestas ? [id] : [id, req.userId];
    await db.query(
      `UPDATE eventos_palenque SET pelea_cargada_at = NULL, updated_at = NOW()
       WHERE id = $1${ownerFilter}`,
      params
    );
    res.json({ success: true });
  })
);

/**
 * @route   POST /api/v1/eventos/:id/panel-libre
 * @desc    Toggle panel_libre — cuando esta activo, pelea_actual no se auto-avanza
 * @access  Private (organizador only)
 */
router.post('/:id/panel-libre',
  uuidParam('id'),
  body('activo').isBoolean(),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { activo } = req.body;

    const { rows: existing } = await db.query(
      `SELECT id FROM eventos_palenque
       WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL`,
      [id, req.userId]
    );
    if (existing.length === 0) throw Errors.notFound('Evento');

    const { rows } = await db.query(
      `UPDATE eventos_palenque SET panel_libre = $1, updated_at = NOW()
       WHERE id = $2 RETURNING id, panel_libre`,
      [activo, id]
    );

    res.json({ success: true, data: rows[0] });
  })
);

/**
 * @route   POST /api/v1/eventos/:id/finalizar
 * @desc    End event
 * @access  Private (organizador only)
 */
router.post('/:id/finalizar',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows: existing } = await db.query(
      `SELECT id, estado FROM eventos_palenque
       WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL`,
      [id, req.userId]
    );

    if (existing.length === 0) {
      throw Errors.notFound('Evento');
    }

    if (!['en_curso', 'pausado'].includes(existing[0].estado)) {
      throw Errors.badRequest('Solo se puede finalizar un evento en curso o pausado');
    }

    if (existing[0].estado !== 'en_curso' && existing[0].estado !== 'pausado') {
      throw Errors.badRequest('Solo se puede finalizar un evento en curso o pausado');
    }

    // Notice we no longer block closing if there are pending fights.
    // The user has explicitly confirmed they want to end early.
    // We mark all remaining scheduled/in-progress fights as 'cancelada' or 'finalizada' safely.
    // For simplicity, we just mark the event as 'finalizado'. The UI knows how to handle it.

    const { rows } = await db.query(
      `UPDATE eventos_palenque SET estado = 'finalizado', updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [id]
    );

    logger.info(`Evento finalized: ${id} by user ${req.userId}`);

    // Auto-stop active streams after 30 seconds
    setTimeout(async () => {
      try {
        const { rows: activeStreams } = await db.query(
          `UPDATE streams_evento SET estado = 'finalizado', ended_at = NOW()
           WHERE evento_id = $1 AND estado = 'activo'
           RETURNING id, stream_key`,
          [id]
        );
        if (activeStreams.length > 0) {
          logger.info(`Auto-stopped ${activeStreams.length} stream(s) for finalized evento ${id}`);
        }
      } catch (err) {
        logger.error(`Error auto-stopping streams for evento ${id}:`, err);
      }
    }, 30000);

    res.json({
      success: true,
      data: rows[0]
    });
  })
);

/**
 * @route   POST /api/v1/eventos/:id/pausar
 * @desc    Toggle pause on event
 * @access  Private (organizador only)
 */
router.post('/:id/pausar',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows: existing } = await db.query(
      `SELECT id, estado FROM eventos_palenque
       WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL`,
      [id, req.userId]
    );

    if (existing.length === 0) {
      throw Errors.notFound('Evento');
    }

    let nuevoEstado;
    if (existing[0].estado === 'en_curso') {
      nuevoEstado = 'pausado';
    } else if (existing[0].estado === 'pausado') {
      nuevoEstado = 'en_curso';
    } else {
      throw Errors.badRequest('Solo se puede pausar/reanudar un evento en curso o pausado');
    }

    const { rows } = await db.query(
      `UPDATE eventos_palenque SET estado = $1, updated_at = NOW()
       WHERE id = $2 RETURNING *`,
      [nuevoEstado, id]
    );

    logger.info(`Evento ${nuevoEstado}: ${id} by user ${req.userId}`);

    res.json({
      success: true,
      data: rows[0],
      message: nuevoEstado === 'pausado' ? 'Evento pausado' : 'Evento reanudado'
    });
  })
);

// ============================================
// PARTICIPANTES
// ============================================

/**
 * @route   POST /api/v1/eventos/unirse
 * @desc    Join event by codigo_acceso
 * @access  Private
 */
router.post('/unirse',
  body('codigo').notEmpty().isLength({ min: 8, max: 8 }).withMessage('Código de acceso requerido (8 caracteres)'),
  body('rol').optional().isIn(['juez', 'partido', 'espectador']).withMessage('Rol inválido'),
  validate,
  asyncHandler(async (req, res) => {
    const { codigo, rol = 'espectador' } = req.body;

    // Find event by access code
    const { rows: eventos } = await db.query(
      `SELECT id, nombre, estado FROM eventos_palenque
       WHERE codigo_acceso = $1 AND deleted_at IS NULL`,
      [codigo]
    );

    if (eventos.length === 0) {
      throw Errors.notFound('Evento con ese código');
    }

    const evento = eventos[0];

    if (evento.estado === 'cancelado') {
      throw Errors.badRequest('Este evento ha sido cancelado');
    }

    // Check if already a participant
    const { rows: existingParticipant } = await db.query(
      'SELECT id FROM participantes_evento WHERE evento_id = $1 AND usuario_id = $2',
      [evento.id, req.userId]
    );

    if (existingParticipant.length > 0) {
      throw Errors.conflict('Ya eres participante de este evento');
    }

    const { rows } = await db.query(
      `INSERT INTO participantes_evento (evento_id, usuario_id, rol, estado)
       VALUES ($1, $2, $3, 'pendiente')
       RETURNING *`,
      [evento.id, req.userId, rol]
    );

    logger.info(`User ${req.userId} joined evento ${evento.id} as ${rol}`);

    res.status(201).json({
      success: true,
      data: {
        participante: rows[0],
        evento: {
          id: evento.id,
          nombre: evento.nombre,
          estado: evento.estado
        }
      }
    });
  })
);

/**
 * @route   GET /api/v1/eventos/:id/participantes
 * @desc    List participants with user info
 * @access  Private
 */
router.get('/:id/participantes',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    // Verify event exists
    const { rows: evento } = await db.query(
      'SELECT id FROM eventos_palenque WHERE id = $1 AND deleted_at IS NULL',
      [id]
    );

    if (evento.length === 0) {
      throw Errors.notFound('Evento');
    }

    const { rows } = await db.query(
      `SELECT pe.id, pe.evento_id, pe.usuario_id, pe.rol, pe.estado,
              pe.numero_partido, pe.created_at,
              u.nombre, u.email
       FROM participantes_evento pe
       JOIN usuarios u ON pe.usuario_id = u.id
       WHERE pe.evento_id = $1
       ORDER BY pe.rol, pe.created_at`,
      [id]
    );

    res.json({
      success: true,
      data: rows
    });
  })
);

/**
 * @route   PUT /api/v1/eventos/:id/participantes/:participanteId
 * @desc    Update participant (only organizador)
 * @access  Private
 */
router.put('/:id/participantes/:participanteId',
  uuidParam('id'),
  uuidParam('participanteId'),
  body('estado').optional().isIn(['pendiente', 'confirmado', 'rechazado']).withMessage('Estado inválido'),
  body('rol').optional().isIn(['organizador', 'juez', 'partido', 'espectador']).withMessage('Rol inválido'),
  body('numero_partido').optional().isInt({ min: 1 }).withMessage('Número de partido debe ser positivo'),
  validate,
  asyncHandler(async (req, res) => {
    const { id, participanteId } = req.params;

    // Verify user is organizador of this event
    const { rows: evento } = await db.query(
      'SELECT id FROM eventos_palenque WHERE id = $1 AND organizador_id = $2 AND deleted_at IS NULL',
      [id, req.userId]
    );

    if (evento.length === 0) {
      throw Errors.notFound('Evento');
    }

    const allowedFields = ['estado', 'rol', 'numero_partido'];
    const updates = [];
    const params = [];
    let paramIndex = 1;

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updates.push(`${field} = $${paramIndex++}`);
        params.push(req.body[field]);
      }
    }

    if (updates.length === 0) {
      throw Errors.badRequest('No hay campos para actualizar');
    }

    params.push(participanteId);
    params.push(id);

    const { rows } = await db.query(
      `UPDATE participantes_evento SET ${updates.join(', ')}
       WHERE id = $${paramIndex++} AND evento_id = $${paramIndex}
       RETURNING *`,
      params
    );

    if (rows.length === 0) {
      throw Errors.notFound('Participante');
    }

    logger.info(`Participante ${participanteId} updated in evento ${id} by user ${req.userId}`);

    res.json({
      success: true,
      data: rows[0]
    });
  })
);

// ============================================
// AVISOS (Announcements)
// ============================================

/**
 * @route   POST /api/v1/eventos/:id/avisos
 * @desc    Send announcement to everyone in the event
 * @access  Private (organizer only)
 */
router.post('/:id/avisos',
  uuidParam('id'),
  body('mensaje').notEmpty().isLength({ max: 500 }).withMessage('Mensaje requerido (max 500 caracteres)'),
  body('tipo').optional().isIn(['general', 'urgente', 'info']).withMessage('Tipo invalido'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    // Verify organizer
    const { rows: ev } = await db.query(
      `SELECT organizador_id FROM eventos_palenque WHERE id = $1 AND deleted_at IS NULL`, [id]
    );
    if (ev.length === 0) throw Errors.notFound('Evento');
    if (ev[0].organizador_id !== req.userId) throw Errors.forbidden('Solo el organizador puede enviar avisos');

    const { mensaje, tipo } = req.body;

    const { rows } = await db.query(
      `INSERT INTO avisos_evento (evento_id, mensaje, tipo) VALUES ($1, $2, $3) RETURNING *`,
      [id, mensaje, tipo || 'general']
    );

    res.status(201).json({ success: true, data: rows[0] });
  })
);

/**
 * @route   DELETE /api/v1/eventos/:id/avisos/:avisoId
 * @desc    Delete an announcement
 * @access  Private (organizer only)
 */
router.delete('/:id/avisos/:avisoId',
  uuidParam('id'),
  uuidParam('avisoId'),
  validate,
  asyncHandler(async (req, res) => {
    const { id, avisoId } = req.params;

    const { rows: ev } = await db.query(
      `SELECT organizador_id FROM eventos_palenque WHERE id = $1 AND deleted_at IS NULL`, [id]
    );
    if (ev.length === 0) throw Errors.notFound('Evento');
    if (ev[0].organizador_id !== req.userId) throw Errors.forbidden('Solo el organizador');

    await db.query(`DELETE FROM avisos_evento WHERE id = $1 AND evento_id = $2`, [avisoId, id]);
    res.json({ success: true, data: { message: 'Aviso eliminado' } });
  })
);

module.exports = router;
