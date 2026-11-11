'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const pool = new Pool({
  host: process.env.DB_HOST || 'genesispro-db',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  database: process.env.DB_NAME || 'genesispro_db',
  user: process.env.DB_USER || 'genesispro_user',
  password: process.env.DB_PASSWORD,
  max: 5,
  idleTimeoutMillis: 30000,
});

function sanitizeDisplayName(name) {
  if (!name) return 'amigo';
  let clean = String(name).trim();
  // Remove parenthetical numbers/notes like "(3241126378)"
  clean = clean.replace(/\s*\([\d\s\-\+]+\)/g, '').trim();
  // Remove trailing or leading digits/symbols
  clean = clean.replace(/[\d\-\+\(\)]/g, '').trim();
  // If generic or municipality placeholder, return friendly fallback
  if (/^apostador\b/i.test(clean) || /^usuario\b/i.test(clean) || clean.length < 2) {
    return 'amigo';
  }
  return clean;
}

async function getEventState() {
  const [liveRes, nextRes, lastRes] = await Promise.all([
    pool.query(`
      SELECT id, codigo, nombre, subtitulo, estado, is_active, banco_nombre, banco_clabe, banco_beneficiario,
             deposito_minimo, apuesta_minima, comision_pct, aviso_ticker,
             hora_pesaje, hora_inicio, fecha_evento, pesos_obligatorios, tolerancia_peso,
             whatsapp_grupo_jid, whatsapp_grupo_url
      FROM lb_eventos
      WHERE estado = 'en_curso' AND is_active = true
      ORDER BY id DESC
      LIMIT 1
    `),
    pool.query(`
      SELECT id, codigo, nombre, subtitulo, estado, is_active, banco_nombre, banco_clabe, banco_beneficiario,
             deposito_minimo, apuesta_minima, comision_pct, aviso_ticker,
             hora_pesaje, hora_inicio, fecha_evento, pesos_obligatorios, tolerancia_peso,
             whatsapp_grupo_jid, whatsapp_grupo_url
      FROM lb_eventos
      WHERE estado = 'programado'
      ORDER BY id ASC
      LIMIT 1
    `),
    pool.query(`
      SELECT id, codigo, nombre, subtitulo, estado, fecha_evento
      FROM lb_eventos
      WHERE estado = 'finalizado'
      ORDER BY id DESC
      LIMIT 1
    `)
  ]);

  return {
    liveEvent: liveRes.rows[0] || null,
    proximoEvento: nextRes.rows[0] || null,
    ultimoEvento: lastRes.rows[0] || null
  };
}

async function getActiveEvent() {
  const state = await getEventState();
  return state.liveEvent || state.proximoEvento || null;
}

async function findUserByPhone(phoneRaw) {
  if (!phoneRaw) return null;
  const clean = String(phoneRaw).replace(/\D/g, '');
  if (clean.length < 10) return null;
  const last10 = clean.slice(-10);

  const query = `
    SELECT u.id, u.folio, u.username, u.nombre, u.telefono, u.email, u.saldo, u.saldo_retenido,
           COALESCE(u.saldo_retiro_pendiente, 0) AS saldo_retiro_pendiente,
           u.activo, u.rol,
           COALESCE(u.es_vip, FALSE) AS es_vip,
           COALESCE(u.rol_vip, 'ninguno') AS rol_vip,
           u.aval_primario_id,
           COALESCE(u.saldo_custodia, 0) AS saldo_custodia,
           COALESCE(u.limite_aval, 0) AS limite_aval,
           s.id AS retiro_id,
           s.monto AS retiro_monto,
           s.banco AS retiro_banco,
           s.clabe_destino AS retiro_clabe,
           s.beneficiario AS retiro_titular,
           s.estado AS retiro_estado,
           s.created_at AS retiro_fecha
    FROM lb_usuarios u
    LEFT JOIN LATERAL (
      SELECT id, monto, banco, clabe_destino, beneficiario, estado, created_at
      FROM lb_solicitudes_pago
      WHERE usuario_id = u.id AND tipo = 'retiro'
      ORDER BY id DESC
      LIMIT 1
    ) s ON true
    WHERE RIGHT(REGEXP_REPLACE(COALESCE(u.telefono, ''), '\\D', '', 'g'), 10) = $1
       OR RIGHT(REGEXP_REPLACE(COALESCE(u.username, ''), '\\D', '', 'g'), 10) = $1
    LIMIT 1
  `;
  const res = await pool.query(query, [last10]);
  return res.rows[0] || null;
}

async function resetUserPassword(userId, newPassword = null) {
  const pin = newPassword || Math.floor(100000 + Math.random() * 900000).toString();
  const passwordHash = hashPassword(pin);
  await pool.query(`UPDATE lb_usuarios SET password_hash = $1 WHERE id = $2`, [passwordHash, userId]);
  return pin;
}

async function findUserByFolio(folioNum) {
  const num = parseInt(folioNum, 10);
  if (isNaN(num)) return null;

  const query = `
    SELECT u.id, u.folio, u.nombre, u.telefono, u.saldo, u.saldo_retenido,
           COALESCE(u.saldo_retiro_pendiente, 0) AS saldo_retiro_pendiente,
           u.activo,
           COALESCE(u.es_vip, FALSE) AS es_vip,
           COALESCE(u.rol_vip, 'ninguno') AS rol_vip,
           u.aval_primario_id,
           COALESCE(u.saldo_custodia, 0) AS saldo_custodia,
           s.id AS retiro_id,
           s.monto AS retiro_monto,
           s.banco AS retiro_banco,
           s.clabe_destino AS retiro_clabe,
           s.beneficiario AS retiro_titular,
           s.estado AS retiro_estado,
           s.created_at AS retiro_fecha
    FROM lb_usuarios u
    LEFT JOIN LATERAL (
      SELECT id, monto, banco, clabe_destino, beneficiario, estado, created_at
      FROM lb_solicitudes_pago
      WHERE usuario_id = u.id AND tipo = 'retiro'
      ORDER BY id DESC
      LIMIT 1
    ) s ON true
    WHERE u.folio = $1
    LIMIT 1
  `;
  const res = await pool.query(query, [num]);
  return res.rows[0] || null;
}

async function createWithdrawalRequest({ eventoId, usuarioId, monto, banco, clabeDestino, beneficiario, whatsappNumber }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const userRes = await client.query('SELECT id, saldo, saldo_retiro_pendiente FROM lb_usuarios WHERE id = $1 FOR UPDATE', [usuarioId]);
    const u = userRes.rows[0];
    if (!u) throw new Error('Usuario no encontrado');
    const saldoNum = Number(u.saldo || 0);
    const montoNum = Number(monto);
    if (montoNum <= 0 || montoNum > saldoNum) {
      throw new Error(`Saldo insuficiente para retirar $${montoNum}. Saldo disponible: $${saldoNum}`);
    }

    // Regla inteligente de comisiones ("El que juega o intenta jugar, retira íntegro"):
    // Si colocó órdenes de apuesta (aunque no se hayan cazado) es apostador real: $0 comisión.
    // Solo si tiene 0 órdenes en su historial (mirón pasivo) se cobra la cuota fija de $20 MXN.
    const actRes = await client.query(`
      SELECT
        (SELECT COUNT(*) FROM lb_ordenes WHERE usuario_id = $1) AS total_ordenes,
        (SELECT COALESCE(SUM(monto_cazado), 0) FROM lb_ordenes WHERE usuario_id = $1) AS jugado
    `, [usuarioId]);
    const totalOrdenes = Number(actRes.rows[0]?.total_ordenes || 0);

    let comision = 0.00;
    if (totalOrdenes === 0) {
      comision = Math.min(20.00, montoNum);
    }
    const montoNeto = Number((montoNum - comision).toFixed(2));

    await client.query(`
      UPDATE lb_usuarios
      SET saldo = saldo - $1,
          saldo_retiro_pendiente = COALESCE(saldo_retiro_pendiente, 0) + $1
      WHERE id = $2
    `, [montoNum, usuarioId]);

    let finalEventoId = eventoId;
    if (!finalEventoId) {
      const evRes = await client.query('SELECT id FROM lb_eventos ORDER BY id DESC LIMIT 1');
      finalEventoId = evRes.rows[0]?.id || 1;
    }

    const solRes = await client.query(`
      INSERT INTO lb_solicitudes_pago (
        evento_id, usuario_id, tipo, monto, monto_neto, comision_retiro,
        banco, clabe_destino, beneficiario, contacto_whatsapp, estado, notas
      ) VALUES (
        $1, $2, 'retiro', $3, $4, $5,
        $6, $7, $8, $9, 'pendiente', $10
      ) RETURNING *
    `, [
      finalEventoId,
      usuarioId,
      montoNum,
      montoNeto,
      comision,
      banco || 'Desconocido',
      clabeDestino || '',
      beneficiario || '',
      whatsappNumber || '',
      totalOrdenes > 0
        ? 'Apostador con juego o intención: Retiro 100% íntegro ($0 comisión)'
        : 'Usuario sin juego previo: Cuota fija de recuperación $20 MXN aplicada'
    ]);

    // Registrar apartado en libro contable para conciliar kardex
    await client.query(`
      INSERT INTO lb_transacciones (
        usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia, created_by
      ) VALUES (
        $1, 'retencion_retiro_24h', $2, $3, $4, $5, 1
      )
    `, [
      usuarioId,
      -montoNum,
      saldoNum,
      saldoNum - montoNum,
      `Solicitud de retiro #${solRes.rows[0].id}: importe apartado; neto ${montoNeto}; cargo ${comision}`
    ]);

    await client.query('COMMIT');
    return solRes.rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function findPendingWithdrawalForPayout({ solicitudId, concepto, clabeDestino, monto }) {
  if (solicitudId) {
    const res = await pool.query(
      `SELECT s.*, u.nombre AS usuario_nombre, u.folio AS usuario_folio, u.telefono AS usuario_telefono
       FROM lb_solicitudes_pago s
       JOIN lb_usuarios u ON u.id = s.usuario_id
       WHERE s.id = $1 AND s.tipo = 'retiro' AND s.estado = 'pendiente'
       LIMIT 1`,
      [solicitudId]
    );
    if (res.rows[0]) return res.rows[0];
  }

  if (concepto) {
    const match = String(concepto).match(/RET(\d+)/i);
    if (match) {
      const parsedId = parseInt(match[1], 10);
      const res = await pool.query(
        `SELECT s.*, u.nombre AS usuario_nombre, u.folio AS usuario_folio, u.telefono AS usuario_telefono
         FROM lb_solicitudes_pago s
         JOIN lb_usuarios u ON u.id = s.usuario_id
         WHERE s.id = $1 AND s.tipo = 'retiro' AND s.estado = 'pendiente'
         LIMIT 1`,
        [parsedId]
      );
      if (res.rows[0]) return res.rows[0];
    }
  }

  if (clabeDestino && clabeDestino.length >= 4) {
    const last4 = clabeDestino.slice(-4);
    const amountVal = Number(monto || 0);
    const query = amountVal > 0
      ? `SELECT s.*, u.nombre AS usuario_nombre, u.folio AS usuario_folio, u.telefono AS usuario_telefono
         FROM lb_solicitudes_pago s
         JOIN lb_usuarios u ON u.id = s.usuario_id
         WHERE s.tipo = 'retiro' AND s.estado = 'pendiente'
           AND s.clabe_destino LIKE $1
           AND (ABS(s.monto_neto - $2) < 0.01 OR ABS(s.monto - $2) < 0.01)
         ORDER BY s.id DESC LIMIT 1`
      : `SELECT s.*, u.nombre AS usuario_nombre, u.folio AS usuario_folio, u.telefono AS usuario_telefono
         FROM lb_solicitudes_pago s
         JOIN lb_usuarios u ON u.id = s.usuario_id
         WHERE s.tipo = 'retiro' AND s.estado = 'pendiente'
           AND s.clabe_destino LIKE $1
         ORDER BY s.id DESC LIMIT 1`;
    const params = amountVal > 0 ? [`%${last4}`, amountVal] : [`%${last4}`];
    const res = await pool.query(query, params);
    if (res.rows[0]) return res.rows[0];
  }

  // Fallback: Si solo hay una solicitud de retiro pendiente y el monto coincide
  if (monto && Number(monto) > 0) {
    const res = await pool.query(
      `SELECT s.*, u.nombre AS usuario_nombre, u.folio AS usuario_folio, u.telefono AS usuario_telefono
       FROM lb_solicitudes_pago s
       JOIN lb_usuarios u ON u.id = s.usuario_id
       WHERE s.tipo = 'retiro' AND s.estado = 'pendiente'
         AND (ABS(s.monto_neto - $1) < 0.01 OR ABS(s.monto - $1) < 0.01)
       ORDER BY s.id DESC LIMIT 1`,
      [Number(monto)]
    );
    if (res.rows[0]) return res.rows[0];
  }

  return null;
}

async function completeWithdrawalWithProof({ solicitudId, operatorPhone, operatorName, comprobanteUrl, referenciaSpei }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const solRes = await client.query(
      `SELECT s.*, u.nombre AS usuario_nombre, u.folio AS usuario_folio, u.telefono AS usuario_telefono
       FROM lb_solicitudes_pago s
       JOIN lb_usuarios u ON u.id = s.usuario_id
       WHERE s.id = $1 FOR UPDATE`,
      [solicitudId]
    );

    if (solRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { status: 'not_found' };
    }
    const sol = solRes.rows[0];

    if (sol.estado !== 'pendiente') {
      await client.query('ROLLBACK');
      return { status: 'already_resolved', estado: sol.estado, sol };
    }

    if (sol.tipo !== 'retiro') {
      await client.query('ROLLBACK');
      return { status: 'invalid_type', tipo: sol.tipo, sol };
    }

    const { rows: [uRow] } = await client.query('SELECT saldo FROM lb_usuarios WHERE id = $1 FOR UPDATE', [sol.usuario_id]);
    const currentSaldo = Number(uRow?.saldo || 0);

    const resolucionNota = `Liquidado vía SPEI Bancomer por ${operatorName || 'Don David Michel'} (${operatorPhone || ''}). Folio/Rastreo: ${referenciaSpei || 'Sin ref'}`;
    await client.query(
      `UPDATE lb_solicitudes_pago
       SET estado = 'aprobada',
           comprobante_pago_url = $2,
           referencia_pago = $3,
           atendido_por = 1,
           atendido_at = NOW(),
           notas_resolucion = $4
       WHERE id = $1`,
      [sol.id, comprobanteUrl || '', referenciaSpei || '', resolucionNota]
    );

    await client.query(
      `UPDATE lb_usuarios
       SET saldo_retiro_pendiente = GREATEST(0, COALESCE(saldo_retiro_pendiente, 0) - $1)
       WHERE id = $2`,
      [sol.monto, sol.usuario_id]
    );

    await client.query(
      `INSERT INTO lb_transacciones (
         usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia,
         created_by, comprobante_url, metodo_pago
       ) VALUES (
         $1, 'retiro_spei_liquidado', 0, $2, $3, $4,
         1, $5, 'transferencia'
       )`,
      [
        sol.usuario_id,
        currentSaldo,
        currentSaldo,
        `Retiro #${sol.id} transferido por ${operatorName} - Ref: ${referenciaSpei || 'SPEI'}`,
        comprobanteUrl || ''
      ]
    );

    await client.query('COMMIT');

    return {
      status: 'success',
      solicitud: sol,
      user: {
        id: sol.usuario_id,
        nombre: sol.usuario_nombre,
        folio: sol.usuario_folio,
        telefono: sol.usuario_telefono
      },
      montoNeto: Number(sol.monto_neto || sol.monto),
      comision: Number(sol.comision_retiro || 0),
      referenciaSpei: referenciaSpei || ''
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function updatePendingWithdrawalAccount({ solicitudId, banco, clabeDestino, beneficiario }) {
  const query = `
    UPDATE lb_solicitudes_pago
    SET banco = COALESCE($2, banco),
        clabe_destino = COALESCE($3, clabe_destino),
        beneficiario = COALESCE($4, beneficiario),
        notas = notas || ' | Datos bancarios actualizados vía WhatsApp'
    WHERE id = $1 AND estado = 'pendiente'
    RETURNING *
  `;
  const res = await pool.query(query, [solicitudId, banco, clabeDestino, beneficiario]);
  return res.rows[0] || null;
}

async function isReferenceDuplicate(referencia) {
  if (!referencia || referencia.length < 5) return false;
  const cleanRef = referencia.trim();

  const query = `
    SELECT id FROM lb_solicitudes_pago
    WHERE referencia_spei = $1 OR referencia_pago = $1
    LIMIT 1
  `;
  const res = await pool.query(query, [cleanRef]);
  return (res.rows.length > 0);
}

async function createDepositRequest({ eventoId, usuarioId, monto, banco, referencia, comprobanteUrl, whatsappNumber }) {
  let targetEventoId = eventoId;
  if (!targetEventoId) {
    const evRes = await pool.query('SELECT id FROM lb_eventos ORDER BY id DESC LIMIT 1');
    targetEventoId = evRes.rows[0]?.id || 1;
  }
  const query = `
    INSERT INTO lb_solicitudes_pago (
      evento_id, usuario_id, tipo, monto, monto_neto, banco, referencia_spei,
      comprobante_url, contacto_whatsapp, estado, notas
    ) VALUES (
      $1, $2, 'deposito', $3, $3, $4, $5, $6, $7, 'pendiente', 'Ingresado automáticamente vía WhatsApp Asistente con IA'
    )
    RETURNING id, created_at
  `;
  const res = await pool.query(query, [
    targetEventoId,
    usuarioId,
    monto,
    banco || 'Desconocido',
    referencia || '',
    comprobanteUrl || '',
    whatsappNumber || ''
  ]);
  return res.rows[0];
}

async function approveDepositFromWhatsApp({ solicitudId, operatorPhone, operatorName }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const solRes = await client.query('SELECT * FROM lb_solicitudes_pago WHERE id = $1 FOR UPDATE', [solicitudId]);
    if (solRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { status: 'not_found' };
    }
    const sol = solRes.rows[0];

    if (sol.estado !== 'pendiente') {
      await client.query('ROLLBACK');
      return { status: 'already_resolved', estado: sol.estado, sol };
    }

    if (sol.tipo !== 'deposito') {
      await client.query('ROLLBACK');
      return { status: 'invalid_type', tipo: sol.tipo, sol };
    }

    const userRes = await client.query('SELECT * FROM lb_usuarios WHERE id = $1 FOR UPDATE', [sol.usuario_id]);
    if (userRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { status: 'user_not_found' };
    }
    const user = userRes.rows[0];

    const amount = Number(sol.monto_neto || sol.monto);
    const saldoAnterior = Number(user.saldo || 0);
    const saldoNuevo = saldoAnterior + amount;

    // 1. Update user balance
    await client.query('UPDATE lb_usuarios SET saldo = $1 WHERE id = $2', [saldoNuevo, user.id]);

    // 2. Insert transaction record
    const txRes = await client.query(`
      INSERT INTO lb_transacciones (
        usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia,
        created_by, comprobante_url, metodo_pago
      ) VALUES (
        $1, 'deposito_bbva_verificado', $2, $3, $4, $5,
        1, $6, 'comprobante'
      ) RETURNING id
    `, [
      user.id,
      amount,
      saldoAnterior,
      saldoNuevo,
      `Solicitud #${sol.id}: aprobada vía WhatsApp por ${operatorName}`,
      sol.comprobante_url || ''
    ]);

    // 3. Update solicitud de pago
    await client.query(`
      UPDATE lb_solicitudes_pago
      SET estado = 'aprobada',
          atendido_por = 1,
          atendido_at = NOW(),
          notas_resolucion = $2
      WHERE id = $1
    `, [sol.id, `Aprobado vía WhatsApp por ${operatorName} (${operatorPhone})`]);

    // 4. Record into lb_deposit_proofs to synchronize with web anti-fraud deduplication
    try {
      let hash = null;
      if (sol.comprobante_url) {
        const filePath = path.join(process.env.UPLOADS_DIR || '/app/uploads/comprobantes', path.basename(sol.comprobante_url));
        if (fs.existsSync(filePath)) {
          const buf = fs.readFileSync(filePath);
          hash = crypto.createHash('sha256').update(buf).digest('hex');
        }
      }
      const refKey = sol.referencia_spei
        ? String(sol.referencia_spei).normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '')
        : null;
      if (hash || (refKey && refKey.length >= 3)) {
        await client.query(`
          INSERT INTO lb_deposit_proofs (usuario_id, transaccion_id, solicitud_id, comprobante_url, proof_hash, referencia_key)
          VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT DO NOTHING
        `, [
          user.id,
          txRes.rows[0]?.id || null,
          sol.id,
          sol.comprobante_url || '',
          hash,
          refKey && refKey.length >= 3 ? refKey : null
        ]);
      }
    } catch (e) {
      console.warn('[lb_deposit_proofs indexing warning]:', e.message);
    }

    await client.query('COMMIT');

    return {
      status: 'success',
      solicitud: sol,
      user,
      amount,
      saldoAnterior,
      saldoNuevo,
      txId: txRes.rows[0]?.id
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function rejectDepositFromWhatsApp({ solicitudId, operatorPhone, operatorName, motivo }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const solRes = await client.query('SELECT * FROM lb_solicitudes_pago WHERE id = $1 FOR UPDATE', [solicitudId]);
    if (solRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return { status: 'not_found' };
    }
    const sol = solRes.rows[0];

    if (sol.estado !== 'pendiente') {
      await client.query('ROLLBACK');
      return { status: 'already_resolved', estado: sol.estado, sol };
    }

    const userRes = await client.query('SELECT * FROM lb_usuarios WHERE id = $1 FOR UPDATE', [sol.usuario_id]);
    const user = userRes.rows[0] || null;

    const razon = motivo || 'Comprobante no reflejado en cuenta bancaria';
    await client.query(`
      UPDATE lb_solicitudes_pago
      SET estado = 'rechazada',
          atendido_por = 1,
          atendido_at = NOW(),
          notas_resolucion = $2
      WHERE id = $1
    `, [sol.id, `Rechazado vía WhatsApp por ${operatorName}: ${razon}`]);

    // Si es un retiro, se debe reembolsar el saldo apartado al usuario
    if (sol.tipo === 'retiro' && user) {
      const amount = Number(sol.monto);
      const pending = Number(user.saldo_retiro_pendiente || 0);
      const saldoAnt = Number(user.saldo || 0);
      const saldoNuevo = saldoAnt + amount;

      await client.query(`
        UPDATE lb_usuarios
        SET saldo = $1,
            saldo_retiro_pendiente = GREATEST(0, $2)
        WHERE id = $3
      `, [saldoNuevo, pending - amount, user.id]);

      await client.query(`
        INSERT INTO lb_transacciones (
          usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia, created_by
        ) VALUES (
          $1, 'reembolso_retiro_rechazado', $2, $3, $4, $5, 1
        )
      `, [
        user.id,
        amount,
        saldoAnt,
        saldoNuevo,
        `Retiro #${sol.id} rechazado por ${operatorName}: ${razon}`
      ]);
    }

    await client.query('COMMIT');

    return {
      status: 'success',
      solicitud: sol,
      user,
      motivo: razon
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

async function createUserAccount({ nombre, phoneRaw, esVip = false, rolVip = 'ninguno', avalPrimarioId = null }) {
  const cleanPhone = String(phoneRaw || '').replace(/\D/g, '');
  const phone10 = cleanPhone.length >= 10 ? cleanPhone.slice(-10) : cleanPhone;

  // Clean and sanitize name
  const cleanName = String(nombre || 'Apostador').trim().replace(/[\r\n\t]/g, '').slice(0, 80);

  // Generate safe unique username
  const baseUsername = cleanName
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '_')
    .slice(0, 18)
    .replace(/^_+|_+$/g, '') || 'apostador';

  const randSuffix = Math.floor(1000 + Math.random() * 9000);
  const username = `${baseUsername}_${randSuffix}`;

  // Generate a secure 6-digit PIN
  const rawPassword = Math.floor(100000 + Math.random() * 900000).toString();
  const passwordHash = hashPassword(rawPassword);
  const sessionToken = crypto.randomBytes(24).toString('hex');

  const query = `
    INSERT INTO lb_usuarios (username, nombre, telefono, password_hash, rol, saldo, session_token, es_vip, rol_vip, aval_primario_id)
    VALUES ($1, $2, $3, $4, 'apostador', 0.00, $5, $6, $7, $8)
    RETURNING id, folio, username, nombre, telefono, rol, saldo, es_vip, rol_vip, aval_primario_id, created_at
  `;
  const res = await pool.query(query, [username, cleanName, phone10, passwordHash, sessionToken, Boolean(esVip), rolVip || 'ninguno', avalPrimarioId || null]);
  return {
    user: res.rows[0],
    password: rawPassword
  };
}

async function notifyBackendVipSync(payload = {}) {
  try {
    await fetch('http://genesispro-api:3000/api/v1/live-betting/internal/vip-notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch (_) {}
}

async function createVipInvitation({ primarioId, nombreInvitado, telefonoAutorizado }) {
  const cleanPhone = String(telefonoAutorizado || '').replace(/\D/g, '').slice(-10);
  const cleanName = String(nombreInvitado || 'Invitado VIP').trim().slice(0, 100);
  const token = 'INV_VIP_' + crypto.randomBytes(4).toString('hex').toUpperCase();

  const { rows: [inv] } = await pool.query(
    `INSERT INTO lb_invitaciones_vip (codigo_token, primario_id, nombre_invitado, telefono_autorizado)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [token, primarioId, cleanName, cleanPhone]
  );
  await notifyBackendVipSync({ usuario_ids: [primarioId] });
  return inv;
}

async function redeemVipInvitationToken({ token, senderPhone }) {
  const cleanToken = String(token || '').trim().toUpperCase();
  const senderPhone10 = String(senderPhone || '').replace(/\D/g, '').slice(-10);

  const { rows: [inv] } = await pool.query(
    `SELECT i.*, p.folio AS primario_folio, p.nombre AS primario_nombre, p.telefono AS primario_telefono
     FROM lb_invitaciones_vip i
     JOIN lb_usuarios p ON p.id = i.primario_id
     WHERE UPPER(i.codigo_token) = $1
     LIMIT 1`,
    [cleanToken]
  );

  if (!inv) {
    return { status: 'not_found' };
  }

  const authPhone10 = String(inv.telefono_autorizado || '').replace(/\D/g, '').slice(-10);

  // VALIDACIÓN ESTRICTA DE CELULAR AUTORIZADO (CANDADO ANTI-FILTRACIÓN)
  if (!senderPhone10 || senderPhone10 !== authPhone10) {
    await pool.query(
      `UPDATE lb_invitaciones_vip SET intentos_fallidos = COALESCE(intentos_fallidos, 0) + 1 WHERE id = $1`,
      [inv.id]
    );
    await notifyBackendVipSync({ usuario_ids: [inv.primario_id] });
    return {
      status: 'unauthorized_phone',
      inv,
      senderPhone10,
      authPhone10
    };
  }

  if (inv.usado) {
    return {
      status: 'already_used',
      inv
    };
  }

  // El teléfono coincide con el autorizado por el VIP Primario: crear o actualizar cuenta VIP Secundario
  let existingUser = await findUserByPhone(senderPhone10);
  let finalUser = null;
  let finalPin = null;

  if (existingUser) {
    finalPin = await resetUserPassword(existingUser.id);
    const { rows: [updated] } = await pool.query(
      `UPDATE lb_usuarios
       SET es_vip = TRUE,
           rol_vip = CASE WHEN rol_vip = 'primario' THEN 'primario' ELSE 'secundario' END,
           aval_primario_id = COALESCE(aval_primario_id, $1)
       WHERE id = $2
       RETURNING id, folio, username, nombre, telefono, rol, saldo, es_vip, rol_vip, aval_primario_id`,
      [inv.primario_id, existingUser.id]
    );
    finalUser = updated;
  } else {
    const created = await createUserAccount({
      nombre: inv.nombre_invitado,
      phoneRaw: senderPhone10,
      esVip: true,
      rolVip: 'secundario',
      avalPrimarioId: inv.primario_id
    });
    finalUser = created.user;
    finalPin = created.password;
  }

  await pool.query(
    `UPDATE lb_invitaciones_vip
     SET usado = TRUE, secundario_usuario_id = $1, used_at = NOW()
     WHERE id = $2`,
    [finalUser.id, inv.id]
  );

  await notifyBackendVipSync({ usuario_ids: [inv.primario_id, finalUser.id] });

  return {
    status: 'success',
    inv,
    user: finalUser,
    password: finalPin,
    wasExisting: Boolean(existingUser)
  };
}

async function getVipPrimarioNetwork(primarioId) {
  const { rows: referidos } = await pool.query(
    `SELECT id, folio, nombre, telefono, saldo, saldo_retenido, activo
     FROM lb_usuarios
     WHERE aval_primario_id = $1
     ORDER BY id ASC`,
    [primarioId]
  );
  const { rows: pendientes } = await pool.query(
    `SELECT s.*, u.folio AS secundario_folio, u.nombre AS secundario_nombre
     FROM lb_solicitudes_custodia_vip s
     JOIN lb_usuarios u ON u.id = s.secundario_id
     WHERE s.primario_id = $1 AND s.estado = 'pendiente'
     ORDER BY s.id DESC`,
    [primarioId]
  );
  return { referidos, pendientes };
}

async function createVipCustodyRequestFromBot({ primarioId, targetQuery, monto }) {
  const { referidos } = await getVipPrimarioNetwork(primarioId);
  if (referidos.length === 0) {
    return { ok: false, error: 'Aún no tienes invitados VIP Secundarios registrados bajo tu aval.' };
  }

  const q = String(targetQuery || '').trim().toLowerCase();
  let matched = null;

  if (!q && referidos.length === 1) {
    matched = referidos[0];
  } else if (q) {
    const cleanDigits = q.replace(/\D/g, '');
    matched = referidos.find(r =>
      String(r.folio) === cleanDigits ||
      (cleanDigits.length >= 4 && String(r.telefono || '').endsWith(cleanDigits)) ||
      String(r.nombre || '').toLowerCase().includes(q)
    );
  }

  if (!matched) {
    return {
      ok: false,
      error: 'No encontré ese invitado en tu Red VIP.',
      referidos
    };
  }

  const { rows: [sol] } = await pool.query(
    `INSERT INTO lb_solicitudes_custodia_vip (primario_id, secundario_id, monto, estado, notas)
     VALUES ($1, $2, $3, 'pendiente', 'Solicitado vía Asistente WhatsApp VIP')
     RETURNING *`,
    [primarioId, matched.id, monto]
  );

  await notifyBackendVipSync({ usuario_ids: [primarioId, matched.id] });
  return { ok: true, solicitud: sol, secundario: matched };
}

async function getPendingCustodyForSecundario(secundarioId) {
  const { rows: [sol] } = await pool.query(
    `SELECT s.*, p.folio AS primario_folio, p.nombre AS primario_nombre, p.telefono AS primario_telefono
     FROM lb_solicitudes_custodia_vip s
     JOIN lb_usuarios p ON p.id = s.primario_id
     WHERE s.secundario_id = $1 AND s.estado = 'pendiente'
     ORDER BY s.id DESC
     LIMIT 1`,
    [secundarioId]
  );
  return sol || null;
}

async function acceptPendingCustodyInDb({ secundarioId, solicitudId = null }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const querySol = solicitudId
      ? `SELECT * FROM lb_solicitudes_custodia_vip WHERE id = $1 AND secundario_id = $2 AND estado = 'pendiente' FOR UPDATE`
      : `SELECT * FROM lb_solicitudes_custodia_vip WHERE secundario_id = $1 AND estado = 'pendiente' ORDER BY id DESC LIMIT 1 FOR UPDATE`;
    const paramsSol = solicitudId ? [solicitudId, secundarioId] : [secundarioId];
    const { rows: [sol] } = await client.query(querySol, paramsSol);

    if (!sol) {
      await client.query('ROLLBACK');
      return { ok: false, error: 'No tienes solicitudes de saldo en custodia pendientes por aceptar.' };
    }

    const monto = Number(sol.monto);
    const { rows: [secUser] } = await client.query(`SELECT * FROM lb_usuarios WHERE id = $1 FOR UPDATE`, [sol.secundario_id]);
    const { rows: [primUser] } = await client.query(`SELECT * FROM lb_usuarios WHERE id = $1 FOR UPDATE`, [sol.primario_id]);

    const saldoAntSec = Number(secUser.saldo || 0);
    const saldoNuevoSec = Number((saldoAntSec + monto).toFixed(2));
    const custodiaAntPrim = Number(primUser.saldo_custodia || 0);
    const custodiaNuevaPrim = Number((custodiaAntPrim + monto).toFixed(2));

    await client.query(`UPDATE lb_usuarios SET saldo = $1 WHERE id = $2`, [saldoNuevoSec, secUser.id]);
    await client.query(`UPDATE lb_usuarios SET saldo_custodia = $1 WHERE id = $2`, [custodiaNuevaPrim, primUser.id]);

    await client.query(
      `INSERT INTO lb_transacciones (usuario_id, tipo, monto, saldo_anterior, saldo_nuevo, referencia, created_by)
       VALUES ($1, 'recarga', $2, $3, $4, $5, $6)`,
      [
        secUser.id,
        monto,
        saldoAntSec,
        saldoNuevoSec,
        `Saldo VIP en custodia avalado por ${primUser.nombre} (Folio #${primUser.folio})`,
        primUser.id
      ]
    );

    const { rows: [updatedSol] } = await client.query(
      `UPDATE lb_solicitudes_custodia_vip
       SET estado = 'confirmada', confirmed_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [sol.id]
    );

    await client.query('COMMIT');
    await notifyBackendVipSync({ usuario_ids: [primUser.id, secUser.id] });

    return {
      ok: true,
      solicitud: updatedSol,
      primario: { ...primUser, saldo_custodia: custodiaNuevaPrim },
      secundario: { ...secUser, saldo: saldoNuevoSec },
      monto
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function getOpenFight() {
  const query = `
    SELECT p.id, p.evento_id, p.numero_pelea, p.partido_rojo_nombre, p.partido_verde_nombre,
           p.anillo_ruedo, p.estado, e.nombre AS evento_nombre
    FROM lb_peleas p
    JOIN lb_eventos e ON e.id = p.evento_id
    WHERE e.estado = 'en_curso' AND p.estado = 'abierta'
    ORDER BY p.orden_cola ASC
    LIMIT 1
  `;
  const res = await pool.query(query);
  return res.rows[0] || null;
}

async function ensureUserSessionToken(userId) {
  const { rows } = await pool.query(`SELECT session_token FROM lb_usuarios WHERE id = $1`, [userId]);
  if (rows[0]?.session_token) return rows[0].session_token;

  const token = crypto.randomBytes(24).toString('hex');
  await pool.query(`UPDATE lb_usuarios SET session_token = $1 WHERE id = $2`, [token, userId]);
  return token;
}

async function placeBetOrder({ sessionToken, peleaId, color, modalidad, monto }) {
  const endpoint = 'http://genesispro-api:3000/api/v1/live-betting/ordenes';
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${sessionToken}`
    },
    body: JSON.stringify({
      peleaId,
      color,
      modalidad,
      monto
    })
  });
  const json = await res.json();
  return { ok: res.ok, status: res.status, json };
}

module.exports = {
  pool,
  getActiveEvent,
  getEventState,
  sanitizeDisplayName,
  findUserByPhone,
  findUserByFolio,
  isReferenceDuplicate,
  createDepositRequest,
  createUserAccount,
  hashPassword,
  resetUserPassword,
  getOpenFight,
  ensureUserSessionToken,
  placeBetOrder,
  createVipInvitation,
  redeemVipInvitationToken,
  getVipPrimarioNetwork,
  createVipCustodyRequestFromBot,
  getPendingCustodyForSecundario,
  acceptPendingCustodyInDb,
  createWithdrawalRequest,
  updatePendingWithdrawalAccount,
  findPendingWithdrawalForPayout,
  completeWithdrawalWithProof,
  approveDepositFromWhatsApp,
  rejectDepositFromWhatsApp
};
