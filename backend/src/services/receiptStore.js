'use strict';
const fs=require('fs');const path=require('path');const crypto=require('crypto');
function decodeReceipt(data, Errors) {
  const match=String(data||'').match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\r\n]+)$/);
  if(!match)throw Errors.badRequest('Adjunta una imagen PNG, JPEG o WebP.');
  const buffer=Buffer.from(match[2],'base64');
  if(buffer.length<16||buffer.length>7*1024*1024)throw Errors.badRequest('El comprobante debe ser una imagen válida de hasta 7 MB.');
  let ext=null;
  if(buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))ext='png';
  else if(buffer[0]===255&&buffer[1]===216&&buffer[2]===255)ext='jpg';
  else if(buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP')ext='webp';
  const requested=match[1]==='jpeg'?'jpg':match[1];
  if(!ext||ext!==requested)throw Errors.badRequest('El contenido no coincide con un comprobante de imagen permitido.');
  return {buffer,ext};
}
function saveReceipt(data,Errors,prefix='baucher'){const {buffer,ext}=decodeReceipt(data,Errors);const dir=path.join(__dirname,'../../uploads/comprobantes');fs.mkdirSync(dir,{recursive:true});const name=`${prefix==='caja'?'caja':'baucher'}_${crypto.randomUUID()}.${ext}`;fs.writeFileSync(path.join(dir,name),buffer,{flag:'wx',mode:0o600});return `/uploads/comprobantes/${name}`;}
module.exports={decodeReceipt,saveReceipt};
