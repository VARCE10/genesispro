'use strict';
const crypto=require('crypto');
const db=require('../config/database');
const access=require('../services/operatorAccess');
(async()=>{
 await db.query(access.schemaSQL);
 const token=crypto.randomBytes(32).toString('hex');
 await db.transaction(async client=>{
  await client.query('UPDATE lb_operator_invites SET expires_at=NOW() WHERE used_at IS NULL AND expires_at>NOW()');
  await client.query("INSERT INTO lb_operator_invites(token_hash,expires_at) VALUES($1,NOW()+INTERVAL '30 minutes')",[access.digest(token)]);
 });
 process.stdout.write(JSON.stringify({url:'https://genesispro.vip/palenque/acceso#alta='+token,expiresInMinutes:30})+'\n');
 await db.pool.end();
})().catch(async e=>{console.error(e.message);await db.pool.end();process.exitCode=1;});
