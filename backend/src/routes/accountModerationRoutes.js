'use strict';
const {createModeration}=require('../services/accountModeration');
module.exports=function install(router,deps){
 const {db,Errors,asyncHandler,authenticateOperator,sendToUser,DEFAULT_EVENT_CODE}=deps,service=createModeration({db,Errors});
 const read=(req,res,next)=>['admin','cajero'].includes(req.lbOperator?.rol)?next():next(Errors.forbidden('Esta consulta requiere acceso a Caja.'));
 router.get('/admin/cajero/usuarios/:id/moderacion',authenticateOperator,read,asyncHandler(async(req,res)=>res.json({success:true,data:await service.details(req.params.id)})));
 const change=asyncHandler(async(req,res)=>{
  const result=await service.change(req.params.id,{...req.body,idempotencyKey:req.headers['idempotency-key']||req.body.idempotencyKey},req.lbOperator);
  if(!result.repetida&&!result.usuario.activo){try{sendToUser(DEFAULT_EVENT_CODE,result.usuario.id,{type:'account_suspended',reason:'Tu cuenta fue suspendida por administración. Contacta a soporte para solicitar una revisión.'});}catch(e){console.error('No se pudo entregar el aviso de suspensión; la sesión quedó invalidada.');}}
  res.json({success:true,data:result,mensaje:result.repetida?'Este cambio de acceso ya estaba registrado.':`Folio #${result.usuario.folio}: ${result.usuario.activo?'acceso reactivado; debe iniciar sesión nuevamente':'acceso suspendido y sesión invalidada'}.`});
 });
 router.post('/admin/cajero/usuarios/:id/acceso',authenticateOperator,change);
 const adminOnly=(req,res,next)=>req.lbOperator?.rol==='admin'?next():next(Errors.forbidden('Solo administración puede eliminar cuentas.'));
 router.post('/admin/cajero/usuarios/:id/corregir-nombre',authenticateOperator,read,asyncHandler(async(req,res)=>{
  const result=await service.correctName(req.params.id,req.body,req.lbOperator);
  if(!result.repetida){
   try{sendToUser(DEFAULT_EVENT_CODE,result.usuario.id,{type:'user_update',reason:'name_corrected',nombre:result.nombre_nuevo});}catch(e){console.error('Error avisando user_update:',e.message);}
  }
  res.json({success:true,data:result,mensaje:result.repetida?'El nombre ya estaba actualizado.':`Nombre corregido exitosamente a: ${result.nombre_nuevo}.`});
 }));
 router.delete('/admin/cajero/usuarios/:id',authenticateOperator,adminOnly,asyncHandler(async(req,res)=>{
  const result=await service.deleteAccount(req.params.id,req.body,req.lbOperator);
  res.json({success:true,data:result,mensaje:`Folio #${result.folio} (${result.nombre}) eliminado definitivamente del sistema.`});
 }));
 // La ruta anterior usa las mismas validaciones y auditoría; no existe un bloqueo alternativo sin motivo.
 router.post('/admin/usuarios/:id/toggle-activo',authenticateOperator,change);
};
