/**
 * Derby Routes
 * Registro de partidos, aves, rondas y sorteo
 */

const express = require('express');
const router = express.Router();
const { authenticateJWT } = require('../middleware/auth');
const { asyncHandler, Errors } = require('../middleware/errorHandler');
const { validateRequest: validate } = require('../middleware/validator');
const { body, param, query } = require('express-validator');
const db = require('../config/database');
const logger = require('../config/logger');

const uuidParam = (field) => param(field).isUUID().withMessage(`${field} invalido`);

// Validate anillos: no duplicates within aves array, no duplicates in event
async function validarAnillos(eventoId, aves, excludePartidoId = null) {
  const anillos = aves.map(a => (a.anillo || '').trim().toUpperCase()).filter(a => a);

  // Check duplicates within the partido
  const seen = new Set();
  for (const anillo of anillos) {
    if (seen.has(anillo)) {
      return `Anillo "${anillo}" duplicado dentro del mismo partido`;
    }
    seen.add(anillo);
  }

  // Check duplicates across the event
  if (anillos.length > 0) {
    let sql = `SELECT anillo FROM aves_derby WHERE evento_id = $1 AND UPPER(TRIM(anillo)) = ANY($2)`;
    const params = [eventoId, anillos];
    if (excludePartidoId) {
      sql += ` AND partido_id != $3`;
      params.push(excludePartidoId);
    }
    const { rows } = await db.query(sql, params);
    if (rows.length > 0) {
      const dupes = rows.map(r => r.anillo).join(', ');
      return `Anillo(s) ya registrado(s) en otro partido: ${dupes}`;
    }
  }

  return null; // OK
}

// Generate random alphanumeric code (4 chars)
function generarCodigoAcceso() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // No I/O/0/1 to avoid confusion
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

// ============================================
// PUBLIC ROUTES (no auth, read-only for visitors)
// ============================================

/**
 * GET /api/v1/derby/:eventoId/partido-por-codigo/:codigo
 * Public: validate partido code and return partido info with their fights
 */
router.get('/:eventoId/partido-por-codigo/:codigo',
  uuidParam('eventoId'),
  param('codigo').notEmpty().isLength({ min: 1, max: 10 }),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId, codigo } = req.params;

    const { rows } = await db.query(
      `SELECT p.id, p.nombre, p.numero_partido, p.puntos, p.es_comodin, p.codigo_acceso
       FROM partidos_derby p
       WHERE p.evento_id = $1 AND UPPER(p.codigo_acceso) = UPPER($2) AND p.estado = 'activo'`,
      [eventoId, codigo]
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Codigo de partido no valido para este evento' });
    }

    // Get this partido's fights (use partido_derby_rojo_id/verde_id directly)
    const partido = rows[0];
    const { rows: peleas } = await db.query(
      `SELECT p.id, p.numero_pelea, p.estado, p.resultado,
        p.anillo_rojo, p.peso_rojo, p.placa_rojo,
        p.anillo_verde, p.peso_verde, p.placa_verde,
        p.partido_derby_rojo_id, p.partido_derby_verde_id,
        p.duracion_minutos, p.tipo_victoria,
        pdr.nombre AS partido_rojo_nombre,
        pdv.nombre AS partido_verde_nombre
       FROM peleas p
       LEFT JOIN partidos_derby pdr ON pdr.id = p.partido_derby_rojo_id
       LEFT JOIN partidos_derby pdv ON pdv.id = p.partido_derby_verde_id
       WHERE p.evento_id = $1
         AND (p.partido_derby_rojo_id = $2 OR p.partido_derby_verde_id = $2)
       ORDER BY p.numero_pelea ASC`,
      [eventoId, partido.id]
    );

    // Get aves for this partido
    const { rows: misAves } = await db.query(
      `SELECT id, numero_ave, peso, anillo, placa, color, estado, ronda_asignada
       FROM aves_derby WHERE partido_id = $1 ORDER BY numero_ave ASC`,
      [partido.id]
    );

    // Determine which corner for each fight
    const misPeleas = peleas.map(pelea => ({
      ...pelea,
      mi_esquina: pelea.partido_derby_rojo_id === partido.id ? 'rojo' : 'verde',
      mi_anillo: pelea.partido_derby_rojo_id === partido.id ? pelea.anillo_rojo : pelea.anillo_verde,
      mi_peso: pelea.partido_derby_rojo_id === partido.id ? pelea.peso_rojo : pelea.peso_verde,
      oponente_nombre: pelea.partido_derby_rojo_id === partido.id ? pelea.partido_verde_nombre : pelea.partido_rojo_nombre,
      oponente_anillo: pelea.partido_derby_rojo_id === partido.id ? pelea.anillo_verde : pelea.anillo_rojo,
      oponente_peso: pelea.partido_derby_rojo_id === partido.id ? pelea.peso_verde : pelea.peso_rojo,
    }));

    res.json({
      success: true,
      data: {
        partido,
        peleas: misPeleas,
        aves: misAves
      }
    });
  })
);

/**
 * POST /api/v1/derby/:eventoId/reclamar-partido
 * El gallero se vincula a su partido usando el codigo_acceso del partido.
 * Esto permite que reciba notificaciones push de pelea proxima (8, 5, 3 peleas antes).
 */
router.post('/:eventoId/reclamar-partido',
  authenticateJWT,
  uuidParam('eventoId'),
  body('codigo').notEmpty().isLength({ min: 1, max: 10 }).withMessage('Codigo de partido requerido'),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;
    const { codigo } = req.body;
    const userId = req.userId;

    // Verify evento exists and is active
    const { rows: evento } = await db.query(
      `SELECT id, estado FROM eventos_palenque WHERE id = $1 AND deleted_at IS NULL`,
      [eventoId]
    );
    if (evento.length === 0) throw Errors.notFound('Evento');

    // Find partido by codigo_acceso
    const { rows: partido } = await db.query(
      `SELECT id, nombre, usuario_id, codigo_acceso
       FROM partidos_derby
       WHERE evento_id = $1 AND UPPER(codigo_acceso) = UPPER($2) AND estado = 'activo'`,
      [eventoId, codigo]
    );
    if (partido.length === 0) {
      throw Errors.badRequest('Codigo de partido no valido para este evento');
    }

    const p = partido[0];

    // If already claimed by this user, just return success
    if (p.usuario_id === userId) {
      return res.json({ success: true, data: { partido_id: p.id, nombre: p.nombre, ya_vinculado: true } });
    }

    // If claimed by another user, reject
    if (p.usuario_id && p.usuario_id !== userId) {
      throw Errors.badRequest('Este partido ya fue reclamado por otro usuario');
    }

    // Check user isn't already linked to another partido in this event
    const { rows: yaVinculado } = await db.query(
      `SELECT id, nombre FROM partidos_derby WHERE evento_id = $1 AND usuario_id = $2`,
      [eventoId, userId]
    );
    if (yaVinculado.length > 0) {
      throw Errors.badRequest(`Ya estas vinculado al partido "${yaVinculado[0].nombre}" en este evento`);
    }

    // Link user to partido
    await db.query(
      `UPDATE partidos_derby SET usuario_id = $1, updated_at = NOW() WHERE id = $2`,
      [userId, p.id]
    );

    // Also ensure user is participant in the event
    await db.query(
      `INSERT INTO participantes_evento (evento_id, usuario_id, rol)
       VALUES ($1, $2, 'partido')
       ON CONFLICT (evento_id, usuario_id) DO NOTHING`,
      [eventoId, userId]
    );

    res.json({
      success: true,
      data: {
        partido_id: p.id,
        nombre: p.nombre,
        mensaje: 'Partido vinculado. Recibirás notificaciones cuando tu pelea esté próxima.'
      }
    });
  })
);

/**
 * GET /api/v1/derby/:eventoId/tabla-publica
 * Public standings table for visitors
 */
router.get('/:eventoId/tabla-publica',
  uuidParam('eventoId'),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;

    const { rows } = await db.query(
      `SELECT * FROM (
        SELECT p.id, p.nombre AS nombre_partido, p.numero_partido, p.estado, p.es_comodin,
          (SELECT COUNT(*) FROM aves_derby a WHERE a.partido_id = p.id) AS total_aves,
          (SELECT COUNT(*) FROM aves_derby a WHERE a.partido_id = p.id AND a.estado = 'disponible') AS aves_disponibles,
          (SELECT COUNT(*) FROM peleas pl
            WHERE pl.estado = 'finalizada' AND pl.evento_id = $1
              AND ((pl.partido_derby_rojo_id = p.id AND pl.resultado = 'rojo')
                OR (pl.partido_derby_verde_id = p.id AND pl.resultado = 'verde'))
          ) AS victorias,
          (SELECT COUNT(*) FROM peleas pl
            WHERE pl.estado = 'finalizada' AND pl.evento_id = $1
              AND ((pl.partido_derby_rojo_id = p.id AND pl.resultado = 'verde')
                OR (pl.partido_derby_verde_id = p.id AND pl.resultado = 'rojo'))
          ) AS derrotas,
          (SELECT COUNT(*) FROM peleas pl
            WHERE pl.estado = 'finalizada' AND pl.evento_id = $1
              AND (pl.resultado = 'tabla' OR pl.resultado = 'empate')
              AND (pl.partido_derby_rojo_id = p.id OR pl.partido_derby_verde_id = p.id)
          ) AS tablas
        FROM partidos_derby p
        WHERE p.evento_id = $1 AND p.estado IN ('activo', 'eliminado')
      ) sub
      ORDER BY (victorias * 2 + tablas) DESC, victorias DESC, derrotas ASC, numero_partido ASC`,
      [eventoId]
    );

    // Calcular puntos correctos: G=2, T=1, P=0
    rows.forEach(r => { r.puntos = (Number(r.victorias) * 2) + Number(r.tablas); });

    // Detalle por entrada: "(1)G (2)P" etc
    if (rows.length > 0) {
      const { rows: peleasDetalle } = await db.query(
        `SELECT pl.partido_derby_rojo_id, pl.partido_derby_verde_id,
                pl.placa_rojo, pl.placa_verde, pl.resultado
         FROM peleas pl
         WHERE pl.evento_id = $1 AND pl.estado = 'finalizada'`,
        [eventoId]
      );
      const detalleMap = {};
      for (const pl of peleasDetalle) {
        const extractN = (placa) => {
          const m = placa && placa.match(/\((\d+)\)\s*$/);
          return m ? m[1] : '';
        };
        if (pl.partido_derby_rojo_id) {
          if (!detalleMap[pl.partido_derby_rojo_id]) detalleMap[pl.partido_derby_rojo_id] = [];
          const n = extractN(pl.placa_rojo);
          const res = pl.resultado === 'rojo' ? 'G' : pl.resultado === 'verde' ? 'P' : 'T';
          detalleMap[pl.partido_derby_rojo_id].push({ n, res });
        }
        if (pl.partido_derby_verde_id) {
          if (!detalleMap[pl.partido_derby_verde_id]) detalleMap[pl.partido_derby_verde_id] = [];
          const n = extractN(pl.placa_verde);
          const res = pl.resultado === 'verde' ? 'G' : pl.resultado === 'rojo' ? 'P' : 'T';
          detalleMap[pl.partido_derby_verde_id].push({ n, res });
        }
      }
      rows.forEach(r => {
        const items = detalleMap[r.id] || [];
        r.detalle_entradas = items.map(x => x.n ? `(${x.n})${x.res}` : x.res).join(' ');
      });
    }

    res.json({ success: true, data: rows });
  })
);

// All routes below require authentication
router.use(authenticateJWT);

// Helper: verify organizer
async function verifyOrganizador(eventoId, userId) {
  const { rows } = await db.query(
    `SELECT organizador_id FROM eventos_palenque WHERE id = $1 AND deleted_at IS NULL`,
    [eventoId]
  );
  if (rows.length === 0) throw Errors.notFound('Evento');
  if (rows[0].organizador_id !== userId) throw Errors.forbidden('Solo el organizador');
  return rows[0];
}

// Operadores de cámara autorizados para el evento pueden gestionar el flujo
// deportivo del derby; las rutas financieras permanecen fuera de este permiso.
async function verifyOperadorOrOrganizador(eventoId, req) {
  if (req.personalConfianza) {
    const { rows } = await db.query(
      `SELECT a.puede_colaboradores, a.solo_lectura, e.estado
         FROM personal_confianza_eventos a
         JOIN personal_confianza p ON p.id=a.personal_id AND p.activo=true
         JOIN eventos_palenque e ON e.id=a.evento_id
        WHERE a.personal_id=$1 AND a.evento_id=$2 AND a.activo=true`,
      [req.personalConfianza.id, eventoId]
    );
    if (!rows.length || !rows[0].puede_colaboradores) throw Errors.forbidden('No tienes permisos operativos para este evento');
    if (rows[0].solo_lectura || ['finalizado', 'cancelado', 'cancelada'].includes(rows[0].estado)) throw Errors.forbidden('El evento está cerrado; acceso de solo lectura');
    return rows[0];
  }
  if (req.operadorCamara) {
    if (req.operadorCamara.eventoId !== eventoId) {
      throw Errors.forbidden('Este operador no tiene acceso a este evento');
    }
    const { rows } = await db.query(
      `SELECT organizador_id FROM eventos_palenque WHERE id = $1 AND deleted_at IS NULL`,
      [eventoId]
    );
    if (!rows.length) throw Errors.notFound('Evento');
    return rows[0];
  }
  return verifyOrganizador(eventoId, req.userId);
}

// Helper: verify registration is still open (no sorteo done yet)
// In manual mode, registration is always open (no sorteo)
async function verificarRegistroAbierto(eventoId) {
  // Check if event is in manual mode - always allow registration
  const { rows: evRows } = await db.query(
    `SELECT modo FROM eventos_palenque WHERE id = $1`, [eventoId]
  );
  if (evRows.length > 0 && evRows[0].modo === 'manual') return;

  const { rows } = await db.query(
    `SELECT id FROM rondas_derby WHERE evento_id = $1 LIMIT 1`,
    [eventoId]
  );
  if (rows.length > 0) {
    throw Errors.badRequest('Registro cerrado: el sorteo ya fue realizado. Elimina las rondas para volver a abrir el registro.');
  }
}

// ============================================
// PARTIDOS
// ============================================

/**
 * GET /api/v1/derby/:eventoId/partidos
 * List all partidos for an event with their points
 */
router.get('/:eventoId/partidos',
  uuidParam('eventoId'),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;

    const { rows } = await db.query(
      `SELECT p.*,
        (SELECT COUNT(*) FROM aves_derby a WHERE a.partido_id = p.id) AS total_aves,
        (SELECT COUNT(*) FROM aves_derby a WHERE a.partido_id = p.id AND a.estado = 'disponible') AS aves_disponibles
      FROM partidos_derby p
      WHERE p.evento_id = $1
      ORDER BY p.numero_partido ASC`,
      [eventoId]
    );

    const { rows: allAves } = await db.query(
      `SELECT * FROM aves_derby WHERE evento_id = $1 ORDER BY numero_ave ASC`,
      [eventoId]
    );
    const avesMap = {};
    allAves.forEach(a => {
      if (!avesMap[a.partido_id]) avesMap[a.partido_id] = [];
      avesMap[a.partido_id].push(a);
    });
    rows.forEach(p => { p.aves = avesMap[p.id] || []; });

    res.json({ success: true, data: rows });
  })
);

/**
 * POST /api/v1/derby/:eventoId/partidos
 * Register a partido
 */
router.post('/:eventoId/partidos',
  uuidParam('eventoId'),
  body('nombre').notEmpty().isLength({ max: 200 }).withMessage('Nombre requerido'),
  body('usuario_id').optional({ nullable: true }).isUUID(),
  body('notas').optional({ nullable: true }).isLength({ max: 500 }),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;
    await verifyOperadorOrOrganizador(eventoId, req);
    await verificarRegistroAbierto(eventoId);

    const { nombre, usuario_id, notas } = req.body;

    // Auto-assign next numero_partido
    const { rows: maxRows } = await db.query(
      `SELECT COALESCE(MAX(numero_partido), 0) + 1 AS next_num FROM partidos_derby WHERE evento_id = $1`,
      [eventoId]
    );
    const numero = maxRows[0].next_num;

    // Generate unique codigo_acceso
    let codigoAcceso;
    let intentos = 0;
    while (intentos < 10) {
      codigoAcceso = generarCodigoAcceso();
      const { rows: existing } = await db.query(
        `SELECT id FROM partidos_derby WHERE codigo_acceso = $1`, [codigoAcceso]
      );
      if (existing.length === 0) break;
      intentos++;
    }

    const { rows } = await db.query(
      `INSERT INTO partidos_derby (evento_id, usuario_id, nombre, numero_partido, notas, codigo_acceso)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [eventoId, usuario_id || null, nombre, numero, notas || null, codigoAcceso]
    );

    res.status(201).json({ success: true, data: rows[0] });
  })
);

/**
 * POST /api/v1/derby/:eventoId/registro-completo
 * Register partido + all aves in one call (for voice registration)
 */
router.post('/:eventoId/registro-completo',
  uuidParam('eventoId'),
  body('nombre').notEmpty().isLength({ max: 200 }).withMessage('Nombre requerido'),
  body('aves').isArray({ min: 1 }).withMessage('Se requiere al menos un ave'),
  body('aves.*.peso').isInt({ min: 500, max: 5000 }).withMessage('Peso en gramos (500-5000)'),
  body('aves.*.anillo').optional({ nullable: true }).isLength({ max: 50 }),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;
    await verifyOperadorOrOrganizador(eventoId, req);

    const { nombre, aves, notas } = req.body;

    // Validate anillos uniqueness
    const anilloError = await validarAnillos(eventoId, aves);
    if (anilloError) {
      return res.status(400).json({ success: false, error: anilloError });
    }

    // Get next partido number
    const { rows: maxRows } = await db.query(
      `SELECT COALESCE(MAX(numero_partido), 0) + 1 AS next_num FROM partidos_derby WHERE evento_id = $1`,
      [eventoId]
    );
    const numero = maxRows[0].next_num;

    // Generate codigo_acceso
    let codigoAcceso;
    let intentos = 0;
    while (intentos < 10) {
      codigoAcceso = generarCodigoAcceso();
      const { rows: existing } = await db.query(
        `SELECT id FROM partidos_derby WHERE codigo_acceso = $1`, [codigoAcceso]
      );
      if (existing.length === 0) break;
      intentos++;
    }

    // Create partido
    const { rows: partidoRows } = await db.query(
      `INSERT INTO partidos_derby (evento_id, nombre, numero_partido, notas, codigo_acceso)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [eventoId, nombre, numero, notas || null, codigoAcceso]
    );
    const partido = partidoRows[0];

    // Insert all aves
    const avesInserted = [];
    for (let i = 0; i < aves.length; i++) {
      const ave = aves[i];
      const { rows: aveRows } = await db.query(
        `INSERT INTO aves_derby (evento_id, partido_id, numero_ave, peso, anillo)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [eventoId, partido.id, i + 1, ave.peso, ave.anillo || null]
      );
      avesInserted.push(aveRows[0]);
    }

    logger.info(`Registro completo: partido "${nombre}" (P${numero}) con ${aves.length} aves en evento ${eventoId}`);

    res.status(201).json({
      success: true,
      data: {
        ...partido,
        aves: avesInserted,
      },
    });
  })
);

/**
 * PUT /api/v1/derby/:eventoId/registro-completo/:partidoId
 * Update partido + replace all aves (for edit from voice registration)
 */
router.put('/:eventoId/registro-completo/:partidoId',
  uuidParam('eventoId'),
  uuidParam('partidoId'),
  body('nombre').notEmpty().isLength({ max: 200 }).withMessage('Nombre requerido'),
  body('aves').isArray({ min: 1 }).withMessage('Se requiere al menos un ave'),
  body('aves.*.peso').isInt({ min: 500, max: 5000 }).withMessage('Peso en gramos (500-5000)'),
  body('aves.*.anillo').optional({ nullable: true }).isLength({ max: 50 }),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId, partidoId } = req.params;
    await verifyOperadorOrOrganizador(eventoId, req);

    const { nombre, aves } = req.body;

    // Verify partido belongs to this event
    const { rows: existing } = await db.query(
      `SELECT id, nombre, numero_partido FROM partidos_derby WHERE id = $1 AND evento_id = $2`,
      [partidoId, eventoId]
    );
    if (existing.length === 0) throw Errors.notFound('Partido');

    // Validate anillos uniqueness (exclude own aves since we'll replace them)
    const anilloError = await validarAnillos(eventoId, aves, partidoId);
    if (anilloError) {
      return res.status(400).json({ success: false, error: anilloError });
    }

    // Update partido name
    await db.query(
      `UPDATE partidos_derby SET nombre = $1, updated_at = NOW() WHERE id = $2`,
      [nombre, partidoId]
    );

    // Delete existing aves and re-insert
    await db.query(`DELETE FROM aves_derby WHERE partido_id = $1`, [partidoId]);

    const avesInserted = [];
    for (let i = 0; i < aves.length; i++) {
      const ave = aves[i];
      const { rows: aveRows } = await db.query(
        `INSERT INTO aves_derby (evento_id, partido_id, numero_ave, peso, anillo)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [eventoId, partidoId, i + 1, ave.peso, ave.anillo || null]
      );
      avesInserted.push(aveRows[0]);
    }

    logger.info(`Edicion completa: partido "${nombre}" (P${existing[0].numero_partido}) actualizado con ${aves.length} aves en evento ${eventoId}`);

    res.json({
      success: true,
      data: {
        ...existing[0],
        nombre,
        aves: avesInserted,
      },
    });
  })
);

/**
 * PUT /api/v1/derby/partidos/:id
 * Update partido
 */
router.put('/partidos/:id',
  uuidParam('id'),
  body('nombre').optional().isLength({ max: 200 }),
  body('estado').optional().isIn(['activo', 'retirado', 'eliminado']),
  body('es_comodin').optional().isBoolean(),
  body('notas').optional({ nullable: true }).isLength({ max: 500 }),
  body('pago_inscripcion').optional().isIn(['pendiente', 'pagado', 'exento']),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows: existing } = await db.query(
      `SELECT p.*, e.organizador_id FROM partidos_derby p
       JOIN eventos_palenque e ON e.id = p.evento_id
       WHERE p.id = $1`, [id]
    );
    if (existing.length === 0) throw Errors.notFound('Partido');
    if (existing[0].organizador_id !== req.userId) throw Errors.forbidden('Solo el organizador');

    const { nombre, estado, es_comodin, notas, pago_inscripcion } = req.body;

    const { rows } = await db.query(
      `UPDATE partidos_derby SET
        nombre = COALESCE($1, nombre),
        estado = COALESCE($2, estado),
        es_comodin = COALESCE($3, es_comodin),
        notas = COALESCE($4, notas),
        pago_inscripcion = COALESCE($6, pago_inscripcion),
        updated_at = NOW()
      WHERE id = $5 RETURNING *`,
      [nombre, estado, es_comodin, notas, id, pago_inscripcion]
    );

    // Cascade rename: update denormalized placa fields in peleas
    if (nombre && nombre !== existing[0].nombre) {
      const eventoId = existing[0].evento_id;
      await db.query(
        `UPDATE peleas SET placa_verde = $1, updated_at = NOW()
         WHERE evento_id = $2 AND partido_derby_verde_id = $3`,
        [nombre, eventoId, id]
      );
      await db.query(
        `UPDATE peleas SET placa_rojo = $1, updated_at = NOW()
         WHERE evento_id = $2 AND partido_derby_rojo_id = $3`,
        [nombre, eventoId, id]
      );
      logger.info(`Renamed partido ${id}: "${existing[0].nombre}" → "${nombre}", updated peleas placas`);
    }

    res.json({ success: true, data: rows[0] });
  })
);

/**
 * DELETE /api/v1/derby/partidos/:id
 */
router.delete('/partidos/:id',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows: existing } = await db.query(
      `SELECT p.*, e.organizador_id FROM partidos_derby p
       JOIN eventos_palenque e ON e.id = p.evento_id
       WHERE p.id = $1`, [id]
    );
    if (existing.length === 0) throw Errors.notFound('Partido');
    if (existing[0].organizador_id !== req.userId) throw Errors.forbidden('Solo el organizador');
    await verificarRegistroAbierto(existing[0].evento_id);

    await db.query(`DELETE FROM aves_derby WHERE partido_id = $1`, [id]);
    await db.query(`DELETE FROM partidos_derby WHERE id = $1`, [id]);

    res.json({ success: true, data: { message: 'Partido eliminado' } });
  })
);

// ============================================
// AVES
// ============================================

/**
 * GET /api/v1/derby/:eventoId/aves
 * List all aves for an event
 */
router.get('/:eventoId/aves',
  uuidParam('eventoId'),
  query('partido_id').optional().isUUID(),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;
    const { partido_id } = req.query;

    let sql = `
      SELECT a.*, p.nombre AS partido_nombre, p.numero_partido
      FROM aves_derby a
      JOIN partidos_derby p ON p.id = a.partido_id
      WHERE a.evento_id = $1
    `;
    const params = [eventoId];

    if (partido_id) {
      params.push(partido_id);
      sql += ` AND a.partido_id = $${params.length}`;
    }

    sql += ` ORDER BY p.numero_partido ASC, a.numero_ave ASC`;

    const { rows } = await db.query(sql, params);
    res.json({ success: true, data: rows });
  })
);

/**
 * POST /api/v1/derby/:eventoId/aves
 * Register an ave for a partido
 */
router.post('/:eventoId/aves',
  uuidParam('eventoId'),
  body('partido_id').notEmpty().isUUID().withMessage('Partido requerido'),
  body('peso').notEmpty().isInt({ min: 500, max: 5000 }).withMessage('Peso en gramos (500-5000)'),
  body('anillo').optional({ nullable: true }).isLength({ max: 50 }),
  body('placa').optional({ nullable: true }).isLength({ max: 50 }),
  body('color').optional({ nullable: true }).isLength({ max: 100 }),
  body('pluma').optional({ nullable: true }).isLength({ max: 100 }),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;
    await verifyOperadorOrOrganizador(eventoId, req);
    await verificarRegistroAbierto(eventoId);

    const { partido_id, peso, anillo, placa, color, pluma } = req.body;

    // Verify partido belongs to this event and get aves config
    const { rows: partidoInfo } = await db.query(
      `SELECT p.id, e.aves_por_partido FROM partidos_derby p
       JOIN eventos_palenque e ON e.id = p.evento_id
       WHERE p.id = $1 AND p.evento_id = $2`,
      [partido_id, eventoId]
    );
    if (partidoInfo.length === 0) throw Errors.notFound('Partido');
    
    const limit = partidoInfo[0].aves_por_partido || 5; // Fallback entirely optional
    
    // Check current birds
    const { rows: currentAves } = await db.query(
      `SELECT COUNT(*) as count FROM aves_derby WHERE partido_id = $1 AND estado != 'eliminada'`,
      [partido_id]
    );
    
    if (parseInt(currentAves[0].count) >= limit) {
      throw Errors.badRequest(`Límite alcanzado: el evento solo permite ${limit} aves por partido.`);
    }

    // Auto-assign next numero_ave for this partido
    const { rows: maxRows } = await db.query(
      `SELECT COALESCE(MAX(numero_ave), 0) + 1 AS next_num
       FROM aves_derby WHERE partido_id = $1`,
      [partido_id]
    );

    const { rows } = await db.query(
      `INSERT INTO aves_derby (evento_id, partido_id, numero_ave, peso, anillo, placa, color, pluma)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [eventoId, partido_id, maxRows[0].next_num, peso, anillo || null, placa || null, color || null, pluma || null]
    );

    res.status(201).json({ success: true, data: rows[0] });
  })
);

/**
 * PUT /api/v1/derby/aves/:id
 */
router.put('/aves/:id',
  uuidParam('id'),
  body('peso').optional().isInt({ min: 500, max: 5000 }),
  body('anillo').optional({ nullable: true }).isLength({ max: 50 }),
  body('placa').optional({ nullable: true }).isLength({ max: 50 }),
  body('color').optional({ nullable: true }).isLength({ max: 100 }),
  body('navaja_derecha').optional().isBoolean(),
  body('estado').optional().isIn(['disponible', 'retirada']),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows: existing } = await db.query(
      `SELECT a.*, e.organizador_id FROM aves_derby a
       JOIN eventos_palenque e ON e.id = a.evento_id
       WHERE a.id = $1`, [id]
    );
    if (existing.length === 0) throw Errors.notFound('Ave');
    if (existing[0].organizador_id !== req.userId) throw Errors.forbidden('Solo el organizador');

    const { peso, anillo, placa, color, navaja_derecha, estado } = req.body;

    const { rows } = await db.query(
      `UPDATE aves_derby SET
        peso = COALESCE($1, peso),
        anillo = COALESCE($2, anillo),
        placa = COALESCE($3, placa),
        color = COALESCE($4, color),
        navaja_derecha = COALESCE($5, navaja_derecha),
        estado = COALESCE($6, estado),
        updated_at = NOW()
      WHERE id = $7 RETURNING *`,
      [peso, anillo, placa, color, navaja_derecha, estado, id]
    );

    res.json({ success: true, data: rows[0] });
  })
);

/**
 * DELETE /api/v1/derby/aves/:id
 */
router.delete('/aves/:id',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows: existing } = await db.query(
      `SELECT a.*, e.organizador_id FROM aves_derby a
       JOIN eventos_palenque e ON e.id = a.evento_id
       WHERE a.id = $1`, [id]
    );
    if (existing.length === 0) throw Errors.notFound('Ave');
    if (existing[0].organizador_id !== req.userId) throw Errors.forbidden('Solo el organizador');
    await verificarRegistroAbierto(existing[0].evento_id);

    await db.query(`DELETE FROM aves_derby WHERE id = $1`, [id]);
    res.json({ success: true, data: { message: 'Ave eliminada' } });
  })
);

// ============================================
// RONDAS Y SORTEO
// ============================================

/**
 * GET /api/v1/derby/:eventoId/siguiente-ronda
 * Returns info about the next round to be drawn
 */
router.get('/:eventoId/siguiente-ronda',
  uuidParam('eventoId'),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;

    // Current max round
    const { rows: rondas } = await db.query(
      `SELECT numero_ronda FROM rondas_derby WHERE evento_id = $1 ORDER BY numero_ronda DESC LIMIT 1`,
      [eventoId]
    );
    const siguienteRonda = rondas.length > 0 ? rondas[0].numero_ronda + 1 : 1;

    // Check if previous round has all fights finalized (for ganadores vs perdedores)
    let ganVsPerdDisponible = false;
    if (siguienteRonda > 1) {
      const { rows } = await db.query(
        `SELECT
          COUNT(*) FILTER (WHERE p.estado NOT IN ('finalizada', 'cancelada')) AS pendientes
         FROM peleas p
         JOIN rondas_derby rd ON rd.id = p.ronda_id
         WHERE rd.evento_id = $1 AND rd.numero_ronda = $2`,
        [eventoId, siguienteRonda - 1]
      );
      ganVsPerdDisponible = Number(rows[0].pendientes) === 0;
    }

    // Available aves count
    const { rows: avesRows } = await db.query(
      `SELECT COUNT(*) AS cnt FROM aves_derby a
       JOIN partidos_derby p ON p.id = a.partido_id
       WHERE a.evento_id = $1 AND a.estado = 'disponible' AND a.ronda_asignada IS NULL AND p.estado = 'activo'`,
      [eventoId]
    );

    res.json({
      success: true,
      data: {
        siguiente_ronda: siguienteRonda,
        ganadores_vs_perdedores_disponible: ganVsPerdDisponible,
        aves_disponibles: Number(avesRows[0].cnt)
      }
    });
  })
);

/**
 * GET /api/v1/derby/:eventoId/rondas
 * List rounds with summary
 */
router.get('/:eventoId/rondas',
  uuidParam('eventoId'),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;

    const { rows } = await db.query(
      `SELECT r.*,
        (SELECT COUNT(*) FROM peleas p WHERE p.ronda_id = r.id) AS total_peleas,
        (SELECT COUNT(*) FROM peleas p WHERE p.ronda_id = r.id AND p.estado = 'finalizada') AS peleas_finalizadas
      FROM rondas_derby r
      WHERE r.evento_id = $1
      ORDER BY r.numero_ronda ASC`,
      [eventoId]
    );

    res.json({ success: true, data: rows });
  })
);

/**
 * DELETE /api/v1/derby/rondas/:rondaId
 * Delete a round and its fights (only if no fights have started)
 */
router.delete('/rondas/:rondaId',
  uuidParam('rondaId'),
  validate,
  asyncHandler(async (req, res) => {
    const { rondaId } = req.params;

    // Get ronda with evento info
    const { rows: rondaRows } = await db.query(
      `SELECT r.*, e.organizador_id FROM rondas_derby r
       JOIN eventos_palenque e ON e.id = r.evento_id
       WHERE r.id = $1`, [rondaId]
    );
    if (rondaRows.length === 0) throw Errors.notFound('Ronda');
    if (rondaRows[0].organizador_id !== req.userId) throw Errors.forbidden('Solo el organizador');

    const ronda = rondaRows[0];

    // Check no fights have started or finished
    const { rows: started } = await db.query(
      `SELECT COUNT(*) AS cnt FROM peleas WHERE ronda_id = $1 AND estado != 'programada'`,
      [rondaId]
    );
    if (parseInt(started[0].cnt) > 0) {
      throw Errors.badRequest('No se puede eliminar: hay peleas iniciadas o finalizadas en esta ronda');
    }

    // Get ave IDs from fights in this round to reset ronda_asignada
    const { rows: peleaAves } = await db.query(
      `SELECT ave_roja_derby_id, ave_verde_derby_id FROM peleas WHERE ronda_id = $1`,
      [rondaId]
    );

    const aveIds = peleaAves.flatMap(p => [p.ave_roja_derby_id, p.ave_verde_derby_id]).filter(Boolean);

    // Delete fights in this round
    await db.query(`DELETE FROM peleas WHERE ronda_id = $1`, [rondaId]);

    // Reset aves ronda_asignada
    if (aveIds.length > 0) {
      await db.query(
        `UPDATE aves_derby SET ronda_asignada = NULL, updated_at = NOW() WHERE id = ANY($1)`,
        [aveIds]
      );
    }

    // Delete the round
    await db.query(`DELETE FROM rondas_derby WHERE id = $1`, [rondaId]);

    // Update total_peleas and reset pelea_actual if needed
    const remainingPeleas = await db.query(
      `SELECT COUNT(*) AS cnt FROM peleas WHERE evento_id = $1`, [ronda.evento_id]
    );
    const newTotal = parseInt(remainingPeleas.rows[0].cnt);
    await db.query(
      `UPDATE eventos_palenque SET
        total_peleas = $2,
        pelea_actual = CASE WHEN pelea_actual > $2 THEN GREATEST($2, 1) ELSE pelea_actual END,
        updated_at = NOW()
      WHERE id = $1`,
      [ronda.evento_id, newTotal]
    );

    res.json({ success: true, data: { message: 'Ronda eliminada. Puedes agregar partidos y volver a sortear.' } });
  })
);

/**
 * GET /api/v1/derby/:eventoId/tabla
 * Get standings table (puntos por partido)
 */
router.get('/:eventoId/tabla',
  uuidParam('eventoId'),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;

    const { rows } = await db.query(
      `SELECT * FROM (
        SELECT p.*,
          (SELECT COUNT(*) FROM aves_derby a WHERE a.partido_id = p.id) AS total_aves,
          (SELECT COUNT(*) FROM aves_derby a WHERE a.partido_id = p.id AND a.estado = 'disponible') AS aves_disponibles,
          (SELECT COUNT(*) FROM peleas pl
            WHERE pl.estado = 'finalizada' AND pl.evento_id = $1
              AND ((pl.partido_derby_rojo_id = p.id AND pl.resultado = 'rojo')
                OR (pl.partido_derby_verde_id = p.id AND pl.resultado = 'verde'))
          ) AS victorias,
          (SELECT COUNT(*) FROM peleas pl
            WHERE pl.estado = 'finalizada' AND pl.evento_id = $1
              AND ((pl.partido_derby_rojo_id = p.id AND pl.resultado = 'verde')
                OR (pl.partido_derby_verde_id = p.id AND pl.resultado = 'rojo'))
          ) AS derrotas,
          (SELECT COUNT(*) FROM peleas pl
            WHERE pl.estado = 'finalizada' AND pl.evento_id = $1
              AND (pl.resultado = 'tabla' OR pl.resultado = 'empate')
              AND (pl.partido_derby_rojo_id = p.id OR pl.partido_derby_verde_id = p.id)
          ) AS tablas
        FROM partidos_derby p
        WHERE p.evento_id = $1 AND p.estado IN ('activo', 'eliminado')
      ) sub
      ORDER BY (victorias * 2 + tablas) DESC, victorias DESC, derrotas ASC, numero_partido ASC`,
      [eventoId]
    );

    // Calcular puntos correctos: G=2, T=1, P=0
    rows.forEach(r => { r.puntos = (Number(r.victorias) * 2) + Number(r.tablas); });

    res.json({ success: true, data: rows });
  })
);

/**
 * POST /api/v1/derby/:eventoId/sorteo
 * Generate pairings for next round
 *
 * Body:
 *   ganadores_vs_perdedores: boolean (optional, for round 2+)
 *   margen_peso: integer (default 80g)
 */
router.post('/:eventoId/sorteo',
  uuidParam('eventoId'),
  body('ganadores_vs_perdedores').optional().isBoolean(),
  body('margen_peso').optional().isInt({ min: 0, max: 500 }),
  body('formato').optional().isLength({ max: 50 }),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;
    await verifyOperadorOrOrganizador(eventoId, req);

    const ganadoresVsPerdedores = req.body.ganadores_vs_perdedores || false;
    const margenPeso = req.body.margen_peso || 80;
    const formato = req.body.formato || 'derby';

    // Get current round number
    const { rows: rondas } = await db.query(
      `SELECT numero_ronda FROM rondas_derby WHERE evento_id = $1 ORDER BY numero_ronda DESC LIMIT 1`,
      [eventoId]
    );
    const siguienteRonda = rondas.length > 0 ? rondas[0].numero_ronda + 1 : 1;

    // Check if ganadores_vs_perdedores is viable (previous round must have results)
    if (ganadoresVsPerdedores && siguienteRonda > 1) {
      const { rows: pendientes } = await db.query(
        `SELECT COUNT(*) AS cnt
         FROM peleas p
         JOIN rondas_derby rd ON rd.id = p.ronda_id
         WHERE rd.evento_id = $1 AND rd.numero_ronda = $2
           AND p.estado NOT IN ('finalizada', 'cancelada')`,
        [eventoId, siguienteRonda - 1]
      );
      if (Number(pendientes[0].cnt) > 0) {
        throw Errors.badRequest(
          `No se puede usar ganadores vs perdedores: la ronda ${siguienteRonda - 1} tiene peleas sin finalizar`
        );
      }
    }

    // Get available aves (not yet fought in this round concept: disponible state)
    const { rows: aves } = await db.query(
      `SELECT a.*, p.nombre AS partido_nombre, p.numero_partido, p.puntos AS partido_puntos,
              p.es_comodin AS partido_comodin, p.estado AS partido_estado
       FROM aves_derby a
       JOIN partidos_derby p ON p.id = a.partido_id
       WHERE a.evento_id = $1 AND a.estado = 'disponible' AND a.ronda_asignada IS NULL AND p.estado = 'activo'
       ORDER BY a.peso ASC`,
      [eventoId]
    );

    if (aves.length < 2) {
      throw Errors.badRequest('Se necesitan al menos 2 aves disponibles para el sorteo');
    }

    // Group aves by partido (one ave per partido per round)
    const porPartido = {};
    for (const ave of aves) {
      if (!porPartido[ave.partido_id]) {
        porPartido[ave.partido_id] = [];
      }
      porPartido[ave.partido_id].push(ave);
    }

    // Select one ave per partido (lightest available)
    let candidatos = [];
    for (const [partidoId, avesPartido] of Object.entries(porPartido)) {
      // Pick the first available ave (sorted by peso already)
      candidatos.push(avesPartido[0]);
    }

    // Shuffle for randomness
    for (let i = candidatos.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidatos[i], candidatos[j]] = [candidatos[j], candidatos[i]];
    }

    // Sort by weight for pairing
    candidatos.sort((a, b) => a.peso - b.peso);

    // If ganadores_vs_perdedores: separate by partido puntos
    if (ganadoresVsPerdedores && siguienteRonda > 1) {
      const ganadores = candidatos.filter(a => a.partido_puntos > 0);
      const perdedores = candidatos.filter(a => a.partido_puntos === 0);

      // Sort each group by weight
      ganadores.sort((a, b) => a.peso - b.peso);
      perdedores.sort((a, b) => a.peso - b.peso);

      // Try to pair ganadores vs perdedores by weight
      candidatos = [];
      const shorter = Math.min(ganadores.length, perdedores.length);
      for (let i = 0; i < shorter; i++) {
        candidatos.push(ganadores[i], perdedores[i]);
      }
      // Remaining unpaired go at the end
      const remaining = [
        ...ganadores.slice(shorter),
        ...perdedores.slice(shorter)
      ];
      remaining.sort((a, b) => a.peso - b.peso);
      candidatos.push(...remaining);
    }

    // Create round
    const { rows: rondaRows } = await db.query(
      `INSERT INTO rondas_derby (evento_id, numero_ronda, ganadores_vs_perdedores, formato)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [eventoId, siguienteRonda, ganadoresVsPerdedores, formato]
    );
    const ronda = rondaRows[0];

    // Pair candidates (take pairs from the sorted list)
    const peleas = [];
    const pareados = [];
    const usados = new Set();

    for (let i = 0; i < candidatos.length; i++) {
      if (usados.has(i)) continue;

      // Find best match (closest weight, different partido)
      let mejorJ = -1;
      let mejorDiff = Infinity;

      for (let j = i + 1; j < candidatos.length; j++) {
        if (usados.has(j)) continue;
        if (candidatos[j].partido_id === candidatos[i].partido_id) continue;

        const diff = Math.abs(candidatos[j].peso - candidatos[i].peso);
        if (diff < mejorDiff) {
          mejorDiff = diff;
          mejorJ = j;
        }
      }

      if (mejorJ === -1) continue; // No match found (same partido or solo)

      usados.add(i);
      usados.add(mejorJ);

      const aveA = candidatos[i];
      const aveB = candidatos[mejorJ];
      const diffPeso = Math.abs(aveA.peso - aveB.peso);

      // Determine navaja derecha if over margin
      let navajaDerecha = null;
      if (diffPeso > margenPeso) {
        navajaDerecha = aveA.peso > aveB.peso ? 'rojo' : 'verde';
      }

      pareados.push({
        rojo: aveA,
        verde: aveB,
        diff_peso: diffPeso,
        navaja_derecha: navajaDerecha
      });
    }

    // Get next pelea number for event
    const { rows: maxPelea } = await db.query(
      `SELECT COALESCE(MAX(numero_pelea), 0) AS max_num FROM peleas WHERE evento_id = $1`,
      [eventoId]
    );
    let numPelea = maxPelea[0].max_num;

    // Create peleas
    for (const par of pareados) {
      numPelea++;

      // Get usuario_id from partidos_derby (may be null for external partidos)
      const { rows: rojoP } = await db.query(`SELECT usuario_id FROM partidos_derby WHERE id = $1`, [par.rojo.partido_id]);
      const { rows: verdeP } = await db.query(`SELECT usuario_id FROM partidos_derby WHERE id = $1`, [par.verde.partido_id]);

      const { rows: pelea } = await db.query(
        `INSERT INTO peleas (
          evento_id, numero_pelea, ronda_id,
          partido_rojo_id, ave_roja_derby_id, anillo_rojo, peso_rojo, placa_rojo,
          partido_verde_id, ave_verde_derby_id, anillo_verde, peso_verde, placa_verde,
          partido_derby_rojo_id, partido_derby_verde_id,
          navaja_derecha_a, estado, formato_pelea
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'programada', $17)
        RETURNING *`,
        [
          eventoId, numPelea, ronda.id,
          rojoP[0]?.usuario_id || null, par.rojo.id, par.rojo.anillo, par.rojo.peso, par.rojo.partido_nombre,
          verdeP[0]?.usuario_id || null, par.verde.id, par.verde.anillo, par.verde.peso, par.verde.partido_nombre,
          par.rojo.partido_id, par.verde.partido_id,
          par.navaja_derecha, formato !== 'derby' ? formato : null
        ]
      );

      // Mark aves with ronda_asignada
      await db.query(
        `UPDATE aves_derby SET ronda_asignada = $1, updated_at = NOW() WHERE id = $2 OR id = $3`,
        [siguienteRonda, par.rojo.id, par.verde.id]
      );

      peleas.push({
        pelea: pelea[0],
        rojo: { partido: par.rojo.partido_nombre, peso: par.rojo.peso, anillo: par.rojo.anillo },
        verde: { partido: par.verde.partido_nombre, peso: par.verde.peso, anillo: par.verde.anillo },
        diff_peso: par.diff_peso,
        navaja_derecha: par.navaja_derecha
      });
    }

    // Check for unpaired (impar)
    const sinParear = candidatos.filter((_, i) => !usados.has(i));

    // Update total_peleas and advance pelea_actual to first fight of new round
    const primeraPeleaNuevaRonda = peleas.length > 0
      ? Math.min(...peleas.map(p => p.pelea.numero_pelea))
      : null;

    await db.query(
      `UPDATE eventos_palenque SET
        total_peleas = (SELECT COUNT(*) FROM peleas WHERE evento_id = $1),
        pelea_actual = COALESCE($2, pelea_actual),
        updated_at = NOW()
      WHERE id = $1`,
      [eventoId, primeraPeleaNuevaRonda]
    );

    res.json({
      success: true,
      data: {
        ronda,
        peleas,
        total_pareados: peleas.length,
        sin_parear: sinParear.map(a => ({
          ave_id: a.id,
          partido: a.partido_nombre,
          peso: a.peso,
          anillo: a.anillo
        })),
        mensaje: sinParear.length > 0
          ? `${sinParear.length} ave(s) sin pareja. Considera agregar un comodín.`
          : `Ronda ${siguienteRonda}: ${peleas.length} peleas generadas`
      }
    });
  })
);

/**
 * POST /api/v1/derby/:eventoId/comodin
 * Add a comodin partido to fill an odd spot
 */
router.post('/:eventoId/comodin',
  uuidParam('eventoId'),
  body('nombre').notEmpty().isLength({ max: 200 }).withMessage('Nombre requerido'),
  body('peso').notEmpty().isInt({ min: 500, max: 5000 }).withMessage('Peso requerido'),
  body('anillo').optional({ nullable: true }).isLength({ max: 50 }),
  body('ave_sin_pareja_id').notEmpty().isUUID().withMessage('ID del ave sin pareja requerido'),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;
    await verifyOperadorOrOrganizador(eventoId, req);

    const { nombre, peso, anillo, ave_sin_pareja_id } = req.body;

    // Verify the unpaired ave exists
    const { rows: aveRows } = await db.query(
      `SELECT a.*, p.nombre AS partido_nombre FROM aves_derby a
       JOIN partidos_derby p ON p.id = a.partido_id
       WHERE a.id = $1 AND a.evento_id = $2 AND a.estado = 'disponible'`,
      [ave_sin_pareja_id, eventoId]
    );
    if (aveRows.length === 0) throw Errors.notFound('Ave sin pareja');

    // Create comodin partido
    const { rows: maxP } = await db.query(
      `SELECT COALESCE(MAX(numero_partido), 0) + 1 AS n FROM partidos_derby WHERE evento_id = $1`,
      [eventoId]
    );

    const codigoComodin = generarCodigoAcceso();
    const { rows: partido } = await db.query(
      `INSERT INTO partidos_derby (evento_id, nombre, numero_partido, es_comodin, codigo_acceso)
       VALUES ($1, $2, $3, true, $4) RETURNING *`,
      [eventoId, nombre + ' (Comodín)', maxP[0].n, codigoComodin]
    );

    // Create comodin ave
    const { rows: ave } = await db.query(
      `INSERT INTO aves_derby (evento_id, partido_id, numero_ave, peso, anillo)
       VALUES ($1, $2, 1, $3, $4) RETURNING *`,
      [eventoId, partido[0].id, peso, anillo || null]
    );

    // Get current ronda
    const { rows: rondas } = await db.query(
      `SELECT * FROM rondas_derby WHERE evento_id = $1 ORDER BY numero_ronda DESC LIMIT 1`,
      [eventoId]
    );

    if (rondas.length === 0) throw Errors.badRequest('No hay ronda activa');

    const ronda = rondas[0];
    const aveOriginal = aveRows[0];
    const margenPeso = 80;
    const diffPeso = Math.abs(peso - aveOriginal.peso);
    let navajaDerecha = null;
    if (diffPeso > margenPeso) {
      navajaDerecha = peso > aveOriginal.peso ? 'verde' : 'rojo';
    }

    // Create pelea
    const { rows: maxPelea } = await db.query(
      `SELECT COALESCE(MAX(numero_pelea), 0) + 1 AS n FROM peleas WHERE evento_id = $1`,
      [eventoId]
    );

    // Get usuario_id for original partido
    const { rows: origP } = await db.query(`SELECT usuario_id FROM partidos_derby WHERE id = $1`, [aveOriginal.partido_id]);

    const { rows: pelea } = await db.query(
      `INSERT INTO peleas (
        evento_id, numero_pelea, ronda_id,
        partido_rojo_id, ave_roja_derby_id, anillo_rojo, peso_rojo, placa_rojo,
        ave_verde_derby_id, anillo_verde, peso_verde, placa_verde,
        navaja_derecha_a, es_comodin, estado
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, true, 'programada')
      RETURNING *`,
      [
        eventoId, maxPelea[0].n, ronda.id,
        origP[0]?.usuario_id || null, aveOriginal.id, aveOriginal.anillo, aveOriginal.peso, aveOriginal.partido_nombre,
        ave[0].id, anillo, peso, nombre + ' (Comodín)',
        navajaDerecha
      ]
    );

    // Update total_peleas
    await db.query(
      `UPDATE eventos_palenque SET total_peleas = (SELECT COUNT(*) FROM peleas WHERE evento_id = $1), updated_at = NOW() WHERE id = $1`,
      [eventoId]
    );

    res.status(201).json({
      success: true,
      data: {
        partido_comodin: partido[0],
        ave_comodin: ave[0],
        pelea: pelea[0],
        mensaje: `Comodín agregado. Pelea #${maxPelea[0].n} creada.`
      }
    });
  })
);

module.exports = router;
