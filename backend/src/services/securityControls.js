'use strict';
const access=require('./operatorAccess');
const schemaSQL=`
CREATE TABLE IF NOT EXISTS lb_security_events (
 id BIGSERIAL PRIMARY KEY,actor_id INTEGER REFERENCES lb_usuarios(id),accion VARCHAR(80) NOT NULL,
 objetivo_id INTEGER,detalle JSONB NOT NULL DEFAULT '{}',created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS lb_security_events_actor_idx ON lb_security_events(actor_id,id DESC);
CREATE TABLE IF NOT EXISTS lb_operator_stepups (
 token_hash VARCHAR(64) PRIMARY KEY REFERENCES lb_operator_sessions(token_hash) ON DELETE CASCADE,
 expires_at TIMESTAMPTZ NOT NULL
);
`;
async function record(client,actor,action,target,detail={}){await client.query('INSERT INTO lb_security_events(actor_id,accion,objetivo_id,detalle) VALUES($1,$2,$3,$4::jsonb)',[actor?.id||null,action,target||null,JSON.stringify(detail)]);}
async function requireRecent(client,req,Errors){
 const token=access.readCookie(req);if(!token)throw Errors.forbidden('Inicia sesión de operador y confirma tu contraseña para este cambio.');
 const {rows:[verified]}=await client.query('SELECT s.usuario_id FROM lb_operator_stepups v JOIN lb_operator_sessions s ON s.token_hash=v.token_hash WHERE v.token_hash=$1 AND s.usuario_id=$2 AND v.expires_at>NOW() AND s.expires_at>NOW()',[access.digest(token),req.lbOperator.id]);
 if(!verified)throw Errors.forbidden('Confirma nuevamente tu contraseña antes de realizar este cambio sensible.');
}
const bankFields=['banco_nombre','banco_clabe','banco_beneficiario','whatsapp_cajero'];
const numericFields=['comision_pct','cargo_retiro_sin_jugar_pct','deposito_minimo'];
function sensitiveChanges(input,event){return [...bankFields,...numericFields].filter(k=>input[k]!==undefined&&input[k]!==null&&(numericFields.includes(k)?Number(input[k])!==Number(event[k]):String(input[k]).trim()!==String(event[k]||'').trim()));}
function authorize(req,res,next){
 const role=req.lbOperator?.rol;let path=(req.originalUrl||req.path||'').split('?')[0].replace(/^\/api\/v1\/live-betting/,'');
 let roles=['admin'];
 if(/^\/admin\/(session|dashboard|stream-token|realtime-ticket|security\/reauth)$/.test(path))roles=['admin','juez','cajero'];
 else if(/^\/admin\/cajero\//.test(path)||/^\/admin\/contabilidad(?:\/|$)/.test(path)||path==='/admin/usuarios'||path==='/admin/evento/ventana-caja')roles=['admin','cajero'];
 else if(path==='/admin/private-preview')roles=['admin','juez'];
 else if(/^\/admin\/(partidos|cotejo|peleas)(?:\/|$)/.test(path)||path==='/admin/evento/camara-principal')roles=['admin','juez'];
 if(roles.includes(role))return next();
 const e=Object.assign(Error('Tu rol no tiene permiso para esta operación.'),{statusCode:403,code:'FORBIDDEN',isOperational:true});return next(e);
}
module.exports={schemaSQL,record,requireRecent,sensitiveChanges,authorize};
