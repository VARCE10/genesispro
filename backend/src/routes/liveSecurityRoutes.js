'use strict';
const path=require('path');const access=require('../services/operatorAccess');const security=require('../services/securityControls');const realtime=require('../services/realtimeAccess');
module.exports=function install(router,deps){
 const {db,Errors,asyncHandler,authenticateOperator,authenticateBettor,verifyPassword,checkRateLimit,getClientIp,DEFAULT_EVENT_CODE}=deps;
 const ticket=async(req,res)=>{const principal=req.lbOperator||req.lbUser;res.json({success:true,data:{ticket:realtime.issue(principal,req.lbAuthentication,DEFAULT_EVENT_CODE),expiresInSeconds:20}});};
 router.post('/realtime-ticket',authenticateBettor,asyncHandler(ticket));
 router.post('/admin/realtime-ticket',authenticateOperator,asyncHandler(ticket));
 router.post('/admin/security/reauth',authenticateOperator,asyncHandler(async(req,res)=>{
  // Cualquier operador autenticado (admin, juez o cajero) puede reconfirmar SU PROPIA contraseña.
  // Esto no otorga permisos nuevos: requireRecent() solo valida que ESTE operador ya se reautenticó
  // recientemente; qué rutas puede llamar sigue decidido por securityControls.authorize().
  const cookie=access.readCookie(req);if(!cookie)throw Errors.forbidden('Inicia sesión desde la pantalla de acceso para confirmar cambios sensibles.');
  const rate=checkRateLimit(getClientIp(req),'login_operador'),pw=String(req.body.password||'');
  if(!pw||pw.length>128)throw Errors.badRequest('Ingresa tu contraseña actual.');
  const {rows:[user]}=await db.query('SELECT password_hash FROM lb_usuarios WHERE id=$1 AND activo=TRUE AND rol IN (\'admin\',\'juez\',\'cajero\')',[req.lbOperator.id]);
  if(!user||!verifyPassword(pw,user.password_hash)){rate.opLoginFails+=1;throw Errors.unauthorized('Contraseña incorrecta.');}
  await db.transaction(async client=>{await client.query("INSERT INTO lb_operator_stepups(token_hash,expires_at) VALUES($1,NOW()+INTERVAL '5 minutes') ON CONFLICT(token_hash) DO UPDATE SET expires_at=EXCLUDED.expires_at",[access.digest(cookie)]);await security.record(client,req.lbOperator,'operator_reauthenticated',req.lbOperator.id);});
  rate.opLoginFails=0;res.json({success:true,data:{validForSeconds:300},mensaje:'Identidad confirmada para cambios sensibles durante cinco minutos.'});
 }));
 router.get('/admin/security/auditoria',authenticateOperator,asyncHandler(async(req,res)=>{if(req.lbOperator.rol!=='admin')throw Errors.forbidden('Solo administración consulta esta auditoría.');const before=String(req.query.antes||'9223372036854775807');if(!/^\d{1,19}$/.test(before))throw Errors.badRequest('Página inválida.');const {rows}=await db.query('SELECT e.*,u.nombre AS actor_nombre FROM lb_security_events e LEFT JOIN lb_usuarios u ON u.id=e.actor_id WHERE e.id<$1 ORDER BY e.id DESC LIMIT 100',[before]);res.json({success:true,data:rows});}));
 router.get('/cajero/comprobantes/:filename',authenticateBettor,asyncHandler(async(req,res,next)=>{
  const file=String(req.params.filename);if(!/^[a-zA-Z0-9_-]{1,160}\.(png|jpg|jpeg|webp)$/.test(file))throw Errors.notFound('Comprobante');
  const url='/uploads/comprobantes/'+file;
  const {rows:[owned]}=await db.query(`SELECT 1 FROM lb_solicitudes_pago WHERE usuario_id=$1 AND (comprobante_url=$2 OR comprobante_pago_url=$2) UNION ALL SELECT 1 FROM lb_transacciones WHERE usuario_id=$1 AND comprobante_url=$2 LIMIT 1`,[req.lbUser.id,url]);if(!owned)throw Errors.notFound('Comprobante');
  res.sendFile(path.join(__dirname,'../../uploads/comprobantes',file),{headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"}},err=>{if(err&&!res.headersSent)next(Errors.notFound('Comprobante'));});
 }));
};
