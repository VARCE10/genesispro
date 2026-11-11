'use strict';
const crypto=require('crypto');const access=require('./operatorAccess');
const digest=s=>crypto.createHash('sha256').update(String(s)).digest('hex');
const tickets=new Map();
function prune(){const now=Date.now();for(const [key,v] of tickets)if(v.expires<now)tickets.delete(key);}
function issue(principal,auth,event='PALENQUE-LIVE'){
 prune();if(tickets.size>=10000)throw Object.assign(Error('Demasiadas conexiones pendientes. Intenta nuevamente.'),{statusCode:429});
 if(!principal?.id||!auth?.hash||!['bearer','operator_cookie'].includes(auth.kind))throw Object.assign(Error('Sesión no verificable.'),{statusCode:401});
 const token=crypto.randomBytes(32).toString('hex');tickets.set(digest(token),{id:principal.id,auth:{...auth},event,expires:Date.now()+20000});return token;
}
function consume(token,event){if(!/^[a-f0-9]{64}$/.test(String(token||'')))return null;const key=digest(token),item=tickets.get(key);tickets.delete(key);if(!item||item.expires<Date.now()||item.event!==event)return null;return item;}
async function validate(db,item){
 if(!item?.auth)return null;
 if(item.auth.kind==='operator_cookie'){
  const {rows:[u]}=await db.query(`SELECT u.id,u.folio,u.nombre,u.rol FROM lb_operator_sessions s JOIN lb_usuarios u ON u.id=s.usuario_id WHERE s.token_hash=$1 AND s.usuario_id=$2 AND s.expires_at>NOW() AND u.activo=TRUE AND u.rol IN ('admin','juez','cajero')`,[item.auth.hash,item.id]);return u||null;
 }
 const {rows:[u]}=await db.query('SELECT id,folio,nombre,rol,session_token FROM lb_usuarios WHERE id=$1 AND activo=TRUE',[item.id]);
 if(!u?.session_token||digest(u.session_token)!==item.auth.hash)return null;const {session_token,...publicUser}=u;return publicUser;
}
module.exports={issue,consume,validate,digest};
