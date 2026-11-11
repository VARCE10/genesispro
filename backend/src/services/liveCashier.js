'use strict';
const crypto = require('crypto');
const depositProofs=require('./depositProofs');
const limits=require('./cashierLimits');
const security=require('./securityControls');
const schemaSQL = `
CREATE TABLE IF NOT EXISTS lb_caja_operaciones (
  operador_id INTEGER NOT NULL REFERENCES lb_usuarios(id),
  clave VARCHAR(96) NOT NULL,
  request_hash VARCHAR(64) NOT NULL,
  resultado JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (operador_id, clave)
);
ALTER TABLE lb_transacciones ADD COLUMN IF NOT EXISTS comprobante_url TEXT NOT NULL DEFAULT '';
ALTER TABLE lb_transacciones ADD COLUMN IF NOT EXISTS metodo_pago VARCHAR(20) NOT NULL DEFAULT 'no_especificado';
ALTER TABLE lb_transacciones ADD COLUMN IF NOT EXISTS entregado_por VARCHAR(120) NOT NULL DEFAULT '';
ALTER TABLE lb_transacciones ADD COLUMN IF NOT EXISTS tx_group BIGINT;
ALTER TABLE lb_transacciones ALTER COLUMN tx_group SET DEFAULT txid_current();
CREATE TABLE IF NOT EXISTS lb_auditoria_saldos (
  id BIGSERIAL PRIMARY KEY, usuario_id INTEGER NOT NULL REFERENCES lb_usuarios(id),
  disponible_anterior NUMERIC(14,2) NOT NULL, disponible_nuevo NUMERIC(14,2) NOT NULL,
  retenido_anterior NUMERIC(14,2) NOT NULL, retenido_nuevo NUMERIC(14,2) NOT NULL,
  retiro_anterior NUMERIC(14,2) NOT NULL, retiro_nuevo NUMERIC(14,2) NOT NULL,
  tx_group BIGINT NOT NULL DEFAULT txid_current(), created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS lb_auditoria_saldos_user_idx ON lb_auditoria_saldos(usuario_id,id);
CREATE OR REPLACE FUNCTION lb_capture_wallet_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO lb_auditoria_saldos(usuario_id,disponible_anterior,disponible_nuevo,retenido_anterior,retenido_nuevo,retiro_anterior,retiro_nuevo)
  VALUES(NEW.id,OLD.saldo,NEW.saldo,OLD.saldo_retenido,NEW.saldo_retenido,OLD.saldo_retiro_pendiente,NEW.saldo_retiro_pendiente);
  RETURN NEW;
END $$;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='lb_wallet_balance_audit' AND tgrelid='lb_usuarios'::regclass) THEN
  CREATE TRIGGER lb_wallet_balance_audit AFTER UPDATE OF saldo,saldo_retenido,saldo_retiro_pendiente ON lb_usuarios
  FOR EACH ROW WHEN ((OLD.saldo,OLD.saldo_retenido,OLD.saldo_retiro_pendiente) IS DISTINCT FROM (NEW.saldo,NEW.saldo_retenido,NEW.saldo_retiro_pendiente))
  EXECUTE FUNCTION lb_capture_wallet_audit();
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS lb_auditoria_apuestas (
 id BIGSERIAL PRIMARY KEY, entidad VARCHAR(12) NOT NULL, registro_id INTEGER NOT NULL,
 usuario_1_id INTEGER NOT NULL, usuario_2_id INTEGER, pelea_id INTEGER NOT NULL,
 accion VARCHAR(10) NOT NULL, anterior JSONB, nuevo JSONB NOT NULL,
 tx_group BIGINT NOT NULL DEFAULT txid_current(), created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS lb_auditoria_apuestas_u1_idx ON lb_auditoria_apuestas(usuario_1_id,id);
CREATE INDEX IF NOT EXISTS lb_auditoria_apuestas_u2_idx ON lb_auditoria_apuestas(usuario_2_id,id);
CREATE OR REPLACE FUNCTION lb_capture_bet_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE previous JSONB; current_row JSONB; u1 INTEGER; u2 INTEGER; entity_name TEXT;
BEGIN
 current_row=to_jsonb(NEW);
 IF TG_OP='UPDATE' THEN previous=to_jsonb(OLD); IF previous=current_row THEN RETURN NEW; END IF; END IF;
 IF TG_TABLE_NAME='lb_ordenes' THEN u1=NEW.usuario_id;u2=NULL;entity_name='orden';
 ELSE u1=NEW.usuario_rojo_id;u2=NEW.usuario_verde_id;entity_name='cazada'; END IF;
 INSERT INTO lb_auditoria_apuestas(entidad,registro_id,usuario_1_id,usuario_2_id,pelea_id,accion,anterior,nuevo)
 VALUES(entity_name,NEW.id,u1,u2,NEW.pelea_id,TG_OP,previous,current_row);
 RETURN NEW;
END $$;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='lb_order_history_audit' AND tgrelid='lb_ordenes'::regclass) THEN
 CREATE TRIGGER lb_order_history_audit AFTER INSERT OR UPDATE ON lb_ordenes FOR EACH ROW EXECUTE FUNCTION lb_capture_bet_audit(); END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='lb_match_history_audit' AND tgrelid='lb_cazadas'::regclass) THEN
 CREATE TRIGGER lb_match_history_audit AFTER INSERT OR UPDATE ON lb_cazadas FOR EACH ROW EXECUTE FUNCTION lb_capture_bet_audit(); END IF;
END $$;
`;
function cents(value, allowZero = false) {
  const raw = String(value ?? '').trim();
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(raw)) throw new Error('Importe inválido. Usa pesos y hasta dos decimales.');
  const [whole, fraction = ''] = raw.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(amount) || amount > 99999999999999 || amount < (allowZero ? 0 : 1)) throw new Error('Importe fuera de rango.');
  return amount;
}
const pesos = value => (value / 100).toFixed(2);
function createCashier({ db, Errors, notify = null }) {
  function money(value, zero = false) { try { return cents(value, zero); } catch (e) { throw Errors.badRequest(e.message); } }
  function integer(value, label) {
    if (!/^\d{1,10}$/.test(String(value ?? '')) || Number(value) < 1 || Number(value) > 2147483647) throw Errors.badRequest(label + ' inválido.');
    return Number(value);
  }
  async function applyBalance(input, operatorId, request = null) {
    const tipo = input.tipo;
    if (!['recarga', 'retiro', 'ajuste_admin'].includes(tipo)) throw Errors.badRequest('Operación inválida.');
    const amount = money(input.monto);
    const userId = input.usuarioId ? integer(input.usuarioId, 'Usuario') : null;
    const folio = input.folio ? integer(String(input.folio).replace(/^#/, ''), 'Folio') : null;
    if (!userId && !folio) throw Errors.badRequest('Selecciona un apostador.');
    const reference = String(input.referencia || '').trim();
    if (reference.length < 3 || reference.length > 240) throw Errors.badRequest('Indica una referencia de 3 a 240 caracteres.');
    const proof = String(input.comprobante_url || '');
    if (proof && !/^\/uploads\/comprobantes\/[a-zA-Z0-9_.-]+\.(?:jpg|jpeg|png|webp)$/.test(proof)) throw Errors.badRequest('Comprobante inválido.');
    const method = String(input.metodo_pago || '');
    const deliveredBy = String(input.entregado_por || '').trim();
    if (tipo === 'recarga' || tipo === 'ajuste_admin') {
      if (!['comprobante','efectivo'].includes(method)) throw Errors.badRequest('Indica comprobante o efectivo.');
      if (method === 'comprobante' && !proof) throw Errors.badRequest('Adjunta la foto del ticket o comprobante.');
      if (method === 'efectivo' && (deliveredBy.length < 2 || deliveredBy.length > 120)) throw Errors.badRequest('Registra quién entregó el efectivo.');
    }
    const key = String(input.idempotencyKey || '');
    if (!/^[a-zA-Z0-9_-]{16,96}$/.test(key)) throw Errors.badRequest('Falta un identificador válido de operación. Actualiza la página.');
    const hash = crypto.createHash('sha256').update(JSON.stringify({ userId, folio, tipo, amount, reference, proof, method, deliveredBy })).digest('hex');
    const expected = input.saldoEsperado === undefined ? null : money(input.saldoEsperado, true);
    return db.transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['caja:' + operatorId + ':' + key]);
      const { rows: [prior] } = await client.query('SELECT request_hash, resultado FROM lb_caja_operaciones WHERE operador_id=$1 AND clave=$2', [operatorId, key]);
      if (prior) {
        if (prior.request_hash !== hash) throw Errors.conflict('El identificador ya se utilizó para otro movimiento.');
        return { ...prior.resultado, repetida: true };
      }
      const actor=await limits.check(client,operatorId,amount,request,Errors);
      if(tipo==='ajuste_admin'&&actor.rol!=='admin')throw Errors.forbidden('Los ajustes administrativos requieren rol admin.');
      const { rows: [user] } = await client.query(`SELECT * FROM lb_usuarios WHERE ${userId ? 'id' : 'folio'}=$1 FOR UPDATE`, [userId || folio]);
      if (!user) throw Errors.notFound('Apostador');
      if (user.rol !== 'apostador') throw Errors.badRequest('La caja solo modifica monederos de apostadores.');
      if (userId && folio && Number(user.folio) !== folio) throw Errors.conflict('El folio no corresponde al apostador seleccionado.');
      const before = money(user.saldo, true);
      if (expected !== null && expected !== before) throw Errors.conflict('El saldo cambió. Actualiza la ficha y confirma nuevamente.');
      const proofClaim=method==='comprobante'&&['recarga','ajuste_admin'].includes(tipo)?await depositProofs.claim(client,{usuarioId:user.id,url:proof,reference},Errors):null;
      const delta = tipo === 'retiro' ? -amount : amount;
      const after = before + delta;
      if (after < 0) throw Errors.badRequest('Saldo disponible insuficiente. El dinero en juego no se puede retirar.');
      if (after > 99999999999999) throw Errors.badRequest('El saldo resultante supera el límite del monedero.');
      const { rows: [updated] } = await client.query('UPDATE lb_usuarios SET saldo=$1 WHERE id=$2 RETURNING id, folio, nombre, username, telefono, rol, saldo, saldo_retenido, saldo_retiro_pendiente', [pesos(after), user.id]);
      const { rows: [tx] } = await client.query(`INSERT INTO lb_transacciones (usuario_id,tipo,monto,saldo_anterior,saldo_nuevo,referencia,created_by,comprobante_url,metodo_pago,entregado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`, [user.id, tipo, pesos(delta), pesos(before), pesos(after), reference, operatorId, proof, method || 'no_especificado', deliveredBy]);
      if(proofClaim)await depositProofs.link(client,proofClaim,tx.id);
      if(amount>limits.maximumCents)await security.record(client,actor,'large_credit_authorized',user.id,{transaccion_id:tx.id,monto:pesos(amount)});
      if (notify) await notify(client,{user,transaction:tx,event:'movimiento_caja',title:'Movimiento de monedero registrado',message:`Se registró ${tipo} por $${pesos(amount)} en tu monedero. Disponible anterior: $${pesos(before)}; posterior: $${pesos(after)}. Referencia: ${reference}.`});
      const result = { usuario: updated, transaccion: tx, repetida: false };
      await client.query('INSERT INTO lb_caja_operaciones (operador_id,clave,request_hash,resultado) VALUES ($1,$2,$3,$4::jsonb)', [operatorId, key, hash, JSON.stringify(result)]);
      return result;
    });
  }
  async function resolveRequest(id, action, notes, operatorId, payment = {}, request = null) {
    id = integer(id, 'Solicitud');
    if (!['aprobar','rechazar'].includes(action)) throw Errors.badRequest('Acción inválida.');
    if (String(notes || '').length > 1000) throw Errors.badRequest('Las notas son demasiado largas.');
    return db.transaction(async client => {
      const { rows: [sol] } = await client.query('SELECT * FROM lb_solicitudes_pago WHERE id=$1 FOR UPDATE', [id]);
      if (!sol) throw Errors.notFound('Solicitud');
      const target = action === 'aprobar' ? 'aprobada' : 'rechazada';
      if (sol.estado !== 'pendiente') {
        if (sol.estado !== target) throw Errors.conflict('La solicitud ya se resolvió con otro resultado.');
        if(sol.tipo==='retiro'&&action==='aprobar'&&['metodo_entrega','referencia_pago','comprobante_pago_url'].some(key=>payment[key]!==undefined&&payment[key]!==sol[key]))throw Errors.conflict('El retiro ya se pagó con otros datos. No se puede reemplazar su comprobante.');
        const { rows: [u] } = await client.query('SELECT id, folio, saldo FROM lb_usuarios WHERE id=$1', [sol.usuario_id]);
        return { solicitud: sol, usuarioId: u.id, folio: u.folio, saldoNuevo: Number(u.saldo), repetida: true };
      }
      let proof = {};
      if (sol.tipo === 'retiro') {
        if (Number(sol.revision_por) !== Number(operatorId)) throw Errors.conflict('Toma la revisión de esta solicitud antes de resolverla.');
        if (action === 'aprobar') proof = require('./withdrawalWorkflow').validatePayment(payment, Errors);
      }
      if (action === 'rechazar' && String(notes||'').trim().length < 3) throw Errors.badRequest('Indica el motivo del rechazo.');
      const { rows: [u] } = await client.query('SELECT * FROM lb_usuarios WHERE id=$1 FOR UPDATE', [sol.usuario_id]);
      if (!u) throw Errors.notFound('Apostador');
      const amount = money(sol.monto), before = money(u.saldo, true);
      let after = before;
      let txType = null, delta = 0, proofClaim=null;
      if (sol.tipo === 'deposito' && action === 'aprobar') {
        const actor=await limits.check(client,operatorId,amount,request,Errors);
        if(amount>limits.maximumCents)await security.record(client,actor,'large_deposit_authorized',u.id,{solicitud_id:sol.id,monto:pesos(amount)});
        if (!sol.comprobante_url) throw Errors.badRequest('La solicitud no tiene comprobante. Registra el efectivo o solicita el ticket antes de acreditar.');
        proofClaim=await depositProofs.claim(client,{usuarioId:u.id,url:sol.comprobante_url,reference:sol.referencia_spei,solicitudId:sol.id},Errors);
        after += amount; delta = amount; txType = 'deposito_bbva_verificado';
        if (after > 99999999999999) throw Errors.badRequest('El saldo supera el límite permitido.');
        await client.query('UPDATE lb_usuarios SET saldo=$1 WHERE id=$2', [pesos(after), u.id]);
      } else if (sol.tipo === 'retiro') {
        const pending = money(u.saldo_retiro_pendiente, true);
        if (pending < amount) throw Errors.conflict('El saldo en retiro no coincide con esta solicitud. Revisa el kardex.');
        if (action === 'rechazar') { after += amount; delta = amount; txType = 'reembolso_retiro_rechazado'; }
        else txType = 'retiro_pagado';
        if (after > 99999999999999) throw Errors.badRequest('El saldo supera el límite permitido.');
        await client.query('UPDATE lb_usuarios SET saldo=$1, saldo_retiro_pendiente=$2 WHERE id=$3', [pesos(after), pesos(pending - amount), u.id]);
      } else if (sol.tipo !== 'deposito') throw Errors.badRequest('Tipo de solicitud desconocido.');
      let tx = null;
      if (txType) { const inserted = await client.query(`INSERT INTO lb_transacciones (usuario_id,tipo,monto,saldo_anterior,saldo_nuevo,referencia,created_by,comprobante_url,metodo_pago) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`, [u.id, txType, pesos(delta), pesos(before), pesos(after), `Solicitud #${sol.id}: ${target}${sol.referencia_spei ? ' · '+sol.referencia_spei : ''}`.slice(0,240), operatorId, proof.comprobante_pago_url || sol.comprobante_url || '', sol.tipo === 'deposito' ? 'comprobante' : proof.metodo_entrega || 'no_especificado']); tx=inserted.rows[0];if(proofClaim)await depositProofs.link(client,proofClaim,tx.id); }
      const { rows: [updated] } = await client.query('UPDATE lb_solicitudes_pago SET estado=$1, notas_resolucion=$2, atendido_por=$3, atendido_at=NOW(),metodo_entrega=$5,referencia_pago=$6,comprobante_pago_url=$7 WHERE id=$4 RETURNING *', [target, notes || '', operatorId, id,proof.metodo_entrega||'',proof.referencia_pago||'',proof.comprobante_pago_url||'']);
      if (notify) {
        await client.query(`INSERT INTO lb_solicitud_historial(solicitud_id,accion,operador_id,detalle) VALUES($1,$2,$3,$4::jsonb)`,[id,target,operatorId,JSON.stringify({notas:notes||'',...proof})]);
        await notify(client,{user:u,request:updated,transaction:tx,event:sol.tipo+'_'+target,title:sol.tipo==='retiro'?(action==='aprobar'?'Retiro pagado':'Retiro rechazado y saldo devuelto'):(action==='aprobar'?'Depósito acreditado':'Depósito rechazado'),message:`Solicitud #${id}: ${target}. ${sol.tipo==='retiro'&&action==='aprobar'?'Se confirmó la entrega de $'+(sol.monto_neto??sol.monto)+' mediante '+proof.metodo_entrega+'. Referencia: '+proof.referencia_pago+'. ':''}${notes||''}`});
      }
      return { solicitud: updated, usuarioId: u.id, folio: u.folio, saldoNuevo: Number(pesos(after)), repetida: false };
    });
  }
  return { applyBalance, resolveRequest };
}
module.exports = { schemaSQL, cents, pesos, createCashier };
