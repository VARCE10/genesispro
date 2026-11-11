'use strict';

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const db = require('./db');
const {
  startWhatsApp,
  getBotState,
  logoutSession,
  sendMessageToPhone,
  sendImageToPhone,
  sendMessageToGroup,
  getParticipatingGroups,
  getGroupInviteCode,
  joinGroupViaInvite,
  initiateVipTitularWelcome,
  notifyAdminDeposit,
  notifyWithdrawalToAdmins,
  generateQuickActionToken,
  CASHIER_ADMIN_TARGETS
} = require('./baileys');

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Health check
app.get('/health', (req, res) => {
  res.json({ success: true, service: 'genesispro-whatsapp-bot', status: 'healthy' });
});

// Bot status
app.get('/api/whatsapp/status', (req, res) => {
  const state = getBotState();
  res.json({
    success: true,
    data: {
      status: state.status,
      phoneNumber: state.phoneNumber,
      userName: state.userName,
      connectedAt: state.connectedAt,
      messagesProcessed: state.messagesProcessed,
      receiptsProcessed: state.receiptsProcessed,
      hasQr: !!state.qrDataUrl,
    }
  });
});

// View QR code
app.get('/api/whatsapp/qr', (req, res) => {
  const state = getBotState();
  if (state.status === 'connected') {
    return res.json({
      success: true,
      connected: true,
      message: `WhatsApp ya está conectado al número +${state.phoneNumber} (${state.userName}).`
    });
  }

  if (!state.qrDataUrl) {
    return res.json({
      success: false,
      connected: false,
      message: 'Generando código QR... Por favor recarga en 3 segundos.'
    });
  }

  res.json({
    success: true,
    connected: false,
    qrDataUrl: state.qrDataUrl,
    message: 'Escanea este código QR desde tu WhatsApp en Dispositivos Vinculados.'
  });
});

// Disconnect / Logout session
app.post('/api/whatsapp/logout', async (req, res) => {
  try {
    await logoutSession();
    res.json({ success: true, message: 'Sesión cerrada. Generando nuevo código QR...' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Send custom message to a phone number
app.post('/api/whatsapp/send', async (req, res) => {
  const { phone, text } = req.body;
  if (!phone || !text) {
    return res.status(400).json({ success: false, error: 'Faltan parámetros phone o text' });
  }
  try {
    const result = await sendMessageToPhone(phone, text);
    res.json({ success: true, message: 'Mensaje enviado exitosamente', messageId: result?.key?.id });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Send custom image message to a phone number
app.post('/api/whatsapp/send-image', async (req, res) => {
  const { phone, imageBase64, caption } = req.body;
  if (!phone || !imageBase64) {
    return res.status(400).json({ success: false, error: 'Faltan parámetros phone o imageBase64' });
  }
  try {
    const buffer = Buffer.from(imageBase64, 'base64');
    const result = await sendImageToPhone(phone, buffer, caption || '');
    res.json({ success: true, message: 'Imagen enviada exitosamente', messageId: result?.key?.id });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Initiate formal VIP Titular Welcome flow
app.post('/api/whatsapp/vip-welcome', async (req, res) => {
  const { phone, name } = req.body;
  if (!phone) {
    return res.status(400).json({ success: false, error: 'Falta parámetro phone' });
  }
  try {
    const result = await initiateVipTitularWelcome(phone, name || 'Sergio');
    res.json({ success: true, message: 'Invitación VIP Titular enviada exitosamente', data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Notify Admin of deposit from web platform or external trigger
app.post('/api/whatsapp/notify-admin-deposit', async (req, res) => {
  const { folio, nombre, monto, banco, referencia, comprobanteUrl, solicitudId } = req.body || {};
  try {
    await notifyAdminDeposit({ folio, nombre, monto, banco, referencia, comprobanteUrl, solicitudId });
    res.json({ success: true, message: 'Alerta de depósito enviada al WhatsApp del Administrador' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Notify Admin & David Michel of withdrawal from web platform or external trigger
app.post('/api/whatsapp/notify-withdrawal', async (req, res) => {
  const { solicitudId, folio, nombre, telefono, monto, banco, clabeDestino, beneficiario, origen } = req.body || {};
  try {
    await notifyWithdrawalToAdmins({
      solicitudId,
      folio,
      nombre,
      telefono,
      monto,
      banco,
      clabeDestino,
      beneficiario,
      origen: origen || 'Plataforma Web'
    });
    res.json({ success: true, message: 'Alerta de retiro enviada a Admin y David Michel' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function renderQuickActionPage({ success, title, subtitle, details, badgeText, badgeColor }) {
  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <title>${title} · GenesisPro Caja</title>
  <link href="https://fonts.googleapis.com/css2?family=Cinzel:wght@700;900&family=Outfit:wght@400;600;700;800&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: radial-gradient(circle at 50% 20%, #1a1610 0%, #0d0b08 60%, #050403 100%);
      color: #fff;
      font-family: 'Outfit', sans-serif;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 20px;
      text-align: center;
    }
    .card {
      background: rgba(22, 19, 14, 0.95);
      border: 2px solid ${success ? '#10b981' : (badgeColor || '#d97706')};
      box-shadow: 0 20px 50px rgba(0,0,0,0.8), 0 0 30px ${success ? 'rgba(16,185,129,0.2)' : 'rgba(217,119,6,0.2)'};
      border-radius: 24px;
      padding: 32px 24px;
      max-width: 420px;
      width: 100%;
      position: relative;
      overflow: hidden;
    }
    .icon-wrap {
      width: 80px;
      height: 80px;
      border-radius: 50%;
      background: ${success ? 'rgba(16,185,129,0.15)' : 'rgba(217,119,6,0.15)'};
      border: 2px solid ${success ? '#10b981' : (badgeColor || '#d97706')};
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 40px;
      margin: 0 auto 20px;
    }
    .brand {
      font-family: 'Cinzel', serif;
      color: #f59e0b;
      font-size: 13px;
      letter-spacing: 2px;
      margin-bottom: 8px;
    }
    h1 {
      font-size: 24px;
      font-weight: 800;
      color: #fff;
      margin-bottom: 10px;
      line-height: 1.2;
    }
    .subtitle {
      font-size: 15px;
      color: #9ca3af;
      margin-bottom: 24px;
      line-height: 1.4;
    }
    .info-box {
      background: rgba(0,0,0,0.4);
      border-radius: 16px;
      padding: 16px;
      margin-bottom: 24px;
      text-align: left;
      border: 1px solid rgba(255,255,255,0.08);
    }
    .info-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 0;
      border-bottom: 1px solid rgba(255,255,255,0.06);
      font-size: 14px;
    }
    .info-row:last-child { border-bottom: none; }
    .info-label { color: #9ca3af; }
    .info-val { font-weight: 700; color: #fff; }
    .badge {
      display: inline-block;
      padding: 6px 14px;
      border-radius: 50px;
      font-size: 12px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 1px;
      background: ${success ? '#065f46' : '#78350f'};
      color: ${success ? '#34d399' : '#fcd34d'};
      margin-bottom: 16px;
    }
    .btn {
      display: block;
      width: 100%;
      padding: 14px;
      border-radius: 14px;
      font-size: 16px;
      font-weight: 800;
      text-decoration: none;
      background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%);
      color: #000;
      box-shadow: 0 6px 20px rgba(245,158,11,0.3);
      cursor: pointer;
      border: none;
    }
    .hint {
      margin-top: 16px;
      font-size: 13px;
      color: #6b7280;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">GENESISPRO PALENQUE · CAJA BANCARIA</div>
    <div class="icon-wrap">${success ? '✅' : '⚠️'}</div>
    <div class="badge">${badgeText}</div>
    <h1>${title}</h1>
    <div class="subtitle">${subtitle}</div>
    ${details ? `<div class="info-box">${details}</div>` : ''}
    <a href="https://genesispro.vip/palenque/control" class="btn">Ir a Mesa de Control</a>
    <div class="hint">Ya puedes cerrar esta ventana y regresar a tu WhatsApp.</div>
  </div>
</body>
</html>`;
}

function renderQuickConfirmPage({ solId, token, sol, user, action }) {
  const isApprove = action === 'approve';
  const montoFmt = Number(sol.monto || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const apostadorNombre = user?.nombre || 'Apostador';
  const apostadorFolio = user?.folio || '--';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <title>${isApprove ? 'Aprobar Depósito' : 'Rechazar Depósito'} · GenesisPro Caja</title>
  <link href="https://fonts.googleapis.com/css2?family=Cinzel:wght@700;900&family=Outfit:wght@400;600;700;800&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: radial-gradient(circle at 50% 20%, #1a1610 0%, #0d0b08 60%, #050403 100%);
      color: #fff;
      font-family: 'Outfit', sans-serif;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 20px;
      text-align: center;
    }
    .card {
      background: rgba(22, 19, 14, 0.95);
      border: 2px solid ${isApprove ? '#10b981' : '#ef4444'};
      box-shadow: 0 20px 50px rgba(0,0,0,0.8), 0 0 30px ${isApprove ? 'rgba(16,185,129,0.2)' : 'rgba(239,68,68,0.2)'};
      border-radius: 24px;
      padding: 32px 24px;
      max-width: 420px;
      width: 100%;
      position: relative;
    }
    .brand {
      font-family: 'Cinzel', serif;
      color: #f59e0b;
      font-size: 13px;
      letter-spacing: 2px;
      margin-bottom: 8px;
    }
    .badge {
      display: inline-block;
      padding: 6px 14px;
      border-radius: 50px;
      font-size: 12px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 1px;
      background: ${isApprove ? '#065f46' : '#7f1d1d'};
      color: ${isApprove ? '#34d399' : '#fca5a5'};
      margin-bottom: 16px;
    }
    h1 {
      font-size: 22px;
      font-weight: 800;
      color: #fff;
      margin-bottom: 8px;
    }
    .subtitle {
      font-size: 14px;
      color: #9ca3af;
      margin-bottom: 20px;
    }
    .info-box {
      background: rgba(0,0,0,0.4);
      border-radius: 16px;
      padding: 16px;
      margin-bottom: 20px;
      text-align: left;
      border: 1px solid rgba(255,255,255,0.08);
    }
    .info-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 0;
      border-bottom: 1px solid rgba(255,255,255,0.06);
      font-size: 14px;
    }
    .info-row:last-child { border-bottom: none; }
    .info-label { color: #9ca3af; }
    .info-val { font-weight: 700; color: #fff; }
    .amount-highlight {
      font-size: 28px;
      font-weight: 900;
      color: ${isApprove ? '#34d399' : '#ef4444'};
      margin: 10px 0 16px;
    }
    .btn-action {
      display: block;
      width: 100%;
      padding: 16px;
      border-radius: 14px;
      font-size: 16px;
      font-weight: 800;
      text-decoration: none;
      background: ${isApprove ? 'linear-gradient(135deg, #10b981 0%, #059669 100%)' : 'linear-gradient(135deg, #ef4444 0%, #b91c1c 100%)'};
      color: #fff;
      box-shadow: 0 6px 20px ${isApprove ? 'rgba(16,185,129,0.3)' : 'rgba(239,68,68,0.3)'};
      cursor: pointer;
      border: none;
      font-family: 'Outfit', sans-serif;
    }
    .select-box {
      width: 100%;
      padding: 12px;
      background: #111;
      color: #fff;
      border: 1px solid #444;
      border-radius: 10px;
      font-family: 'Outfit', sans-serif;
      font-size: 14px;
      margin-bottom: 16px;
    }
    .switch-link {
      display: inline-block;
      margin-top: 16px;
      font-size: 14px;
      text-decoration: none;
      font-weight: 600;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">GENESISPRO PALENQUE · CAJA BANCARIA</div>
    <div class="badge">${isApprove ? 'Confirmación de Depósito' : 'Rechazo de Depósito'}</div>
    <h1>Solicitud #${solId}</h1>
    <div class="subtitle">Verifica los datos bancarios antes de confirmar la acción con un toque.</div>

    <div class="amount-highlight">$${montoFmt} MXN</div>

    <div class="info-box">
      <div class="info-row"><span class="info-label">Apostador:</span><span class="info-val">${apostadorNombre} (Folio #${apostadorFolio})</span></div>
      <div class="info-row"><span class="info-label">Banco:</span><span class="info-val">${sol.banco || 'BBVA Bancomer'}</span></div>
      <div class="info-row"><span class="info-label">Referencia:</span><span class="info-val">${sol.referencia_spei || 'Sin ref'}</span></div>
      <div class="info-row"><span class="info-label">Fecha:</span><span class="info-val">${new Date(sol.created_at).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', hour12: true })}</span></div>
    </div>

    ${isApprove ? `
      <form method="POST" action="/api/whatsapp/quick-approve">
        <input type="hidden" name="id" value="${solId}">
        <input type="hidden" name="token" value="${token}">
        <button type="submit" class="btn-action">
          ✅ CONFIRMAR Y ACREDITAR SALDO
        </button>
      </form>
      <a href="/api/whatsapp/quick-reject?id=${solId}&token=${token}" class="switch-link" style="color:#ef4444;">
        ❌ ¿Deseas rechazar este depósito?
      </a>
    ` : `
      <form method="POST" action="/api/whatsapp/quick-reject">
        <input type="hidden" name="id" value="${solId}">
        <input type="hidden" name="token" value="${token}">
        <div style="text-align:left;">
          <label style="font-size:13px; color:#9ca3af; display:block; margin-bottom:6px;">Motivo del Rechazo:</label>
          <select name="motivo" class="select-box">
            <option value="Comprobante no reflejado en cuenta bancaria Bancomer">Comprobante no reflejado en cuenta Bancomer</option>
            <option value="Comprobante ilegible o incompleto">Comprobante ilegible o incompleto</option>
            <option value="Importe o fecha no coinciden">Importe o fecha no coinciden</option>
            <option value="Comprobante duplicado o ya procesado">Comprobante duplicado o ya procesado</option>
          </select>
        </div>
        <button type="submit" class="btn-action">
          ❌ CONFIRMAR RECHAZO
        </button>
      </form>
      <a href="/api/whatsapp/quick-approve?id=${solId}&token=${token}" class="switch-link" style="color:#10b981;">
        ⬅️ Regresar a Aprobar
      </a>
    `}
  </div>
</body>
</html>`;
}

// 1. Mostrar pantalla de revisión antes de aprobar (Paso 1: Protege contra dedazos y crawlers)
app.get('/api/whatsapp/quick-approve', async (req, res) => {
  const { id, token } = req.query;
  const solId = parseInt(id, 10);
  if (!solId) {
    return res.status(400).send(renderQuickActionPage({
      success: false,
      title: 'Solicitud Inválida',
      subtitle: 'El identificador de solicitud no es válido.',
      badgeText: 'Error',
      badgeColor: '#ef4444'
    }));
  }

  const expectedToken = generateQuickActionToken(solId);
  if (token !== expectedToken) {
    return res.status(403).send(renderQuickActionPage({
      success: false,
      title: 'Acceso No Autorizado',
      subtitle: 'El token de seguridad del enlace no es válido o ya caducó.',
      badgeText: 'Seguridad',
      badgeColor: '#ef4444'
    }));
  }

  try {
    const solRes = await db.pool.query(
      `SELECT s.*, u.nombre AS usuario_nombre, u.folio AS usuario_folio
       FROM lb_solicitudes_pago s
       JOIN lb_usuarios u ON u.id = s.usuario_id
       WHERE s.id = $1`,
      [solId]
    );

    if (solRes.rows.length === 0) {
      return res.status(404).send(renderQuickActionPage({
        success: false,
        title: 'Solicitud No Encontrada',
        subtitle: `La solicitud #${solId} no existe en la base de datos de Caja.`,
        badgeText: 'No Encontrada',
        badgeColor: '#ef4444'
      }));
    }

    const sol = solRes.rows[0];
    if (sol.estado !== 'pendiente') {
      return res.send(renderQuickActionPage({
        success: false,
        title: 'Solicitud Ya Procesada',
        subtitle: `Esta solicitud #${solId} ya había sido procesada anteriormente como ${sol.estado.toUpperCase()}.`,
        badgeText: 'Ya Resuelta',
        badgeColor: '#f59e0b',
        details: `
          <div class="info-row"><span class="info-label">Estatus Actual:</span><span class="info-val">${sol.estado.toUpperCase()}</span></div>
          <div class="info-row"><span class="info-label">Monto:</span><span class="info-val">$${Number(sol.monto).toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN</span></div>
        `
      }));
    }

    return res.send(renderQuickConfirmPage({
      solId,
      token,
      sol,
      user: { nombre: sol.usuario_nombre, folio: sol.usuario_folio },
      action: 'approve'
    }));
  } catch (err) {
    return res.status(500).send(renderQuickActionPage({
      success: false,
      title: 'Error de Servidor',
      subtitle: err.message,
      badgeText: 'Error',
      badgeColor: '#ef4444'
    }));
  }
});

// 2. Ejecutar aprobación formal vía POST (Paso 2: Disparado solo cuando el cajero presiona el botón)
app.post('/api/whatsapp/quick-approve', async (req, res) => {
  const { id, token } = req.body;
  const solId = parseInt(id, 10);
  if (!solId) {
    return res.status(400).send(renderQuickActionPage({
      success: false,
      title: 'Solicitud Inválida',
      subtitle: 'El identificador de solicitud no es válido.',
      badgeText: 'Error',
      badgeColor: '#ef4444'
    }));
  }

  const expectedToken = generateQuickActionToken(solId);
  if (token !== expectedToken) {
    return res.status(403).send(renderQuickActionPage({
      success: false,
      title: 'Acceso No Autorizado',
      subtitle: 'El token de seguridad del enlace no es válido o ya caducó.',
      badgeText: 'Seguridad',
      badgeColor: '#ef4444'
    }));
  }

  try {
    const result = await db.approveDepositFromWhatsApp({
      solicitudId: solId,
      operatorPhone: '3221167469',
      operatorName: 'Don David Michel (Botón Seguro)'
    });

    if (result.status === 'not_found') {
      return res.status(404).send(renderQuickActionPage({
        success: false,
        title: 'Solicitud No Encontrada',
        subtitle: `La solicitud #${solId} no existe en la base de datos de Caja.`,
        badgeText: 'No Encontrada',
        badgeColor: '#ef4444'
      }));
    }

    if (result.status === 'already_resolved') {
      return res.send(renderQuickActionPage({
        success: false,
        title: 'Solicitud Ya Procesada',
        subtitle: `Esta solicitud #${solId} ya había sido procesada anteriormente como ${result.estado.toUpperCase()}.`,
        badgeText: 'Ya Resuelta',
        badgeColor: '#f59e0b'
      }));
    }

    if (result.status === 'success') {
      const { user: apostador, amount, saldoNuevo } = result;
      const montoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(amount);
      const nuevoSaldoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(saldoNuevo);

      const cashierNotice =
        `✅ *SOLICITUD #${solId} APROBADA CON CONFIRMACIÓN SEGURA* 💸\n\n` +
        `👤 *Aprobado por:* Don David Michel\n` +
        `👤 *Apostador:* ${apostador.nombre} (Folio #${apostador.folio})\n` +
        `💰 *Monto Acreditado:* *${montoFmt} MXN*\n` +
        `💵 *Nuevo Saldo:* *${nuevoSaldoFmt} MXN*\n\n` +
        `📲 *Estatus:* Saldo liberado y cliente notificado en su WhatsApp.`;

      for (const target of CASHIER_ADMIN_TARGETS) {
        try {
          await sendMessageToPhone(target.phone, cashierNotice);
        } catch (_) {}
      }

      const apostadorPhone = apostador.telefono || result.solicitud?.contacto_whatsapp;
      if (apostadorPhone) {
        try {
          const apostadorMsg =
            `✅ *¡Tu Depósito ha sido Acreditado!* 💸🐓\n\n` +
            `👤 *Apostador:* ${apostador.nombre} (Folio #${apostador.folio})\n` +
            `💰 *Monto Acreditado:* *${montoFmt} MXN*\n` +
            `💵 *Tu Saldo Disponible:* *${nuevoSaldoFmt} MXN*\n\n` +
            `🎉 Tu pago fue verificado exitosamente en nuestra cuenta bancaria Bancomer.\n` +
            `👉 *Ya puedes apostar en vivo en la sala:*\n` +
            `https://genesispro.vip/palenque/live\n\n` +
            `¡Mucho éxito en tus jugadas, compa! 🤠`;

          await sendMessageToPhone(apostadorPhone, apostadorMsg);
        } catch (_) {}
      }

      return res.send(renderQuickActionPage({
        success: true,
        title: '¡Depósito Aprobado!',
        subtitle: `El saldo fue liberado y acreditado inmediatamente al apostador.`,
        badgeText: 'Saldo Liberado en Vivo',
        details: `
          <div class="info-row"><span class="info-label">ID Solicitud:</span><span class="info-val">#${solId}</span></div>
          <div class="info-row"><span class="info-label">Apostador:</span><span class="info-val">${apostador.nombre} (Folio #${apostador.folio})</span></div>
          <div class="info-row"><span class="info-label">Monto Acreditado:</span><span class="info-val" style="color:#10b981;">${montoFmt} MXN</span></div>
          <div class="info-row"><span class="info-label">Nuevo Saldo:</span><span class="info-val">${nuevoSaldoFmt} MXN</span></div>
        `
      }));
    }
  } catch (err) {
    return res.status(500).send(renderQuickActionPage({
      success: false,
      title: 'Error al Procesar',
      subtitle: err.message,
      badgeText: 'Error',
      badgeColor: '#ef4444'
    }));
  }
});

// 3. Mostrar pantalla de revisión antes de rechazar
app.get('/api/whatsapp/quick-reject', async (req, res) => {
  const { id, token } = req.query;
  const solId = parseInt(id, 10);
  if (!solId) {
    return res.status(400).send(renderQuickActionPage({
      success: false,
      title: 'Solicitud Inválida',
      subtitle: 'El identificador de solicitud no es válido.',
      badgeText: 'Error',
      badgeColor: '#ef4444'
    }));
  }

  const expectedToken = generateQuickActionToken(solId);
  if (token !== expectedToken) {
    return res.status(403).send(renderQuickActionPage({
      success: false,
      title: 'Acceso No Autorizado',
      subtitle: 'El token de seguridad del enlace no es válido o ya caducó.',
      badgeText: 'Seguridad',
      badgeColor: '#ef4444'
    }));
  }

  try {
    const solRes = await db.pool.query(
      `SELECT s.*, u.nombre AS usuario_nombre, u.folio AS usuario_folio
       FROM lb_solicitudes_pago s
       JOIN lb_usuarios u ON u.id = s.usuario_id
       WHERE s.id = $1`,
      [solId]
    );

    if (solRes.rows.length === 0) {
      return res.status(404).send(renderQuickActionPage({
        success: false,
        title: 'Solicitud No Encontrada',
        subtitle: `La solicitud #${solId} no existe en la base de datos de Caja.`,
        badgeText: 'No Encontrada',
        badgeColor: '#ef4444'
      }));
    }

    const sol = solRes.rows[0];
    if (sol.estado !== 'pendiente') {
      return res.send(renderQuickActionPage({
        success: false,
        title: 'Solicitud Ya Procesada',
        subtitle: `Esta solicitud #${solId} ya había sido procesada anteriormente como ${sol.estado.toUpperCase()}.`,
        badgeText: 'Ya Resuelta',
        badgeColor: '#f59e0b'
      }));
    }

    return res.send(renderQuickConfirmPage({
      solId,
      token,
      sol,
      user: { nombre: sol.usuario_nombre, folio: sol.usuario_folio },
      action: 'reject'
    }));
  } catch (err) {
    return res.status(500).send(renderQuickActionPage({
      success: false,
      title: 'Error de Servidor',
      subtitle: err.message,
      badgeText: 'Error',
      badgeColor: '#ef4444'
    }));
  }
});

// 4. Ejecutar rechazo formal vía POST
app.post('/api/whatsapp/quick-reject', async (req, res) => {
  const { id, token, motivo } = req.body;
  const solId = parseInt(id, 10);
  if (!solId) {
    return res.status(400).send(renderQuickActionPage({
      success: false,
      title: 'Solicitud Inválida',
      subtitle: 'El identificador de solicitud no es válido.',
      badgeText: 'Error',
      badgeColor: '#ef4444'
    }));
  }

  const expectedToken = generateQuickActionToken(solId);
  if (token !== expectedToken) {
    return res.status(403).send(renderQuickActionPage({
      success: false,
      title: 'Acceso No Autorizado',
      subtitle: 'El token de seguridad del enlace no es válido o ya caducó.',
      badgeText: 'Seguridad',
      badgeColor: '#ef4444'
    }));
  }

  try {
    const razon = motivo || 'Comprobante no reflejado en cuenta bancaria Bancomer';
    const result = await db.rejectDepositFromWhatsApp({
      solicitudId: solId,
      operatorPhone: '3221167469',
      operatorName: 'Don David Michel (Botón Seguro)',
      motivo: razon
    });

    if (result.status === 'not_found') {
      return res.status(404).send(renderQuickActionPage({
        success: false,
        title: 'Solicitud No Encontrada',
        subtitle: `La solicitud #${solId} no existe en la base de datos de Caja.`,
        badgeText: 'No Encontrada',
        badgeColor: '#ef4444'
      }));
    }

    if (result.status === 'already_resolved') {
      return res.send(renderQuickActionPage({
        success: false,
        title: 'Solicitud Ya Procesada',
        subtitle: `Esta solicitud #${solId} ya había sido procesada anteriormente como ${result.estado.toUpperCase()}.`,
        badgeText: 'Ya Resuelta',
        badgeColor: '#f59e0b'
      }));
    }

    if (result.status === 'success') {
      const { user: apostador, solicitud } = result;
      const montoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(solicitud.monto);

      const cashierNotice =
        `⛔ *SOLICITUD #${solId} RECHAZADA CON CONFIRMACIÓN SEGURA* 🛑\n\n` +
        `👤 *Rechazado por:* Don David Michel\n` +
        `👤 *Apostador:* ${apostador?.nombre || 'Apostador'} (Folio #${apostador?.folio || '--'})\n` +
        `💰 *Monto:* ${montoFmt} MXN\n` +
        `📝 *Motivo:* ${razon}\n\n` +
        `📲 *Estatus:* Notificado al apostador.`;

      for (const target of CASHIER_ADMIN_TARGETS) {
        try {
          await sendMessageToPhone(target.phone, cashierNotice);
        } catch (_) {}
      }

      const apostadorPhone = apostador?.telefono || solicitud?.contacto_whatsapp;
      if (apostadorPhone) {
        try {
          const apostadorMsg =
            `⚠️ *Aviso de Caja sobre tu Comprobante de Depósito:* 📑\n\n` +
            `👤 *Apostador:* ${apostador?.nombre || 'Apostador'} (Folio #${apostador?.folio || '--'})\n` +
            `💰 *Monto reportado:* *${montoFmt} MXN*\n` +
            `❌ *Motivo:* ${razon}\n\n` +
            `Si tu transferencia ya fue descontada de tu banco, por favor comparte aquí la carátula o clave de rastreo SPEI completa para que el cajero lo revise nuevamente.`;

          await sendMessageToPhone(apostadorPhone, apostadorMsg);
        } catch (_) {}
      }

      return res.send(renderQuickActionPage({
        success: false,
        title: 'Solicitud Rechazada',
        subtitle: `La solicitud #${solId} fue rechazada y no se acreditó saldo.`,
        badgeText: 'Rechazada',
        badgeColor: '#ef4444',
        details: `
          <div class="info-row"><span class="info-label">ID Solicitud:</span><span class="info-val">#${solId}</span></div>
          <div class="info-row"><span class="info-label">Apostador:</span><span class="info-val">${apostador?.nombre || 'Apostador'} (Folio #${apostador?.folio || '--'})</span></div>
          <div class="info-row"><span class="info-label">Monto:</span><span class="info-val">${montoFmt} MXN</span></div>
          <div class="info-row"><span class="info-label">Motivo:</span><span class="info-val" style="color:#ef4444;">${razon}</span></div>
        `
      }));
    }
  } catch (err) {
    return res.status(500).send(renderQuickActionPage({
      success: false,
      title: 'Error al Procesar',
      subtitle: err.message,
      badgeText: 'Error',
      badgeColor: '#ef4444'
    }));
  }
});

// List participating WhatsApp Groups
app.get('/api/whatsapp/groups', async (req, res) => {
  try {
    const groups = await getParticipatingGroups();
    res.json({ success: true, count: groups.length, groups });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Get group invite code / URL
app.get('/api/whatsapp/group-invite', async (req, res) => {
  try {
    const groupId = req.query.groupId || '120363414487198161@g.us';
    const result = await getGroupInviteCode(groupId);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Broadcast announcement to a WhatsApp Group
app.post('/api/whatsapp/broadcast-group', async (req, res) => {
  const { groupId, text } = req.body;
  if (!groupId || !text) {
    return res.status(400).json({ success: false, error: 'Faltan parámetros groupId o text' });
  }
  try {
    const result = await sendMessageToGroup(groupId, text);
    res.json({ success: true, message: 'Comunicado enviado al grupo exitosamente', messageId: result?.key?.id });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Join WhatsApp Group via Invite Link or Code
app.post('/api/whatsapp/join-group', async (req, res) => {
  const { inviteLink, inviteCode } = req.body;
  const target = inviteLink || inviteCode;
  if (!target) {
    return res.status(400).json({ success: false, error: 'Faltan parámetros inviteLink o inviteCode' });
  }
  try {
    const result = await joinGroupViaInvite(target);
    res.json({
      success: true,
      message: `Bot unido exitosamente al grupo: ${result.subject || result.groupId}`,
      data: result
    });
  } catch (err) {
    console.error('[joinGroupViaInvite error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[GenesisPro WhatsApp Bot] Servidor escuchando en puerto ${PORT}`);
  startWhatsApp().catch(err => {
    console.error('[Baileys Fatal Error]:', err);
  });
});
