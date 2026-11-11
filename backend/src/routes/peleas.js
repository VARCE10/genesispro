/**
 * Peleas (Fights) Routes
 * Manages individual fights within eventos (cotejos)
 */

const express = require('express');
const router = express.Router();
const { authenticateJWT } = require('../middleware/auth');
const { asyncHandler, Errors } = require('../middleware/errorHandler');
const { validateRequest: validate } = require('../middleware/validator');
const { body, param, query } = require('express-validator');
const db = require('../config/database');
const logger = require('../config/logger');
const notificationsRouter = require('./notifications');
const { notifyEventoParticipants, sendPushNotification, sendFightAlertWithAck } = notificationsRouter;
const { startRecording, stopRecording, faststartVideo } = require('../services/recording');
const gamingRouter = require('./gaming');

// ============================================
// Validation Helpers
// ============================================

const uuidParam = (field) => param(field).isUUID().withMessage(`${field} invalido`);

const peleaValidation = [
  body('evento_id').notEmpty().isUUID().withMessage('ID de evento invalido'),
  body('numero_pelea').notEmpty().isInt({ min: 1 }).withMessage('Numero de pelea requerido'),
  body('partido_rojo_id').optional({ nullable: true }).isUUID().withMessage('ID de partido rojo invalido'),
  body('ave_roja_id').optional({ nullable: true }).isUUID().withMessage('ID de ave roja invalido'),
  body('anillo_rojo').optional({ nullable: true }).isLength({ max: 50 }),
  body('peso_rojo').optional({ nullable: true }).isFloat({ min: 0 }).withMessage('Peso rojo debe ser positivo'),
  body('placa_rojo').optional({ nullable: true }).isLength({ max: 50 }),
  body('partido_verde_id').optional({ nullable: true }).isUUID().withMessage('ID de partido verde invalido'),
  body('ave_verde_id').optional({ nullable: true }).isUUID().withMessage('ID de ave verde invalido'),
  body('anillo_verde').optional({ nullable: true }).isLength({ max: 50 }),
  body('peso_verde').optional({ nullable: true }).isFloat({ min: 0 }).withMessage('Peso verde debe ser positivo'),
  body('placa_verde').optional({ nullable: true }).isLength({ max: 50 }),
  body('partido_derby_rojo_id').optional({ nullable: true }).isUUID().withMessage('ID de partido derby rojo invalido'),
  body('partido_derby_verde_id').optional({ nullable: true }).isUUID().withMessage('ID de partido derby verde invalido'),
  body('ave_derby_rojo_id').optional({ nullable: true }).isUUID().withMessage('ID de ave derby roja invalido'),
  body('ave_derby_verde_id').optional({ nullable: true }).isUUID().withMessage('ID de ave derby verde invalido'),
  body('notas').optional({ nullable: true }).isLength({ max: 1000 })
];

const resultadoValidation = [
  body('resultado').notEmpty().isIn(['rojo', 'verde', 'empate', 'tabla', 'cancelada']).withMessage('Resultado invalido'),
  body('duracion_minutos').optional({ nullable: true }).isFloat({ min: 0 }).withMessage('Duracion debe ser positiva'),
  body('duracion_segundos').optional({ nullable: true }).isInt({ min: 0 }).withMessage('Duracion en segundos debe ser positiva'),
  body('tipo_victoria').optional({ nullable: true }).isIn(['gallo_huido', 'descalificacion']).withMessage('Tipo de victoria invalido'),
  body('notas').optional({ nullable: true }).isLength({ max: 1000 })
];

// ============================================
// Helper: verify organizer role
// ============================================

async function verifyOrganizador(eventoId, userId, client = null) {
  const queryFn = client ? client.query.bind(client) : db.query;
  const { rows } = await queryFn(
    `SELECT organizador_id FROM eventos_palenque WHERE id = $1 AND estado != 'cancelada'`,
    [eventoId]
  );
  if (rows.length === 0) {
    throw Errors.notFound('Evento');
  }
  if (rows[0].organizador_id !== userId) {
    throw Errors.forbidden('Solo el organizador puede realizar esta accion');
  }
  return rows[0];
}

// Los operadores de cámara autorizados por evento pueden ejecutar el flujo
// deportivo completo, pero no reciben permisos financieros ni administrativos.
async function verifyOperadorOrOrganizador(eventoId, req, client = null) {
  if (req.personalConfianza) {
    const queryFn = client ? client.query.bind(client) : db.query;
    const { rows } = await queryFn(
      `SELECT a.puede_finanzas, a.puede_colaboradores, a.solo_lectura, e.estado
         FROM personal_confianza_eventos a
         JOIN personal_confianza p ON p.id=a.personal_id AND p.activo=true
         JOIN eventos_palenque e ON e.id=a.evento_id
        WHERE a.personal_id=$1 AND a.evento_id=$2 AND a.activo=true`,
      [req.personalConfianza.id, eventoId]
    );
    if (!rows.length) throw Errors.forbidden('No tienes acceso a este evento');
    if (rows[0].solo_lectura || ['finalizado', 'cancelado', 'cancelada'].includes(rows[0].estado)) {
      throw Errors.forbidden('El evento está cerrado; acceso de solo lectura');
    }
    return rows[0];
  }
  if (req.operadorCamara) {
    if (req.operadorCamara.eventoId !== eventoId) {
      throw Errors.forbidden('Este operador no tiene acceso a este evento');
    }
    const queryFn = client ? client.query.bind(client) : db.query;
    const { rows } = await queryFn(
      `SELECT organizador_id FROM eventos_palenque WHERE id = $1 AND estado != 'cancelada'`,
      [eventoId]
    );
    if (!rows.length) throw Errors.notFound('Evento');
    return rows[0];
  }
  return verifyOrganizador(eventoId, req.userId, client);
}

// ============================================
// Helper: notify partidos whose fight is approaching
// Idempotente + detecta saltos. Umbrales: 8, 5, 3.
// No se notifica en ≤2 ni 0 — a 3 peleas el partido ya está
// en zona de amarre de navajas y no debe ser interrumpido.
//
// peleaActual = numero_pelea que acaba de tomar posesión del anillo
//               (NO la que acaba de finalizar). Si aún no avanzó,
//               pasa la just-finished + 1.
//
// Para cada pelea programada con numero_pelea ∈ [peleaActual, peleaActual+8]:
//   1. Calcula umbral actual según faltantes (8/5/3)
//   2. Compara con peleas.ultimo_umbral_notificado
//   3. Si el umbral actual es MENOR (o el previo era null) → notifica
//   4. Guarda el nuevo umbral para no duplicar
// ============================================

function thresholdFor(faltantes) {
  if (faltantes < 0) return null;
  if (faltantes <= 3) return 3;
  if (faltantes <= 5) return 5;
  if (faltantes <= 8) return 8;
  return null;
}

async function notifyUpcomingFighters(eventoId, peleaActual, eventoNombre) {
  if (!eventoId || !peleaActual || peleaActual < 1) return;

  const { rows: upcoming } = await db.query(`
    SELECT p.id, p.numero_pelea,
           p.partido_derby_rojo_id, p.partido_derby_verde_id,
           p.ultimo_umbral_notificado
    FROM peleas p
    WHERE p.evento_id = $1
      AND p.numero_pelea >= $2
      AND p.numero_pelea <= $3
      AND p.estado = 'programada'
    ORDER BY p.numero_pelea ASC
  `, [eventoId, peleaActual, peleaActual + 8]);

  for (const pelea of upcoming) {
    const faltantes = pelea.numero_pelea - peleaActual;
    const currentThreshold = thresholdFor(faltantes);
    if (currentThreshold == null) continue;

    const prev = pelea.ultimo_umbral_notificado;

    // Solo notificar si bajó de umbral (o es la primera vez)
    if (prev != null && currentThreshold >= prev) continue;

    const partidoIds = [];
    if (pelea.partido_derby_rojo_id) partidoIds.push(pelea.partido_derby_rojo_id);
    if (pelea.partido_derby_verde_id) partidoIds.push(pelea.partido_derby_verde_id);

    // Aun sin partidos registrados, guardar el umbral para no re-evaluar
    if (partidoIds.length === 0) {
      await db.query(
        `UPDATE peleas SET ultimo_umbral_notificado = $1 WHERE id = $2`,
        [currentThreshold, pelea.id]
      );
      continue;
    }

    // Get tokens from evento_push_tokens (partido-based, no account needed)
    const { rows: eventoTokenRows } = await db.query(`
      SELECT DISTINCT ept.token FROM evento_push_tokens ept
      WHERE ept.partido_id = ANY($1) AND ept.activo = true
    `, [partidoIds]);

    // Also get tokens from old system (push_tokens via usuario_id) for backwards compat
    const { rows: userTokenRows } = await db.query(`
      SELECT DISTINCT pt.token FROM partidos_derby pd
      JOIN push_tokens pt ON pt.usuario_id = pd.usuario_id AND pt.activo = true
      WHERE pd.id = ANY($1) AND pd.usuario_id IS NOT NULL
    `, [partidoIds]);

    // Merge and deduplicate tokens
    const allTokens = [...new Set([
      ...eventoTokenRows.map(r => r.token),
      ...userTokenRows.map(r => r.token),
    ])];

    let titulo, cuerpo;

    if (currentThreshold === 3) {
      titulo = `Tu pelea se acerca - ${eventoNombre}`;
      cuerpo = `Pelea #${pelea.numero_pelea} - Faltan ${faltantes} peleas. Alista tu gallo.`;
    } else if (currentThreshold === 5) {
      titulo = `Ve preparando tu gallo - ${eventoNombre}`;
      cuerpo = `Pelea #${pelea.numero_pelea} - Faltan ${faltantes} peleas`;
    } else {
      titulo = `Tu pelea se acerca - ${eventoNombre}`;
      cuerpo = `Pelea #${pelea.numero_pelea} - Faltan ${faltantes} peleas para tu turno`;
    }

    if (allTokens.length > 0) {
      await sendPushNotification(allTokens, titulo, cuerpo, {
        tipo: 'pelea_proxima',
        eventoId,
        peleaNumero: pelea.numero_pelea,
        peleasRestantes: faltantes,
        umbral: currentThreshold,
      });
      logger.info(
        `Notified ${allTokens.length} devices: fight #${pelea.numero_pelea} ` +
        `faltan=${faltantes} umbral=${currentThreshold}`
      );
    }

    await db.query(
      `UPDATE peleas SET ultimo_umbral_notificado = $1 WHERE id = $2`,
      [currentThreshold, pelea.id]
    );
  }
}

// ============================================
// PUBLIC ROUTES (no auth required, read-only)
// ============================================

/**
 * @route   GET /api/v1/peleas/publico/evento/:eventoId
 * @desc    Public read-only list of fights for an event (for visitors)
 * @access  Public
 */
router.get('/publico/evento/:eventoId',
  uuidParam('eventoId'),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;

    const { rows } = await db.query(
      `SELECT
        p.id, p.numero_pelea, p.estado, p.resultado,
        p.peso_rojo, p.peso_verde, p.placa_rojo, p.placa_verde,
        p.anillo_rojo, p.anillo_verde, p.anillo, p.duracion_minutos,
        p.tipo_victoria, p.notas, p.ronda_id, p.hora_inicio,
        p.partido_derby_rojo_id, p.partido_derby_verde_id,
        rd.numero_ronda,
        COALESCE(ur.nombre, pdr.nombre) AS partido_rojo_nombre,
        COALESCE(ua.nombre, pdv.nombre) AS partido_verde_nombre,
        pdr.puntos AS puntos_rojo,
        pdv.puntos AS puntos_verde
      FROM peleas p
      LEFT JOIN usuarios ur ON ur.id = p.partido_rojo_id
      LEFT JOIN usuarios ua ON ua.id = p.partido_verde_id
      LEFT JOIN partidos_derby pdr ON pdr.id = p.partido_derby_rojo_id
      LEFT JOIN partidos_derby pdv ON pdv.id = p.partido_derby_verde_id
      LEFT JOIN rondas_derby rd ON rd.id = p.ronda_id
      WHERE p.evento_id = $1
      ORDER BY p.numero_pelea ASC`,
      [eventoId]
    );

    res.json({ success: true, data: rows });
  })
);

// All remaining routes require authentication
router.use(authenticateJWT);

// ============================================
// GET /evento/:eventoId - List fights for event
// ============================================

/**
 * @route   GET /api/v1/peleas/evento/:eventoId
 * @desc    List all fights for an event ordered by numero_pelea
 * @access  Private
 */
router.get('/evento/:eventoId',
  uuidParam('eventoId'),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;

    const { rows } = await db.query(
      `SELECT
        p.*,
        rd.numero_ronda,
        ur.nombre AS partido_rojo_nombre,
        ua.nombre AS partido_verde_nombre,
        ar.codigo_identidad AS ave_roja_codigo,
        aa.codigo_identidad AS ave_verde_codigo,
        pdr.nombre AS derby_partido_rojo_nombre,
        pdv.nombre AS derby_partido_verde_nombre,
        pdr.puntos AS puntos_rojo,
        pdv.puntos AS puntos_verde
      FROM peleas p
      LEFT JOIN rondas_derby rd ON rd.id = p.ronda_id
      LEFT JOIN usuarios ur ON ur.id = p.partido_rojo_id
      LEFT JOIN usuarios ua ON ua.id = p.partido_verde_id
      LEFT JOIN aves ar ON ar.id = p.ave_roja_id
      LEFT JOIN aves aa ON aa.id = p.ave_verde_id
      LEFT JOIN partidos_derby pdr ON pdr.id = p.partido_derby_rojo_id
      LEFT JOIN partidos_derby pdv ON pdv.id = p.partido_derby_verde_id
      WHERE p.evento_id = $1
      ORDER BY p.numero_pelea ASC`,
      [eventoId]
    );

    res.json({ success: true, data: rows });
  })
);

// ============================================
// GET /mis-peleas/:eventoId - User's fights
// ============================================

/**
 * @route   GET /api/v1/peleas/mis-peleas/:eventoId
 * @desc    Get user's fights in an event (as partido rojo or verde)
 * @access  Private
 */
router.get('/mis-peleas/:eventoId',
  uuidParam('eventoId'),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;
    const userId = req.userId;

    const { rows } = await db.query(
      `SELECT
        p.*,
        ur.nombre AS partido_rojo_nombre,
        ua.nombre AS partido_verde_nombre,
        ar.codigo_identidad AS ave_roja_codigo,
        aa.codigo_identidad AS ave_verde_codigo
      FROM peleas p
      LEFT JOIN usuarios ur ON ur.id = p.partido_rojo_id
      LEFT JOIN usuarios ua ON ua.id = p.partido_verde_id
      LEFT JOIN aves ar ON ar.id = p.ave_roja_id
      LEFT JOIN aves aa ON aa.id = p.ave_verde_id
      WHERE p.evento_id = $1
        AND (p.partido_rojo_id = $2 OR p.partido_verde_id = $2)
      ORDER BY p.numero_pelea ASC`,
      [eventoId, userId]
    );

    res.json({ success: true, data: rows });
  })
);

// ============================================
// GET /:id - Fight detail
// ============================================

/**
 * @route   GET /api/v1/peleas/:id
 * @desc    Get fight detail with partido and ave info
 * @access  Private
 */
router.get('/:id',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows } = await db.query(
      `SELECT
        p.*,
        ur.nombre AS partido_rojo_nombre,
        ua.nombre AS partido_verde_nombre,
        ar.codigo_identidad AS ave_roja_codigo, ar.color AS ave_roja_color,
        aa.codigo_identidad AS ave_verde_codigo, aa.color AS ave_verde_color,
        e.nombre AS evento_nombre, e.organizador_id
      FROM peleas p
      LEFT JOIN usuarios ur ON ur.id = p.partido_rojo_id
      LEFT JOIN usuarios ua ON ua.id = p.partido_verde_id
      LEFT JOIN aves ar ON ar.id = p.ave_roja_id
      LEFT JOIN aves aa ON aa.id = p.ave_verde_id
      LEFT JOIN eventos_palenque e ON e.id = p.evento_id
      WHERE p.id = $1 AND p.estado != 'cancelada'`,
      [id]
    );

    if (rows.length === 0) {
      throw Errors.notFound('Pelea');
    }

    res.json({ success: true, data: rows[0] });
  })
);

// ============================================
// POST / - Create fight
// ============================================

/**
 * @route   POST /api/v1/peleas
 * @desc    Create a new fight (only organizador)
 * @access  Private
 */
router.post('/',
  peleaValidation,
  validate,
  asyncHandler(async (req, res) => {
    const {
      evento_id, numero_pelea,
      partido_rojo_id, ave_roja_id, anillo_rojo, peso_rojo, placa_rojo,
      partido_verde_id, ave_verde_id, anillo_verde, peso_verde, placa_verde,
      partido_derby_rojo_id, partido_derby_verde_id,
      ave_derby_rojo_id, ave_derby_verde_id,
      notas
    } = req.body;

    await verifyOperadorOrOrganizador(evento_id, req);

    // Auto-fill data from aves_derby/partidos_derby when manual mode IDs are provided
    let finalAnilloRojo = anillo_rojo || null;
    let finalPesoRojo = peso_rojo || null;
    let finalPlacaRojo = placa_rojo || null;
    let finalAveDerbyRojoId = ave_derby_rojo_id || null;
    let finalPartidoDerbyRojoId = partido_derby_rojo_id || null;

    let finalAnilloVerde = anillo_verde || null;
    let finalPesoVerde = peso_verde || null;
    let finalPlacaVerde = placa_verde || null;
    let finalAveDerbyVerdeId = ave_derby_verde_id || null;
    let finalPartidoDerbyVerdeId = partido_derby_verde_id || null;

    // If ave_derby IDs provided, look up ave + partido data
    if (ave_derby_rojo_id) {
      const { rows: aveData } = await db.query(
        `SELECT a.anillo, a.peso, a.placa, a.partido_id, p.nombre AS partido_nombre, p.usuario_id
         FROM aves_derby a JOIN partidos_derby p ON p.id = a.partido_id
         WHERE a.id = $1`, [ave_derby_rojo_id]
      );
      if (aveData.length > 0) {
        const a = aveData[0];
        if (!finalAnilloRojo) finalAnilloRojo = a.anillo;
        if (!finalPesoRojo) finalPesoRojo = a.peso || null;
        if (!finalPlacaRojo) finalPlacaRojo = a.partido_nombre;
        if (!finalPartidoDerbyRojoId) finalPartidoDerbyRojoId = a.partido_id;
      }
    } else if (partido_derby_rojo_id && !finalPlacaRojo) {
      const { rows: pData } = await db.query(
        `SELECT nombre FROM partidos_derby WHERE id = $1`, [partido_derby_rojo_id]
      );
      if (pData.length > 0) finalPlacaRojo = pData[0].nombre;
    }

    if (ave_derby_verde_id) {
      const { rows: aveData } = await db.query(
        `SELECT a.anillo, a.peso, a.placa, a.partido_id, p.nombre AS partido_nombre, p.usuario_id
         FROM aves_derby a JOIN partidos_derby p ON p.id = a.partido_id
         WHERE a.id = $1`, [ave_derby_verde_id]
      );
      if (aveData.length > 0) {
        const a = aveData[0];
        if (!finalAnilloVerde) finalAnilloVerde = a.anillo;
        if (!finalPesoVerde) finalPesoVerde = a.peso || null;
        if (!finalPlacaVerde) finalPlacaVerde = a.partido_nombre;
        if (!finalPartidoDerbyVerdeId) finalPartidoDerbyVerdeId = a.partido_id;
      }
    } else if (partido_derby_verde_id && !finalPlacaVerde) {
      const { rows: pData } = await db.query(
        `SELECT nombre FROM partidos_derby WHERE id = $1`, [partido_derby_verde_id]
      );
      if (pData.length > 0) finalPlacaVerde = pData[0].nombre;
    }

    const { rows } = await db.query(
      `INSERT INTO peleas (
        evento_id, numero_pelea,
        partido_rojo_id, ave_roja_id, anillo_rojo, peso_rojo, placa_rojo,
        partido_verde_id, ave_verde_id, anillo_verde, peso_verde, placa_verde,
        ave_roja_derby_id, ave_verde_derby_id,
        partido_derby_rojo_id, partido_derby_verde_id,
        estado, notas, formato_pelea
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'programada', $17, $18)
      RETURNING *`,
      [
        evento_id, numero_pelea,
        partido_rojo_id || null, ave_roja_id || null, finalAnilloRojo, finalPesoRojo, finalPlacaRojo,
        partido_verde_id || null, ave_verde_id || null, finalAnilloVerde, finalPesoVerde, finalPlacaVerde,
        finalAveDerbyRojoId, finalAveDerbyVerdeId,
        finalPartidoDerbyRojoId, finalPartidoDerbyVerdeId,
        notas || null,
        req.body.formato_pelea || null
      ]
    );

    // Update total_peleas on evento
    await db.query(
      `UPDATE eventos_palenque SET
        total_peleas = (SELECT COUNT(*) FROM peleas WHERE evento_id = $1),
        updated_at = NOW()
      WHERE id = $1`,
      [evento_id]
    );

    res.status(201).json({ success: true, data: rows[0] });
  })
);

// ============================================
// POST /bulk - Bulk create (full cotejo)
// ============================================

/**
 * @route   POST /api/v1/peleas/bulk
 * @desc    Bulk create fights for a cotejo (transaction)
 * @access  Private
 */
router.post('/bulk',
  body('evento_id').notEmpty().isUUID().withMessage('ID de evento invalido'),
  body('peleas').isArray({ min: 1 }).withMessage('Se requiere al menos una pelea'),
  body('peleas.*.numero_pelea').notEmpty().isInt({ min: 1 }),
  validate,
  asyncHandler(async (req, res) => {
    const { evento_id, peleas } = req.body;

    await verifyOperadorOrOrganizador(evento_id, req);

    const result = await db.transaction(async (client) => {
      const created = [];

      for (const pelea of peleas) {
        // Auto-fill from aves_derby if provided
        let anilloRojo = pelea.anillo_rojo || null;
        let pesoRojo = pelea.peso_rojo || null;
        let placaRojo = pelea.placa_rojo || null;
        let aveDerbyRojoId = pelea.ave_derby_rojo_id || null;
        let partidoDerbyRojoId = pelea.partido_derby_rojo_id || null;

        let anilloVerde = pelea.anillo_verde || null;
        let pesoVerde = pelea.peso_verde || null;
        let placaVerde = pelea.placa_verde || null;
        let aveDerbyVerdeId = pelea.ave_derby_verde_id || null;
        let partidoDerbyVerdeId = pelea.partido_derby_verde_id || null;

        if (pelea.ave_derby_rojo_id) {
          const { rows: a } = await client.query(
            `SELECT a.anillo, a.peso, a.partido_id, p.nombre AS partido_nombre
             FROM aves_derby a JOIN partidos_derby p ON p.id = a.partido_id WHERE a.id = $1`,
            [pelea.ave_derby_rojo_id]
          );
          if (a.length > 0) {
            if (!anilloRojo) anilloRojo = a[0].anillo;
            if (!pesoRojo) pesoRojo = a[0].peso || null;
            if (!placaRojo) placaRojo = a[0].partido_nombre;
            if (!partidoDerbyRojoId) partidoDerbyRojoId = a[0].partido_id;
          }
        }

        if (pelea.ave_derby_verde_id) {
          const { rows: a } = await client.query(
            `SELECT a.anillo, a.peso, a.partido_id, p.nombre AS partido_nombre
             FROM aves_derby a JOIN partidos_derby p ON p.id = a.partido_id WHERE a.id = $1`,
            [pelea.ave_derby_verde_id]
          );
          if (a.length > 0) {
            if (!anilloVerde) anilloVerde = a[0].anillo;
            if (!pesoVerde) pesoVerde = a[0].peso || null;
            if (!placaVerde) placaVerde = a[0].partido_nombre;
            if (!partidoDerbyVerdeId) partidoDerbyVerdeId = a[0].partido_id;
          }
        }

        const { rows } = await client.query(
          `INSERT INTO peleas (
            evento_id, numero_pelea,
            partido_rojo_id, ave_roja_id, anillo_rojo, peso_rojo, placa_rojo,
            partido_verde_id, ave_verde_id, anillo_verde, peso_verde, placa_verde,
            ave_roja_derby_id, ave_verde_derby_id,
            partido_derby_rojo_id, partido_derby_verde_id,
            estado, notas, formato_pelea
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'programada', $17, $18)
          RETURNING *`,
          [
            evento_id, pelea.numero_pelea,
            pelea.partido_rojo_id || null, pelea.ave_roja_id || null, anilloRojo, pesoRojo, placaRojo,
            pelea.partido_verde_id || null, pelea.ave_verde_id || null, anilloVerde, pesoVerde, placaVerde,
            aveDerbyRojoId, aveDerbyVerdeId,
            partidoDerbyRojoId, partidoDerbyVerdeId,
            pelea.notas || null,
            pelea.formato_pelea || null
          ]
        );
        created.push(rows[0]);
      }

      // Update total_peleas
      await client.query(
        `UPDATE eventos_palenque SET
          total_peleas = (SELECT COUNT(*) FROM peleas WHERE evento_id = $1),
          updated_at = NOW()
        WHERE id = $1`,
        [evento_id]
      );

      return created;
    });

    res.status(201).json({ success: true, data: result });
  })
);

// ============================================
// PUT /:id - Update fight
// ============================================

/**
 * @route   PUT /api/v1/peleas/:id
 * @desc    Update fight details (only organizador)
 * @access  Private
 */
router.put('/:id',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    // Get the fight first
    const { rows: existing } = await db.query(
      `SELECT * FROM peleas WHERE id = $1 AND estado != 'cancelada'`,
      [id]
    );
    if (existing.length === 0) {
      throw Errors.notFound('Pelea');
    }

    await verifyOperadorOrOrganizador(existing[0].evento_id, req);

    const {
      numero_pelea, partido_rojo_id, ave_roja_id, anillo_rojo, peso_rojo, placa_rojo,
      partido_verde_id, ave_verde_id, anillo_verde, peso_verde, placa_verde,
      partido_derby_rojo_id, partido_derby_verde_id,
      ave_derby_rojo_id, ave_derby_verde_id,
      estado, notas, formato_pelea
    } = req.body;

    const current = existing[0];

    // Reset fight: when estado changes to 'programada', clear resultado, hora_inicio, anillo
    if (estado === 'programada' && current.estado !== 'programada') {
      const result = await db.transaction(async (client) => {
        const { rows } = await client.query(
          `UPDATE peleas SET
            estado = 'programada',
            resultado = NULL,
            hora_inicio = NULL,
            hora_fin = NULL,
            anillo = NULL,
            tipo_victoria = NULL,
            duracion_minutos = NULL,
            updated_at = NOW()
          WHERE id = $1 AND estado != 'cancelada'
          RETURNING *`,
          [id]
        );

        // If fight was finalizada, revert puntos/perdidas and delete auto-generated pagos
        if (current.estado === 'finalizada' && current.resultado) {
          const ganadorId = current.resultado === 'rojo' ? current.partido_derby_rojo_id : current.partido_derby_verde_id;
          const perdedorId = current.resultado === 'rojo' ? current.partido_derby_verde_id : current.partido_derby_rojo_id;

          if (current.resultado === 'rojo' || current.resultado === 'verde') {
            if (ganadorId) {
              await client.query(
                `UPDATE partidos_derby SET puntos = GREATEST(COALESCE(puntos, 0) - 1, 0) WHERE id = $1`,
                [ganadorId]
              );
            }
            if (perdedorId) {
              // Revert perdidas and re-check elimination
              await client.query(
                `UPDATE partidos_derby SET
                  perdidas = GREATEST(COALESCE(perdidas, 0) - 1, 0),
                  estado = CASE WHEN estado = 'eliminado' THEN 'activo' ELSE estado END
                WHERE id = $1`,
                [perdedorId]
              );
            }
          }

          // Delete auto-generated pagos for this fight
          await client.query(
            `DELETE FROM pagos_evento WHERE pelea_id = $1`,
            [id]
          );

          // Reset apuestas back to pendiente
          await client.query(
            `UPDATE apuestas SET estado = 'pendiente', updated_at = NOW()
             WHERE pelea_id = $1 AND estado IN ('ganada', 'perdida', 'cancelada')`,
            [id]
          );

          logger.info(`Reset fight ${current.numero_pelea}: reverted puntos, perdidas, pagos, apuestas`);
        }

        return rows;
      });

      // Stop any active recordings for this fight (fire-and-forget)
      try {
        const { rows: activeVideos } = await db.query(
          `SELECT id, stream_key FROM videos_peleas WHERE pelea_id = $1 AND estado = 'grabando'`,
          [id]
        );
        for (const v of activeVideos) {
          stopRecording(v.stream_key).then(async () => {
            await db.query(
              `UPDATE videos_peleas SET estado = 'listo', updated_at = NOW() WHERE id = $1`,
              [v.id]
            );
            logger.info(`[recording] stopped on reset: ${v.stream_key}`);
          }).catch(e => logger.error('[recording] stop on reset error:', e));
        }
      } catch (recErr) {
        logger.error('[recording] Error stopping on reset:', recErr);
      }

      return res.json({ success: true, data: result[0] });
    }

    const { rows } = await db.query(
      `UPDATE peleas SET
        numero_pelea = COALESCE($1, numero_pelea),
        partido_rojo_id = COALESCE($2, partido_rojo_id),
        ave_roja_id = COALESCE($3, ave_roja_id),
        anillo_rojo = COALESCE($4, anillo_rojo),
        peso_rojo = COALESCE($5, peso_rojo),
        placa_rojo = COALESCE($6, placa_rojo),
        partido_verde_id = COALESCE($7, partido_verde_id),
        ave_verde_id = COALESCE($8, ave_verde_id),
        anillo_verde = COALESCE($9, anillo_verde),
        peso_verde = COALESCE($10, peso_verde),
        placa_verde = COALESCE($11, placa_verde),
        estado = COALESCE($12, estado),
        notas = COALESCE($13, notas),
        partido_derby_rojo_id = COALESCE($15, partido_derby_rojo_id),
        partido_derby_verde_id = COALESCE($16, partido_derby_verde_id),
        ave_roja_derby_id = COALESCE($17, ave_roja_derby_id),
        ave_verde_derby_id = COALESCE($18, ave_verde_derby_id),
        formato_pelea = COALESCE($19, formato_pelea),
        updated_at = NOW()
      WHERE id = $14 AND estado != 'cancelada'
      RETURNING *`,
      [
        numero_pelea, partido_rojo_id, ave_roja_id, anillo_rojo, peso_rojo, placa_rojo,
        partido_verde_id, ave_verde_id, anillo_verde, peso_verde, placa_verde,
        estado, notas, id,
        partido_derby_rojo_id, partido_derby_verde_id,
        ave_derby_rojo_id, ave_derby_verde_id,
        formato_pelea || null
      ]
    );

    res.json({ success: true, data: rows[0] });
  })
);

// ============================================
// POST /:id/iniciar - Start fight
// ============================================

/**
 * @route   POST /api/v1/peleas/:id/iniciar
 * @desc    Start a fight and update evento.pelea_actual
 * @access  Private
 */
router.post('/:id/iniciar',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows: existing } = await db.query(
      `SELECT p.*, e.modo as evento_modo, e.num_anillos FROM peleas p
       JOIN eventos_palenque e ON e.id = p.evento_id
       WHERE p.id = $1 AND p.estado != 'cancelada'`,
      [id]
    );
    if (existing.length === 0) {
      throw Errors.notFound('Pelea');
    }

    const pelea = existing[0];
    const isManual = pelea.evento_modo === 'manual';
    const numAnillos = pelea.num_anillos || 1;
    const targetAnillo = req.body.anillo || 'A'; // which ring to start in
    await verifyOperadorOrOrganizador(pelea.evento_id, req);

    // Idempotente: si ya está en_curso en el mismo anillo, retorna success (doble toque web+cel)
    if (pelea.estado === 'en_curso') {
      return res.json({ success: true, data: { id: pelea.id, estado: 'en_curso', hora_inicio: pelea.hora_inicio, anillo: pelea.anillo, idempotent: true } });
    }
    if (pelea.estado === 'finalizada') {
      throw Errors.badRequest('La pelea ya fue finalizada');
    }

    // Check concurrency: allow 1 fight per ring simultaneously
    const { rows: activeFights } = await db.query(
      `SELECT numero_pelea, anillo FROM peleas
       WHERE evento_id = $1 AND estado = 'en_curso' AND id != $2`,
      [pelea.evento_id, id]
    );

    if (numAnillos === 1) {
      // Single ring: no concurrent fights
      if (activeFights.length > 0) {
        throw Errors.badRequest(`No se puede iniciar: la pelea ${activeFights[0].numero_pelea} aún está en curso`);
      }
    } else {
      // Two rings: check if target ring is already occupied
      const ringOccupied = activeFights.find(f => (f.anillo || 'A') === targetAnillo);
      if (ringOccupied) {
        throw Errors.badRequest(`El Anillo ${targetAnillo} ya tiene la pelea ${ringOccupied.numero_pelea} en curso`);
      }
    }

    // Sequence enforcement removed — organizer decides the order freely

    // Auto-close betting pool when fight starts
    try {
      const { rowCount } = await db.query(
        `UPDATE pools_gaming SET estado = 'cerrada', closed_at = NOW() WHERE pelea_id = $1 AND estado = 'abierta'`,
        [id]
      );
      if (rowCount > 0) {
        logger.info(`[gaming] Auto-closed pool for pelea ${pelea.numero_pelea} (iniciar-pelea)`);
      }
    } catch (poolErr) {
      logger.error('[gaming] Error auto-closing pool on iniciar-pelea:', poolErr);
    }

    const result = await db.transaction(async (client) => {
      // Auto-activate ronda if it's still pending
      if (pelea.ronda_id) {
        await client.query(
          `UPDATE rondas_derby SET estado = 'en_curso'
           WHERE id = $1 AND estado = 'pendiente'`,
          [pelea.ronda_id]
        );
      }

      // Update fight status, start time, and ring assignment
      const { rows: updated } = await client.query(
        `UPDATE peleas SET
          estado = 'en_curso',
          hora_inicio = NOW(),
          anillo = $2,
          updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
        [id, targetAnillo]
      );

      // Update evento.pelea_actual to highest active fight number
      await client.query(
        `UPDATE eventos_palenque SET
          pelea_actual = $1,
          pelea_cargada_at = NULL,
          updated_at = NOW()
        WHERE id = $2`,
        [pelea.numero_pelea, pelea.evento_id]
      );

      return updated[0];
    });

    // Start recording (fire-and-forget) — grab all active streams for this event
    try {
      const { rows: streams } = await db.query(
        `SELECT stream_key FROM streams_evento WHERE evento_id = $1 AND estado = 'activo'`,
        [pelea.evento_id]
      );
      if (streams.length === 0) {
        // Fallback: try convention-based stream key
        const { rows: [ev] } = await db.query(
          `SELECT codigo_acceso FROM eventos_palenque WHERE id = $1`,
          [pelea.evento_id]
        );
        if (ev) {
          const key = `evento_${ev.codigo_acceso}_anilloA`;
          startRecording(key).then(r => {
            if (r.success) {
              db.query(
                `INSERT INTO videos_peleas (pelea_id, evento_id, numero_pelea, stream_key, estado)
                 VALUES ($1, $2, $3, $4, 'grabando')
                 ON CONFLICT DO NOTHING`,
                [id, pelea.evento_id, pelea.numero_pelea, key]
              ).catch(e => logger.error('Error inserting video record:', e));
            }
            logger.info(`[recording] start ${key}: ${r.success}`);
          }).catch(e => logger.error('[recording] start error:', e));
        }
      } else {
        for (const s of streams) {
          startRecording(s.stream_key).then(r => {
            if (r.success) {
              const archivoLocal = r.data?.response?.outputFilePath || null;
              db.query(
                `INSERT INTO videos_peleas (pelea_id, evento_id, numero_pelea, stream_key, archivo_local, estado)
                 VALUES ($1, $2, $3, $4, $5, 'grabando')
                 ON CONFLICT DO NOTHING`,
                [id, pelea.evento_id, pelea.numero_pelea, s.stream_key, archivoLocal]
              ).catch(e => logger.error('Error inserting video record:', e));
            }
            logger.info(`[recording] start ${s.stream_key}: ${r.success}`);
          }).catch(e => logger.error('[recording] start error:', e));
        }
      }
    } catch (recErr) {
      logger.error('[recording] Error starting recording:', recErr);
    }

    res.json({ success: true, data: result });
  })
);

// ============================================
// PATCH /:id/cambiar-anillo - Move fight to ring B (or back to A)
// ============================================
router.patch('/:id/cambiar-anillo',
  authenticateJWT,
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { anillo } = req.body; // 'A' or 'B'

    if (!anillo || !['A', 'B'].includes(anillo)) {
      throw Errors.badRequest('Anillo debe ser A o B');
    }

    const { rows: existing } = await db.query(
      `SELECT p.*, e.num_anillos FROM peleas p
       JOIN eventos_palenque e ON e.id = p.evento_id
       WHERE p.id = $1`,
      [id]
    );
    if (existing.length === 0) throw Errors.notFound('Pelea');

    const pelea = existing[0];
    await verifyOperadorOrOrganizador(pelea.evento_id, req);

    if (pelea.estado !== 'en_curso') {
      throw Errors.badRequest('Solo se puede cambiar de anillo una pelea en curso');
    }

    // Auto-enable 2 rings on the event if not already set
    if ((pelea.num_anillos || 1) < 2) {
      await db.query(
        `UPDATE eventos_palenque SET num_anillos = 2, updated_at = NOW() WHERE id = $1`,
        [pelea.evento_id]
      );
    }

    // Check target ring is free
    const { rows: ringBusy } = await db.query(
      `SELECT numero_pelea FROM peleas
       WHERE evento_id = $1 AND estado = 'en_curso' AND anillo = $2 AND id != $3`,
      [pelea.evento_id, anillo, id]
    );
    if (ringBusy.length > 0) {
      throw Errors.badRequest(`El Anillo ${anillo} ya tiene la pelea ${ringBusy[0].numero_pelea} en curso`);
    }

    const { rows: [updated] } = await db.query(
      `UPDATE peleas SET anillo = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [anillo, id]
    );

    res.json({ success: true, data: updated });
  })
);

// ============================================
// PATCH /:id/invertir-colores - Swap rojo/verde
// ============================================
router.patch('/:id/invertir-colores',
  authenticateJWT,
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows: existing } = await db.query(
      `SELECT * FROM peleas WHERE id = $1`,
      [id]
    );
    if (existing.length === 0) throw Errors.notFound('Pelea');

    const p = existing[0];
    await verifyOperadorOrOrganizador(p.evento_id, req);

    if (p.estado !== 'programada') {
      throw Errors.badRequest('Solo se pueden invertir colores de peleas programadas');
    }

    const { rows: [updated] } = await db.query(
      `UPDATE peleas SET
        placa_rojo = $2, placa_verde = $3,
        peso_rojo = $4, peso_verde = $5,
        anillo_rojo = $6, anillo_verde = $7,
        partido_rojo_id = $8, partido_verde_id = $9,
        ave_roja_id = $10, ave_verde_id = $11,
        partido_derby_rojo_id = $12, partido_derby_verde_id = $13,
        ave_roja_derby_id = $14, ave_verde_derby_id = $15,
        updated_at = NOW()
      WHERE id = $1 RETURNING *`,
      [id,
        p.placa_verde, p.placa_rojo,
        p.peso_verde, p.peso_rojo,
        p.anillo_verde, p.anillo_rojo,
        p.partido_verde_id, p.partido_rojo_id,
        p.ave_verde_id, p.ave_roja_id,
        p.partido_derby_verde_id, p.partido_derby_rojo_id,
        p.ave_verde_derby_id, p.ave_roja_derby_id
      ]
    );

    logger.info(`[peleas] Colores invertidos pelea ${p.numero_pelea} evento ${p.evento_id}`);
    res.json({ success: true, data: updated });
  })
);

// ============================================
// POST /:id/resultado - Record result
// ============================================

/**
 * @route   POST /api/v1/peleas/:id/resultado
 * @desc    Record fight result and mark as finalizada
 * @access  Private
 */
router.post('/:id/resultado',
  uuidParam('id'),
  resultadoValidation,
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { resultado, duracion_minutos, duracion_segundos, tipo_victoria, notas } = req.body;

    // Support both duracion_segundos (preferred) and duracion_minutos (legacy)
    const totalSeconds = duracion_segundos != null ? duracion_segundos : (duracion_minutos != null ? Math.round(duracion_minutos * 60) : null);
    const duracionMinutosValue = totalSeconds != null ? Math.round(totalSeconds / 60) : null;

    const { rows: existing } = await db.query(
      `SELECT * FROM peleas WHERE id = $1 AND estado != 'cancelada'`,
      [id]
    );
    if (existing.length === 0) {
      throw Errors.notFound('Pelea');
    }

    const pelea = existing[0];
    await verifyOperadorOrOrganizador(pelea.evento_id, req);

    // Idempotente: si ya finalizada con mismo resultado, retorna success (doble toque web+cel)
    if (pelea.estado === 'finalizada') {
      if (pelea.resultado === resultado) {
        return res.json({ success: true, data: { id: pelea.id, estado: 'finalizada', resultado: pelea.resultado, idempotent: true } });
      }
      throw Errors.badRequest('La pelea ya tiene resultado: ' + pelea.resultado);
    }

    if (pelea.estado !== 'en_curso') {
      throw Errors.badRequest('La pelea debe estar en curso para registrar resultado');
    }

    const result = await db.transaction(async (client) => {
      const { rows: updated } = await client.query(
        `UPDATE peleas SET
          estado = 'finalizada',
          resultado = $1,
          duracion_minutos = $2,
          tipo_victoria = $3,
          notas = COALESCE($4, notas),
          hora_fin = NOW(),
          updated_at = NOW()
        WHERE id = $5
        RETURNING *`,
        [resultado, duracionMinutosValue, tipo_victoria || null, notas, id]
      );

      // Update related bets: mark as ganada/perdida based on resultado
      if (resultado === 'rojo' || resultado === 'verde') {
        await client.query(
          `UPDATE apuestas SET
            estado = CASE
              WHEN a_favor_de = $1 THEN 'ganada'
              ELSE 'perdida'
            END,
            updated_at = NOW()
          WHERE pelea_id = $2 AND estado = 'pendiente'`,
          [resultado, id]
        );
      } else {
        // empate/tabla/cancelada -> cancelar apuestas
        await client.query(
          `UPDATE apuestas SET
            estado = 'cancelada',
            updated_at = NOW()
          WHERE pelea_id = $1 AND estado = 'pendiente'`,
          [id]
        );
      }

      // Auto-resolve gaming pool when result is declared
      try {
        const gamingRouter = require('./gaming');
        if (gamingRouter.resolverPool) {
          const poolResult = await gamingRouter.resolverPool(id, resultado === 'empate' ? 'tabla' : resultado);
          if (poolResult && !poolResult.skipped) {
            logger.info(`[gaming] Auto-resolved pool for pelea ${pelea.numero_pelea}: ${JSON.stringify(poolResult)}`);
          }
        }
      } catch (poolErr) {
        logger.error('Error auto-resolving gaming pool:', poolErr);
      }

      // Auto-generate financial charges for this fight result
      if (resultado === 'rojo' || resultado === 'verde') {
        try {
          const { rows: [ev] } = await client.query(
            `SELECT costo_por_pelea FROM eventos_palenque WHERE id = $1`,
            [pelea.evento_id]
          );

          const costoPelea = ev && parseFloat(ev.costo_por_pelea) > 0 ? parseFloat(ev.costo_por_pelea) : 0;

          if (costoPelea > 0) {
            // Check if charges already exist for this fight
            const { rows: existingCharges } = await client.query(
              `SELECT concepto FROM pagos_evento WHERE pelea_id = $1 AND estado != 'cancelado'`,
              [id]
            );
            const existingConcepts = new Set(existingCharges.map(e => e.concepto));

            const ganadorId = resultado === 'rojo' ? pelea.partido_derby_rojo_id : pelea.partido_derby_verde_id;
            const perdedorId = resultado === 'rojo' ? pelea.partido_derby_verde_id : pelea.partido_derby_rojo_id;

            // Get partido names
            const ganadorNombre = resultado === 'rojo'
              ? (updated[0].placa_rojo || updated[0].anillo_rojo || 'Rojo')
              : (updated[0].placa_verde || updated[0].anillo_verde || 'Verde');
            const perdedorNombre = resultado === 'rojo'
              ? (updated[0].placa_verde || updated[0].anillo_verde || 'Verde')
              : (updated[0].placa_rojo || updated[0].anillo_rojo || 'Rojo');

            // Winner: egreso (organizer pays winner)
            if (!existingConcepts.has('pelea_ganada')) {
              await client.query(
                `INSERT INTO pagos_evento (evento_id, partido_id, partido_nombre, concepto, tipo, monto, estado, pelea_id, notas)
                 VALUES ($1, $2, $3, 'pelea_ganada', 'egreso', $4, 'pendiente', $5, $6)`,
                [pelea.evento_id, ganadorId, ganadorNombre, costoPelea, id, `Pelea ${pelea.numero_pelea} - Ganador`]
              );
            }

            // Loser: ingreso (loser pays organizer)
            if (!existingConcepts.has('pelea_perdida')) {
              await client.query(
                `INSERT INTO pagos_evento (evento_id, partido_id, partido_nombre, concepto, tipo, monto, estado, pelea_id, notas)
                 VALUES ($1, $2, $3, 'pelea_perdida', 'ingreso', $4, 'pendiente', $5, $6)`,
                [pelea.evento_id, perdedorId, perdedorNombre, costoPelea, id, `Pelea ${pelea.numero_pelea} - Perdedor`]
              );
            }

            logger.info(`Auto-generated fight charges for pelea ${pelea.numero_pelea} (costo: ${costoPelea})`);
          }
        } catch (finError) {
          logger.error('Error auto-generating fight charges:', finError);
          // Don't fail the result registration if charges fail
        }
      }

      // Update puntos/perdidas and handle elimination
      const { rows: eventoConfig } = await client.query(
        `SELECT max_derrotas, muerte_subita, tablas_eliminan FROM eventos_palenque WHERE id = $1`,
        [pelea.evento_id]
      );
      const maxDerrotas = eventoConfig[0]?.max_derrotas ?? 2;
      const muerteSubita = eventoConfig[0]?.muerte_subita ?? false;
      const tablasEliminan = eventoConfig[0]?.tablas_eliminan ?? false;

      if (resultado === 'rojo' || resultado === 'verde') {
        const winningPartidoId = resultado === 'rojo'
          ? updated[0].partido_derby_rojo_id
          : updated[0].partido_derby_verde_id;
        const losingPartidoId = resultado === 'rojo'
          ? updated[0].partido_derby_verde_id
          : updated[0].partido_derby_rojo_id;

        if (winningPartidoId) {
          await client.query(
            `UPDATE partidos_derby SET puntos = COALESCE(puntos, 0) + 1 WHERE id = $1`,
            [winningPartidoId]
          );
        }
        if (losingPartidoId) {
          const { rows: loser } = await client.query(
            `UPDATE partidos_derby SET perdidas = COALESCE(perdidas, 0) + 1 WHERE id = $1 RETURNING perdidas`,
            [losingPartidoId]
          );
          const derrotas = loser[0]?.perdidas ?? 1;
          const limite = muerteSubita ? 1 : maxDerrotas;
          if (derrotas >= limite) {
            await client.query(
              `UPDATE partidos_derby SET estado = 'eliminado' WHERE id = $1`,
              [losingPartidoId]
            );
            logger.info(`Partido ${losingPartidoId} eliminado con ${derrotas} derrotas`);
          }
        }
      } else if (resultado === 'empate' || resultado === 'tabla') {
        if (tablasEliminan) {
          const tablaPartidos = [updated[0].partido_derby_rojo_id, updated[0].partido_derby_verde_id].filter(Boolean);
          for (const pId of tablaPartidos) {
            const { rows: p } = await client.query(
              `UPDATE partidos_derby SET perdidas = COALESCE(perdidas, 0) + 1 WHERE id = $1 RETURNING perdidas`,
              [pId]
            );
            if ((p[0]?.perdidas ?? 1) >= (muerteSubita ? 1 : maxDerrotas)) {
              await client.query(`UPDATE partidos_derby SET estado = 'eliminado' WHERE id = $1`, [pId]);
            }
          }
        }
        logger.info(`Tablas en pelea ${pelea.numero_pelea}`);
      }

      // Reset ronda_asignada for derby aves so they are available for next round sorteo
      if (pelea.ave_roja_derby_id || pelea.ave_verde_derby_id) {
        const derbyAveIds = [pelea.ave_roja_derby_id, pelea.ave_verde_derby_id].filter(Boolean);
        if (derbyAveIds.length > 0) {
          await client.query(
            `UPDATE aves_derby SET ronda_asignada = NULL, updated_at = NOW() WHERE id = ANY($1)`,
            [derbyAveIds]
          );
        }
      }

      // Auto-advance ronda: if all fights in current ronda are finalized, close it and open next
      if (pelea.ronda_id) {
        const { rows: [rondaStatus] } = await client.query(
          `SELECT COUNT(*) FILTER (WHERE estado != 'finalizada') AS pending
           FROM peleas WHERE evento_id = $1 AND ronda_id = $2`,
          [pelea.evento_id, pelea.ronda_id]
        );
        if (parseInt(rondaStatus.pending) === 0) {
          await client.query(
            `UPDATE rondas_derby SET estado = 'finalizada' WHERE id = $1`,
            [pelea.ronda_id]
          );
          // Activate next ronda
          const { rows: nextRonda } = await client.query(
            `SELECT id FROM rondas_derby
             WHERE evento_id = $1 AND estado = 'pendiente'
             ORDER BY numero_ronda ASC LIMIT 1`,
            [pelea.evento_id]
          );
          if (nextRonda.length > 0) {
            await client.query(
              `UPDATE rondas_derby SET estado = 'en_curso' WHERE id = $1`,
              [nextRonda[0].id]
            );
            logger.info(`Auto-advanced ronda: finalized ${pelea.ronda_id}, activated ${nextRonda[0].id}`);
          }
        }
      }

      // Auto-advance pelea_actual — SOLO si el evento no esta en modo Panel Libre.
      // Panel Libre = organizador controla pelea_actual manualmente (cargar-pelea).
      // Aprendizaje Perula: auto-advance causa mas caos que ayuda cuando hay saltos de orden.
      const { rows: [evFlags] } = await client.query(
        `SELECT panel_libre FROM eventos_palenque WHERE id = $1`,
        [pelea.evento_id]
      );
      if (!evFlags?.panel_libre) {
        const { rows: nextFight } = await client.query(
          `SELECT numero_pelea FROM peleas
           WHERE evento_id = $1 AND estado = 'programada'
           ORDER BY numero_pelea ASC LIMIT 1`,
          [pelea.evento_id]
        );
        if (nextFight.length > 0) {
          await client.query(
            `UPDATE eventos_palenque SET pelea_actual = $1, pelea_cargada_at = NULL, updated_at = NOW() WHERE id = $2`,
            [nextFight[0].numero_pelea, pelea.evento_id]
          );
          logger.info(`Auto-advanced pelea_actual to ${nextFight[0].numero_pelea} after resultado`);
        }
      } else {
        logger.info(`Panel Libre activo — pelea_actual NO se auto-avanza para evento ${pelea.evento_id}`);
      }

      return updated[0];
    });

    // Stop recording and update video record (fire-and-forget)
    try {
      const { rows: activeVideos } = await db.query(
        `SELECT id, stream_key FROM videos_peleas WHERE pelea_id = $1 AND estado = 'grabando'`,
        [id]
      );
      for (const v of activeVideos) {
        stopRecording(v.stream_key).then(async (r) => {
          // Get partido names for catalog
          const { rows: [peleaFull] } = await db.query(
            `SELECT
              COALESCE(ur.nombre, pdr.nombre) AS partido_rojo_nombre,
              COALESCE(uv.nombre, pdv.nombre) AS partido_verde_nombre
            FROM peleas p
            LEFT JOIN partidos_derby pdr ON pdr.id = p.partido_derby_rojo_id
            LEFT JOIN partidos_derby pdv ON pdv.id = p.partido_derby_verde_id
            LEFT JOIN usuarios ur ON ur.id = p.partido_rojo_id
            LEFT JOIN usuarios uv ON uv.id = p.partido_verde_id
            WHERE p.id = $1`,
            [id]
          );
          // Extract file path and size from OME response
          const omeResp = r.data?.response || {};
          const archivoLocal = omeResp.outputFilePath || null;
          const tamanoBytes = omeResp.recordBytes || null;
          await db.query(
            `UPDATE videos_peleas SET
              estado = 'listo',
              resultado = $1,
              duracion_segundos = $2,
              partido_rojo_nombre = $3,
              partido_verde_nombre = $4,
              archivo_local = COALESCE($5, archivo_local),
              tamano_bytes = COALESCE($6, tamano_bytes),
              updated_at = NOW()
            WHERE id = $7`,
            [
              resultado,
              totalSeconds,
              peleaFull?.partido_rojo_nombre || null,
              peleaFull?.partido_verde_nombre || null,
              archivoLocal,
              tamanoBytes,
              v.id
            ]
          );
          logger.info(`[recording] stopped ${v.stream_key}, video ${v.id} marked listo`);
          // Apply faststart for browser progressive playback
          if (archivoLocal) faststartVideo(archivoLocal).catch(e => logger.error('[recording] faststart error:', e));
        }).catch(e => logger.error('[recording] stop error:', e));
      }
    } catch (recErr) {
      logger.error('[recording] Error stopping recording:', recErr);
    }

    // Resolve gaming pool (parimutuel) — fire-and-forget
    try {
      if (gamingRouter.resolverPool) {
        const poolResult = await gamingRouter.resolverPool(id, resultado);
        if (!poolResult.skipped) {
          logger.info(`[gaming] Auto-resolved pool for pelea ${id}: ${JSON.stringify(poolResult)}`);
        }
      }
    } catch (gamingErr) {
      logger.error('[gaming] Error resolving pool:', gamingErr);
    }

    // Send push notification to event participants (fire-and-forget)
    try {
      const { rows: eventoRows } = await db.query(
        `SELECT nombre FROM eventos_palenque WHERE id = $1`,
        [pelea.evento_id]
      );
      const eventoNombre = eventoRows.length > 0 ? eventoRows[0].nombre : 'Evento';

      // Format duration as MM:SS from seconds
      let duracionStr = '';
      if (totalSeconds != null) {
        const mins = Math.floor(totalSeconds / 60);
        const secs = totalSeconds % 60;
        duracionStr = ` en ${mins}:${String(secs).padStart(2, '0')}`;
      }

      let bodyText;
      if (resultado === 'rojo') {
        bodyText = `Gana ROJO${duracionStr}`;
      } else if (resultado === 'verde') {
        bodyText = `Gana VERDE${duracionStr}`;
      } else if (resultado === 'empate' || resultado === 'tabla') {
        bodyText = `TABLAS${duracionStr}`;
      } else {
        bodyText = `Pelea cancelada`;
      }

      notifyEventoParticipants(
        pelea.evento_id,
        `Pelea #${pelea.numero_pelea} - ${eventoNombre}`,
        bodyText,
        { tipo: 'resultado_pelea', peleaId: id, resultado }
      ).catch(err => logger.error('Error sending fight result notification:', err));

      // Notify partidos whose fights are coming up (idempotente, detecta saltos)
      // Usar pelea_actual post-avance para que faltantes coincida con vista de gallero
      try {
        const { rows: [ev] } = await db.query(
          `SELECT pelea_actual FROM eventos_palenque WHERE id = $1`,
          [pelea.evento_id]
        );
        const peleaActualPost = ev?.pelea_actual ?? (pelea.numero_pelea + 1);
        notifyUpcomingFighters(pelea.evento_id, peleaActualPost, eventoNombre)
          .catch(err => logger.error('Error sending upcoming fight notifications:', err));
      } catch (e) {
        logger.error('Error fetching pelea_actual for upcoming notif:', e);
      }
    } catch (notifError) {
      logger.error('Error preparing fight result notification:', notifError);
    }

    res.json({ success: true, data: result });
  })
);

// ============================================
// POST /:id/cerrar-apuestas - Close betting pool for this fight
// ============================================
router.post('/:id/cerrar-apuestas',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows: [pelea] } = await db.query(`SELECT evento_id FROM peleas WHERE id = $1`, [id]);
    if (!pelea) throw Errors.notFound('Pelea');
    await verifyOperadorOrOrganizador(pelea.evento_id, req);

    const { rows: [pool] } = await db.query(
      `UPDATE pools_gaming SET estado = 'cerrada', closed_at = NOW()
       WHERE pelea_id = $1 AND estado = 'abierta' RETURNING id, total_verde, total_rojo, apostadores_count`,
      [id]
    );
    if (!pool) throw Errors.badRequest('No hay pool abierta para esta pelea');

    logger.info(`[gaming] Pool cerrada desde panel — pelea ${id}: V=${pool.total_verde} R=${pool.total_rojo} (${pool.apostadores_count} apuestas)`);
    res.json({ success: true, data: pool });
  })
);

// ============================================
// GET /:id/pool-status - Get pool status for a fight (panel use)
// ============================================
router.get('/:id/pool-status',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { rows: [pool] } = await db.query(
      `SELECT estado, total_verde, total_rojo, apostadores_count, comision_pct, comision_total, resultado
       FROM pools_gaming WHERE pelea_id = $1`,
      [id]
    );
    res.json({ success: true, data: pool || null });
  })
);

// ============================================
// POST /:id/corregir-resultado - Correct a fight result with audit trail
// ============================================

/**
 * @route   POST /api/v1/peleas/:id/corregir-resultado
 * @desc    Correct a finalized fight result. Reverts puntos/finanzas and applies new ones.
 *          Requires mandatory 'motivo' field for audit trail.
 * @access  Private (organizador only)
 */
router.post('/:id/corregir-resultado',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { resultado: nuevoResultado, motivo } = req.body;

    if (!nuevoResultado || !['rojo', 'verde', 'tabla'].includes(nuevoResultado)) {
      throw Errors.badRequest('Resultado debe ser: rojo, verde o tabla');
    }
    if (!motivo || motivo.trim().length < 5) {
      throw Errors.badRequest('Motivo de corrección es obligatorio (mínimo 5 caracteres)');
    }

    // Get the fight
    const { rows: existing } = await db.query(
      `SELECT * FROM peleas WHERE id = $1 AND estado != 'cancelada'`,
      [id]
    );
    if (existing.length === 0) throw Errors.notFound('Pelea');

    const pelea = existing[0];
    await verifyOperadorOrOrganizador(pelea.evento_id, req);

    if (pelea.estado !== 'finalizada') {
      throw Errors.badRequest('Solo se pueden corregir peleas finalizadas');
    }

    const resultadoAnterior = pelea.resultado;
    if (resultadoAnterior === nuevoResultado) {
      throw Errors.badRequest('El nuevo resultado es igual al actual');
    }

    // Get user name for audit
    const { rows: [user] } = await db.query(
      'SELECT nombre FROM usuarios WHERE id = $1', [req.userId]
    );

    const result = await db.transaction(async (client) => {
      const { rows: eventoConfig } = await client.query(
        `SELECT max_derrotas, muerte_subita, tablas_eliminan FROM eventos_palenque WHERE id = $1`,
        [pelea.evento_id]
      );
      const maxDerrotas = eventoConfig[0]?.max_derrotas ?? 2;
      const muerteSubita = eventoConfig[0]?.muerte_subita ?? false;
      const tablasEliminan = eventoConfig[0]?.tablas_eliminan ?? false;
      const limite = muerteSubita ? 1 : maxDerrotas;

      // 1. Revert old puntos + perdidas
      if (resultadoAnterior === 'rojo' || resultadoAnterior === 'verde') {
        const oldWinnerId = resultadoAnterior === 'rojo'
          ? pelea.partido_derby_rojo_id
          : pelea.partido_derby_verde_id;
        const oldLoserId = resultadoAnterior === 'rojo'
          ? pelea.partido_derby_verde_id
          : pelea.partido_derby_rojo_id;
        if (oldWinnerId) {
          await client.query(
            `UPDATE partidos_derby SET puntos = GREATEST(0, COALESCE(puntos, 0) - 1) WHERE id = $1`,
            [oldWinnerId]
          );
        }
        if (oldLoserId) {
          await client.query(
            `UPDATE partidos_derby SET
              perdidas = GREATEST(0, COALESCE(perdidas, 0) - 1),
              estado = CASE WHEN estado = 'eliminado' THEN 'activo' ELSE estado END
            WHERE id = $1`,
            [oldLoserId]
          );
        }
        logger.info(`[Correccion] Reverted puntos/perdidas for old ${resultadoAnterior}`);
      } else if ((resultadoAnterior === 'tabla' || resultadoAnterior === 'empate') && tablasEliminan) {
        for (const pId of [pelea.partido_derby_rojo_id, pelea.partido_derby_verde_id].filter(Boolean)) {
          await client.query(
            `UPDATE partidos_derby SET
              perdidas = GREATEST(0, COALESCE(perdidas, 0) - 1),
              estado = CASE WHEN estado = 'eliminado' THEN 'activo' ELSE estado END
            WHERE id = $1`,
            [pId]
          );
        }
      }

      // 2. Apply new puntos + perdidas
      if (nuevoResultado === 'rojo' || nuevoResultado === 'verde') {
        const newWinnerId = nuevoResultado === 'rojo'
          ? pelea.partido_derby_rojo_id
          : pelea.partido_derby_verde_id;
        const newLoserId = nuevoResultado === 'rojo'
          ? pelea.partido_derby_verde_id
          : pelea.partido_derby_rojo_id;
        if (newWinnerId) {
          await client.query(
            `UPDATE partidos_derby SET puntos = COALESCE(puntos, 0) + 1 WHERE id = $1`,
            [newWinnerId]
          );
        }
        if (newLoserId) {
          const { rows: loser } = await client.query(
            `UPDATE partidos_derby SET perdidas = COALESCE(perdidas, 0) + 1 WHERE id = $1 RETURNING perdidas`,
            [newLoserId]
          );
          if ((loser[0]?.perdidas ?? 1) >= limite) {
            await client.query(
              `UPDATE partidos_derby SET estado = 'eliminado' WHERE id = $1`,
              [newLoserId]
            );
            logger.info(`[Correccion] Partido ${newLoserId} eliminado con ${loser[0]?.perdidas} derrotas`);
          }
        }
        logger.info(`[Correccion] Applied puntos/perdidas for new ${nuevoResultado}`);
      } else if ((nuevoResultado === 'tabla' || nuevoResultado === 'empate') && tablasEliminan) {
        for (const pId of [pelea.partido_derby_rojo_id, pelea.partido_derby_verde_id].filter(Boolean)) {
          const { rows: p } = await client.query(
            `UPDATE partidos_derby SET perdidas = COALESCE(perdidas, 0) + 1 WHERE id = $1 RETURNING perdidas`,
            [pId]
          );
          if ((p[0]?.perdidas ?? 1) >= limite) {
            await client.query(`UPDATE partidos_derby SET estado = 'eliminado' WHERE id = $1`, [pId]);
          }
        }
      }

      // 3. Revert old finanzas charges for this fight
      await client.query(
        `DELETE FROM pagos_evento WHERE pelea_id = $1 AND concepto IN ('pelea_ganada', 'pelea_perdida')`,
        [id]
      );

      // 4. Apply new finanzas charges if applicable
      if (nuevoResultado === 'rojo' || nuevoResultado === 'verde') {
        const { rows: [ev] } = await client.query(
          `SELECT costo_por_pelea FROM eventos_palenque WHERE id = $1`,
          [pelea.evento_id]
        );
        const costoPelea = ev && parseFloat(ev.costo_por_pelea) > 0 ? parseFloat(ev.costo_por_pelea) : 0;

        if (costoPelea > 0) {
          const ganadorId = nuevoResultado === 'rojo' ? pelea.partido_derby_rojo_id : pelea.partido_derby_verde_id;
          const perdedorId = nuevoResultado === 'rojo' ? pelea.partido_derby_verde_id : pelea.partido_derby_rojo_id;
          const ganadorNombre = nuevoResultado === 'rojo'
            ? (pelea.placa_rojo || pelea.anillo_rojo || 'Rojo')
            : (pelea.placa_verde || pelea.anillo_verde || 'Verde');
          const perdedorNombre = nuevoResultado === 'rojo'
            ? (pelea.placa_verde || pelea.anillo_verde || 'Verde')
            : (pelea.placa_rojo || pelea.anillo_rojo || 'Rojo');

          await client.query(
            `INSERT INTO pagos_evento (evento_id, partido_id, partido_nombre, concepto, tipo, monto, estado, pelea_id, notas)
             VALUES ($1, $2, $3, 'pelea_ganada', 'egreso', $4, 'pendiente', $5, $6)`,
            [pelea.evento_id, ganadorId, ganadorNombre, costoPelea, id, `Pelea ${pelea.numero_pelea} - Ganador (corregido)`]
          );
          await client.query(
            `INSERT INTO pagos_evento (evento_id, partido_id, partido_nombre, concepto, tipo, monto, estado, pelea_id, notas)
             VALUES ($1, $2, $3, 'pelea_perdida', 'ingreso', $4, 'pendiente', $5, $6)`,
            [pelea.evento_id, perdedorId, perdedorNombre, costoPelea, id, `Pelea ${pelea.numero_pelea} - Perdedor (corregido)`]
          );
        }
      }

      // 5. Update the fight result
      const { rows: updated } = await client.query(
        `UPDATE peleas SET resultado = $1, notas = COALESCE(notas, '') || $2, updated_at = NOW()
         WHERE id = $3 RETURNING *`,
        [nuevoResultado, ` [Corregido: ${resultadoAnterior}→${nuevoResultado} - ${motivo.trim()}]`, id]
      );

      // 6. Update apuestas
      if (nuevoResultado === 'rojo' || nuevoResultado === 'verde') {
        await client.query(
          `UPDATE apuestas SET
            estado = CASE WHEN a_favor_de = $1 THEN 'ganada' ELSE 'perdida' END,
            updated_at = NOW()
          WHERE pelea_id = $2 AND estado IN ('pendiente', 'ganada', 'perdida')`,
          [nuevoResultado, id]
        );
      } else {
        await client.query(
          `UPDATE apuestas SET estado = 'cancelada', updated_at = NOW()
           WHERE pelea_id = $1 AND estado IN ('pendiente', 'ganada', 'perdida')`,
          [id]
        );
      }

      // 7. Write audit log
      await client.query(
        `INSERT INTO audit_log (evento_id, usuario_id, usuario_nombre, accion, entidad, entidad_id, datos_anteriores, datos_nuevos, motivo)
         VALUES ($1, $2, $3, 'corregir_resultado', 'pelea', $4, $5, $6, $7)`,
        [
          pelea.evento_id, req.userId, user?.nombre || 'Desconocido',
          id,
          JSON.stringify({ resultado: resultadoAnterior, numero_pelea: pelea.numero_pelea }),
          JSON.stringify({ resultado: nuevoResultado, numero_pelea: pelea.numero_pelea }),
          motivo.trim()
        ]
      );

      return updated[0];
    });

    logger.info(`[Correccion] Pelea ${pelea.numero_pelea}: ${resultadoAnterior} → ${nuevoResultado} by user ${req.userId}. Motivo: ${motivo}`);

    res.json({ success: true, data: result });
  })
);

// ============================================
// DELETE /:id - Delete fight
// ============================================

/**
 * @route   DELETE /api/v1/peleas/:id
 * @desc    Soft delete a fight (only organizador)
 * @access  Private
 */
router.delete('/:id',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows: existing } = await db.query(
      `SELECT * FROM peleas WHERE id = $1 AND estado != 'cancelada'`,
      [id]
    );
    if (existing.length === 0) {
      throw Errors.notFound('Pelea');
    }

    await verifyOperadorOrOrganizador(existing[0].evento_id, req);

    await db.query(
      `DELETE FROM peleas WHERE id = $1`,
      [id]
    );

    res.json({ success: true, data: { message: 'Pelea eliminada correctamente' } });
  })
);

module.exports = router;
module.exports.notifyUpcomingFighters = notifyUpcomingFighters;
