'use strict';
const crypto=require('crypto');const fs=require('fs');const path=require('path');
const {cents,pesos}=require('./liveCashier');const {recordNotice,validEmail,phoneNumber,money}=require('./paymentTickets');
const schemaSQL=`
ALTER TABLE lb_solicitudes_pago ADD COLUMN IF NOT EXISTS vence_at TIMESTAMPTZ;
UPDATE lb_solicitudes_pago SET vence_at=created_at+INTERVAL '24 hours' WHERE tipo='retiro' AND vence_at IS NULL;
ALTER TABLE lb_solicitudes_pago ADD COLUMN IF NOT EXISTS confirmado_at TIMESTAMPTZ;
ALTER TABLE lb_solicitudes_pago ADD COLUMN IF NOT EXISTS contacto_email TEXT NOT NULL DEFAULT '';
ALTER TABLE lb_solicitudes_pago ADD COLUMN IF NOT EXISTS contacto_whatsapp VARCHAR(20) NOT NULL DEFAULT '';
ALTER TABLE lb_solicitudes_pago ADD COLUMN IF NOT EXISTS revision_por INTEGER REFERENCES lb_usuarios(id);
ALTER TABLE lb_solicitudes_pago ADD COLUMN IF NOT EXISTS revision_at TIMESTAMPTZ;
ALTER TABLE lb_solicitudes_pago ADD COLUMN IF NOT EXISTS metodo_entrega VARCHAR(20) NOT NULL DEFAULT '';
ALTER TABLE lb_solicitudes_pago ADD COLUMN IF NOT EXISTS referencia_pago VARCHAR(120) NOT NULL DEFAULT '';
ALTER TABLE lb_solicitudes_pago ADD COLUMN IF NOT EXISTS comprobante_pago_url TEXT NOT NULL DEFAULT '';
ALTER TABLE lb_solicitudes_pago ADD COLUMN IF NOT EXISTS notas_resolucion TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS lb_retiro_confirmaciones(
 token_hash CHAR(64) PRIMARY KEY,usuario_id INTEGER NOT NULL REFERENCES lb_usuarios(id),
 datos JSONB NOT NULL,expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW()+INTERVAL '10 minutes',
 solicitud_id INTEGER REFERENCES lb_solicitudes_pago(id),created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS lb_solicitud_historial(
 id BIGSERIAL PRIMARY KEY,solicitud_id INTEGER NOT NULL REFERENCES lb_solicitudes_pago(id),
 accion VARCHAR(30) NOT NULL,operador_id INTEGER REFERENCES lb_usuarios(id),detalle JSONB NOT NULL DEFAULT '{}',created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS lb_solicitud_historial_sol_idx ON lb_solicitud_historial(solicitud_id,id);
`;
const digest=t=>crypto.createHash('sha256').update(t).digest('hex');
function createWorkflow({db,Errors}){
 function amount(n,zero=false){try{return cents(n,zero);}catch(e){throw Errors.badRequest(e.message);}}
 async function quote(input,userId){
  const gross=amount(input.monto),bank=String(input.banco||'').trim(),account=String(input.clabe_destino||'').replace(/[ -]/g,''),name=String(input.beneficiario||'').trim(),email=String(input.contacto_email||'').trim(),phone=phoneNumber(input.contacto_whatsapp);
  if(!/^\d{16}(?:\d{2})?$/.test(account))throw Errors.badRequest('Ingresa una tarjeta de 16 dígitos o CLABE de 18 dígitos, sin agregar nombres.');
  if(bank.length<2||bank.length>80||name.length<3||name.length>120)throw Errors.badRequest('Indica el banco y el nombre completo del beneficiario.');
  if(!validEmail(email)||!phone)throw Errors.badRequest('Indica un correo válido y el teléfono de WhatsApp con código de país.');
  const token=crypto.randomBytes(32).toString('hex');
  return db.transaction(async client=>{
   const {rows:[user]}=await client.query('SELECT * FROM lb_usuarios WHERE id=$1 FOR UPDATE',[userId]);if(!user||!user.activo||user.rol!=='apostador')throw Errors.forbidden('Solo los apostadores pueden solicitar retiros.');
   const {rows:[event]}=await client.query(`SELECT * FROM lb_eventos WHERE codigo='PALENQUE-LIVE' ORDER BY id DESC LIMIT 1 FOR SHARE`);
   if(!event||(!event.retiros_abiertos&&event.estado!=='finalizado'))throw Errors.badRequest('Los retiros se habilitan al finalizar la transmisión del evento.');
   if(amount(user.saldo_retenido,true)>0)throw Errors.badRequest('Espera a que se liquiden tus apuestas activas antes de solicitar el retiro.');
   const available=amount(user.saldo,true);if(available<gross)throw Errors.badRequest('El importe supera tu saldo disponible.');
   const {rows:[roll]}=await client.query(`SELECT (SELECT COALESCE(SUM(monto),0) FROM lb_transacciones WHERE usuario_id=$1 AND tipo IN ('recarga','deposito_bbva_verificado') AND monto>0) AS depositado,(SELECT COALESCE(SUM(monto_cazado),0) FROM lb_ordenes WHERE usuario_id=$1 AND monto_cazado>0) AS jugado`,[userId]);
   const pct=Number(roll.jugado)<Number(roll.depositado)?Number(event.cargo_retiro_sin_jugar_pct??20):0;
   if(!Number.isFinite(pct)||pct<0||pct>=100)throw Errors.conflict('La configuración del cargo de retiro requiere revisión de administración.');
   const fee=Number((BigInt(gross)*BigInt(Math.round(pct*100))+5000n)/10000n),net=gross-fee;if(net<=0)throw Errors.badRequest('El neto debe ser mayor a cero.');
   const data={evento_id:event.id,monto:pesos(gross),comision_retiro:pesos(fee),monto_neto:pesos(net),cargo_pct:pct,banco:bank,clabe_destino:account,beneficiario:name,contacto_email:email,contacto_whatsapp:phone,saldo_anterior:pesos(available),saldo_posterior:pesos(available-gross),plazo_horas:24};
   const {rows:[row]}=await client.query('INSERT INTO lb_retiro_confirmaciones(token_hash,usuario_id,datos) VALUES($1,$2,$3::jsonb) RETURNING expires_at',[digest(token),userId,JSON.stringify(data)]);
   return {token,...data,expires_at:row.expires_at};
  });
 }
 async function submit(token,userId){
  if(!/^[a-f0-9]{64}$/.test(String(token||'')))throw Errors.badRequest('Revisa los datos del retiro y confirma los dos pasos.');
  return db.transaction(async client=>{
   const {rows:[q]}=await client.query('SELECT *,expires_at>NOW() AS vigente FROM lb_retiro_confirmaciones WHERE token_hash=$1 AND usuario_id=$2 FOR UPDATE',[digest(token),userId]);
   if(!q)throw Errors.badRequest('Confirmación de retiro inválida.');
   if(q.solicitud_id){const {rows:[s]}=await client.query('SELECT * FROM lb_solicitudes_pago WHERE id=$1',[q.solicitud_id]);return {solicitud:s,repetida:true};}
   if(!q.vigente)throw Errors.conflict('La confirmación expiró. Revisa nuevamente los datos.');
   const d=q.datos;const {rows:[u]}=await client.query('SELECT * FROM lb_usuarios WHERE id=$1 FOR UPDATE',[userId]);
   if(!u||u.rol!=='apostador'||!u.activo)throw Errors.forbidden('El monedero no está habilitado.');
   const {rows:[e]}=await client.query('SELECT * FROM lb_eventos WHERE id=$1 FOR SHARE',[d.evento_id]);
   if(!e||(!e.retiros_abiertos&&e.estado!=='finalizado'))throw Errors.conflict('Se cerró la recepción de retiros.');
   if(amount(u.saldo,true)!==amount(d.saldo_anterior,true)||amount(u.saldo_retenido,true)>0)throw Errors.conflict('Tu saldo cambió. Revisa y confirma de nuevo antes de solicitar el retiro.');
   const {rows:[r]}=await client.query(`SELECT (SELECT COALESCE(SUM(monto),0) FROM lb_transacciones WHERE usuario_id=$1 AND tipo IN ('recarga','deposito_bbva_verificado') AND monto>0) AS depositado,(SELECT COALESCE(SUM(monto_cazado),0) FROM lb_ordenes WHERE usuario_id=$1 AND monto_cazado>0) AS jugado`,[userId]);
   const pct=Number(r.jugado)<Number(r.depositado)?Number(e.cargo_retiro_sin_jugar_pct??20):0;if(pct!==d.cargo_pct)throw Errors.conflict('El cargo cambió. Revisa nuevamente el importe neto.');
   const gross=amount(d.monto),pending=amount(u.saldo_retiro_pendiente,true)+gross;if(pending>99999999999999)throw Errors.badRequest('El importe pendiente supera el límite permitido.');
   await client.query('UPDATE lb_usuarios SET saldo=$1,saldo_retiro_pendiente=$2 WHERE id=$3',[d.saldo_posterior,pesos(pending),userId]);
   const {rows:[s]}=await client.query(`INSERT INTO lb_solicitudes_pago(evento_id,usuario_id,tipo,monto,comision_retiro,monto_neto,banco,clabe_destino,beneficiario,contacto_email,contacto_whatsapp,confirmado_at,vence_at,notas) VALUES($1,$2,'retiro',$3,$4,$5,$6,$7,$8,$9,$10,NOW(),NOW()+INTERVAL '24 hours','Solicitud confirmada en dos pasos por el apostador') RETURNING *`,[d.evento_id,userId,d.monto,d.comision_retiro,d.monto_neto,d.banco,d.clabe_destino,d.beneficiario,d.contacto_email,d.contacto_whatsapp]);
   const {rows:[tx]}=await client.query(`INSERT INTO lb_transacciones(usuario_id,tipo,monto,saldo_anterior,saldo_nuevo,referencia) VALUES($1,'retencion_retiro_24h',$2,$3,$4,$5) RETURNING *`,[userId,pesos(-gross),d.saldo_anterior,d.saldo_posterior,`Solicitud de retiro #${s.id}: importe apartado; neto ${d.monto_neto}; cargo ${d.comision_retiro}`]);
   await client.query('UPDATE lb_retiro_confirmaciones SET solicitud_id=$1 WHERE token_hash=$2',[s.id,digest(token)]);
   await client.query(`INSERT INTO lb_solicitud_historial(solicitud_id,accion,detalle) VALUES($1,'solicitada',$2::jsonb)`,[s.id,JSON.stringify({doble_confirmacion:true,monto:d.monto,neto:d.monto_neto,vence_at:s.vence_at})]);
   await recordNotice(client,{user:u,request:s,transaction:tx,event:'retiro_solicitado',title:'Solicitud de retiro registrada',message:`Tu solicitud #${s.id} quedó registrada. Apartamos ${money(s.monto)} y recibirás ${money(s.monto_neto)} netos. El plazo máximo es de 24 horas desde el registro. Puedes seguirla en Caja.`});
   return {solicitud:s,repetida:false};
  });
 }
 async function claim(id,operator,release=false){
  if(!/^\d+$/.test(String(id)))throw Errors.badRequest('Solicitud inválida.');
  return db.transaction(async c=>{
   const {rows:[s]}=await c.query('SELECT * FROM lb_solicitudes_pago WHERE id=$1 FOR UPDATE',[id]);if(!s)throw Errors.notFound('Solicitud');if(s.estado!=='pendiente')throw Errors.conflict('La solicitud ya está resuelta.');
   if(release){if(operator.rol!=='admin')throw Errors.forbidden('Solo administración puede liberar la revisión.');await c.query('UPDATE lb_solicitudes_pago SET revision_por=NULL,revision_at=NULL WHERE id=$1',[id]);}
   else {if(s.revision_por&&Number(s.revision_por)!==Number(operator.id))throw Errors.conflict('Esta solicitud ya está asignada a otro operador. Administración puede liberar la revisión.');if(s.revision_por)return s;await c.query('UPDATE lb_solicitudes_pago SET revision_por=$1,revision_at=NOW() WHERE id=$2',[operator.id,id]);}
   await c.query(`INSERT INTO lb_solicitud_historial(solicitud_id,accion,operador_id) VALUES($1,$2,$3)`,[id,release?'revision_liberada':'en_revision',operator.id]);return (await c.query('SELECT * FROM lb_solicitudes_pago WHERE id=$1',[id])).rows[0];
  });
 }
 return {quote,submit,claim};
}
function validatePayment(payment,Errors){
 const method=String(payment.metodo_entrega||''),reference=String(payment.referencia_pago||'').trim(),proof=String(payment.comprobante_pago_url||'');
 if(!['transferencia','deposito','efectivo'].includes(method))throw Errors.badRequest('Indica el medio de entrega del retiro.');
 if(reference.length<3||reference.length>120)throw Errors.badRequest('Registra la clave de rastreo o folio del pago.');
 if(!/^\/uploads\/comprobantes\/caja_[a-f0-9-]+\.(jpg|png|webp)$/.test(proof)||!fs.existsSync(path.join(__dirname,'../../uploads/comprobantes',path.basename(proof))))throw Errors.badRequest('Adjunta el comprobante real del pago antes de marcar el retiro como pagado.');
 return {metodo_entrega:method,referencia_pago:reference,comprobante_pago_url:proof};
}
module.exports={schemaSQL,createWorkflow,validatePayment};
