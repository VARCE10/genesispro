const crypto = require('crypto');
// Private keys never enter event state, public camera lists or announcements.
function createStore(now = Date.now) {
  const sessions = new Map();
  const isPrivate = key => String(key || '').split('/').pop().trim().startsWith('pv_');
  const owner = auth => auth && `${auth.id}:${auth.auth?.kind}:${auth.auth?.hash}`;
  function purge() { for (const [key, s] of sessions) if (s.expiresAt <= now()) sessions.delete(key); }
  function allowed(key, auth) { purge(); const s = sessions.get(key); return !!s && s.owner === owner(auth); }
  function stop(auth) { for (const [key, s] of sessions) if (s.owner === owner(auth)) sessions.delete(key); }
  function create(auth) {
    if (!auth?.id || !auth.auth?.hash) throw Error('Sesión de operador requerida');
    purge(); stop(auth);
    if (sessions.size >= 100) throw Error('Demasiadas pruebas simultáneas');
    const key = `pv_${crypto.randomBytes(24).toString('hex')}`;
    const expiresAt = now() + 15 * 60 * 1000;
    sessions.set(key, { owner: owner(auth), expiresAt });
    return { key, expiresAt, srtUrl: `srt://live.genesispro.vip:9999?streamid=default/live/${key}` };
  }
  return { isPrivate, allowed, create, stop };
}
module.exports = { createStore };
