'use strict';
const crypto=require('crypto'),security=require('./securityControls'),tickets=require('./paymentTickets');
const schemaSQL=`CREATE TABLE IF NOT EXISTS lb_pago_correcciones (
 id BIGSERIAL PRIMARY KEY,solicitud_id INTEGER NOT NULL REFERENCES lb_solicitudes_pago(id),operador_id INTEGER NOT NULL REFERENCES lb_usuarios(id),
 clave VARCHAR(96) NOT NULL,request_hash CHAR(64) NOT NULL,referencia_anterior VARCHAR(120) NOT NULL,referencia_nueva VARCHAR(120) NOT NULL,
 motivo VARCHAR(600) NOT NULL,aviso_id BIGINT REFERENCES lb_caja_avisos(id),created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),UNIQUE(operador_id,clave)
);
CREATE INDEX IF NOT EXISTS lb_pago_correcciones_sol_idx ON lb_pago_correcciones(solicitud_id,id);`;
async function correct(db,req,Errors){
 const actor=req.lbOperator;if(actor?.rol!=='admin')throw Errors.forbidden('Solo administración corrige la documentación de un pago.');
 const id=String(req.params.id||''),body=req.body||{},keys=['referencia_nueva','referencia_esperada','motivo'];
 if(!/^\d{1,10}$/.test(id)||Object.keys(body).some(k=>!keys.includes(k)))throw Errors.badRequest('Esta operación solo permite corregir la referencia documental.');
 const reference=String(body.referencia_nueva||'').trim(),previous=String(body.referencia_esperada??'').trim(),reason=String(body.motivo||'').trim(),key=String(req.headers['idempotency-key']||'');
 if(reference.length<3||reference.length>120||previous.length>120||/[\u0000-\u001f\u007f]/.test(reference)||reason.length<5||reason.length>600||!/^[A-Za-z0-9_-]{16,96}$/.test(key))throw Errors.badRequest('Revisa la referencia, el motivo (5 a 600 caracteres) y el identificador de corrección.');
 const hash=crypto.createHash('sha256').update(JSON.stringify({id,reference,previous,reason})).digest('hex');
 return db.transaction(async client=>{
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['payment-correction:'+actor.id+':'+key]);
  const {rows:[prior]}=await client.query('SELECT * FROM lb_pago_correcciones WHERE operador_id=$1 AND clave=$2',[actor.id,key]);
  if(prior){if(prior.request_hash!==hash)throw Errors.conflict('El identificador ya respalda otra corrección.');return {correccion:prior,repetida:true};}
  await security.requireRecent(client,req,Errors);
  const {rows:[sol]}=await client.query('SELECT * FROM lb_solicitudes_pago WHERE id=$1 FOR UPDATE',[id]);
  if(!sol)throw Errors.notFound('Solicitud');
  if(sol.tipo!=='retiro'||sol.estado!=='aprobada')throw Errors.badRequest('Solo se corrige la referencia de un retiro ya pagado.');
  if(sol.referencia_pago!==previous)throw Errors.conflict('La referencia cambió. Actualiza el historial antes de corregir.');
  if(reference===previous)throw Errors.badRequest('La nueva referencia coincide con la actual.');
  const {rows:[entry]}=await client.query('INSERT INTO lb_pago_correcciones(solicitud_id,operador_id,clave,request_hash,referencia_anterior,referencia_nueva,motivo) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[sol.id,actor.id,key,hash,previous,reference,reason]);
  const {rows:[updated]}=await client.query('UPDATE lb_solicitudes_pago SET referencia_pago=$1 WHERE id=$2 RETURNING *',[reference,sol.id]);
  const detail={correccion_id:entry.id,referencia_anterior:previous,referencia_nueva:reference,motivo:reason};
  await client.query("INSERT INTO lb_solicitud_historial(solicitud_id,accion,operador_id,detalle) VALUES($1,'referencia_corregida',$2,$3::jsonb)",[sol.id,actor.id,JSON.stringify(detail)]);
  await security.record(client,actor,'payment_reference_corrected',sol.usuario_id,{solicitud_id:sol.id,correccion_id:entry.id});
  const {rows:[user]}=await client.query('SELECT id,folio,nombre,email,telefono FROM lb_usuarios WHERE id=$1',[sol.usuario_id]);
  const notice=await tickets.recordNotice(client,{user,request:updated,event:'retiro_correccion_'+entry.id,title:'Corrección de referencia de retiro',message:`Solicitud #${sol.id}. Referencia anterior: ${previous}. Referencia vigente: ${reference}. Motivo: ${reason}. Esta corrección documental no registra otro pago ni modifica importes.`});
  await client.query('UPDATE lb_pago_correcciones SET aviso_id=$1 WHERE id=$2',[notice.id,entry.id]);
  return {correccion:{...entry,aviso_id:notice.id},solicitud:updated,repetida:false};
 });
}
module.exports={schemaSQL,correct};
