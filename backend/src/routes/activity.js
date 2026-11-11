/**
 * Activity Tracking — registra acciones del usuario para informes del asistente.
 * Lightweight: fire-and-forget desde el mobile, sin bloquear la UX.
 */

const express = require('express');
const router = express.Router();
const db = require('../config/database');
const logger = require('../config/logger');
const { authenticateJWT } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errorHandler');

// Acciones válidas (whitelist para evitar basura)
const VALID_ACTIONS = [
  'ver_ave', 'crear_ave', 'editar_ave', 'eliminar_ave',
  'ver_combates', 'registrar_combate',
  'ver_salud', 'registrar_vacuna', 'registrar_tratamiento', 'registrar_desparasitacion',
  'ver_finanzas', 'registrar_transaccion',
  'ver_alimentacion', 'crear_formula',
  'ver_evento', 'ver_streaming',
  'ver_calendario', 'ver_estadisticas',
  'ver_genealogia', 'ver_perfil', 'editar_perfil',
  'usar_asistente', 'ver_alertas',
  'subir_foto', 'ver_fotos',
  'abrir_app', 'ver_pantalla',
];

// POST /track — registrar una acción
router.post('/track', authenticateJWT, asyncHandler(async (req, res) => {
  const { accion, entidad, entidad_id, metadata } = req.body;
  const userId = req.userId;

  if (!accion || !VALID_ACTIONS.includes(accion)) {
    return res.status(400).json({ success: false, error: 'Accion invalida' });
  }

  // Insert non-blocking (no await needed for response, but we still await for error catching)
  await db.query(
    `INSERT INTO actividad_usuario (usuario_id, accion, entidad, entidad_id, metadata)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, accion, entidad || null, entidad_id || null, metadata ? JSON.stringify(metadata) : '{}']
  );

  res.json({ success: true });
}));

// GET /summary — resumen de actividad del usuario (usado por el asistente)
router.get('/summary', authenticateJWT, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const days = parseInt(req.query.days) || 7;

  // Acciones agrupadas por tipo en los últimos N días
  const { rows: byAction } = await db.query(`
    SELECT accion, COUNT(*)::int as total
    FROM actividad_usuario
    WHERE usuario_id = $1 AND created_at >= NOW() - INTERVAL '1 day' * $2
    GROUP BY accion
    ORDER BY total DESC
  `, [userId, days]);

  // Actividad por día
  const { rows: byDay } = await db.query(`
    SELECT DATE(created_at) as fecha, COUNT(*)::int as total
    FROM actividad_usuario
    WHERE usuario_id = $1 AND created_at >= NOW() - INTERVAL '1 day' * $2
    GROUP BY DATE(created_at)
    ORDER BY fecha DESC
  `, [userId, days]);

  // Aves más consultadas
  const { rows: topAves } = await db.query(`
    SELECT a.entidad_id, av.nombre, av.codigo_identidad, COUNT(*)::int as visitas
    FROM actividad_usuario a
    JOIN aves av ON a.entidad_id = av.id
    WHERE a.usuario_id = $1
      AND a.accion = 'ver_ave'
      AND a.created_at >= NOW() - INTERVAL '1 day' * $2
    GROUP BY a.entidad_id, av.nombre, av.codigo_identidad
    ORDER BY visitas DESC
    LIMIT 5
  `, [userId, days]);

  // Total acciones
  const totalActions = byAction.reduce((sum, r) => sum + r.total, 0);

  // Días activos
  const activeDays = byDay.length;

  res.json({
    success: true,
    data: {
      periodo_dias: days,
      total_acciones: totalActions,
      dias_activos: activeDays,
      por_accion: byAction,
      por_dia: byDay,
      aves_mas_consultadas: topAves,
    },
  });
}));

module.exports = router;
