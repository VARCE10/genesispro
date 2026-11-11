'use strict';
const crypto=require('crypto');
const schemaSQL=`
CREATE TABLE IF NOT EXISTS lb_cuenta_moderaciones (
 id BIGSERIAL PRIMARY KEY,usuario_id INTEGER NOT NULL REFERENCES lb_usuarios(id),
 operador_id INTEGER NOT NULL REFERENCES lb_usuarios(id),activo_anterior BOOLEAN NOT NULL,activo_nuevo BOOLEAN NOT NULL,
 motivo VARCHAR(600) NOT NULL,clave VARCHAR(96) NOT NULL,request_hash CHAR(64) NOT NULL,
 resultado JSONB NOT NULL DEFAULT '{}',created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(operador_id,clave),CHECK(activo_anterior<>activo_nuevo)
);
CREATE INDEX IF NOT EXISTS lb_cuenta_moderaciones_usuario_idx ON lb_cuenta_moderaciones(usuario_id,id DESC);
CREATE TABLE IF NOT EXISTS lb_cuenta_eliminaciones (
 id BIGSERIAL PRIMARY KEY,
 usuario_id INTEGER,
 folio INTEGER NOT NULL,
 nombre VARCHAR(120) NOT NULL,
 telefono VARCHAR(30),
 operador_id INTEGER NOT NULL REFERENCES lb_usuarios(id),
 operador_nombre VARCHAR(120) NOT NULL,
 motivo VARCHAR(600) NOT NULL,
 saldo_final NUMERIC(14,2) DEFAULT 0.00,
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS lb_cuenta_correcciones_nombre (
 id BIGSERIAL PRIMARY KEY,
 usuario_id INTEGER NOT NULL REFERENCES lb_usuarios(id) ON DELETE CASCADE,
 folio INTEGER NOT NULL,
 nombre_anterior VARCHAR(120) NOT NULL,
 nombre_nuevo VARCHAR(120) NOT NULL,
 operador_id INTEGER NOT NULL REFERENCES lb_usuarios(id) ON DELETE CASCADE,
 operador_nombre VARCHAR(120) NOT NULL,
 motivo VARCHAR(600) DEFAULT '',
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
`;
function createModeration({db,Errors}){
 function userId(value){if(!/^\d{1,10}$/.test(String(value))||Number(value)<1||Number(value)>2147483647)throw Errors.badRequest('Usuario inválido.');return Number(value);}
 async function details(value){
  const id=userId(value);
  const {rows:[user]}=await db.query(`SELECT u.id,u.folio,u.nombre,COALESCE(u.activo,FALSE) AS activo,COALESCE((SELECT MAX(m.id) FROM lb_cuenta_moderaciones m WHERE m.usuario_id=u.id),0)::text AS acceso_version FROM lb_usuarios u WHERE u.id=$1 AND u.rol='apostador'`,[id]);
  if(!user)throw Errors.notFound('Apostador');
  const {rows:history}=await db.query(`SELECT m.id,m.activo_anterior,m.activo_nuevo,m.motivo,m.created_at,m.operador_id,op.nombre AS operador_nombre FROM lb_cuenta_moderaciones m JOIN lb_usuarios op ON op.id=m.operador_id WHERE m.usuario_id=$1 ORDER BY m.id DESC LIMIT 50`,[id]);
  const {rows:corrections}=await db.query(`SELECT c.id,c.nombre_anterior,c.nombre_nuevo,c.motivo,c.created_at,c.operador_nombre FROM lb_cuenta_correcciones_nombre c WHERE c.usuario_id=$1 ORDER BY c.id DESC LIMIT 20`,[id]);
  return {usuario:user,historial:history,correcciones:corrections};
 }
 async function change(value,input,operator){
  if(operator?.rol!=='admin')throw Errors.forbidden('Solo administración puede suspender o reactivar cuentas.');
  const id=userId(value),active=input.activo;
  if(typeof active!=='boolean')throw Errors.badRequest('Indica un estado de acceso válido.');
  const reason=String(input.motivo||'').trim();if(reason.length<5||reason.length>600)throw Errors.badRequest('Registra un motivo de 5 a 600 caracteres.');
  const version=String(input.version_esperada??'');if(!/^(0|[1-9]\d{0,18})$/.test(version))throw Errors.badRequest('Actualiza la ficha antes de confirmar el cambio de acceso.');
  const key=String(input.idempotencyKey||'');if(!/^[a-zA-Z0-9_-]{16,96}$/.test(key))throw Errors.badRequest('Falta un identificador válido de operación.');
  const hash=crypto.createHash('sha256').update(JSON.stringify({id,active,reason,version})).digest('hex');
  return db.transaction(async client=>{
   await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['moderacion:'+operator.id+':'+key]);
   const {rows:[prior]}=await client.query('SELECT request_hash,resultado FROM lb_cuenta_moderaciones WHERE operador_id=$1 AND clave=$2',[operator.id,key]);
   if(prior){if(prior.request_hash!==hash)throw Errors.conflict('El identificador ya corresponde a otro cambio de acceso.');return {...prior.resultado,repetida:true};}
   const {rows:[user]}=await client.query('SELECT id,folio,nombre,rol,COALESCE(activo,FALSE) AS activo FROM lb_usuarios WHERE id=$1 FOR UPDATE',[id]);
   if(!user)throw Errors.notFound('Apostador');
   if(user.rol!=='apostador')throw Errors.forbidden('Este control solo modifica el acceso de apostadores; las cuentas de operadores se administran por separado.');
   const {rows:[last]}=await client.query('SELECT COALESCE(MAX(id),0)::text AS version FROM lb_cuenta_moderaciones WHERE usuario_id=$1',[id]);
   if(last.version!==version)throw Errors.conflict('Otro administrador modificó el acceso. Actualiza la ficha y revisa su historial antes de confirmar.');
   if(user.activo===active)throw Errors.conflict('La cuenta ya tiene ese estado. Actualiza la ficha.');
   const {rows:[updated]}=await client.query('UPDATE lb_usuarios SET activo=$1,session_token=NULL WHERE id=$2 RETURNING id,folio,nombre,activo',[active,id]);
   const {rows:[record]}=await client.query(`INSERT INTO lb_cuenta_moderaciones(usuario_id,operador_id,activo_anterior,activo_nuevo,motivo,clave,request_hash) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,created_at`,[id,operator.id,user.activo,active,reason,key,hash]);
   const result={usuario:{...updated,acceso_version:String(record.id)},registro:{id:record.id,created_at:record.created_at,motivo:reason,operador_id:operator.id},repetida:false};
   await client.query('UPDATE lb_cuenta_moderaciones SET resultado=$1::jsonb WHERE id=$2',[JSON.stringify(result),record.id]);
   return result;
  });
 }
 async function correctName(value,input,operator){
  if(!['admin','cajero'].includes(operator?.rol))throw Errors.forbidden('Solo administración o cajero pueden corregir el nombre de un apostador.');
  const id=userId(value);
  const newName=String(input.nombre||'').trim();
  if(newName.length<2||newName.length>120)throw Errors.badRequest('El nombre debe tener entre 2 y 120 caracteres.');
  const reason=String(input.motivo||'').trim();
  if(reason.length<5||reason.length>600)throw Errors.badRequest('Registra un motivo de corrección de al menos 5 caracteres.');
  return db.transaction(async client=>{
   const {rows:[user]}=await client.query('SELECT id,folio,nombre,rol,telefono,username,activo,saldo FROM lb_usuarios WHERE id=$1 FOR UPDATE',[id]);
   if(!user)throw Errors.notFound('Apostador');
   if(user.rol!=='apostador')throw Errors.forbidden('Solo se puede corregir el nombre de cuentas de apostador.');
   if(user.nombre===newName){
    return {usuario:user,nombre_anterior:user.nombre,nombre_nuevo:newName,repetida:true,mensaje:'El nombre ya es el especificado.'};
   }
   const oldName=user.nombre;
   const {rows:[updated]}=await client.query('UPDATE lb_usuarios SET nombre=$1 WHERE id=$2 RETURNING id,folio,nombre,telefono,username,activo,saldo',[newName,id]);
   await client.query(
    `INSERT INTO lb_cuenta_correcciones_nombre (usuario_id,folio,nombre_anterior,nombre_nuevo,operador_id,operador_nombre,motivo) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [id,user.folio,oldName,newName,operator.id,operator.nombre||('Operador #'+operator.folio),reason]
   );
   return {usuario:updated,nombre_anterior:oldName,nombre_nuevo:newName,motivo:reason,operador:operator.nombre,repetida:false};
  });
 }
 async function deleteAccount(value,input,operator){
  if(operator?.rol!=='admin')throw Errors.forbidden('Solo administración puede eliminar cuentas de apostadores.');
  const id=userId(value);
  const confirmation=String(input.confirmacion||'').trim();
  if(confirmation!=='ELIMINAR')throw Errors.badRequest('Debes escribir la palabra ELIMINAR para autorizar la eliminación.');
  const reason=String(input.motivo||'').trim();
  if(reason.length<5||reason.length>600)throw Errors.badRequest('Registra un motivo de eliminación de al menos 5 caracteres.');
  return db.transaction(async client=>{
   await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['delete_user:'+id]);
   const {rows:[user]}=await client.query('SELECT id,folio,nombre,rol,telefono,username,COALESCE(activo,FALSE) AS activo,saldo,saldo_retenido,saldo_retiro_pendiente FROM lb_usuarios WHERE id=$1 FOR UPDATE',[id]);
   if(!user)throw Errors.notFound('Apostador');
   if(user.rol!=='apostador')throw Errors.forbidden('Solo se pueden eliminar cuentas de apostadores.');
   if(user.activo!==false)throw Errors.badRequest('La cuenta debe estar suspendida antes de poder ser eliminada. Suspende el acceso primero.');
   const sDisp=Number(user.saldo||0),sRet=Number(user.saldo_retenido||0),sRetiro=Number(user.saldo_retiro_pendiente||0);
   if(sDisp!==0||sRet!==0||sRetiro!==0){
    throw Errors.badRequest(`La cuenta tiene saldo pendiente (Disponible: $${sDisp}, En juego: $${sRet}, En retiro: $${sRetiro}). Debe estar en $0.00 para poder ser eliminada.`);
   }
   const {rows:[openOrders]}=await client.query(`SELECT COUNT(*)::int AS total FROM lb_ordenes WHERE usuario_id=$1 AND estado IN ('abierta','parcial')`,[id]);
   if(openOrders.total>0)throw Errors.badRequest('El apostador tiene órdenes de apuesta abiertas o parciales en la mesa.');
   const {rows:[activeMatches]}=await client.query(`SELECT COUNT(*)::int AS total FROM lb_cazadas WHERE (usuario_rojo_id=$1 OR usuario_verde_id=$1) AND estado='activa'`,[id]);
   if(activeMatches.total>0)throw Errors.badRequest('El apostador tiene peleas activas cazadas pendientes de resolver.');
   const {rows:[pendingReqs]}=await client.query(`SELECT COUNT(*)::int AS total FROM lb_solicitudes_pago WHERE usuario_id=$1 AND estado='pendiente'`,[id]);
   if(pendingReqs.total>0)throw Errors.badRequest('El apostador tiene solicitudes de depósito o retiro pendientes en caja.');
   const {rows:[allMatches]}=await client.query(`SELECT COUNT(*)::int AS total FROM lb_cazadas WHERE usuario_rojo_id=$1 OR usuario_verde_id=$1`,[id]);
   if(allMatches.total>0)throw Errors.badRequest('No se puede eliminar la cuenta porque tiene historial de apuestas cruzadas con otros apostadores. Para preservar la contabilidad histórica de las peleas, esta cuenta debe permanecer suspendida.');
   await client.query(
    `INSERT INTO lb_cuenta_eliminaciones (usuario_id,folio,nombre,telefono,operador_id,operador_nombre,motivo,saldo_final) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id,user.folio,user.nombre,user.telefono||user.username,operator.id,operator.nombre||('Operador #'+operator.folio),reason,sDisp]
   );
   await client.query(`DELETE FROM lb_security_events WHERE actor_id=$1`,[id]);
   await client.query(`DELETE FROM lb_deposit_proofs WHERE usuario_id=$1`,[id]);
   await client.query(`DELETE FROM lb_caja_avisos WHERE usuario_id=$1`,[id]);
   await client.query(`DELETE FROM lb_retiro_confirmaciones WHERE usuario_id=$1`,[id]);
   await client.query(`DELETE FROM lb_pago_correcciones WHERE solicitud_id IN (SELECT id FROM lb_solicitudes_pago WHERE usuario_id=$1)`,[id]);
   await client.query(`DELETE FROM lb_solicitud_historial WHERE solicitud_id IN (SELECT id FROM lb_solicitudes_pago WHERE usuario_id=$1)`,[id]);
   await client.query(`DELETE FROM lb_solicitudes_pago WHERE usuario_id=$1`,[id]);
   await client.query(`DELETE FROM lb_auditoria_saldos WHERE usuario_id=$1`,[id]);
   await client.query(`DELETE FROM lb_transacciones WHERE usuario_id=$1`,[id]);
   await client.query(`DELETE FROM lb_ordenes WHERE usuario_id=$1`,[id]);
   await client.query(`DELETE FROM lb_cuenta_moderaciones WHERE usuario_id=$1`,[id]);
   await client.query(`UPDATE lb_operator_invites SET used_by=NULL WHERE used_by=$1`,[id]);
   await client.query(`DELETE FROM lb_usuarios WHERE id=$1`,[id]);
   return {eliminado:true,folio:user.folio,nombre:user.nombre,operador:operator.nombre,motivo:reason};
  });
 }
 return {details,change,correctName,deleteAccount};
}
module.exports={schemaSQL,createModeration};
