'use strict';
const PDFDocument=require('pdfkit');
const fs=require('fs');const path=require('path');
const schemaSQL=`
CREATE TABLE IF NOT EXISTS lb_caja_avisos (
 id BIGSERIAL PRIMARY KEY,usuario_id INTEGER NOT NULL REFERENCES lb_usuarios(id),
 solicitud_id INTEGER REFERENCES lb_solicitudes_pago(id),transaccion_id INTEGER REFERENCES lb_transacciones(id),
 evento VARCHAR(40) NOT NULL,titulo TEXT NOT NULL,mensaje TEXT NOT NULL,ticket JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),leido_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS lb_caja_aviso_sol_uq ON lb_caja_avisos(solicitud_id,evento) WHERE solicitud_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS lb_caja_aviso_tx_uq ON lb_caja_avisos(transaccion_id,evento) WHERE transaccion_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS lb_caja_avisos_user_idx ON lb_caja_avisos(usuario_id,id DESC);
CREATE TABLE IF NOT EXISTS lb_caja_entregas (
 id BIGSERIAL PRIMARY KEY,aviso_id BIGINT NOT NULL REFERENCES lb_caja_avisos(id),canal VARCHAR(20) NOT NULL CHECK(canal IN ('email','whatsapp')),
 destino TEXT NOT NULL DEFAULT '',estado VARCHAR(24) NOT NULL,intentos INTEGER NOT NULL DEFAULT 0,
 proveedor_id TEXT NOT NULL DEFAULT '',ultimo_error TEXT NOT NULL DEFAULT '',
 siguiente_intento TIMESTAMPTZ NOT NULL DEFAULT NOW(),iniciado_at TIMESTAMPTZ,enviado_at TIMESTAMPTZ,
 registrado_por INTEGER REFERENCES lb_usuarios(id),created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(aviso_id,canal)
);
`;
const money=n=>new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'}).format(Number(n||0));
const stamp=d=>d?new Intl.DateTimeFormat('es-MX',{dateStyle:'medium',timeStyle:'short',timeZone:'America/Mexico_City'}).format(new Date(d)):'—';
function validEmail(value){return typeof value==='string'&&value.length<=254&&/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);}
function phoneNumber(value){let digits=String(value||'').replace(/\D/g,'');if(digits.length===10)digits='52'+digits;return /^\d{11,15}$/.test(digits)?digits:'';}
async function recordNotice(client,{user,request,transaction,event,title,message}){
 const ticket={folio:user.folio,nombre:user.nombre,solicitud:request||null,transaccion:transaction||null,fecha:new Date().toISOString()};
 const {rows:[notice]}=await client.query(`INSERT INTO lb_caja_avisos(usuario_id,solicitud_id,transaccion_id,evento,titulo,mensaje,ticket) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING *`,[user.id,request?.id||null,transaction?.id||null,event,title,message,JSON.stringify(ticket)]);
 const email=String(request?.contacto_email||user.email||'').trim(),phone=phoneNumber(request?.contacto_whatsapp||user.telefono);
 await client.query(`INSERT INTO lb_caja_entregas(aviso_id,canal,destino,estado) VALUES($1,'email',$2,$3),($1,'whatsapp',$4,$5)`,[notice.id,email,validEmail(email)?'pendiente':'sin_destino',phone,phone?'pendiente_manual':'sin_destino']);
 return notice;
}
function receiptPdf(notice){return new Promise((resolve,reject)=>{
 const doc=new PDFDocument({size:'A4',margin:48,info:{Title:'Ticket de caja '+notice.id,Author:'GenesisPro',CreationDate:new Date(notice.created_at),ModDate:new Date(notice.created_at)}}),chunks=[];
 doc.on('data',c=>chunks.push(c));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.on('error',reject);
 const t=notice.ticket,s=t.solicitud,x=t.transaccion;
 doc.fontSize(23).fillColor('#14334f').text('GENESISPRO');doc.moveDown(.4).fontSize(17).text(notice.titulo);doc.moveDown(.3).fontSize(10).fillColor('#333333').text('Ticket GP-'+notice.id+' · '+stamp(notice.created_at));doc.moveDown();
 const line=(a,b)=>{doc.font('Helvetica-Bold').text(a+': ',{continued:true});doc.font('Helvetica').text(String(b??'—'));doc.moveDown(.35);};
 line('Apostador',`${t.nombre} · Folio #${t.folio}`);line('Mensaje',notice.mensaje);
 if(s){line('Solicitud',`#${s.id} · ${s.tipo} · ${s.estado}`);line('Registrada',stamp(s.created_at));if(s.vence_at)line('Plazo máximo (24 horas)',stamp(s.vence_at));line('Importe solicitado',money(s.monto));line('Cargo de retiro',money(s.comision_retiro));line('Importe neto',money(s.monto_neto??s.monto));line('Banco',s.banco);line('Cuenta de destino',s.clabe_destino);line('Beneficiario',s.beneficiario);if(s.atendido_at)line('Resolución',stamp(s.atendido_at));if(s.metodo_entrega)line('Medio de entrega',s.metodo_entrega);if(s.referencia_pago)line('Referencia de pago',s.referencia_pago);if(s.notas_resolucion)line('Notas de resolución',s.notas_resolucion);}
 if(x){line('Movimiento',`#${x.id} · ${x.tipo}`);line('Importe',money(x.monto));line('Saldo disponible anterior',money(x.saldo_anterior));line('Saldo disponible posterior',money(x.saldo_nuevo));line('Referencia',x.referencia);line('Medio',x.metodo_pago);if(x.entregado_por)line('Efectivo entregado por',x.entregado_por);}
 const proof=s?.comprobante_pago_url||x?.comprobante_url||s?.comprobante_url;
 if(proof){line('Archivo de respaldo',path.basename(proof));if(/^\/uploads\/comprobantes\/[a-zA-Z0-9_.-]+\.(png|jpg|jpeg)$/.test(proof)){
  const file=path.join(__dirname,'../../uploads/comprobantes',path.basename(proof));
  if(fs.existsSync(file)){try{doc.openImage(file);doc.addPage();doc.fontSize(14).text('Comprobante asociado al ticket GP-'+notice.id);doc.image(file,48,88,{fit:[499,660],align:'center',valign:'top'});}catch(e){doc.fontSize(10).text('Consulta el archivo original en tu cuenta.');}}
 }}
 doc.moveDown().fontSize(9).fillColor('#555555').text('El estado PAGADO registra la confirmación del operador y su respaldo. El abono bancario depende del procesamiento de la entidad receptora. Las solicitudes pendientes no son comprobantes de pago. Horario mostrado: Ciudad de México.');doc.end();
});}
function createDeliveryWorker({db,fetchImpl=fetch,env=process.env,log=()=>{}}){
 let busy=false;
 async function tick(){if(busy)return;busy=true;try{
  // Resend deduplicates the same key for 24 hours. Never automatically retry an uncertain older send.
  await db.query(`UPDATE lb_caja_entregas SET estado='incierto',ultimo_error='Revisar en el proveedor antes de reenviar' WHERE canal='email' AND estado='enviando' AND iniciado_at<NOW()-INTERVAL '23 hours'`);
  await db.query(`UPDATE lb_caja_entregas SET estado='pendiente' WHERE canal='email' AND estado='enviando' AND iniciado_at<NOW()-INTERVAL '2 minutes' AND iniciado_at>NOW()-INTERVAL '23 hours'`);
  if(!env.RESEND_API_KEY)return;
  const job=await db.transaction(async client=>{
   const {rows:[j]}=await client.query(`SELECT e.*,a.titulo,a.mensaje,a.ticket,a.created_at AS aviso_fecha FROM lb_caja_entregas e JOIN lb_caja_avisos a ON a.id=e.aviso_id WHERE e.canal='email' AND e.estado IN ('pendiente','error') AND e.intentos<6 AND e.siguiente_intento<=NOW() AND (e.intentos=0 OR e.iniciado_at>NOW()-INTERVAL '23 hours') ORDER BY e.id FOR UPDATE OF e SKIP LOCKED LIMIT 1`);
   if(!j)return null;await client.query(`UPDATE lb_caja_entregas SET estado='enviando',intentos=intentos+1,iniciado_at=COALESCE(iniciado_at,NOW()) WHERE id=$1`,[j.id]);return j;
  });
  if(!job)return;
  try{
   const pdf=await receiptPdf({id:job.aviso_id,titulo:job.titulo,mensaje:job.mensaje,ticket:job.ticket,created_at:job.aviso_fecha});
   const response=await fetchImpl('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'genesis-caja-'+job.aviso_id},body:JSON.stringify({from:env.RESEND_FROM||'GenesisPro <noreply@genesispro.vip>',to:[job.destino],subject:job.titulo+' · Ticket GP-'+job.aviso_id,text:job.mensaje+'\n\nTu ticket está adjunto. También puedes consultarlo al iniciar sesión en https://genesispro.vip/palenque/live, sección Caja.\nNo respondas con contraseñas.',attachments:[{filename:'ticket-GP-'+job.aviso_id+'.pdf',content:pdf.toString('base64')} ]})});
   const result=await response.json();if(!response.ok||!result.id)throw Error('El proveedor no aceptó el correo (HTTP '+response.status+').');
   await db.query(`UPDATE lb_caja_entregas SET estado='aceptado',proveedor_id=$1,enviado_at=NOW(),ultimo_error='' WHERE id=$2`,[result.id,job.id]);
  }catch(error){await db.query(`UPDATE lb_caja_entregas SET estado='error',ultimo_error=$1,siguiente_intento=NOW()+INTERVAL '2 minutes' WHERE id=$2`,[String(error.message).slice(0,200),job.id]);}
 }catch(e){log('No se pudo procesar la cola de tickets de caja.');}finally{busy=false;}}
 return {tick};
}
module.exports={schemaSQL,recordNotice,receiptPdf,createDeliveryWorker,validEmail,phoneNumber,money,stamp};
