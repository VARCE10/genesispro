'use strict';
const path=require('path');const {receiptPdf,createDeliveryWorker}=require('../services/paymentTickets');
module.exports=function install(router,deps){
 const {db,Errors,asyncHandler,authenticateBettor,authenticateOperator,cashier,ensureCashierSchema,withdrawalWorkflow,enablePaymentWorker}=deps;
 const id=value=>{if(!/^\d{1,15}$/.test(String(value||'')))throw Errors.badRequest('Identificador inválido.');return String(value);};
 const notice=async(value,userId)=>{const {rows:[n]}=await db.query(`SELECT * FROM lb_caja_avisos WHERE id=$1${userId?' AND usuario_id=$2':''}`,[id(value),...(userId?[userId]:[])]);if(!n)throw Errors.notFound('Ticket');return n;};
 const pdf=async(n,res)=>{const buffer=await receiptPdf(n);res.set({'Content-Type':'application/pdf','Content-Disposition':`attachment; filename="ticket-GP-${n.id}.pdf"`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});res.send(buffer);};
 if(authenticateBettor){
  router.post('/cajero/retiro/revisar',authenticateBettor,asyncHandler(async(req,res)=>{await ensureCashierSchema();res.json({success:true,data:await withdrawalWorkflow.quote(req.body,req.lbUser.id)});}));
  router.get('/cajero/avisos',authenticateBettor,asyncHandler(async(req,res)=>{
   const before=req.query.antes?id(req.query.antes):'9223372036854775807';const {rows}=await db.query(`SELECT a.*,COALESCE((SELECT json_agg(json_build_object('canal',e.canal,'estado',e.estado,'enviado_at',e.enviado_at)) FROM lb_caja_entregas e WHERE e.aviso_id=a.id),'[]'::json) AS entregas FROM lb_caja_avisos a WHERE a.usuario_id=$1 AND a.id<$2 ORDER BY a.id DESC LIMIT 50`,[req.lbUser.id,before]);res.json({success:true,data:rows});
  }));
  router.get('/cajero/avisos/:id/ticket.pdf',authenticateBettor,asyncHandler(async(req,res)=>pdf(await notice(req.params.id,req.lbUser.id),res)));
  router.post('/cajero/avisos/:id/leido',authenticateBettor,asyncHandler(async(req,res)=>{const n=await notice(req.params.id,req.lbUser.id);await db.query('UPDATE lb_caja_avisos SET leido_at=COALESCE(leido_at,NOW()) WHERE id=$1',[n.id]);res.json({success:true});}));
  router.get('/cajero/solicitudes/:id/comprobante',authenticateBettor,asyncHandler(async(req,res,next)=>{
   const {rows:[s]}=await db.query('SELECT comprobante_pago_url FROM lb_solicitudes_pago WHERE id=$1 AND usuario_id=$2',[id(req.params.id),req.lbUser.id]);
   const file=s?.comprobante_pago_url;if(!/^\/uploads\/comprobantes\/caja_[a-f0-9-]+\.(png|jpg|webp)$/.test(file||''))throw Errors.notFound('Comprobante de pago');
   res.sendFile(path.join(__dirname,'../../uploads/comprobantes',path.basename(file)),{headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"}},e=>{if(e&&!res.headersSent)next(Errors.notFound('Comprobante'));});
  }));
 }
 router.post('/admin/cajero/solicitudes/:id/tomar',authenticateOperator,cashier,asyncHandler(async(req,res)=>res.json({success:true,data:await withdrawalWorkflow.claim(id(req.params.id),req.lbOperator)})));
 router.post('/admin/cajero/solicitudes/:id/liberar',authenticateOperator,cashier,asyncHandler(async(req,res)=>res.json({success:true,data:await withdrawalWorkflow.claim(id(req.params.id),req.lbOperator,true)})));
 router.get('/admin/cajero/solicitudes/:id/historial',authenticateOperator,cashier,asyncHandler(async(req,res)=>{const {rows}=await db.query('SELECT h.*,u.nombre AS operador_nombre FROM lb_solicitud_historial h LEFT JOIN lb_usuarios u ON u.id=h.operador_id WHERE h.solicitud_id=$1 ORDER BY h.id',[id(req.params.id)]);res.json({success:true,data:rows});}));
 router.get('/admin/cajero/avisos/:id/ticket.pdf',authenticateOperator,cashier,asyncHandler(async(req,res)=>pdf(await notice(req.params.id),res)));
 router.get('/admin/cajero/entregas',authenticateOperator,cashier,asyncHandler(async(req,res)=>{
  const {rows}=await db.query(`SELECT e.*,a.titulo,a.mensaje,a.solicitud_id,a.usuario_id,u.folio,u.nombre FROM lb_caja_entregas e JOIN lb_caja_avisos a ON a.id=e.aviso_id JOIN lb_usuarios u ON u.id=a.usuario_id ORDER BY e.id DESC LIMIT 100`);
  res.json({success:true,data:rows,servicios:{correo:!!process.env.RESEND_API_KEY,whatsapp:'manual'}});
 }));
 router.post('/admin/cajero/entregas/:id/manual',authenticateOperator,cashier,asyncHandler(async(req,res)=>{
  if(req.body.confirmado!==true)throw Errors.badRequest('Confirma que realizaste el envío manual.');
  const {rows:[e]}=await db.query(`UPDATE lb_caja_entregas SET estado='enviado_manual',enviado_at=NOW(),registrado_por=$1 WHERE id=$2 AND canal='whatsapp' AND estado='pendiente_manual' AND destino<>'' RETURNING *`,[req.lbOperator.id,id(req.params.id)]);
  if(!e)throw Errors.conflict('El envío ya se registró o no tiene un destinatario válido.');res.json({success:true,data:e,mensaje:'Envío manual registrado con tu usuario y fecha.'});
 }));
 if(enablePaymentWorker){const worker=createDeliveryWorker({db,log:message=>console.error(message)});const interval=setInterval(()=>ensureCashierSchema().then(()=>worker.tick()).catch(()=>{}),5000);interval.unref();}
};
