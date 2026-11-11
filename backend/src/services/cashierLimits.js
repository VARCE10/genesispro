'use strict';
const security=require('./securityControls');
const maximumCents=2000000;
async function check(client,operatorId,amount,request,Errors){
 const {rows:[actor]}=await client.query('SELECT id,rol,activo FROM lb_usuarios WHERE id=$1',[operatorId]);
 if(!actor?.activo||!['admin','cajero'].includes(actor.rol))throw Errors.forbidden('Esta operación requiere un cajero activo.');
 if(amount>maximumCents){
  if(actor.rol!=='admin')throw Errors.forbidden('El tope de abono por cajero es $20,000 MXN. Un administrador debe revisar y registrar los importes mayores.');
  if(!request||request.lbOperator?.id!==actor.id)throw Errors.forbidden('El abono mayor a $20,000 MXN requiere la confirmación reciente del administrador.');
  await security.requireRecent(client,request,Errors);
 }
 return actor;
}
module.exports={maximumCents,check};
