'use strict';
const crypto = require('crypto');
const cookieName = 'gp_operator_session';
const lifetime = 8 * 60 * 60 * 1000;
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const schemaSQL = `
CREATE TABLE IF NOT EXISTS lb_operator_sessions (
  token_hash VARCHAR(64) PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES lb_usuarios(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS lb_operator_sessions_user_idx ON lb_operator_sessions(usuario_id);
CREATE TABLE IF NOT EXISTS lb_operator_invites (
  token_hash VARCHAR(64) PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  used_by INTEGER REFERENCES lb_usuarios(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;
function readCookie(req) {
  const parts = String(req.headers.cookie || '').split(';');
  for (const part of parts) {
    const i = part.indexOf('=');
    if (part.slice(0,i).trim() === cookieName) {
      const token = part.slice(i+1).trim();
      return /^[a-f0-9]{64}$/.test(token) ? token : '';
    }
  }
  return '';
}
function assertOrigin(req, Errors) {
  if (['GET','HEAD','OPTIONS'].includes(req.method)) return;
  const origin = req.headers.origin || req.headers.referer || '';
  if (!origin) return; // Same-origin request without explicit Origin header
  const isAllowed = /^https:\/\/([a-z0-9-]+\.)?genesispro\.vip(:[0-9]+)?(\/|$)/i.test(origin) ||
                    origin.startsWith('https://genesispro.vip') ||
                    origin.startsWith('https://saldos.genesispro.vip') ||
                    origin.startsWith('https://caja.genesispro.vip') ||
                    origin.startsWith('https://www.genesispro.vip') ||
                    origin.includes('localhost') ||
                    origin.includes('127.0.0.1');
  if (!isAllowed) throw Errors.forbidden('Origen de operación no permitido.');
}

async function findSession(db, req, Errors) {
  const token = readCookie(req);
  if (!token) return null;
  assertOrigin(req, Errors);
  const { rows: [operator] } = await db.query(`SELECT u.id,u.folio,u.username,u.nombre,u.rol FROM lb_operator_sessions s JOIN lb_usuarios u ON u.id=s.usuario_id WHERE s.token_hash=$1 AND s.expires_at>NOW() AND u.activo=TRUE AND u.rol IN ('admin','juez','cajero')`, [digest(token)]);
  return operator || null;
}
async function issueSession(client, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await client.query('DELETE FROM lb_operator_sessions WHERE expires_at<NOW()');
  await client.query("INSERT INTO lb_operator_sessions (token_hash,usuario_id,expires_at) VALUES ($1,$2,NOW()+INTERVAL '8 hours')", [digest(token), userId]);
  return token;
}
function setCookie(res, token) { res.cookie(cookieName, token, { httpOnly:true, secure:true, sameSite:'lax', domain:'.genesispro.vip', maxAge:lifetime, path:'/api/v1/live-betting' }); }
function clearCookie(res) { res.clearCookie(cookieName, { httpOnly:true, secure:true, sameSite:'lax', domain:'.genesispro.vip', path:'/api/v1/live-betting' }); }
module.exports = { schemaSQL, cookieName, digest, readCookie, assertOrigin, findSession, issueSession, setCookie, clearCookie };
