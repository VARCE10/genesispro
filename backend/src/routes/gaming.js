'use strict';

/**
 * Gaming Routes — sistema de apuestas palenquelive.vip
 * Empresarios crean apostadores, emiten puntos, apostadores apuestan en peleas.
 */

const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { asyncHandler, Errors } = require('../middleware/errorHandler');
const { validateRequest: validate } = require('../middleware/validator');
const { body } = require('express-validator');
const db = require('../config/database');
const logger = require('../config/logger');

const JWT_SECRET = process.env.JWT_SECRET || 'genesis_jwt_secret';

// ── Auth middleware for gaming tokens ──
function authGaming(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return res.status(401).json({ success: false, error: 'No autorizado' });
  try {
    const decoded = jwt.verify(auth.split(' ')[1], JWT_SECRET);
    if (!decoded.gaming) return res.status(401).json({ success: false, error: 'Token inválido' });
    req.gaming = decoded;
    next();
  } catch {
    return res.status(401).json({ success: false, error: 'Token expirado' });
  }
}

function requireEmpresario(req, res, next) {
  if (req.gaming.tipo !== 'empresario') return res.status(403).json({ success: false, error: 'Solo empresarios' });
  next();
}

// ── Helper: generate unique code ──
async function generateCode(prefix, length, table, column) {
  for (let i = 0; i < 20; i++) {
    const num = crypto.randomInt(10 ** (length - 1), 10 ** length);
    const code = prefix ? `${prefix}-${num}` : String(num);
    const { rows } = await db.query(`SELECT 1 FROM ${table} WHERE ${column} = $1`, [code]);
    if (rows.length === 0) return code;
  }
  throw new Error('No se pudo generar código único');
}

// ============================================
// POST /gaming/login — Login empresario o apostador
// ============================================
router.post('/login',
  body('codigo').trim().notEmpty(),
  validate,
  asyncHandler(async (req, res) => {
    const { codigo, password } = req.body;

    // Check if empresario
    if (codigo.toUpperCase().startsWith('EMP')) {
      if (!password) throw Errors.validationError('Contraseña requerida');
      const { rows } = await db.query(
        `SELECT id, apodo, codigo, password_hash, activo FROM empresarios_gaming WHERE UPPER(codigo) = $1`,
        [codigo.toUpperCase()]
      );
      if (!rows.length) throw Errors.notFound('Código no encontrado');
      const emp = rows[0];
      if (!emp.activo) throw Errors.validationError('Cuenta desactivada');
      const valid = await bcrypt.compare(password, emp.password_hash);
      if (!valid) throw Errors.validationError('Contraseña incorrecta');

      const { rows: [empFull] } = await db.query(`SELECT saldo_puntos FROM empresarios_gaming WHERE id = $1`, [emp.id]);
      const token = jwt.sign({ gaming: true, tipo: 'empresario', id: emp.id, apodo: emp.apodo }, JWT_SECRET, { expiresIn: '24h' });
      return res.json({ success: true, data: { tipo: 'empresario', token, apodo: emp.apodo, id: emp.id, saldo: empFull.saldo_puntos } });
    }

    // Apostador login (just code, no password)
    const { rows } = await db.query(
      `SELECT a.id, a.apodo, a.codigo, a.saldo_puntos, a.activo, a.empresario_id,
              e.apodo AS empresario_apodo
       FROM apostadores_gaming a
       JOIN empresarios_gaming e ON e.id = a.empresario_id
       WHERE a.codigo = $1`,
      [codigo]
    );
    if (!rows.length) throw Errors.notFound('Código no encontrado');
    const apo = rows[0];
    if (!apo.activo) throw Errors.validationError('Cuenta desactivada');

    const token = jwt.sign({ gaming: true, tipo: 'apostador', id: apo.id, empresario_id: apo.empresario_id, apodo: apo.apodo }, JWT_SECRET, { expiresIn: '12h' });
    return res.json({ success: true, data: { tipo: 'apostador', token, apodo: apo.apodo, id: apo.id, saldo: apo.saldo_puntos } });
  })
);

// ============================================
// POST /gaming/empresarios — Crear empresario (admin only)
// ============================================
router.post('/empresarios',
  body('apodo').trim().notEmpty().isLength({ min: 2, max: 50 }),
  validate,
  asyncHandler(async (req, res) => {
    // Admin auth (JWT from GenesisPro)
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));
    if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') throw Errors.validationError('Solo admin');

    const { apodo } = req.body;
    const codigo = await generateCode('EMP', 4, 'empresarios_gaming', 'codigo');
    const rawPassword = crypto.randomBytes(4).toString('hex'); // 8-char password
    const password_hash = await bcrypt.hash(rawPassword, 10);

    const { rows } = await db.query(
      `INSERT INTO empresarios_gaming (apodo, codigo, password_hash)
       VALUES ($1, $2, $3) RETURNING id, apodo, codigo`,
      [apodo, codigo, password_hash]
    );

    logger.info(`[gaming] Empresario creado: ${codigo} (${apodo})`);
    res.json({ success: true, data: { ...rows[0], password: rawPassword } });
  })
);

// ============================================
// POST /gaming/empresarios/:id/acreditar — Admin acredita puntos al empresario
// ============================================
router.post('/empresarios/:id/acreditar',
  body('monto').isFloat({ gt: 0 }),
  body('tipo').isIn(['acreditar', 'debitar']),
  validate,
  asyncHandler(async (req, res) => {
    // Admin auth (JWT from GenesisPro)
    const { authenticateJWT } = require('../middleware/auth');
    const authCheck = new Promise((resolve, reject) => {
      authenticateJWT(req, res, (err) => err ? reject(err) : resolve());
    });
    await authCheck;
    if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') throw Errors.validationError('Solo admin');

    const { id } = req.params;
    const { monto, tipo, descripcion } = req.body;

    await db.query('BEGIN');
    try {
      const { rows: [emp] } = await db.query(
        `SELECT id, apodo, saldo_puntos FROM empresarios_gaming WHERE id = $1 FOR UPDATE`, [id]
      );
      if (!emp) { await db.query('ROLLBACK'); throw Errors.notFound('Empresario no encontrado'); }

      let nuevoSaldo;
      if (tipo === 'acreditar') {
        nuevoSaldo = parseFloat(emp.saldo_puntos) + monto;
      } else {
        if (parseFloat(emp.saldo_puntos) < monto) { await db.query('ROLLBACK'); throw Errors.validationError('Saldo insuficiente del empresario'); }
        nuevoSaldo = parseFloat(emp.saldo_puntos) - monto;
      }

      await db.query(`UPDATE empresarios_gaming SET saldo_puntos = $1, updated_at = NOW() WHERE id = $2`, [nuevoSaldo, id]);
      await db.query(
        `INSERT INTO movimientos_gaming (empresario_id, tipo, monto, saldo_despues, descripcion)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, tipo === 'acreditar' ? 'acreditar_admin' : 'debitar_admin', monto, nuevoSaldo, descripcion || 'Operación admin']
      );
      await db.query('COMMIT');

      logger.info(`[gaming] Admin ${tipo} ${monto} puntos a empresario ${emp.apodo} (nuevo saldo: ${nuevoSaldo})`);
      res.json({ success: true, data: { saldo: nuevoSaldo, apodo: emp.apodo } });
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    }
  })
);

// ============================================
// GET /gaming/empresarios — Listar empresarios (admin)
// ============================================
router.get('/empresarios',
  asyncHandler(async (req, res) => {
    const { rows } = await db.query(
      `SELECT id, apodo, codigo, saldo_puntos, activo, created_at,
        (SELECT COUNT(*) FROM apostadores_gaming WHERE empresario_id = e.id) AS total_apostadores
       FROM empresarios_gaming e ORDER BY created_at DESC`
    );
    res.json({ success: true, data: rows });
  })
);

// ============================================
// GET /gaming/apostadores — Listar apostadores del empresario
// ============================================
router.get('/apostadores',
  authGaming, requireEmpresario,
  asyncHandler(async (req, res) => {
    const { rows } = await db.query(
      `SELECT id, apodo, codigo, saldo_puntos, activo, created_at
       FROM apostadores_gaming WHERE empresario_id = $1 ORDER BY created_at DESC`,
      [req.gaming.id]
    );
    res.json({ success: true, data: rows });
  })
);

// ============================================
// POST /gaming/apostadores — Crear apostador
// ============================================
router.post('/apostadores',
  authGaming, requireEmpresario,
  body('apodo').trim().notEmpty().isLength({ min: 2, max: 50 }),
  validate,
  asyncHandler(async (req, res) => {
    const { apodo } = req.body;
    const codigo = await generateCode('', 6, 'apostadores_gaming', 'codigo');

    const { rows } = await db.query(
      `INSERT INTO apostadores_gaming (empresario_id, apodo, codigo)
       VALUES ($1, $2, $3) RETURNING id, apodo, codigo, saldo_puntos`,
      [req.gaming.id, apodo, codigo]
    );

    logger.info(`[gaming] Apostador creado: ${codigo} (${apodo}) por empresario ${req.gaming.apodo}`);
    res.json({ success: true, data: rows[0] });
  })
);

// ============================================
// DELETE /gaming/apostadores/:id — Eliminar apostador
// ============================================
router.delete('/apostadores/:id',
  authGaming, requireEmpresario,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    await db.query('BEGIN');
    try {
      const { rows: [apo] } = await db.query(
        `SELECT id, apodo, saldo_puntos FROM apostadores_gaming WHERE id = $1 AND empresario_id = $2 FOR UPDATE`,
        [id, req.gaming.id]
      );
      if (!apo) { await db.query('ROLLBACK'); throw Errors.notFound('Apostador no encontrado'); }

      // Return remaining balance to empresario
      const saldo = parseFloat(apo.saldo_puntos);
      if (saldo > 0) {
        await db.query(`UPDATE empresarios_gaming SET saldo_puntos = saldo_puntos + $1, updated_at = NOW() WHERE id = $2`, [saldo, req.gaming.id]);
      }

      await db.query(`DELETE FROM apostadores_gaming WHERE id = $1`, [id]);
      await db.query('COMMIT');

      logger.info(`[gaming] Apostador eliminado: ${apo.apodo} (saldo devuelto: ${saldo}) por empresario ${req.gaming.apodo}`);
      res.json({ success: true, data: { apodo: apo.apodo, saldo_devuelto: saldo } });
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    }
  })
);

// ============================================
// POST /gaming/movimientos — Emitir o retirar puntos
// ============================================
router.post('/movimientos',
  authGaming, requireEmpresario,
  body('apostador_id').isUUID(),
  body('tipo').isIn(['emision', 'retiro']),
  body('monto').isFloat({ gt: 0 }),
  validate,
  asyncHandler(async (req, res) => {
    const { apostador_id, tipo, monto, descripcion } = req.body;

    try {
      await db.query('BEGIN');

      // Lock empresario + apostador rows
      const { rows: [emp] } = await db.query(
        `SELECT saldo_puntos FROM empresarios_gaming WHERE id = $1 FOR UPDATE`,
        [req.gaming.id]
      );
      const { rows: [apo] } = await db.query(
        `SELECT id, saldo_puntos FROM apostadores_gaming WHERE id = $1 AND empresario_id = $2 FOR UPDATE`,
        [apostador_id, req.gaming.id]
      );
      if (!apo) { await db.query('ROLLBACK'); throw Errors.notFound('Apostador no encontrado'); }

      const empSaldo = parseFloat(emp.saldo_puntos);
      const apoSaldo = parseFloat(apo.saldo_puntos);
      let nuevoSaldoApo, nuevoSaldoEmp;

      if (tipo === 'emision') {
        // Empresario must have enough balance to emit
        if (empSaldo < monto) { await db.query('ROLLBACK'); throw Errors.validationError('Saldo insuficiente. Tu saldo: ' + empSaldo); }
        nuevoSaldoApo = apoSaldo + monto;
        nuevoSaldoEmp = empSaldo - monto;
      } else {
        // Retiro: take from apostador, return to empresario
        if (apoSaldo < monto) { await db.query('ROLLBACK'); throw Errors.validationError('El usuario no tiene suficiente saldo'); }
        nuevoSaldoApo = apoSaldo - monto;
        nuevoSaldoEmp = empSaldo + monto;
      }

      await db.query(`UPDATE empresarios_gaming SET saldo_puntos = $1, updated_at = NOW() WHERE id = $2`, [nuevoSaldoEmp, req.gaming.id]);
      await db.query(`UPDATE apostadores_gaming SET saldo_puntos = $1, updated_at = NOW() WHERE id = $2`, [nuevoSaldoApo, apostador_id]);
      await db.query(
        `INSERT INTO movimientos_gaming (apostador_id, empresario_id, tipo, monto, saldo_despues, descripcion)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [apostador_id, req.gaming.id, tipo, monto, nuevoSaldoApo, descripcion || null]
      );
      await db.query('COMMIT');

      logger.info(`[gaming] ${tipo} ${monto} → apostador ${apostador_id} (emp saldo: ${nuevoSaldoEmp})`);
      res.json({ success: true, data: { saldo_apostador: nuevoSaldoApo, saldo_empresario: nuevoSaldoEmp } });
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    }
  })
);

// ============================================
// GET /gaming/movimientos — Listar movimientos del empresario
// ============================================
router.get('/movimientos',
  authGaming, requireEmpresario,
  asyncHandler(async (req, res) => {
    const { rows } = await db.query(
      `SELECT m.id, m.tipo, m.monto, m.saldo_despues, m.descripcion, m.created_at,
              a.apodo, a.codigo
       FROM movimientos_gaming m
       LEFT JOIN apostadores_gaming a ON a.id = m.apostador_id
       WHERE m.empresario_id = $1
       ORDER BY m.created_at DESC LIMIT 100`,
      [req.gaming.id]
    );
    res.json({ success: true, data: rows });
  })
);

// ============================================
// GET /gaming/mi-cuenta — Info del apostador + peleas activas
// ============================================
router.get('/mi-cuenta',
  authGaming,
  asyncHandler(async (req, res) => {
    if (req.gaming.tipo !== 'apostador') throw Errors.validationError('Solo apostadores');

    const { rows: [cuenta] } = await db.query(
      `SELECT saldo_puntos, apodo FROM apostadores_gaming WHERE id = $1`,
      [req.gaming.id]
    );

    // Find active event for this empresario's fights
    const { rows: peleas } = await db.query(
      `SELECT p.id, p.numero_pelea, p.placa_verde, p.placa_rojo, p.peso_verde, p.peso_rojo, p.estado
       FROM peleas p
       JOIN eventos_palenque e ON e.id = p.evento_id AND e.estado = 'en_curso'
       WHERE p.estado = 'en_curso'
       ORDER BY p.numero_pelea`
    );

    const { rows: apuestas } = await db.query(
      `SELECT ag.id, ag.pelea_id, ag.eleccion, ag.monto, ag.estado, ag.ganancia,
              p.numero_pelea,
              pg.total_verde, pg.total_rojo, pg.comision_pct, pg.comision_total, pg.resultado AS pool_resultado
       FROM apuestas_gaming ag
       JOIN peleas p ON p.id = ag.pelea_id
       LEFT JOIN pools_gaming pg ON pg.pelea_id = ag.pelea_id
       WHERE ag.apostador_id = $1
       ORDER BY ag.created_at DESC LIMIT 30`,
      [req.gaming.id]
    );

    res.json({ success: true, data: {
      saldo_puntos: cuenta.saldo_puntos,
      apodo: cuenta.apodo,
      peleas_activas: peleas,
      mis_apuestas: apuestas
    }});
  })
);

// ============================================
// POST /gaming/apostar — Apostador coloca apuesta
// ============================================
router.post('/apostar',
  authGaming,
  body('pelea_id').isUUID(),
  body('eleccion').isIn(['rojo', 'verde']),
  body('monto').isFloat({ gt: 0 }),
  validate,
  asyncHandler(async (req, res) => {
    if (req.gaming.tipo !== 'apostador') throw Errors.validationError('Solo apostadores');
    const { pelea_id, eleccion, monto } = req.body;

    try {
      await db.query('BEGIN');

      // Verify pelea is active AND pool is open
      const { rows: [pelea] } = await db.query(
        `SELECT id, evento_id, estado FROM peleas WHERE id = $1`, [pelea_id]
      );
      if (!pelea) { await db.query('ROLLBACK'); throw Errors.validationError('Pelea no encontrada'); }

      const { rows: [pool] } = await db.query(
        `SELECT estado FROM pools_gaming WHERE pelea_id = $1`, [pelea_id]
      );
      if (!pool || pool.estado !== 'abierta') { await db.query('ROLLBACK'); throw Errors.validationError('Las apuestas están cerradas para esta pelea'); }

      // Deduct from balance
      const { rows: [apo] } = await db.query(
        `SELECT saldo_puntos FROM apostadores_gaming WHERE id = $1 FOR UPDATE`, [req.gaming.id]
      );
      if (parseFloat(apo.saldo_puntos) < monto) { await db.query('ROLLBACK'); throw Errors.validationError('Saldo insuficiente'); }

      const nuevoSaldo = parseFloat(apo.saldo_puntos) - monto;
      await db.query(`UPDATE apostadores_gaming SET saldo_puntos = $1, updated_at = NOW() WHERE id = $2`, [nuevoSaldo, req.gaming.id]);

      await db.query(
        `INSERT INTO apuestas_gaming (apostador_id, empresario_id, pelea_id, evento_id, eleccion, monto)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [req.gaming.id, req.gaming.empresario_id, pelea_id, pelea.evento_id, eleccion, monto]
      );

      await db.query(
        `INSERT INTO movimientos_gaming (apostador_id, empresario_id, tipo, monto, saldo_despues, pelea_id, descripcion)
         VALUES ($1, $2, 'apuesta', $3, $4, $5, $6)`,
        [req.gaming.id, req.gaming.empresario_id, monto, nuevoSaldo, pelea_id, `Apuesta ${eleccion} pelea`]
      );

      // Update pool totals
      const col = eleccion === 'verde' ? 'total_verde' : 'total_rojo';
      await db.query(
        `UPDATE pools_gaming SET ${col} = ${col} + $1, apostadores_count = apostadores_count + 1 WHERE pelea_id = $2`,
        [monto, pelea_id]
      );

      await db.query('COMMIT');

      // Get updated pool for response
      const { rows: [poolData] } = await db.query(
        `SELECT total_verde, total_rojo, apostadores_count FROM pools_gaming WHERE pelea_id = $1`, [pelea_id]
      );

      logger.info(`[gaming] Apuesta: ${req.gaming.apodo} → ${monto} a ${eleccion} en pelea ${pelea_id}`);
      res.json({ success: true, data: { saldo: nuevoSaldo, pool: poolData } });
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    }
  })
);

// ============================================
// PUT /gaming/apuesta/:id — Ajustar monto de apuesta activa
// ============================================
router.put('/apuesta/:id',
  authGaming,
  body('nuevo_monto').isFloat({ gt: 0 }),
  validate,
  asyncHandler(async (req, res) => {
    if (req.gaming.tipo !== 'apostador') throw Errors.validationError('Solo apostadores');
    const { id } = req.params;
    const nuevoMonto = parseFloat(req.body.nuevo_monto);

    await db.query('BEGIN');
    try {
      const { rows: [apuesta] } = await db.query(
        `SELECT * FROM apuestas_gaming WHERE id = $1 AND apostador_id = $2 AND estado = 'activa'`, [id, req.gaming.id]
      );
      if (!apuesta) { await db.query('ROLLBACK'); throw Errors.validationError('Apuesta no encontrada'); }

      const { rows: [pool] } = await db.query(`SELECT estado FROM pools_gaming WHERE pelea_id = $1`, [apuesta.pelea_id]);
      if (!pool || pool.estado !== 'abierta') { await db.query('ROLLBACK'); throw Errors.validationError('Pool cerrada, no se puede ajustar'); }

      const montoAnterior = parseFloat(apuesta.monto);
      const diferencia = nuevoMonto - montoAnterior;

      if (diferencia > 0) {
        const { rows: [chk] } = await db.query(`SELECT saldo_puntos FROM apostadores_gaming WHERE id = $1 FOR UPDATE`, [req.gaming.id]);
        if (parseFloat(chk.saldo_puntos) < diferencia) { await db.query('ROLLBACK'); throw Errors.validationError('Saldo insuficiente'); }
      }

      // Ajustar saldo (restar si sube, sumar si baja)
      await db.query(`UPDATE apostadores_gaming SET saldo_puntos = saldo_puntos - $1, updated_at = NOW() WHERE id = $2`, [diferencia, req.gaming.id]);
      await db.query(`UPDATE apuestas_gaming SET monto = $1 WHERE id = $2`, [nuevoMonto, id]);

      const col = apuesta.eleccion === 'verde' ? 'total_verde' : 'total_rojo';
      await db.query(`UPDATE pools_gaming SET ${col} = ${col} + $1 WHERE pelea_id = $2`, [diferencia, apuesta.pelea_id]);

      const { rows: [apo] } = await db.query(`SELECT saldo_puntos FROM apostadores_gaming WHERE id = $1`, [req.gaming.id]);
      await db.query(
        `INSERT INTO movimientos_gaming (apostador_id, empresario_id, tipo, monto, saldo_despues, pelea_id, descripcion)
         VALUES ($1, $2, 'ajuste', $3, $4, $5, $6)`,
        [req.gaming.id, req.gaming.empresario_id, Math.abs(diferencia), apo.saldo_puntos, apuesta.pelea_id,
         `Ajuste apuesta: ${montoAnterior} → ${nuevoMonto}`]
      );

      await db.query('COMMIT');
      logger.info(`[gaming] Ajuste apuesta: ${req.gaming.apodo} ${montoAnterior} → ${nuevoMonto}`);
      res.json({ success: true, data: { saldo: parseFloat(apo.saldo_puntos) } });
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    }
  })
);

// ============================================
// GET /gaming/dashboard — Stats for empresario
// ============================================
router.get('/dashboard',
  authGaming, requireEmpresario,
  asyncHandler(async (req, res) => {
    const empId = req.gaming.id;
    const { rows: [stats] } = await db.query(
      `SELECT
        (SELECT saldo_puntos FROM empresarios_gaming WHERE id = $1) AS mi_saldo,
        (SELECT COUNT(*) FROM apostadores_gaming WHERE empresario_id = $1) AS total_usuarios,
        (SELECT COUNT(*) FROM apostadores_gaming WHERE empresario_id = $1 AND activo = true) AS usuarios_activos,
        (SELECT COALESCE(SUM(saldo_puntos), 0) FROM apostadores_gaming WHERE empresario_id = $1) AS puntos_distribuidos,
        (SELECT COALESCE(SUM(monto), 0) FROM movimientos_gaming WHERE empresario_id = $1 AND tipo = 'acreditar_admin') AS total_acreditado,
        (SELECT COUNT(*) FROM apuestas_gaming WHERE empresario_id = $1 AND estado = 'activa') AS apuestas_activas,
        (SELECT COALESCE(SUM(monto), 0) FROM apuestas_gaming WHERE empresario_id = $1 AND estado = 'activa') AS monto_en_juego,
        (SELECT COALESCE(SUM(comision_total), 0) FROM pools_gaming WHERE estado = 'resuelta') AS comision_total_evento`,
      [empId]
    );
    res.json({ success: true, data: stats });
  })
);

// ============================================
// PATCH /gaming/apostadores/:id/toggle — Activate/deactivate apostador
// ============================================
router.patch('/apostadores/:id/toggle',
  authGaming, requireEmpresario,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { rows } = await db.query(
      `UPDATE apostadores_gaming SET activo = NOT activo, updated_at = NOW()
       WHERE id = $1 AND empresario_id = $2 RETURNING id, apodo, activo`,
      [id, req.gaming.id]
    );
    if (!rows.length) throw Errors.notFound('Apostador no encontrado');
    res.json({ success: true, data: rows[0] });
  })
);

// ============================================
// GET /gaming/apuestas-activas — Active bets for empresario view
// ============================================
router.get('/apuestas-activas',
  authGaming, requireEmpresario,
  asyncHandler(async (req, res) => {
    const { rows } = await db.query(
      `SELECT ag.id, ag.eleccion, ag.monto, ag.estado, ag.created_at,
              a.apodo AS apostador_apodo, a.codigo AS apostador_codigo,
              p.numero_pelea, p.placa_verde, p.placa_rojo
       FROM apuestas_gaming ag
       JOIN apostadores_gaming a ON a.id = ag.apostador_id
       JOIN peleas p ON p.id = ag.pelea_id
       WHERE ag.empresario_id = $1 AND ag.estado = 'activa'
       ORDER BY ag.created_at DESC`,
      [req.gaming.id]
    );
    res.json({ success: true, data: rows });
  })
);

// ============================================
// GET /gaming/historial-apuestas — Resolved bets for empresario
// ============================================
router.get('/historial-apuestas',
  authGaming, requireEmpresario,
  asyncHandler(async (req, res) => {
    const { rows } = await db.query(
      `SELECT ag.id, ag.eleccion, ag.monto, ag.estado, ag.ganancia, ag.created_at, ag.resolved_at,
              a.apodo AS apostador_apodo, a.codigo AS apostador_codigo,
              p.numero_pelea, p.placa_verde, p.placa_rojo
       FROM apuestas_gaming ag
       JOIN apostadores_gaming a ON a.id = ag.apostador_id
       JOIN peleas p ON p.id = ag.pelea_id
       WHERE ag.empresario_id = $1 AND ag.estado != 'activa'
       ORDER BY ag.resolved_at DESC LIMIT 200`,
      [req.gaming.id]
    );
    res.json({ success: true, data: rows });
  })
);

// ============================================
// POST /gaming/pool/abrir — Open betting for a fight
// ============================================
router.post('/pool/abrir',
  body('pelea_id').isUUID(),
  validate,
  asyncHandler(async (req, res) => {
    // Admin auth
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));

    const { pelea_id, comision_pct } = req.body;

    const { rows: [pelea] } = await db.query(
      `SELECT id, evento_id, numero_pelea, placa_verde, placa_rojo, peso_verde, peso_rojo, anillo_verde, anillo_rojo
       FROM peleas WHERE id = $1`, [pelea_id]
    );
    if (!pelea) throw Errors.notFound('Pelea no encontrada');

    // Upsert pool
    const { rows: [pool] } = await db.query(
      `INSERT INTO pools_gaming (pelea_id, evento_id, estado, comision_pct, opened_at)
       VALUES ($1, $2, 'abierta', $3, NOW())
       ON CONFLICT (pelea_id) DO UPDATE SET
         estado = 'abierta', opened_at = NOW(), closed_at = NULL, resolved_at = NULL,
         resultado = NULL, comision_total = 0, pool_neto = 0
       RETURNING *`,
      [pelea_id, pelea.evento_id, comision_pct || 10]
    );

    logger.info(`[gaming] Pool ABIERTA para pelea ${pelea.numero_pelea}`);
    res.json({ success: true, data: { pool, pelea } });
  })
);

// ============================================
// POST /gaming/pool/cerrar — Close betting (no more bets)
// ============================================
router.post('/pool/cerrar',
  body('pelea_id').isUUID(),
  validate,
  asyncHandler(async (req, res) => {
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));

    const { pelea_id } = req.body;

    const { rows: [pool] } = await db.query(
      `UPDATE pools_gaming SET estado = 'cerrada', closed_at = NOW()
       WHERE pelea_id = $1 AND estado = 'abierta' RETURNING *`,
      [pelea_id]
    );
    if (!pool) throw Errors.badRequest('No hay pool abierta para esta pelea');

    logger.info(`[gaming] Pool CERRADA para pelea_id ${pelea_id} — Verde: ${pool.total_verde}, Rojo: ${pool.total_rojo}`);
    res.json({ success: true, data: pool });
  })
);

// ============================================
// POST /gaming/pool/resolver — Resolve bets (parimutuel payout)
// ============================================
router.post('/pool/resolver',
  body('pelea_id').isUUID(),
  body('resultado').isIn(['rojo', 'verde', 'tabla', 'empate', 'cancelada']),
  validate,
  asyncHandler(async (req, res) => {
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));

    const { pelea_id, resultado } = req.body;

    const resolveResult = await resolverPool(pelea_id, resultado);
    res.json({ success: true, data: resolveResult });
  })
);

// ── Core resolver function (used by endpoint AND by peleas.js integration) ──
async function resolverPool(peleaId, resultado) {
  const { rows: [pool] } = await db.query(
    `SELECT * FROM pools_gaming WHERE pelea_id = $1`, [peleaId]
  );
  if (!pool) return { message: 'No hay pool para esta pelea', skipped: true };
  if (pool.estado === 'resuelta') return { message: 'Pool ya resuelta', skipped: true };

  await db.query('BEGIN');
  try {
    const totalPool = parseFloat(pool.total_verde) + parseFloat(pool.total_rojo);

    if (totalPool === 0) {
      await db.query(
        `UPDATE pools_gaming SET estado = 'resuelta', resultado = $1, resolved_at = NOW() WHERE id = $2`,
        [resultado, pool.id]
      );
      await db.query('COMMIT');
      return { message: 'Pool vacia, nada que resolver', total: 0 };
    }

    // Tabla/empate/cancelada → devolver todo
    if (resultado === 'tabla' || resultado === 'empate' || resultado === 'cancelada') {
      const { rows: apuestas } = await db.query(
        `SELECT id, apostador_id, monto FROM apuestas_gaming WHERE pelea_id = $1 AND estado = 'activa'`,
        [peleaId]
      );

      for (const ap of apuestas) {
        const monto = parseFloat(ap.monto);
        await db.query(
          `UPDATE apostadores_gaming SET saldo_puntos = saldo_puntos + $1, updated_at = NOW() WHERE id = $2`,
          [monto, ap.apostador_id]
        );
        await db.query(
          `UPDATE apuestas_gaming SET estado = 'devuelta', ganancia = 0, resolved_at = NOW() WHERE id = $1`,
          [ap.id]
        );
        // Get updated balance for movimiento
        const { rows: [apo] } = await db.query(`SELECT saldo_puntos FROM apostadores_gaming WHERE id = $1`, [ap.apostador_id]);
        await db.query(
          `INSERT INTO movimientos_gaming (apostador_id, empresario_id, tipo, monto, saldo_despues, pelea_id, descripcion)
           VALUES ($1, (SELECT empresario_id FROM apostadores_gaming WHERE id = $1), 'devolucion', $2, $3, $4, 'Pelea cancelada/tabla')`,
          [ap.apostador_id, monto, apo.saldo_puntos, peleaId]
        );
      }

      await db.query(
        `UPDATE pools_gaming SET estado = 'resuelta', resultado = $1, resolved_at = NOW() WHERE id = $2`,
        [resultado, pool.id]
      );
      await db.query('COMMIT');

      logger.info(`[gaming] Pool DEVUELTA (${resultado}) — ${apuestas.length} apuestas, total: ${totalPool}`);
      return { resultado, devueltas: apuestas.length, total: totalPool };
    }

    // Verde o Rojo gana → apuestas pareadas (matched bets)
    // El pool se ajusta al lado menor — excedente se devuelve proporcional
    const comisionPct = parseFloat(pool.comision_pct) / 100;
    const totalVerde = parseFloat(pool.total_verde);
    const totalRojo = parseFloat(pool.total_rojo);
    const pareado = Math.min(totalVerde, totalRojo); // monto pareado por lado
    const ladoExcedente = totalVerde > totalRojo ? 'verde' : totalRojo > totalVerde ? 'rojo' : null;
    const excedente = Math.abs(totalVerde - totalRojo);
    // Comision solo sobre la ganancia (el lado perdedor pareado), NO sobre el pool completo
    const comisionTotal = Math.floor(pareado * comisionPct * 100) / 100;

    // Get all active bets
    const { rows: apuestas } = await db.query(
      `SELECT id, apostador_id, empresario_id, eleccion, monto FROM apuestas_gaming WHERE pelea_id = $1 AND estado = 'activa'`,
      [peleaId]
    );

    let totalPagado = 0;
    let totalDevuelto = 0;
    let ganadores = 0;
    let perdedores = 0;

    // Calculate proportion each bettor participates (for excess refund)
    const totalLadoExcedente = ladoExcedente === 'verde' ? totalVerde : totalRojo;

    for (const ap of apuestas) {
      const monto = parseFloat(ap.monto);

      if (ap.eleccion === resultado) {
        // GANADOR
        if (ladoExcedente === resultado) {
          // Lado ganador tiene excedente — devolver excedente proporcional, ganar solo lo pareado
          const proporcion = monto / totalLadoExcedente;
          const montoExcedente = Math.floor(excedente * proporcion * 100) / 100;
          const montoPareado = monto - montoExcedente;
          const comisionParte = Math.floor(comisionTotal * (montoPareado / pareado) * 100) / 100;
          const pago = monto + montoPareado - comisionParte; // devuelve todo + gana pareado - comision de ganancia

          await db.query(
            `UPDATE apostadores_gaming SET saldo_puntos = saldo_puntos + $1, updated_at = NOW() WHERE id = $2`,
            [pago, ap.apostador_id]
          );
          const ganancia = pago - monto;
          await db.query(
            `UPDATE apuestas_gaming SET estado = 'ganada', ganancia = $1, resolved_at = NOW() WHERE id = $2`,
            [ganancia, ap.id]
          );
          const { rows: [apo] } = await db.query(`SELECT saldo_puntos FROM apostadores_gaming WHERE id = $1`, [ap.apostador_id]);
          await db.query(
            `INSERT INTO movimientos_gaming (apostador_id, empresario_id, tipo, monto, saldo_despues, pelea_id, descripcion)
             VALUES ($1, $2, 'ganancia', $3, $4, $5, $6)`,
            [ap.apostador_id, ap.empresario_id, pago, apo.saldo_puntos, peleaId,
             `Ganaste pelea — apostaste ${monto}, pareado ${montoPareado}, pago ${pago}`]
          );
          totalPagado += pago;
        } else {
          // Lado ganador no tiene excedente (o están pareados) — gana 1:1, comision solo de ganancia
          const comisionParte = Math.floor(comisionTotal * (monto / pareado) * 100) / 100;
          const pago = monto + monto - comisionParte; // apuesta devuelta + ganancia - comision de ganancia

          await db.query(
            `UPDATE apostadores_gaming SET saldo_puntos = saldo_puntos + $1, updated_at = NOW() WHERE id = $2`,
            [pago, ap.apostador_id]
          );
          const ganancia = pago - monto;
          await db.query(
            `UPDATE apuestas_gaming SET estado = 'ganada', ganancia = $1, resolved_at = NOW() WHERE id = $2`,
            [ganancia, ap.id]
          );
          const { rows: [apo] } = await db.query(`SELECT saldo_puntos FROM apostadores_gaming WHERE id = $1`, [ap.apostador_id]);
          await db.query(
            `INSERT INTO movimientos_gaming (apostador_id, empresario_id, tipo, monto, saldo_despues, pelea_id, descripcion)
             VALUES ($1, $2, 'ganancia', $3, $4, $5, $6)`,
            [ap.apostador_id, ap.empresario_id, pago, apo.saldo_puntos, peleaId,
             `Ganaste pelea — apostaste ${monto}, pago ${pago}`]
          );
          totalPagado += pago;
        }
        ganadores++;
      } else {
        // PERDEDOR en lado con excedente — devolver excedente proporcional
        if (ladoExcedente === ap.eleccion && excedente > 0) {
          const proporcion = monto / totalLadoExcedente;
          const devolucion = Math.floor(excedente * proporcion * 100) / 100;

          if (devolucion > 0) {
            await db.query(
              `UPDATE apostadores_gaming SET saldo_puntos = saldo_puntos + $1, updated_at = NOW() WHERE id = $2`,
              [devolucion, ap.apostador_id]
            );
            const { rows: [apo] } = await db.query(`SELECT saldo_puntos FROM apostadores_gaming WHERE id = $1`, [ap.apostador_id]);
            await db.query(
              `INSERT INTO movimientos_gaming (apostador_id, empresario_id, tipo, monto, saldo_despues, pelea_id, descripcion)
               VALUES ($1, $2, 'devolucion', $3, $4, $5, 'Excedente devuelto — pool no pareado')`,
              [ap.apostador_id, ap.empresario_id, devolucion, apo.saldo_puntos, peleaId]
            );
            totalDevuelto += devolucion;
          }
          await db.query(
            `UPDATE apuestas_gaming SET estado = 'perdida', ganancia = -${monto - devolucion}, resolved_at = NOW() WHERE id = $1`,
            [ap.id]
          );
        } else {
          // PERDEDOR sin excedente — pierde todo
          await db.query(
            `UPDATE apuestas_gaming SET estado = 'perdida', ganancia = -${monto}, resolved_at = NOW() WHERE id = $1`,
            [ap.id]
          );
        }
        perdedores++;
      }
    }

    // Update pool record — neto = ganancia del lado perdedor menos comision
    const poolNeto = pareado - comisionTotal;
    await db.query(
      `UPDATE pools_gaming SET
        estado = 'resuelta', resultado = $1, comision_total = $2,
        pool_neto = $3, resolved_at = NOW()
       WHERE id = $4`,
      [resultado, comisionTotal, poolNeto, pool.id]
    );

    await db.query('COMMIT');

    logger.info(`[gaming] Pool RESUELTA (pareada) — ${resultado} gana | Verde: ${totalVerde} | Rojo: ${totalRojo} | Pareado: ${pareado} | Excedente: ${excedente} devuelto | Comision: ${comisionTotal} | ${ganadores}W/${perdedores}L`);

    return {
      resultado,
      pool_total: totalPool,
      total_verde: totalVerde,
      total_rojo: totalRojo,
      pareado,
      excedente,
      excedente_devuelto: totalDevuelto,
      comision: comisionTotal,
      pool_neto: poolNeto,
      ganadores,
      perdedores,
      total_pagado: totalPagado
    };
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  }
}

// Export resolver for use in peleas.js
router.resolverPool = resolverPool;

// ── Admin auth helper (reusable) ──
async function adminAuth(req, res, next) {
  const { authenticateJWT } = require('../middleware/auth');
  await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));
  if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') throw Errors.validationError('Solo admin');
  next();
}

// ============================================
// POST /gaming/admin/login — Admin login via GenesisPro credentials
// ============================================
router.post('/admin/login',
  body('email').isEmail(),
  body('password').notEmpty(),
  validate,
  asyncHandler(async (req, res) => {
    const { email, password } = req.body;
    const { rows } = await db.query(
      `SELECT id, nombre, email, password_hash, rol FROM usuarios WHERE email = $1`,
      [email.toLowerCase()]
    );
    if (!rows.length) throw Errors.validationError('Credenciales incorrectas');
    const user = rows[0];
    if (user.rol !== 'admin' && user.rol !== 'superadmin') throw Errors.validationError('Solo admin');
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) throw Errors.validationError('Credenciales incorrectas');

    const token = jwt.sign({ userId: user.id, email: user.email, rol: user.rol }, JWT_SECRET, { expiresIn: '24h' });
    logger.info(`[gaming] Admin login: ${user.email}`);
    res.json({ success: true, data: { tipo: 'casa', token, nombre: user.nombre, email: user.email } });
  })
);

// ============================================
// GET /gaming/admin/dashboard — Global overview (LA CASA)
// ============================================
router.get('/admin/dashboard',
  asyncHandler(async (req, res) => {
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));
    if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') throw Errors.validationError('Solo admin');

    const { rows: [stats] } = await db.query(`
      SELECT
        (SELECT COUNT(*) FROM empresarios_gaming) AS total_empresarios,
        (SELECT COUNT(*) FROM empresarios_gaming WHERE activo = true) AS empresarios_activos,
        (SELECT COALESCE(SUM(saldo_puntos), 0) FROM empresarios_gaming) AS saldo_empresarios,
        (SELECT COUNT(*) FROM apostadores_gaming) AS total_apostadores,
        (SELECT COALESCE(SUM(saldo_puntos), 0) FROM apostadores_gaming) AS saldo_apostadores,
        (SELECT COALESCE(SUM(monto), 0) FROM movimientos_gaming WHERE tipo = 'acreditar_admin') AS total_acreditado,
        (SELECT COALESCE(SUM(monto), 0) FROM movimientos_gaming WHERE tipo = 'debitar_admin') AS total_debitado,
        (SELECT COALESCE(SUM(comision_total), 0) FROM pools_gaming WHERE estado = 'resuelta') AS comisiones_acumuladas,
        (SELECT COUNT(*) FROM pools_gaming WHERE estado = 'abierta') AS pools_abiertos,
        (SELECT COUNT(*) FROM pools_gaming WHERE estado = 'cerrada') AS pools_cerrados,
        (SELECT COUNT(*) FROM pools_gaming WHERE estado = 'resuelta') AS pools_resueltos,
        (SELECT COUNT(*) FROM apuestas_gaming WHERE estado = 'activa') AS apuestas_activas,
        (SELECT COALESCE(SUM(monto), 0) FROM apuestas_gaming WHERE estado = 'activa') AS monto_en_juego,
        (SELECT COALESCE(SUM(CASE WHEN estado = 'ganada' THEN ganancia ELSE 0 END), 0) FROM apuestas_gaming) AS total_pagado_ganancias
    `);
    res.json({ success: true, data: stats });
  })
);

// ============================================
// GET /gaming/admin/pools — All pools with fight info
// ============================================
router.get('/admin/pools',
  asyncHandler(async (req, res) => {
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));
    if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') throw Errors.validationError('Solo admin');

    const { rows } = await db.query(`
      SELECT pg.*, p.numero_pelea, p.placa_verde, p.placa_rojo, p.peso_verde, p.peso_rojo,
             p.anillo_verde, p.anillo_rojo, p.estado AS pelea_estado,
             (SELECT COUNT(*) FROM apuestas_gaming WHERE pelea_id = pg.pelea_id AND estado = 'activa') AS apuestas_count
      FROM pools_gaming pg
      JOIN peleas p ON p.id = pg.pelea_id
      ORDER BY pg.opened_at DESC NULLS LAST
    `);
    res.json({ success: true, data: rows });
  })
);

// ============================================
// GET /gaming/admin/all-apostadores — All apostadores across all empresarios
// ============================================
router.get('/admin/all-apostadores',
  asyncHandler(async (req, res) => {
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));
    if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') throw Errors.validationError('Solo admin');

    const { rows } = await db.query(`
      SELECT a.id, a.apodo, a.codigo, a.saldo_puntos, a.activo, a.created_at,
             e.apodo AS empresario_apodo, e.codigo AS empresario_codigo,
             (SELECT COUNT(*) FROM apuestas_gaming WHERE apostador_id = a.id AND estado = 'activa') AS apuestas_activas,
             (SELECT COALESCE(SUM(monto), 0) FROM apuestas_gaming WHERE apostador_id = a.id AND estado = 'activa') AS monto_en_juego
      FROM apostadores_gaming a
      JOIN empresarios_gaming e ON e.id = a.empresario_id
      ORDER BY a.created_at DESC
    `);
    res.json({ success: true, data: rows });
  })
);

// ============================================
// GET /gaming/admin/apuestas — All bets for current pools (live view)
// ============================================
router.get('/admin/apuestas',
  asyncHandler(async (req, res) => {
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));
    if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') throw Errors.validationError('Solo admin');

    const { rows } = await db.query(`
      SELECT ag.id, ag.eleccion, ag.monto, ag.estado, ag.ganancia, ag.created_at, ag.resolved_at,
             a.apodo AS apostador_apodo, a.codigo AS apostador_codigo,
             e.apodo AS empresario_apodo, e.codigo AS empresario_codigo,
             p.numero_pelea, p.placa_verde, p.placa_rojo,
             pg.estado AS pool_estado
      FROM apuestas_gaming ag
      JOIN apostadores_gaming a ON a.id = ag.apostador_id
      JOIN empresarios_gaming e ON e.id = ag.empresario_id
      JOIN peleas p ON p.id = ag.pelea_id
      LEFT JOIN pools_gaming pg ON pg.pelea_id = ag.pelea_id
      ORDER BY ag.created_at DESC
      LIMIT 300
    `);
    res.json({ success: true, data: rows });
  })
);

// ============================================
// GET /gaming/admin/peleas-disponibles — Fights available to open pools
// ============================================
router.get('/admin/peleas-disponibles',
  asyncHandler(async (req, res) => {
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));
    if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') throw Errors.validationError('Solo admin');

    const { rows } = await db.query(`
      SELECT p.id, p.numero_pelea, p.placa_verde, p.placa_rojo, p.peso_verde, p.peso_rojo,
             p.anillo_verde, p.anillo_rojo, p.estado, p.resultado,
             pg.estado AS pool_estado, pg.total_verde, pg.total_rojo, pg.apostadores_count,
             pg.resultado AS pool_resultado
      FROM peleas p
      JOIN eventos_palenque e ON e.id = p.evento_id AND e.estado = 'en_curso'
      LEFT JOIN pools_gaming pg ON pg.pelea_id = p.id
      ORDER BY p.numero_pelea ASC
    `);
    res.json({ success: true, data: rows });
  })
);

// ============================================
// POST /gaming/admin/reset-password/:id — Reset empresario password
// ============================================
router.post('/admin/reset-password/:id',
  asyncHandler(async (req, res) => {
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));
    if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') throw Errors.validationError('Solo admin');

    const { id } = req.params;
    const rawPassword = crypto.randomBytes(4).toString('hex');
    const password_hash = await bcrypt.hash(rawPassword, 10);

    const { rows } = await db.query(
      `UPDATE empresarios_gaming SET password_hash = $1, updated_at = NOW() WHERE id = $2 RETURNING apodo, codigo`,
      [password_hash, id]
    );
    if (!rows.length) throw Errors.notFound('Empresario no encontrado');

    logger.info(`[gaming] Password reset para empresario ${rows[0].codigo}`);
    res.json({ success: true, data: { apodo: rows[0].apodo, codigo: rows[0].codigo, password: rawPassword } });
  })
);

// ============================================
// POST /gaming/liquidar-apostadores — Empresario recoge puntos de todos sus apostadores
// ============================================
router.post('/liquidar-apostadores',
  authGaming, requireEmpresario,
  asyncHandler(async (req, res) => {
    await db.query('BEGIN');
    try {
      const { rows: apostadores } = await db.query(
        `SELECT id, apodo, saldo_puntos FROM apostadores_gaming
         WHERE empresario_id = $1 AND saldo_puntos > 0 FOR UPDATE`,
        [req.gaming.id]
      );

      let totalRecogido = 0;
      for (const a of apostadores) {
        const saldo = parseFloat(a.saldo_puntos);
        if (saldo <= 0) continue;

        // Check no active bets
        const { rows: [activas] } = await db.query(
          `SELECT COUNT(*) AS c FROM apuestas_gaming WHERE apostador_id = $1 AND estado = 'activa'`,
          [a.id]
        );
        if (parseInt(activas.c) > 0) continue; // skip if has active bets

        await db.query(`UPDATE apostadores_gaming SET saldo_puntos = 0, updated_at = NOW() WHERE id = $1`, [a.id]);
        await db.query(
          `INSERT INTO movimientos_gaming (apostador_id, empresario_id, tipo, monto, saldo_despues, descripcion)
           VALUES ($1, $2, 'retiro', $3, 0, 'Liquidacion empresario')`,
          [a.id, req.gaming.id, saldo]
        );
        totalRecogido += saldo;
      }

      if (totalRecogido > 0) {
        await db.query(
          `UPDATE empresarios_gaming SET saldo_puntos = saldo_puntos + $1, updated_at = NOW() WHERE id = $2`,
          [totalRecogido, req.gaming.id]
        );
        await db.query(
          `INSERT INTO movimientos_gaming (empresario_id, tipo, monto, saldo_despues, descripcion)
           VALUES ($1, 'liquidacion', $2, (SELECT saldo_puntos FROM empresarios_gaming WHERE id = $1), 'Liquidacion de apostadores')`,
          [req.gaming.id, totalRecogido]
        );
      }

      await db.query('COMMIT');
      const { rows: [emp] } = await db.query(`SELECT saldo_puntos FROM empresarios_gaming WHERE id = $1`, [req.gaming.id]);

      logger.info(`[gaming] Empresario ${req.gaming.apodo} liquido apostadores: ${totalRecogido} puntos recogidos`);
      res.json({ success: true, data: {
        recogido: totalRecogido,
        apostadores_liquidados: apostadores.filter(a => parseFloat(a.saldo_puntos) > 0).length,
        mi_saldo: emp.saldo_puntos
      }});
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    }
  })
);

// ============================================
// POST /gaming/admin/liquidar-empresario/:id — CASA recoge todo del empresario
// ============================================
router.post('/admin/liquidar-empresario/:id',
  asyncHandler(async (req, res) => {
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));
    if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') throw Errors.validationError('Solo admin');

    const { id } = req.params;

    await db.query('BEGIN');
    try {
      // 1. Liquidar apostadores del empresario
      const { rows: apostadores } = await db.query(
        `SELECT id, apodo, saldo_puntos FROM apostadores_gaming
         WHERE empresario_id = $1 AND saldo_puntos > 0 FOR UPDATE`,
        [id]
      );

      let totalDeApostadores = 0;
      let skipped = 0;
      for (const a of apostadores) {
        const saldo = parseFloat(a.saldo_puntos);
        if (saldo <= 0) continue;

        const { rows: [activas] } = await db.query(
          `SELECT COUNT(*) AS c FROM apuestas_gaming WHERE apostador_id = $1 AND estado = 'activa'`, [a.id]
        );
        if (parseInt(activas.c) > 0) { skipped++; continue; }

        await db.query(`UPDATE apostadores_gaming SET saldo_puntos = 0, updated_at = NOW() WHERE id = $1`, [a.id]);
        await db.query(
          `INSERT INTO movimientos_gaming (apostador_id, empresario_id, tipo, monto, saldo_despues, descripcion)
           VALUES ($1, $2, 'retiro', $3, 0, 'Liquidacion admin')`,
          [a.id, id, saldo]
        );
        totalDeApostadores += saldo;
      }

      // 2. Debitar todo del empresario
      const { rows: [emp] } = await db.query(
        `SELECT id, apodo, saldo_puntos FROM empresarios_gaming WHERE id = $1 FOR UPDATE`, [id]
      );
      if (!emp) { await db.query('ROLLBACK'); throw Errors.notFound('Empresario no encontrado'); }

      const saldoFinal = parseFloat(emp.saldo_puntos) + totalDeApostadores;

      if (saldoFinal > 0) {
        await db.query(
          `UPDATE empresarios_gaming SET saldo_puntos = 0, updated_at = NOW() WHERE id = $1`, [id]
        );
        await db.query(
          `INSERT INTO movimientos_gaming (empresario_id, tipo, monto, saldo_despues, descripcion)
           VALUES ($1, 'debitar_admin', $2, 0, 'Corte/liquidacion total por admin')`,
          [id, saldoFinal]
        );
      }

      await db.query('COMMIT');

      logger.info(`[gaming] Admin liquido empresario ${emp.apodo}: apostadores=${totalDeApostadores}, empresario=${emp.saldo_puntos}, total=${saldoFinal}`);
      res.json({ success: true, data: {
        apodo: emp.apodo,
        recogido_apostadores: totalDeApostadores,
        saldo_empresario: parseFloat(emp.saldo_puntos),
        total_liquidado: saldoFinal,
        apostadores_skipped: skipped
      }});
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    }
  })
);

// ============================================
// GET /gaming/admin/reporte-empresario/:id — P&L detallado
// ============================================
router.get('/admin/reporte-empresario/:id',
  asyncHandler(async (req, res) => {
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));
    if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') throw Errors.validationError('Solo admin');

    const { id } = req.params;

    const { rows: [emp] } = await db.query(
      `SELECT id, apodo, codigo, saldo_puntos, activo, created_at FROM empresarios_gaming WHERE id = $1`, [id]
    );
    if (!emp) throw Errors.notFound('Empresario no encontrado');

    const { rows: [movs] } = await db.query(`
      SELECT
        COALESCE(SUM(CASE WHEN tipo = 'acreditar_admin' THEN monto END), 0) AS total_acreditado,
        COALESCE(SUM(CASE WHEN tipo = 'debitar_admin' THEN monto END), 0) AS total_debitado,
        COALESCE(SUM(CASE WHEN tipo = 'emision' THEN monto END), 0) AS total_emitido,
        COALESCE(SUM(CASE WHEN tipo = 'retiro' THEN monto END), 0) AS total_retirado,
        COALESCE(SUM(CASE WHEN tipo = 'liquidacion' THEN monto END), 0) AS total_liquidacion
      FROM movimientos_gaming WHERE empresario_id = $1
    `, [id]);

    const { rows: [apuestas] } = await db.query(`
      SELECT
        COUNT(*) AS total_apuestas,
        COALESCE(SUM(monto), 0) AS monto_apostado,
        COUNT(CASE WHEN estado = 'ganada' THEN 1 END) AS ganadas,
        COUNT(CASE WHEN estado = 'perdida' THEN 1 END) AS perdidas,
        COUNT(CASE WHEN estado = 'devuelta' THEN 1 END) AS devueltas,
        COUNT(CASE WHEN estado = 'activa' THEN 1 END) AS activas,
        COALESCE(SUM(CASE WHEN estado = 'ganada' THEN ganancia END), 0) AS ganancias_netas,
        COALESCE(SUM(CASE WHEN estado = 'activa' THEN monto END), 0) AS monto_en_juego
      FROM apuestas_gaming WHERE empresario_id = $1
    `, [id]);

    const { rows: apostadores } = await db.query(
      `SELECT id, apodo, codigo, saldo_puntos, activo FROM apostadores_gaming WHERE empresario_id = $1 ORDER BY saldo_puntos DESC`,
      [id]
    );

    const saldoApostadores = apostadores.reduce((s, a) => s + parseFloat(a.saldo_puntos), 0);
    const circulante = parseFloat(emp.saldo_puntos) + saldoApostadores + parseFloat(apuestas.monto_en_juego);

    res.json({ success: true, data: {
      empresario: emp,
      movimientos: movs,
      apuestas,
      apostadores,
      resumen: {
        total_acreditado: parseFloat(movs.total_acreditado),
        total_debitado: parseFloat(movs.total_debitado),
        saldo_empresario: parseFloat(emp.saldo_puntos),
        saldo_apostadores: saldoApostadores,
        en_juego: parseFloat(apuestas.monto_en_juego),
        circulante,
        diferencia: parseFloat(movs.total_acreditado) - parseFloat(movs.total_debitado) - circulante
      }
    }});
  })
);

// ============================================
// GET /gaming/admin/reporte-detallado — All bets with apostador, pelea, comision detail
// ============================================
router.get('/admin/reporte-detallado',
  asyncHandler(async (req, res) => {
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));
    if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') throw Errors.validationError('Solo admin');

    const { rows: apuestas } = await db.query(`
      SELECT ag.id, ag.eleccion, ag.monto, ag.estado, ag.ganancia, ag.created_at, ag.resolved_at,
             a.apodo AS apostador_apodo, a.codigo AS apostador_codigo,
             e.apodo AS empresario_apodo, e.codigo AS empresario_codigo,
             p.numero_pelea, p.placa_verde, p.placa_rojo,
             pg.total_verde, pg.total_rojo, pg.comision_total, pg.comision_pct, pg.resultado AS pool_resultado
      FROM apuestas_gaming ag
      JOIN apostadores_gaming a ON a.id = ag.apostador_id
      JOIN empresarios_gaming e ON e.id = ag.empresario_id
      JOIN peleas p ON p.id = ag.pelea_id
      LEFT JOIN pools_gaming pg ON pg.pelea_id = ag.pelea_id
      ORDER BY p.numero_pelea ASC, ag.created_at ASC
    `);

    const { rows: [totales] } = await db.query(`
      SELECT
        COUNT(*) AS total_apuestas,
        COALESCE(SUM(monto), 0) AS volumen_apostado,
        COUNT(CASE WHEN estado = 'ganada' THEN 1 END) AS ganadas,
        COUNT(CASE WHEN estado = 'perdida' THEN 1 END) AS perdidas,
        COUNT(CASE WHEN estado = 'devuelta' THEN 1 END) AS devueltas,
        COUNT(CASE WHEN estado = 'activa' THEN 1 END) AS activas,
        COALESCE(SUM(CASE WHEN estado = 'ganada' THEN ganancia END), 0) AS ganancias_totales,
        COALESCE(SUM(CASE WHEN estado = 'perdida' THEN ABS(ganancia) END), 0) AS perdidas_totales
      FROM apuestas_gaming
    `);

    const { rows: [comisiones] } = await db.query(`
      SELECT COALESCE(SUM(comision_total), 0) AS comisiones_totales
      FROM pools_gaming WHERE estado = 'resuelta'
    `);

    res.json({ success: true, data: {
      apuestas,
      totales: { ...totales, comisiones_totales: parseFloat(comisiones.comisiones_totales) }
    }});
  })
);

// ============================================
// GET /gaming/reporte-empresario — Detailed report for empresario's own apostadores
// ============================================
router.get('/reporte-empresario',
  authGaming, requireEmpresario,
  asyncHandler(async (req, res) => {
    const { rows: apuestas } = await db.query(`
      SELECT ag.id, ag.eleccion, ag.monto, ag.estado, ag.ganancia, ag.created_at, ag.resolved_at,
             a.apodo AS apostador_apodo, a.codigo AS apostador_codigo,
             p.numero_pelea, p.placa_verde, p.placa_rojo,
             pg.total_verde, pg.total_rojo, pg.comision_total, pg.comision_pct, pg.resultado AS pool_resultado
      FROM apuestas_gaming ag
      JOIN apostadores_gaming a ON a.id = ag.apostador_id
      JOIN peleas p ON p.id = ag.pelea_id
      LEFT JOIN pools_gaming pg ON pg.pelea_id = ag.pelea_id
      WHERE ag.empresario_id = $1
      ORDER BY p.numero_pelea ASC, ag.created_at ASC
    `, [req.gaming.id]);

    const { rows: [totales] } = await db.query(`
      SELECT
        COUNT(*) AS total_apuestas,
        COALESCE(SUM(monto), 0) AS volumen_apostado,
        COUNT(CASE WHEN estado = 'ganada' THEN 1 END) AS ganadas,
        COUNT(CASE WHEN estado = 'perdida' THEN 1 END) AS perdidas,
        COUNT(CASE WHEN estado = 'devuelta' THEN 1 END) AS devueltas,
        COUNT(CASE WHEN estado = 'activa' THEN 1 END) AS activas,
        COALESCE(SUM(CASE WHEN estado = 'ganada' THEN ganancia END), 0) AS ganancias_totales,
        COALESCE(SUM(CASE WHEN estado = 'perdida' THEN ABS(ganancia) END), 0) AS perdidas_totales
      FROM apuestas_gaming WHERE empresario_id = $1
    `, [req.gaming.id]);

    res.json({ success: true, data: { apuestas, totales }});
  })
);

// ============================================
// GET /gaming/admin/corte-general — Full system settlement report
// ============================================
router.get('/admin/corte-general',
  asyncHandler(async (req, res) => {
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));
    if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') throw Errors.validationError('Solo admin');

    // Per-empresario summary
    const { rows: empresarios } = await db.query(`
      SELECT e.id, e.apodo, e.codigo, e.saldo_puntos, e.activo,
        COALESCE((SELECT SUM(saldo_puntos) FROM apostadores_gaming WHERE empresario_id = e.id), 0) AS saldo_apostadores,
        COALESCE((SELECT COUNT(*) FROM apostadores_gaming WHERE empresario_id = e.id), 0) AS num_apostadores,
        COALESCE((SELECT SUM(monto) FROM movimientos_gaming WHERE empresario_id = e.id AND tipo = 'acreditar_admin'), 0) AS acreditado,
        COALESCE((SELECT SUM(monto) FROM movimientos_gaming WHERE empresario_id = e.id AND tipo = 'debitar_admin'), 0) AS debitado,
        COALESCE((SELECT SUM(monto) FROM apuestas_gaming WHERE empresario_id = e.id AND estado = 'activa'), 0) AS en_juego,
        COALESCE((SELECT COUNT(*) FROM apuestas_gaming WHERE empresario_id = e.id), 0) AS total_apuestas
      FROM empresarios_gaming e
      ORDER BY e.created_at
    `);

    // Global totals
    const { rows: [global] } = await db.query(`
      SELECT
        COALESCE(SUM(monto) FILTER (WHERE tipo = 'acreditar_admin'), 0) AS total_acreditado,
        COALESCE(SUM(monto) FILTER (WHERE tipo = 'debitar_admin'), 0) AS total_debitado
      FROM movimientos_gaming
    `);

    const { rows: [poolStats] } = await db.query(`
      SELECT
        COALESCE(SUM(comision_total), 0) AS comisiones,
        COUNT(*) AS pools_resueltos,
        COALESCE(SUM(total_verde + total_rojo), 0) AS volumen_total
      FROM pools_gaming WHERE estado = 'resuelta'
    `);

    const saldoSistema = empresarios.reduce((s, e) =>
      s + parseFloat(e.saldo_puntos) + parseFloat(e.saldo_apostadores) + parseFloat(e.en_juego), 0);

    res.json({ success: true, data: {
      empresarios: empresarios.map(e => ({
        ...e,
        circulante: parseFloat(e.saldo_puntos) + parseFloat(e.saldo_apostadores) + parseFloat(e.en_juego),
        resultado_casa: parseFloat(e.acreditado) - parseFloat(e.debitado) - parseFloat(e.saldo_puntos) - parseFloat(e.saldo_apostadores) - parseFloat(e.en_juego)
      })),
      global: {
        total_acreditado: parseFloat(global.total_acreditado),
        total_debitado: parseFloat(global.total_debitado),
        saldo_en_sistema: saldoSistema,
        comisiones: parseFloat(poolStats.comisiones),
        volumen_total: parseFloat(poolStats.volumen_total),
        pools_resueltos: parseInt(poolStats.pools_resueltos),
        resultado_casa: parseFloat(global.total_acreditado) - parseFloat(global.total_debitado) - saldoSistema
      }
    }});
  })
);

// ============================================
// POST /gaming/admin/corte-total — Liquidar TODOS los empresarios de golpe
// ============================================
router.post('/admin/corte-total',
  asyncHandler(async (req, res) => {
    const { authenticateJWT } = require('../middleware/auth');
    await new Promise((resolve, reject) => authenticateJWT(req, res, (err) => err ? reject(err) : resolve()));
    if (req.user.rol !== 'admin' && req.user.rol !== 'superadmin') throw Errors.validationError('Solo admin');

    // Check no active pools
    const { rows: [activePools] } = await db.query(
      `SELECT COUNT(*) AS c FROM pools_gaming WHERE estado IN ('abierta', 'cerrada')`
    );
    if (parseInt(activePools.c) > 0) throw Errors.validationError('Hay pools activos. Resuelve todas las peleas antes del corte.');

    await db.query('BEGIN');
    try {
      const { rows: empresarios } = await db.query(
        `SELECT id, apodo, saldo_puntos FROM empresarios_gaming FOR UPDATE`
      );

      let totalLiquidado = 0;
      const resultados = [];

      for (const emp of empresarios) {
        // Liquidar apostadores
        const { rows: apostadores } = await db.query(
          `SELECT id, saldo_puntos FROM apostadores_gaming WHERE empresario_id = $1 AND saldo_puntos > 0 FOR UPDATE`,
          [emp.id]
        );

        let deApostadores = 0;
        for (const a of apostadores) {
          const saldo = parseFloat(a.saldo_puntos);
          if (saldo <= 0) continue;
          await db.query(`UPDATE apostadores_gaming SET saldo_puntos = 0, updated_at = NOW() WHERE id = $1`, [a.id]);
          await db.query(
            `INSERT INTO movimientos_gaming (apostador_id, empresario_id, tipo, monto, saldo_despues, descripcion)
             VALUES ($1, $2, 'retiro', $3, 0, 'Corte total admin')`,
            [a.id, emp.id, saldo]
          );
          deApostadores += saldo;
        }

        const saldoTotal = parseFloat(emp.saldo_puntos) + deApostadores;
        if (saldoTotal > 0) {
          await db.query(`UPDATE empresarios_gaming SET saldo_puntos = 0, updated_at = NOW() WHERE id = $1`, [emp.id]);
          await db.query(
            `INSERT INTO movimientos_gaming (empresario_id, tipo, monto, saldo_despues, descripcion)
             VALUES ($1, 'debitar_admin', $2, 0, 'Corte total evento')`,
            [emp.id, saldoTotal]
          );
        }

        totalLiquidado += saldoTotal;
        resultados.push({ apodo: emp.apodo, codigo: emp.codigo, liquidado: saldoTotal });
      }

      await db.query('COMMIT');
      logger.info(`[gaming] CORTE TOTAL: ${totalLiquidado} puntos liquidados de ${empresarios.length} empresarios`);
      res.json({ success: true, data: { total_liquidado: totalLiquidado, empresarios: resultados } });
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    }
  })
);

// ============================================
// GET /gaming/pool/:peleaId — Get pool status + totals
// ============================================
router.get('/pool/:peleaId',
  asyncHandler(async (req, res) => {
    const { peleaId } = req.params;
    const { rows: [pool] } = await db.query(
      `SELECT pg.*, p.numero_pelea, p.placa_verde, p.placa_rojo, p.peso_verde, p.peso_rojo,
              p.anillo_verde, p.anillo_rojo, p.estado AS pelea_estado
       FROM pools_gaming pg
       JOIN peleas p ON p.id = pg.pelea_id
       WHERE pg.pelea_id = $1`,
      [peleaId]
    );
    if (!pool) return res.json({ success: true, data: null });

    const totalPool = parseFloat(pool.total_verde) + parseFloat(pool.total_rojo);
    const pctVerde = totalPool > 0 ? Math.round((parseFloat(pool.total_verde) / totalPool) * 100) : 50;
    const pctRojo = totalPool > 0 ? Math.round((parseFloat(pool.total_rojo) / totalPool) * 100) : 50;
    const oddVerde = parseFloat(pool.total_verde) > 0 ? (totalPool * (1 - parseFloat(pool.comision_pct) / 100) / parseFloat(pool.total_verde)).toFixed(2) : '0';
    const oddRojo = parseFloat(pool.total_rojo) > 0 ? (totalPool * (1 - parseFloat(pool.comision_pct) / 100) / parseFloat(pool.total_rojo)).toFixed(2) : '0';

    res.json({ success: true, data: {
      ...pool,
      total_pool: totalPool,
      pct_verde: pctVerde,
      pct_rojo: pctRojo,
      odd_verde: parseFloat(oddVerde),
      odd_rojo: parseFloat(oddRojo)
    }});
  })
);

// ============================================
// GET /gaming/pelea-activa — Get currently open/active fight for apostadores
// ============================================
router.get('/pelea-activa',
  asyncHandler(async (req, res) => {
    // Find pool that is 'abierta' or 'cerrada' (not yet resolved)
    const { rows: [pool] } = await db.query(
      `SELECT pg.*, p.numero_pelea, p.placa_verde, p.placa_rojo, p.peso_verde, p.peso_rojo,
              p.anillo_verde, p.anillo_rojo, p.estado AS pelea_estado
       FROM pools_gaming pg
       JOIN peleas p ON p.id = pg.pelea_id
       WHERE pg.estado IN ('abierta', 'cerrada')
       ORDER BY pg.opened_at DESC LIMIT 1`
    );

    if (!pool) return res.json({ success: true, data: null });

    const totalPool = parseFloat(pool.total_verde) + parseFloat(pool.total_rojo);
    const pctVerde = totalPool > 0 ? Math.round((parseFloat(pool.total_verde) / totalPool) * 100) : 50;
    const pctRojo = totalPool > 0 ? Math.round((parseFloat(pool.total_rojo) / totalPool) * 100) : 50;
    const comFactor = 1 - parseFloat(pool.comision_pct) / 100;
    const oddVerde = parseFloat(pool.total_verde) > 0 ? (totalPool * comFactor / parseFloat(pool.total_verde)).toFixed(2) : '0';
    const oddRojo = parseFloat(pool.total_rojo) > 0 ? (totalPool * comFactor / parseFloat(pool.total_rojo)).toFixed(2) : '0';

    res.json({ success: true, data: {
      ...pool,
      total_pool: totalPool,
      pct_verde: pctVerde,
      pct_rojo: pctRojo,
      odd_verde: parseFloat(oddVerde),
      odd_rojo: parseFloat(oddRojo)
    }});
  })
);

module.exports = router;
