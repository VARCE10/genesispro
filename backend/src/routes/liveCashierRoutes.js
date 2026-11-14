'use strict';
const crypto=require('crypto');
const path=require('path');
const access=require('../services/operatorAccess');
const {createCashier}=require('../services/liveCashier');
const {loadStatement,writePdf}=require('../services/walletStatement');
const {saveReceipt}=require('../services/receiptStore');
const tickets=require('../services/paymentTickets');
const cashierLimits=require('../services/cashierLimits');
module.exports=function install(router, deps){
 const {db,Errors,asyncHandler,authenticateOperator,ensureCashierSchema,hashPassword,verifyPassword,getClientIp,checkRateLimit,getActiveEvent,sendToUser,DEFAULT_EVENT_CODE}=deps;
 const service=createCashier({db,Errors,notify:tickets.recordNotice});
 const cashier=(req,res,next)=>['admin','cajero'].includes(req.lbOperator?.rol)?next():next(Errors.forbidden('Esta operación requiere acceso de administrador o cajero.'));
 router.post('/auth/operator/login',asyncHandler(async(req,res)=>{
  access.assertOrigin(req,Errors);await ensureCashierSchema();
  const rate=checkRateLimit(getClientIp(req),'login_operador');
  const identifier=String(req.body.identificador||'').trim().replace(/^#/,'');const password=String(req.body.password||'');
  if(!identifier||identifier.length>120||!password||password.length>128)throw Errors.badRequest('Ingresa tu usuario o folio y contraseña.');
  const {rows:[user]}=await db.query('SELECT id,folio,username,nombre,rol,activo,password_hash FROM lb_usuarios WHERE LOWER(username)=LOWER($1) OR folio::text=$1 OR telefono=$1 LIMIT 1',[identifier]);
  if(!user||!verifyPassword(password,user.password_hash)||!user.activo||!['admin','juez','cajero'].includes(user.rol)){rate.opLoginFails+=1;throw Errors.unauthorized('Acceso de operador incorrecto o suspendido.');}
  rate.opLoginFails=0;
  const token=await db.transaction(client=>access.issueSession(client,user.id));access.setCookie(res,token);
  const {password_hash,activo,...operator}=user;res.json({success:true,data:operator});
 }));
 router.post('/auth/operator/setup',asyncHandler(async(req,res)=>{
  access.assertOrigin(req,Errors);await ensureCashierSchema();const rate=checkRateLimit(getClientIp(req),'login_operador');
  const {token}=req.body;const name=String(req.body.nombre||'').trim();const username=String(req.body.username||'').trim();const password=String(req.body.password||'');
  if(!/^[a-f0-9]{64}$/.test(String(token||''))||name.length<2||name.length>100||!/^[a-zA-Z0-9._-]{3,40}$/.test(username)||password.length<10||password.length>128)throw Errors.badRequest('Revisa el enlace, nombre, usuario y contraseña (mínimo 10 caracteres).');
  const result=await db.transaction(async client=>{
   const {rows:[invite]}=await client.query('SELECT * FROM lb_operator_invites WHERE token_hash=$1 AND used_at IS NULL AND expires_at>NOW() FOR UPDATE',[access.digest(token)]);
   if(!invite){rate.opLoginFails+=1;throw Errors.unauthorized('El enlace de alta ya se utilizó o expiró.');}
   const {rows:existing}=await client.query('SELECT id FROM lb_usuarios WHERE LOWER(username)=LOWER($1)',[username]);
   if(existing.length)throw Errors.conflict('Ese usuario ya existe. Elige otro.');
   const {rows:[user]}=await client.query(`INSERT INTO lb_usuarios(username,nombre,password_hash,rol,saldo,session_token) VALUES($1,$2,$3,'admin',0,$4) RETURNING id,folio,username,nombre,rol`,[username,name,hashPassword(password),crypto.randomBytes(24).toString('hex')]);
   await client.query('UPDATE lb_operator_invites SET used_at=NOW(),used_by=$1 WHERE token_hash=$2',[user.id,access.digest(token)]);
   const session=await access.issueSession(client,user.id);return {user,session};
  });
  rate.loginFails=0;access.setCookie(res,result.session);res.status(201).json({success:true,data:result.user,mensaje:'Acceso de administrador creado.'});
 }));
 router.post('/auth/operator/logout',asyncHandler(async(req,res)=>{access.assertOrigin(req,Errors);await ensureCashierSchema();const token=access.readCookie(req);if(token)await db.query('DELETE FROM lb_operator_sessions WHERE token_hash=$1',[access.digest(token)]);access.clearCookie(res);res.json({success:true,mensaje:'Sesión cerrada.'});}));
 router.get('/admin/session',authenticateOperator,(req,res)=>res.json({success:true,data:{operador:req.lbOperator,caja:['admin','cajero'].includes(req.lbOperator.rol)}}));
 router.get('/admin/cajero/resumen',authenticateOperator,cashier,asyncHandler(async(req,res)=>{
  const event=await getActiveEvent();
  const {rows:[totals]}=await db.query(`SELECT COUNT(*)::int AS apostadores,COALESCE(SUM(saldo),0) AS disponible,COALESCE(SUM(saldo_retenido),0) AS retenido,COALESCE(SUM(saldo_retiro_pendiente),0) AS retiros FROM lb_usuarios WHERE rol='apostador'`);
  const {rows:pending}=await db.query(`SELECT s.*,u.folio,u.nombre AS usuario_nombre,u.saldo AS usuario_saldo FROM lb_solicitudes_pago s JOIN lb_usuarios u ON u.id=s.usuario_id WHERE s.estado='pendiente' ORDER BY s.created_at,s.id`);
  const {rows:recent}=await db.query(`SELECT t.*,u.folio,u.nombre AS usuario_nombre,op.nombre AS operador_nombre FROM lb_transacciones t JOIN lb_usuarios u ON u.id=t.usuario_id LEFT JOIN lb_usuarios op ON op.id=t.created_by WHERE t.tipo IN ('recarga','ajuste_admin','retiro','deposito_bbva_verificado','retiro_pagado','reembolso_retiro_rechazado') ORDER BY t.id DESC LIMIT 60`);
  res.json({success:true,data:{evento:{id:event.id,nombre:event.nombre,depositos_abiertos:event.depositos_abiertos,hora_limite_depositos:event.hora_limite_depositos},totales:totals,pendientes:pending,recientes:recent,limites:{abono_cajero_mxn:cashierLimits.maximumCents/100}}});
 }));
 router.get('/admin/cajero/usuarios',authenticateOperator,cashier,asyncHandler(async(req,res)=>{
  const search=String(req.query.buscar||'').trim().slice(0,100);const page=Math.max(1,Math.min(100000,parseInt(req.query.pagina,10)||1));const pattern='%'+search.replace(/[\\%_]/g,'\\$&')+'%';
  const params=[pattern];const where=`rol='apostador' AND (folio::text ILIKE $1 OR nombre ILIKE $1 OR username ILIKE $1 OR telefono ILIKE $1)`;
  const {rows:[count]}=await db.query(`SELECT COUNT(*)::int AS total FROM lb_usuarios WHERE ${where}`,params);
  const {rows:users}=await db.query(`SELECT id,folio,nombre,username,telefono,saldo,saldo_retenido,saldo_retiro_pendiente,activo,COALESCE(es_vip,FALSE) AS es_vip,COALESCE(rol_vip,'ninguno') AS rol_vip,aval_primario_id,COALESCE(saldo_custodia,0) AS saldo_custodia FROM lb_usuarios WHERE ${where} ORDER BY folio DESC LIMIT 40 OFFSET $2`,[pattern,(page-1)*40]);
  res.json({success:true,data:{usuarios:users,total:count.total,pagina:page}});
 }));
 router.get('/admin/cajero/archivo/:filename',authenticateOperator,cashier,(req,res,next)=>{
  if(!/^[a-zA-Z0-9_-]{1,160}\.(png|jpg|jpeg|webp)$/.test(req.params.filename))return next(Errors.notFound('Comprobante'));
  res.sendFile(path.join(__dirname,'../../uploads/comprobantes',req.params.filename),{headers:{'Cache-Control':'no-store','Content-Security-Policy':"sandbox; default-src 'none'",'X-Content-Type-Options':'nosniff'}},error=>{if(error&&!res.headersSent)next(Errors.notFound('Comprobante'));});
 });
 router.post('/admin/cajero/comprobante',authenticateOperator,cashier,asyncHandler(async(req,res)=>res.status(201).json({success:true,data:{url:saveReceipt(req.body.comprobante_base64,Errors,'caja')}})));
 router.post('/admin/cajero/saldo',authenticateOperator,cashier,asyncHandler(async(req,res)=>{
  if(req.body.tipo==='retiro')throw Errors.badRequest('Los retiros se tramitan desde la solicitud del apostador, con su comprobante de pago.');
  const result=await service.applyBalance({...req.body,idempotencyKey:req.headers['idempotency-key']||req.body.idempotencyKey},req.lbOperator.id,req);
  if(!result.repetida)sendToUser(DEFAULT_EVENT_CODE,result.usuario.id,{type:'user_update',reason:'balance_updated',saldo:Number(result.usuario.saldo)});
  res.json({success:true,data:result,mensaje:result.repetida?'Este movimiento ya estaba registrado. No se volvió a acreditar.':`Movimiento registrado para Folio #${result.usuario.folio}.`});
 }));
 router.post('/admin/cajero/solicitudes/:id/resolver',authenticateOperator,cashier,asyncHandler(async(req,res)=>{
  const result=await service.resolveRequest(req.params.id,req.body.accion,req.body.notas,req.lbOperator.id,req.body,req);
  if(!result.repetida)sendToUser(DEFAULT_EVENT_CODE,result.usuarioId,{type:'user_update',reason:'payment_request_resolved',saldo:result.saldoNuevo});
  res.json({success:true,data:result,mensaje:result.repetida?'La solicitud ya estaba resuelta. No se repitió el movimiento.':`Solicitud #${result.solicitud.id} ${result.solicitud.estado}.`});
 }));
 router.post('/admin/cajero/solicitudes/:id/corregir-referencia',authenticateOperator,cashier,asyncHandler(async(req,res)=>{
  const result=await require('../services/paymentCorrections').correct(db,req,Errors);
  if(!result.repetida)sendToUser(DEFAULT_EVENT_CODE,result.solicitud.usuario_id,{type:'user_update',reason:'payment_reference_corrected'});
  res.json({success:true,data:result,mensaje:result.repetida?'La corrección ya estaba registrada.':'Referencia corregida y registrada. Se conservan el ticket original y los importes.'});
 }));
 router.get('/admin/cajero/folio/:folio/estado',authenticateOperator,cashier,asyncHandler(async(req,res)=>res.json({success:true,data:await loadStatement(db,req.params.folio,Errors)})));
 router.get('/admin/cajero/folio/:folio/estado.pdf',authenticateOperator,cashier,asyncHandler(async(req,res)=>{const data=await loadStatement(db,req.params.folio,Errors);writePdf(data,res,req.lbOperator.nombre);}));
 router.get('/admin/cajero/whatsapp/status',authenticateOperator,cashier,asyncHandler(async(req,res)=>{
  try{
   const resp=await fetch('http://genesispro-whatsapp:4000/api/whatsapp/status',{signal:AbortSignal.timeout(3000)});
   const json=await resp.json();
   res.json(json);
  }catch(err){
   res.json({success:true,data:{status:'offline',error:err.message}});
  }
 }));
 router.post('/admin/cajero/whatsapp/enviar',authenticateOperator,cashier,asyncHandler(async(req,res)=>{
  let {phone,folio,mensaje}=req.body;
  if(!mensaje||!mensaje.trim())throw Errors.badRequest('Debes escribir un mensaje para enviar.');
  let userRow=null;
  if(phone&&/^\d{4,6}$/.test(String(phone).trim())&&!folio){
   folio=parseInt(phone,10);
   phone=null;
  }
  if(!phone&&folio){
   const {rows:[u]}=await db.query('SELECT telefono, nombre, folio FROM lb_usuarios WHERE folio = $1 LIMIT 1',[parseInt(folio,10)]);
   if(u&&u.telefono){phone=u.telefono;userRow=u;}
  }
  if(!phone)throw Errors.badRequest('No se especificó un número de teléfono o el folio no tiene celular registrado.');
  let digits=String(phone).replace(/\D/g,'');
  if(digits.length===10)digits='521'+digits;
  else if(digits.length===12&&digits.startsWith('52'))digits='521'+digits.slice(2);
  try{
   const resp=await fetch('http://genesispro-whatsapp:4000/api/whatsapp/send',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({phone:digits,text:mensaje.trim()}),
    signal:AbortSignal.timeout(6000)
   });
   const json=await resp.json();
   if(!resp.ok||!json.success)throw new Error(json.error||'WhatsApp bot no pudo entregar el mensaje.');
   res.json({success:true,mensaje:`Mensaje enviado por WhatsApp a +${digits}`,phone:digits,usuario:userRow?.nombre||null});
  }catch(err){
   throw Errors.internal('Error al enviar WhatsApp: '+err.message);
  }
 }));
 require('./liveWithdrawalRoutes')(router,{...deps,cashier});
 require('./accountModerationRoutes')(router,deps);
};
