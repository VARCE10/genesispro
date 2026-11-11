/** Personal de confianza: acceso delegado y limitado por evento. */
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const { body, param } = require('express-validator');
const router = express.Router();
const db = require('../config/database');
const { authenticateJWT } = require('../middleware/auth');
const { asyncHandler, Errors } = require('../middleware/errorHandler');
const { validateRequest } = require('../middleware/validator');

const pinLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { message: 'Demasiados intentos de PIN' } },
});

function newPin() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(12);
  return Array.from(bytes, b => alphabet[b % alphabet.length]).join('');
}

// Login delegado para el panel. El PIN no revela eventos ajenos: sólo se
// devuelven asignaciones activas del propietario de ese PIN.
router.post('/login-pin', pinLimiter, [body('pin').isLength({ min: 8, max: 32 }).trim()], validateRequest, asyncHandler(async (req, res) => {
  const pin = req.body.pin.trim();
  const { rows } = await db.query(
    `SELECT p.id, p.propietario_id, p.nombre, p.pin_hash,
            a.evento_id, a.puede_finanzas, a.puede_colaboradores, a.solo_lectura,
            e.nombre AS evento_nombre, e.codigo_acceso, e.estado AS evento_estado
       FROM personal_confianza p
       JOIN personal_confianza_eventos a ON a.personal_id = p.id AND a.activo = true
       JOIN eventos_palenque e ON e.id = a.evento_id AND e.deleted_at IS NULL
      WHERE p.activo = true
        AND e.estado IN ('programado','en_curso','pausado','finalizado')
      ORDER BY e.fecha DESC NULLS LAST`);
  let matched = null;
  for (const row of rows) {
    if (await bcrypt.compare(pin, row.pin_hash)) { matched = row; break; }
  }
  if (!matched) throw Errors.unauthorized('PIN inválido o inactivo');

  const token = jwt.sign({
    type: 'personal_confianza',
    personalId: matched.id,
    propietarioId: matched.propietario_id,
  }, process.env.JWT_SECRET, { expiresIn: '12h' });

  const assignments = rows.filter(r => r.id === matched.id).map(r => ({
    eventoId: r.evento_id,
    nombre: r.evento_nombre,
    codigo: r.codigo_acceso,
    estado: r.evento_estado,
    puedeFinanzas: r.puede_finanzas,
    puedeColaboradores: r.puede_colaboradores,
    soloLectura: r.solo_lectura || r.evento_estado === 'finalizado',
  }));
  res.json({ success: true, data: { token, personal: { id: matched.id, nombre: matched.nombre }, assignments } });
}));

// El empresario administra su lista. Nunca se permite que un delegado llame
// a estas rutas, aunque tenga un token válido.
router.use(authenticateJWT);
router.post('/', [body('nombre').trim().isLength({ min: 2, max: 120 })], validateRequest, asyncHandler(async (req, res) => {
  const { nombre } = req.body;
  const pin = newPin();
  const hash = await bcrypt.hash(pin, 12);
  const { rows: [personal] } = await db.query(
    `INSERT INTO personal_confianza (propietario_id, nombre, pin_hash)
     VALUES ($1,$2,$3) RETURNING id,nombre,activo,created_at`, [req.userId, nombre, hash]);
  res.status(201).json({ success: true, data: { ...personal, pin } });
}));

router.get('/', asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    `SELECT p.id,p.nombre,p.activo,p.created_at,
            COUNT(a.id)::int AS asignaciones
       FROM personal_confianza p
       LEFT JOIN personal_confianza_eventos a ON a.personal_id=p.id AND a.activo=true
      WHERE p.propietario_id=$1 GROUP BY p.id ORDER BY p.created_at DESC`, [req.userId]);
  res.json({ success: true, data: rows });
}));

router.post('/:personalId/asignaciones', [param('personalId').isUUID(), body('eventoId').isUUID(), body('puedeFinanzas').optional().isBoolean(), body('puedeColaboradores').optional().isBoolean()], validateRequest, asyncHandler(async (req, res) => {
  const { personalId } = req.params;
  const { eventoId, puedeFinanzas = false, puedeColaboradores = true } = req.body;
  const { rows: [p] } = await db.query('SELECT id FROM personal_confianza WHERE id=$1 AND propietario_id=$2 AND activo=true', [personalId, req.userId]);
  if (!p) throw Errors.notFound('Personal');
  const { rows: [evento] } = await db.query('SELECT id FROM eventos_palenque WHERE id=$1 AND organizador_id=$2 AND deleted_at IS NULL', [eventoId, req.userId]);
  if (!evento) throw Errors.notFound('Evento');
  const { rows: [assignment] } = await db.query(
    `INSERT INTO personal_confianza_eventos(personal_id,evento_id,puede_finanzas,puede_colaboradores,solo_lectura,activo)
     VALUES($1,$2,$3,$4,false,true)
     ON CONFLICT(personal_id,evento_id) DO UPDATE SET puede_finanzas=EXCLUDED.puede_finanzas,puede_colaboradores=EXCLUDED.puede_colaboradores,activo=true,solo_lectura=false,updated_at=NOW()
     RETURNING *`, [personalId, eventoId, puedeFinanzas, puedeColaboradores]);
  res.status(201).json({ success: true, data: assignment });
}));

router.patch('/:personalId/estado', [param('personalId').isUUID(), body('activo').isBoolean()], validateRequest, asyncHandler(async (req, res) => {
  const { rows: [p] } = await db.query('UPDATE personal_confianza SET activo=$1,updated_at=NOW() WHERE id=$2 AND propietario_id=$3 RETURNING id,activo', [req.body.activo, req.params.personalId, req.userId]);
  if (!p) throw Errors.notFound('Personal');
  res.json({ success: true, data: p });
}));

module.exports = router;
