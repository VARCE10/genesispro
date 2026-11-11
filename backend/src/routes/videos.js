'use strict';

/**
 * Videos Routes — catálogo de grabaciones de peleas
 */

const express = require('express');
const router = express.Router();
const { authenticateJWT } = require('../middleware/auth');
const { asyncHandler, Errors } = require('../middleware/errorHandler');
const { validateRequest: validate } = require('../middleware/validator');
const { param } = require('express-validator');
const db = require('../config/database');
const logger = require('../config/logger');

const uuidParam = (field) => param(field).isUUID().withMessage(`${field} invalido`);

// ============================================
// GET /videos/evento/:eventoId - List all recorded videos for an event
// ============================================
router.get('/evento/:eventoId',
  uuidParam('eventoId'),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;

    const { rows } = await db.query(
      `SELECT
        v.id, v.pelea_id, v.numero_pelea,
        v.partido_rojo_nombre, v.partido_verde_nombre,
        v.resultado, v.duracion_segundos,
        v.estado, v.stream_key, v.tamano_bytes,
        v.archivo_local, v.created_at
      FROM videos_peleas v
      WHERE v.evento_id = $1 AND v.estado IN ('listo', 'transferido')
      ORDER BY v.numero_pelea ASC`,
      [eventoId]
    );

    res.json({ success: true, data: rows });
  })
);

// ============================================
// GET /videos/:id - Get single video details
// ============================================
router.get('/:id',
  uuidParam('id'),
  validate,
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const { rows } = await db.query(
      `SELECT
        v.*, e.nombre AS evento_nombre, e.codigo_acceso
      FROM videos_peleas v
      JOIN eventos_palenque e ON e.id = v.evento_id
      WHERE v.id = $1`,
      [id]
    );
    if (rows.length === 0) throw Errors.notFound('Video');

    res.json({ success: true, data: rows[0] });
  })
);

// ============================================
// GET /videos/evento/:eventoId/resumen - Summary stats
// ============================================
router.get('/evento/:eventoId/resumen',
  uuidParam('eventoId'),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;

    const { rows: [stats] } = await db.query(
      `SELECT
        COUNT(*) AS total_videos,
        COUNT(*) FILTER (WHERE estado = 'listo') AS listos,
        COUNT(*) FILTER (WHERE estado = 'transferido') AS transferidos,
        COUNT(*) FILTER (WHERE estado = 'grabando') AS grabando,
        COALESCE(SUM(tamano_bytes), 0) AS tamano_total
      FROM videos_peleas
      WHERE evento_id = $1`,
      [eventoId]
    );

    res.json({ success: true, data: stats });
  })
);

module.exports = router;
