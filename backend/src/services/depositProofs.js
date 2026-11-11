'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const schemaSQL=`CREATE TABLE IF NOT EXISTS lb_deposit_proofs (
 id BIGSERIAL PRIMARY KEY,usuario_id INTEGER NOT NULL REFERENCES lb_usuarios(id),
 transaccion_id INTEGER REFERENCES lb_transacciones(id),solicitud_id INTEGER REFERENCES lb_solicitudes_pago(id),
 comprobante_url TEXT NOT NULL,proof_hash CHAR(64),referencia_key VARCHAR(240),created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 UNIQUE(proof_hash),UNIQUE(referencia_key)
);`;
const normalize=value=>String(value||'').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g,'');
function fingerprint(url,Errors){
 if(!/^\/uploads\/comprobantes\/[A-Za-z0-9_-]{1,160}\.(png|jpg|jpeg|webp)$/.test(String(url)))throw Errors.badRequest('Comprobante inválido.');
 let buffer;try{const file=path.join(__dirname,'../../uploads/comprobantes',path.basename(url));const info=fs.statSync(file);if(!info.isFile()||info.size>7*1024*1024||info.size<16)throw Error();buffer=fs.readFileSync(file);}catch(e){throw Errors.badRequest('No se encontró el archivo del comprobante. Vuelve a adjuntarlo antes de acreditar.');}
 return crypto.createHash('sha256').update(buffer).digest('hex');
}
async function claim(client,{usuarioId,url,reference,solicitudId},Errors){
 await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['bank-deposit-proof']);
 const hash=fingerprint(url,Errors),key=normalize(reference);
 if(key.length<3||key.length>240)throw Errors.badRequest('Registra la clave de rastreo o folio bancario, no una referencia vacía.');
 // Claims also detect a previously accepted request that has not yet been indexed.
 const {rows:legacy}=await client.query(`SELECT id FROM lb_solicitudes_pago WHERE tipo='deposito' AND estado='aprobada' AND (comprobante_url=$1 OR regexp_replace(UPPER(referencia_spei),'[^A-Z0-9]','','g')=$2) LIMIT 1`,[url,key]);
 const {rows:previous}=await client.query(`SELECT id FROM lb_transacciones WHERE metodo_pago='comprobante' AND (comprobante_url=$1 OR regexp_replace(UPPER(referencia),'[^A-Z0-9]','','g')=$2) LIMIT 1`,[url,key]);
 if(legacy.length||previous.length)throw Errors.conflict('El comprobante o referencia ya se utilizó en un depósito aprobado. Revisa la conciliación antes de acreditar.');
 const {rows:[proof]}=await client.query(`INSERT INTO lb_deposit_proofs(usuario_id,solicitud_id,comprobante_url,proof_hash,referencia_key) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id`,[usuarioId,solicitudId||null,url,hash,key]);
 if(!proof)throw Errors.conflict('Este comprobante o referencia ya respalda otra acreditación. No se abonó de nuevo.');return proof.id;
}
async function link(client,id,transaction){await client.query('UPDATE lb_deposit_proofs SET transaccion_id=$1 WHERE id=$2',[transaction,id]);}
// Indexa identificadores históricos; nunca modifica saldos ni el libro contable.
async function indexHistory(db,Errors){return db.transaction(async client=>{
 await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['bank-deposit-proof']);
 const {rows}=await client.query(`SELECT usuario_id,id AS transaccion_id,NULL::integer AS solicitud_id,comprobante_url,referencia FROM lb_transacciones WHERE metodo_pago='comprobante' AND monto>0 UNION ALL SELECT usuario_id,NULL::integer,id,comprobante_url,referencia_spei FROM lb_solicitudes_pago WHERE tipo='deposito' AND estado='aprobada'`);
 const result={reviewed:rows.length,indexed:0,missingFiles:0,invalidReferences:0};
 for(const row of rows){
  let hash=null;try{hash=fingerprint(row.comprobante_url,Errors);}catch(e){result.missingFiles++;}
  const key=normalize(row.referencia),reference=key.length>=3&&key.length<=240?key:null;
  if(!reference)result.invalidReferences++;
  for(const [h,r] of [[hash,null],[null,reference]]){
   if(!h&&!r)continue;
   const inserted=await client.query(`INSERT INTO lb_deposit_proofs(usuario_id,transaccion_id,solicitud_id,comprobante_url,proof_hash,referencia_key) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[row.usuario_id,row.transaccion_id,row.solicitud_id,row.comprobante_url||'',h,r]);result.indexed+=inserted.rowCount;
  }
 }
 return result;
});}
module.exports={schemaSQL,normalize,fingerprint,claim,link,indexHistory};
