/**
 * Reportes PDF — GenesisPro
 * Endpoints que generan HTML optimizado para impresión/PDF
 * con diseño profesional y branding completo.
 *
 * GET /reportes/:eventoId/finanzas   → Reporte financiero del evento
 * GET /reportes/:eventoId/sorteo/:ronda → Cuadro de peleas de una ronda
 */

const express = require('express');
const router = express.Router();
const { authenticateJWT } = require('../middleware/auth');
const { asyncHandler, Errors } = require('../middleware/errorHandler');
const { validateRequest: validate } = require('../middleware/validator');
const { param } = require('express-validator');
const db = require('../config/database');

const uuidParam = (field) => param(field).isUUID().withMessage(`${field} inválido`);

// Allow token via query param (for opening reports in new browser tab)
router.use((req, res, next) => {
  if (req.query.token && !req.headers.authorization) {
    req.headers.authorization = 'Bearer ' + req.query.token;
  }
  next();
});
router.use(authenticateJWT);

// ─── Helper: verify organizer ───
async function getEvento(eventoId, userId) {
  const { rows: [ev] } = await db.query(
    `SELECT e.*, u.nombre AS organizador_nombre, u.email AS organizador_email,
            u.nombre_gallera, u.logo_gallera_url
     FROM eventos_palenque e
     JOIN usuarios u ON u.id = e.organizador_id
     WHERE e.id = $1 AND e.deleted_at IS NULL`,
    [eventoId]
  );
  if (!ev) throw Errors.notFound('Evento');
  if (ev.organizador_id !== userId) throw Errors.forbidden('Solo el organizador puede generar reportes');
  return ev;
}

// ─── Plantilla base HTML ───
function baseTemplate({ title, subtitle, evento, bodyContent, orientation = 'portrait' }) {
  const fecha = evento.fecha ? new Date(evento.fecha).toLocaleDateString('es-MX', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) : '';
  const ahora = new Date().toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
  const logoUrl = evento.logo_gallera_url || 'https://api.genesispro.vip/palenque/logo.png';

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>genesispro.vip</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800;900&display=swap');

  @page {
    size: letter ${orientation === 'landscape' ? 'landscape' : 'portrait'};
    margin: 10mm 12mm 10mm 12mm;
  }
  @page :first { margin-top: 10mm; }
  @page { @top-left { content: ''; } @top-right { content: ''; } @bottom-left { content: ''; } @bottom-right { content: ''; } }

  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { font-family: 'Inter', -apple-system, sans-serif; font-size: 11px; color: #1a1a2e; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }

  /* ── Header ── */
  .report-header {
    display: flex;
    align-items: center;
    gap: 20px;
    padding: 20px 24px;
    background: linear-gradient(135deg, #0F172A 0%, #1E293B 60%, #0F172A 100%);
    border-radius: 8px;
    margin-bottom: 6px;
    position: relative;
    overflow: hidden;
  }
  .report-header::before {
    content: '';
    position: absolute;
    top: 0; left: 0; right: 0;
    height: 3px;
    background: linear-gradient(90deg, #10B981, #F59E0B, #6366F1);
  }
  .header-logo {
    width: 72px;
    height: 72px;
    border-radius: 12px;
    object-fit: contain;
    flex-shrink: 0;
    filter: drop-shadow(0 2px 8px rgba(245,158,11,0.3));
  }
  .header-info { flex: 1; }
  .header-brand {
    font-size: 22px;
    font-weight: 900;
    color: #F59E0B;
    letter-spacing: 2px;
    text-transform: uppercase;
    line-height: 1.1;
  }
  .header-brand span { color: #10B981; font-weight: 400; font-size: 11px; letter-spacing: 3px; display: block; margin-top: 2px; }
  .header-title {
    color: #e2e8f0;
    font-size: 13px;
    font-weight: 600;
    margin-top: 8px;
    letter-spacing: 0.5px;
  }
  .header-right {
    text-align: right;
    flex-shrink: 0;
  }
  .header-right .event-name {
    color: #fff;
    font-size: 14px;
    font-weight: 800;
    max-width: 220px;
    text-align: right;
  }
  .header-right .event-date {
    color: #94a3b8;
    font-size: 10px;
    margin-top: 4px;
    font-weight: 500;
  }
  .header-right .event-code {
    display: inline-block;
    margin-top: 6px;
    background: rgba(16,185,129,0.15);
    color: #10B981;
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 3px;
    padding: 3px 10px;
    border-radius: 4px;
    border: 1px solid rgba(16,185,129,0.3);
  }

  /* ── Event info strip ── */
  .event-strip {
    display: flex;
    gap: 16px;
    padding: 10px 16px;
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 6px;
    margin-bottom: 16px;
    flex-wrap: wrap;
  }
  .strip-item {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .strip-label { color: #64748b; font-size: 9px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; }
  .strip-value { color: #1e293b; font-size: 11px; font-weight: 600; }

  /* ── Sections ── */
  .section {
    margin-bottom: 18px;
    page-break-inside: avoid;
  }
  .section-title {
    font-size: 12px;
    font-weight: 800;
    color: #0F172A;
    text-transform: uppercase;
    letter-spacing: 2px;
    padding-bottom: 6px;
    border-bottom: 2px solid #10B981;
    margin-bottom: 10px;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .section-title .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #10B981;
    flex-shrink: 0;
  }

  /* ── Summary cards ── */
  .summary-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 10px;
    margin-bottom: 16px;
  }
  .summary-card {
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 6px;
    padding: 12px 14px;
    text-align: center;
  }
  .summary-card.highlight {
    background: linear-gradient(135deg, #0F172A, #1E293B);
    border-color: #334155;
  }
  .summary-card.highlight .sc-value { color: #10B981; }
  .summary-card.highlight .sc-label { color: #94a3b8; }
  .summary-card.green { border-left: 3px solid #10B981; }
  .summary-card.amber { border-left: 3px solid #F59E0B; }
  .summary-card.red { border-left: 3px solid #EF4444; }
  .summary-card.blue { border-left: 3px solid #6366F1; }
  .sc-value {
    font-size: 20px;
    font-weight: 900;
    color: #0F172A;
    line-height: 1.1;
  }
  .sc-label {
    font-size: 8px;
    font-weight: 700;
    color: #64748b;
    text-transform: uppercase;
    letter-spacing: 1px;
    margin-top: 4px;
  }

  /* ── Tables ── */
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 10px;
  }
  thead th {
    background: #0F172A;
    color: #e2e8f0;
    padding: 8px 10px;
    text-align: left;
    font-weight: 700;
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 1px;
  }
  thead th:first-child { border-radius: 6px 0 0 0; }
  thead th:last-child { border-radius: 0 6px 0 0; }
  tbody td {
    padding: 7px 10px;
    border-bottom: 1px solid #f1f5f9;
    vertical-align: middle;
  }
  tbody tr:nth-child(even) { background: #f8fafc; }
  tbody tr:hover { background: #f1f5f9; }
  .text-right { text-align: right; }
  .text-center { text-align: center; }
  .font-bold { font-weight: 700; }
  .font-mono { font-family: 'SF Mono', 'Cascadia Code', monospace; }
  .text-green { color: #10B981; }
  .text-red { color: #EF4444; }
  .text-amber { color: #D97706; }
  .text-muted { color: #94a3b8; }

  /* ── Badges ── */
  .badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 10px;
    font-size: 8px;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }
  .badge-green { background: #D1FAE5; color: #065F46; }
  .badge-amber { background: #FEF3C7; color: #92400E; }
  .badge-red { background: #FEE2E2; color: #991B1B; }
  .badge-blue { background: #E0E7FF; color: #3730A3; }
  .badge-gray { background: #F3F4F6; color: #374151; }

  /* ── Fight card (sorteo) ── */
  .fight-card {
    display: flex;
    align-items: stretch;
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    overflow: hidden;
    margin-bottom: 8px;
    page-break-inside: avoid;
  }
  .fight-num {
    background: #0F172A;
    color: #F59E0B;
    font-size: 16px;
    font-weight: 900;
    min-width: 48px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 8px;
  }
  .fight-body {
    flex: 1;
    display: flex;
    align-items: center;
  }
  .fight-corner {
    flex: 1;
    padding: 10px 14px;
  }
  .fight-corner.rojo { background: #FFF1F2; border-left: 3px solid #EF4444; }
  .fight-corner.verde { background: #F0FDF4; border-left: 3px solid #10B981; }
  .corner-label { font-size: 7px; font-weight: 800; text-transform: uppercase; letter-spacing: 2px; margin-bottom: 2px; }
  .corner-label.rojo { color: #EF4444; }
  .corner-label.verde { color: #10B981; }
  .corner-name { font-size: 12px; font-weight: 700; color: #0F172A; }
  .corner-detail { font-size: 9px; color: #64748b; margin-top: 2px; }
  .fight-vs {
    font-size: 11px;
    font-weight: 900;
    color: #94a3b8;
    padding: 0 10px;
    flex-shrink: 0;
  }
  .fight-meta {
    min-width: 70px;
    padding: 8px 12px;
    text-align: center;
    background: #f8fafc;
    border-left: 1px solid #e2e8f0;
    font-size: 9px;
    color: #64748b;
  }
  .fight-meta .diff { font-size: 11px; font-weight: 800; color: #0F172A; }

  /* ── Footer ── */
  .report-footer {
    margin-top: 20px;
    padding: 14px 20px;
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 6px;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .footer-left {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .footer-logo {
    width: 28px;
    height: 28px;
    border-radius: 6px;
    object-fit: contain;
    opacity: 0.6;
  }
  .footer-text { font-size: 8px; color: #94a3b8; font-weight: 600; letter-spacing: 1px; text-transform: uppercase; }
  .footer-text a { color: #10B981; text-decoration: none; }
  .footer-right { font-size: 8px; color: #94a3b8; text-align: right; }
  .footer-right .gen { font-size: 7px; }

  /* ── Print ── */
  @media print {
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .no-print { display: none !important; }
    .report-header, .summary-card.highlight, thead th { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }

  /* ── Print button (hidden on print) ── */
  .print-bar {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    background: #0F172A;
    padding: 12px 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 16px;
    z-index: 100;
    box-shadow: 0 -4px 20px rgba(0,0,0,0.3);
  }
  .print-btn {
    background: linear-gradient(135deg, #10B981, #059669);
    color: #fff;
    border: none;
    padding: 10px 28px;
    border-radius: 6px;
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
    letter-spacing: 1px;
    font-family: 'Inter', sans-serif;
  }
  .print-btn:hover { opacity: 0.9; }
  .print-hint { color: #94a3b8; font-size: 11px; }
</style>
</head>
<body>

  <!-- Print bar -->
  <div class="print-bar no-print">
    <span class="print-hint">Desactiva "Encabezados y pies de pagina" en las opciones de impresion para un PDF limpio</span>
    <button class="print-btn" id="btn-print">Imprimir / Guardar PDF</button>
  </div>
  <script>document.getElementById('btn-print').addEventListener('click', function() { window.print(); });</script>

  <!-- Header -->
  <div class="report-header">
    <img class="header-logo" src="${logoUrl}" alt="Logo" />
    <div class="header-info">
      <div class="header-brand">GenesisPro<span>Sistema Profesional de Gestion Galistica</span></div>
      <div class="header-title">${title}</div>
    </div>
    <div class="header-right">
      <div class="event-name">${esc(evento.nombre || 'Evento')}</div>
      <div class="event-date">${fecha}</div>
      ${evento.codigo_acceso ? `<div class="event-code">${evento.codigo_acceso}</div>` : ''}
    </div>
  </div>

  <!-- Event strip -->
  <div class="event-strip">
    ${evento.organizador_nombre ? `<div class="strip-item"><span class="strip-label">Organizador</span><span class="strip-value">${esc(evento.organizador_nombre)}</span></div>` : ''}
    ${evento.nombre_gallera ? `<div class="strip-item"><span class="strip-label">Gallera</span><span class="strip-value">${esc(evento.nombre_gallera)}</span></div>` : ''}
    ${evento.lugar ? `<div class="strip-item"><span class="strip-label">Lugar</span><span class="strip-value">${esc(evento.lugar)}</span></div>` : ''}
    ${evento.tipo_derby ? `<div class="strip-item"><span class="strip-label">Formato</span><span class="strip-value">${esc(evento.tipo_derby)}</span></div>` : ''}
    ${evento.costo_inscripcion ? `<div class="strip-item"><span class="strip-label">Inscripcion</span><span class="strip-value">$${fmt(evento.costo_inscripcion)}</span></div>` : ''}
    ${evento.costo_por_pelea ? `<div class="strip-item"><span class="strip-label">Apuesta/Pelea</span><span class="strip-value">$${fmt(evento.costo_por_pelea)}</span></div>` : ''}
    ${subtitle ? `<div class="strip-item"><span class="strip-label">Reporte</span><span class="strip-value">${subtitle}</span></div>` : ''}
  </div>

  <!-- Body content -->
  ${bodyContent}

  <!-- Footer -->
  <div class="report-footer">
    <div class="footer-left">
      <img class="footer-logo" src="${logoUrl}" alt="" />
      <div>
        <div class="footer-text">GenesisPro &mdash; <a href="https://genesispro.vip">genesispro.vip</a></div>
        <div class="footer-text" style="margin-top: 2px;">Contacto: info@genesispro.vip</div>
      </div>
    </div>
    <div class="footer-right">
      <div>Generado: ${ahora}</div>
      <div class="gen">Documento generado automaticamente por GenesisPro</div>
    </div>
  </div>

  <div style="height: 60px;"></div>
</body>
</html>`;
}

function esc(s) {
  if (!s) return '';
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmt(n) {
  return Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

function fmtMoney(n) {
  return '$' + fmt(n);
}

// ═══════════════════════════════════════════════════════
// ─── REPORTE FINANCIERO ───
// ═══════════════════════════════════════════════════════
router.get('/:eventoId/finanzas',
  uuidParam('eventoId'),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;
    const evento = await getEvento(eventoId, req.userId);

    // Financial summary
    const { rows: [totals] } = await db.query(
      `SELECT
        COALESCE(SUM(CASE WHEN tipo = 'ingreso' AND estado = 'pagado' THEN monto END), 0) AS total_recaudado,
        COALESCE(SUM(CASE WHEN tipo = 'ingreso' AND estado = 'pendiente' THEN monto END), 0) AS total_pendiente,
        COALESCE(SUM(CASE WHEN tipo = 'egreso' AND estado = 'pagado' THEN monto END), 0) AS total_gastos,
        COALESCE(SUM(CASE WHEN tipo = 'egreso' AND estado = 'pendiente' THEN monto END), 0) AS gastos_pendientes,
        COALESCE(SUM(CASE WHEN concepto = 'inscripcion' AND estado = 'pagado' THEN monto END), 0) AS inscripciones_cobradas,
        COALESCE(SUM(CASE WHEN concepto = 'inscripcion' AND estado = 'pendiente' THEN monto END), 0) AS inscripciones_pendientes,
        COUNT(DISTINCT CASE WHEN concepto = 'inscripcion' AND estado = 'pagado' THEN partido_id END) AS partidos_pagados,
        COUNT(DISTINCT CASE WHEN concepto = 'inscripcion' AND estado = 'pendiente' THEN partido_id END) AS partidos_pendientes,
        COALESCE(SUM(CASE WHEN concepto = 'corretaje' AND estado = 'pagado' THEN monto END), 0) AS corretaje_cobrado,
        COALESCE(SUM(CASE WHEN concepto = 'corretaje' AND estado = 'pendiente' THEN monto END), 0) AS corretaje_pendiente,
        COALESCE(SUM(CASE WHEN concepto = 'comodin' THEN monto END), 0) AS comodines_total,
        COALESCE(SUM(CASE WHEN concepto = 'inscripcion' THEN monto END), 0) AS inscripciones_total,
        COALESCE(SUM(CASE WHEN concepto = 'pelea_perdida' AND estado = 'pendiente' THEN monto END), 0) AS peleas_por_cobrar,
        COALESCE(SUM(CASE WHEN concepto = 'pelea_ganada' AND estado = 'pendiente' THEN monto END), 0) AS peleas_por_pagar
      FROM pagos_evento WHERE evento_id = $1 AND estado != 'cancelado'`,
      [eventoId]
    );

    // Balance per partido
    const { rows: balances } = await db.query(
      `SELECT
        pd.nombre AS partido_nombre, pd.numero_partido, pd.es_comodin,
        COALESCE(SUM(CASE WHEN p.tipo = 'ingreso' AND p.estado = 'pagado' THEN p.monto END), 0) AS cobrado,
        COALESCE(SUM(CASE WHEN p.tipo = 'ingreso' AND p.estado = 'pendiente' THEN p.monto END), 0) AS por_cobrar,
        COALESCE(SUM(CASE WHEN p.tipo = 'egreso' AND p.estado = 'pagado' THEN p.monto END), 0) AS pagado,
        COALESCE(SUM(CASE WHEN p.tipo = 'egreso' AND p.estado = 'pendiente' THEN p.monto END), 0) AS por_pagar,
        COUNT(CASE WHEN p.concepto = 'inscripcion' AND p.estado = 'pagado' THEN 1 END) > 0 AS inscripcion_pagada,
        COUNT(CASE WHEN p.concepto = 'pelea_ganada' THEN 1 END) AS peleas_ganadas,
        COUNT(CASE WHEN p.concepto = 'pelea_perdida' THEN 1 END) AS peleas_perdidas
      FROM partidos_derby pd
      LEFT JOIN pagos_evento p ON p.partido_id = pd.id AND p.estado != 'cancelado'
      WHERE pd.evento_id = $1 AND pd.estado = 'activo'
      GROUP BY pd.nombre, pd.id, pd.numero_partido, pd.es_comodin
      ORDER BY pd.numero_partido`,
      [eventoId]
    );

    // Caja libre
    const { rows: caja } = await db.query(
      `SELECT tipo, concepto, monto, created_at FROM caja_evento WHERE evento_id = $1 ORDER BY created_at`,
      [eventoId]
    );
    const cajaIngresos = caja.filter(r => r.tipo === 'ingreso').reduce((s, r) => s + Number(r.monto), 0);
    const cajaEgresos = caja.filter(r => r.tipo === 'egreso').reduce((s, r) => s + Number(r.monto), 0);

    const totalRecaudado = parseFloat(totals.total_recaudado);
    const totalPendiente = parseFloat(totals.total_pendiente);
    const totalGastos = parseFloat(totals.total_gastos);
    const balanceNeto = totalRecaudado - totalGastos;
    const bolsaCampeon = parseFloat(totals.inscripciones_total) - parseFloat(totals.comodines_total);

    // Build HTML
    let body = '';

    // Summary cards
    body += `<div class="section">
      <div class="section-title"><div class="dot"></div>Resumen General</div>
      <div class="summary-grid">
        <div class="summary-card highlight">
          <div class="sc-value">${fmtMoney(balanceNeto + cajaIngresos - cajaEgresos)}</div>
          <div class="sc-label">Balance Neto</div>
        </div>
        <div class="summary-card green">
          <div class="sc-value">${fmtMoney(totalRecaudado)}</div>
          <div class="sc-label">Total Recaudado</div>
        </div>
        <div class="summary-card amber">
          <div class="sc-value">${fmtMoney(totalPendiente)}</div>
          <div class="sc-label">Pendiente x Cobrar</div>
        </div>
        <div class="summary-card red">
          <div class="sc-value">${fmtMoney(totalGastos)}</div>
          <div class="sc-label">Total Gastos</div>
        </div>
      </div>
      <div class="summary-grid">
        <div class="summary-card blue">
          <div class="sc-value">${fmtMoney(parseFloat(totals.inscripciones_cobradas))}</div>
          <div class="sc-label">Inscripciones Cobradas</div>
        </div>
        <div class="summary-card green">
          <div class="sc-value">${fmtMoney(parseFloat(totals.corretaje_cobrado) + parseFloat(totals.corretaje_pendiente))}</div>
          <div class="sc-label">Corretaje Total</div>
        </div>
        <div class="summary-card amber">
          <div class="sc-value">${fmtMoney(bolsaCampeon)}</div>
          <div class="sc-label">Bolsa Campeon</div>
        </div>
        <div class="summary-card">
          <div class="sc-value">${parseInt(totals.partidos_pagados)} / ${parseInt(totals.partidos_pagados) + parseInt(totals.partidos_pendientes)}</div>
          <div class="sc-label">Partidos Pagados</div>
        </div>
      </div>
    </div>`;

    // Balance por partido
    if (balances.length > 0) {
      body += `<div class="section">
        <div class="section-title"><div class="dot"></div>Balance por Partido</div>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Partido</th>
              <th>Tipo</th>
              <th>Inscripcion</th>
              <th class="text-right">Cobrado</th>
              <th class="text-right">Por Cobrar</th>
              <th class="text-right">Pagado</th>
              <th class="text-right">Por Pagar</th>
              <th class="text-center">G/P</th>
            </tr>
          </thead>
          <tbody>`;

      balances.forEach((b, i) => {
        const saldo = Number(b.cobrado) - Number(b.pagado);
        body += `<tr>
          <td class="font-bold text-center">${b.numero_partido || i + 1}</td>
          <td class="font-bold">${esc(b.partido_nombre)}</td>
          <td>${b.es_comodin ? '<span class="badge badge-amber">Comodin</span>' : '<span class="badge badge-gray">Normal</span>'}</td>
          <td class="text-center">${b.inscripcion_pagada ? '<span class="badge badge-green">Pagada</span>' : '<span class="badge badge-red">Pendiente</span>'}</td>
          <td class="text-right font-mono text-green font-bold">${fmtMoney(b.cobrado)}</td>
          <td class="text-right font-mono text-amber">${fmtMoney(b.por_cobrar)}</td>
          <td class="text-right font-mono text-red">${fmtMoney(b.pagado)}</td>
          <td class="text-right font-mono text-amber">${fmtMoney(b.por_pagar)}</td>
          <td class="text-center font-bold">${b.peleas_ganadas}/${b.peleas_perdidas}</td>
        </tr>`;
      });

      body += `</tbody></table></div>`;
    }

    // Caja libre
    if (caja.length > 0) {
      body += `<div class="section">
        <div class="section-title"><div class="dot"></div>Caja Libre (Ingresos / Egresos Adicionales)</div>
        <table>
          <thead>
            <tr>
              <th>Tipo</th>
              <th>Concepto</th>
              <th class="text-right">Monto</th>
              <th>Fecha</th>
            </tr>
          </thead>
          <tbody>`;

      caja.forEach(c => {
        const esIngreso = c.tipo === 'ingreso';
        body += `<tr>
          <td><span class="badge ${esIngreso ? 'badge-green' : 'badge-red'}">${esIngreso ? 'Ingreso' : 'Egreso'}</span></td>
          <td>${esc(c.concepto)}</td>
          <td class="text-right font-mono font-bold ${esIngreso ? 'text-green' : 'text-red'}">${fmtMoney(c.monto)}</td>
          <td class="text-muted">${new Date(c.created_at).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}</td>
        </tr>`;
      });

      body += `<tr style="background:#f1f5f9; font-weight:800;">
          <td colspan="2" class="text-right">Total Caja</td>
          <td class="text-right font-mono ${(cajaIngresos - cajaEgresos) >= 0 ? 'text-green' : 'text-red'}">${fmtMoney(cajaIngresos - cajaEgresos)}</td>
          <td class="text-muted">Ingresos: ${fmtMoney(cajaIngresos)} | Egresos: ${fmtMoney(cajaEgresos)}</td>
        </tr>`;
      body += `</tbody></table></div>`;
    }

    const html = baseTemplate({
      title: 'Reporte Financiero',
      subtitle: 'Finanzas del Evento',
      evento,
      bodyContent: body,
    });

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  })
);

// ═══════════════════════════════════════════════════════
// ─── REPORTE SORTEO / PELEAS POR RONDA ───
// ═══════════════════════════════════════════════════════
router.get('/:eventoId/sorteo/:ronda',
  uuidParam('eventoId'),
  param('ronda').isInt({ min: 1 }).withMessage('Numero de ronda invalido'),
  validate,
  asyncHandler(async (req, res) => {
    const { eventoId } = req.params;
    const rondaNum = parseInt(req.params.ronda);
    const evento = await getEvento(eventoId, req.userId);

    // Get ronda
    const { rows: [ronda] } = await db.query(
      `SELECT * FROM rondas_derby WHERE evento_id = $1 AND numero_ronda = $2`,
      [eventoId, rondaNum]
    );
    if (!ronda) throw Errors.notFound(`Ronda ${rondaNum}`);

    // Get peleas de esta ronda
    const { rows: peleas } = await db.query(
      `SELECT p.numero_pelea, p.resultado, p.estado, p.anillo, p.navaja_derecha_a, p.duracion_minutos,
              p.peso_rojo, p.peso_verde, p.placa_rojo, p.placa_verde,
              pr.nombre AS nombre_rojo, pv.nombre AS nombre_verde,
              ar.peso AS ave_peso_rojo, ar.anillo AS ave_anillo_rojo,
              av.peso AS ave_peso_verde, av.anillo AS ave_anillo_verde
       FROM peleas p
       LEFT JOIN partidos_derby pr ON pr.id = p.partido_derby_rojo_id
       LEFT JOIN partidos_derby pv ON pv.id = p.partido_derby_verde_id
       LEFT JOIN aves_derby ar ON ar.id = p.ave_roja_derby_id
       LEFT JOIN aves_derby av ON av.id = p.ave_verde_derby_id
       WHERE p.evento_id = $1 AND p.ronda_id = $2
       ORDER BY p.numero_pelea`,
      [eventoId, ronda.id]
    );

    let body = '';

    // Ronda info
    const rondaLabel = `Ronda ${rondaNum}${ronda.ganadores_vs_perdedores ? ' (Ganadores vs Perdedores)' : ''}`;

    body += `<div class="section">
      <div class="section-title"><div class="dot"></div>${esc(rondaLabel)} &mdash; ${peleas.length} Peleas</div>`;

    if (peleas.length === 0) {
      body += `<p style="color:#64748b; padding: 20px; text-align: center;">No hay peleas registradas en esta ronda.</p>`;
    } else {
      peleas.forEach(p => {
        const pesoR = p.peso_rojo || p.ave_peso_rojo || 0;
        const pesoV = p.peso_verde || p.ave_peso_verde || 0;
        const diff = Math.abs(pesoR - pesoV);
        const anilloR = p.placa_rojo || p.ave_anillo_rojo || '';
        const anilloV = p.placa_verde || p.ave_anillo_verde || '';

        let resultBadge = '';
        if (p.estado === 'finalizada' && p.resultado) {
          if (p.resultado === 'rojo') resultBadge = '<span class="badge badge-red">Gana Rojo</span>';
          else if (p.resultado === 'verde') resultBadge = '<span class="badge badge-green">Gana Verde</span>';
          else if (p.resultado === 'tabla') resultBadge = '<span class="badge badge-gray">Tabla</span>';
        }

        body += `<div class="fight-card">
          <div class="fight-num">${p.numero_pelea}</div>
          <div class="fight-body">
            <div class="fight-corner rojo">
              <div class="corner-label rojo">Rojo</div>
              <div class="corner-name">${esc(p.nombre_rojo || 'TBD')}</div>
              <div class="corner-detail">${pesoR ? pesoR + 'g' : '--'}${anilloR ? ' | ' + esc(anilloR) : ''}</div>
            </div>
            <div class="fight-vs">VS</div>
            <div class="fight-corner verde">
              <div class="corner-label verde">Verde</div>
              <div class="corner-name">${esc(p.nombre_verde || 'TBD')}</div>
              <div class="corner-detail">${pesoV ? pesoV + 'g' : '--'}${anilloV ? ' | ' + esc(anilloV) : ''}</div>
            </div>
          </div>
          <div class="fight-meta">
            <div class="diff">${diff ? diff + 'g' : '--'}</div>
            <div>diferencia</div>
            ${p.anillo ? `<div style="margin-top:4px;font-weight:700;">Anillo ${esc(p.anillo)}</div>` : ''}
            ${resultBadge ? `<div style="margin-top:4px;">${resultBadge}</div>` : ''}
          </div>
        </div>`;
      });
    }

    body += `</div>`;

    const html = baseTemplate({
      title: `Sorteo — Ronda ${rondaNum}`,
      subtitle: rondaLabel,
      evento,
      bodyContent: body,
      orientation: 'portrait',
    });

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  })
);

module.exports = router;
