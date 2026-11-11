'use strict';
const { cents, pesos } = require('./liveCashier');
const fs=require('fs');const path=require('path');
const proofAddress=value=>'https://genesispro.vip/api/v1/live-betting/admin/cajero/archivo/'+encodeURIComponent(String(value).split('/').pop());
const money = value => '$' + Number(value || 0).toLocaleString('es-MX',{minimumFractionDigits:2,maximumFractionDigits:2});
const date = value => value ? new Intl.DateTimeFormat('es-MX',{dateStyle:'short',timeStyle:'short',timeZone:'America/Mexico_City'}).format(new Date(value)) : '-';
function summarize(data) {
  const uid = Number(data.usuario.id);
  let commission=0, profit=0, losses=0;
  for (const c of data.cazadas) {
    if (!['gana_rojo','gana_verde'].includes(c.estado)) continue;
    if (Number(c.ganador_usuario_id) === uid) { commission += cents(c.comision_casa,true); profit += cents(c.ganancia_neta_ganador,true); }
    else losses += cents(Number(c.usuario_rojo_id)===uid ? c.monto_rojo : c.monto_verde,true);
  }
  const movements=data.transacciones;
  const opening=movements.length ? cents(movements[0].saldo_anterior,true) : cents(data.usuario.saldo,true);
  let expected=opening, gaps=[];
  for (const tx of movements) {
    const before=cents(tx.saldo_anterior,true), after=cents(tx.saldo_nuevo,true);
    if (before !== expected) gaps.push(tx.id);
    // Los movimientos negativos están permitidos en el libro contable.
    const delta=String(tx.monto).startsWith('-') ? -cents(String(tx.monto).slice(1),true) : cents(tx.monto,true);
    if (before + delta !== after) gaps.push(tx.id);
    expected=after;
  }
  const final=cents(data.usuario.saldo,true);
  const paidWithdrawals=data.solicitudes.filter(x=>x.tipo==='retiro'&&x.estado==='aprobada');
  const withdrawalFees=paidWithdrawals.reduce((sum,x)=>sum+cents(x.comision_retiro||0,true),0);
  const withdrawalNet=paidWithdrawals.reduce((sum,x)=>sum+cents(x.monto_neto||x.monto,true),0);
  return { corretaje:Number(pesos(commission)), gananciaNeta:Number(pesos(profit)), perdidas:Number(pesos(losses)), cargosRetiro:Number(pesos(withdrawalFees)), retirosNetosPagados:Number(pesos(withdrawalNet)), saldoInicial:Number(pesos(opening)), saldoCalculado:Number(pesos(expected)), diferencia:Number(pesos(final-expected)), incidencias:[...new Set(gaps)] };
}
async function loadStatement(db, folio, Errors) {
  if (!/^\d{1,10}$/.test(String(folio)) || Number(folio)>2147483647) throw Errors.badRequest('Folio inválido.');
  return db.transaction(async client=>{
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const {rows:[usuario]}=await client.query(`SELECT u.id,u.folio,u.username,u.nombre,u.telefono,u.rol,u.saldo,u.saldo_retenido,u.saldo_retiro_pendiente,u.created_at,COALESCE(u.activo,FALSE) AS activo,COALESCE(u.es_vip,FALSE) AS es_vip,COALESCE(u.rol_vip,'ninguno') AS rol_vip,u.aval_primario_id,COALESCE(u.saldo_custodia,0) AS saldo_custodia,COALESCE((SELECT MAX(m.id) FROM lb_cuenta_moderaciones m WHERE m.usuario_id=u.id),0)::text AS acceso_version FROM lb_usuarios u WHERE u.folio=$1`,[folio]);
    if(!usuario || usuario.rol!=='apostador') throw Errors.notFound('Apostador');
    const uid=usuario.id;
    const {rows:transacciones}=await client.query(`SELECT t.*,p.numero_pelea,p.partido_rojo_nombre,p.partido_verde_nombre,e.nombre AS evento_nombre,op.nombre AS operador_nombre FROM lb_transacciones t LEFT JOIN lb_peleas p ON p.id=t.pelea_id LEFT JOIN lb_eventos e ON e.id=p.evento_id LEFT JOIN lb_usuarios op ON op.id=t.created_by WHERE t.usuario_id=$1 ORDER BY t.id ASC`,[uid]);
    const {rows:ordenes}=await client.query(`SELECT o.*,p.numero_pelea,p.partido_rojo_nombre,p.partido_verde_nombre,p.estado AS pelea_estado,p.ganador,e.nombre AS evento_nombre FROM lb_ordenes o JOIN lb_peleas p ON p.id=o.pelea_id JOIN lb_eventos e ON e.id=o.evento_id WHERE o.usuario_id=$1 ORDER BY o.created_at,o.id`,[uid]);
    const {rows:cazadas}=await client.query(`SELECT c.*,p.numero_pelea,p.partido_rojo_nombre,p.partido_verde_nombre,p.ganador,e.nombre AS evento_nombre,r.folio AS folio_rojo,v.folio AS folio_verde FROM lb_cazadas c JOIN lb_peleas p ON p.id=c.pelea_id JOIN lb_eventos e ON e.id=c.evento_id JOIN lb_usuarios r ON r.id=c.usuario_rojo_id JOIN lb_usuarios v ON v.id=c.usuario_verde_id WHERE c.usuario_rojo_id=$1 OR c.usuario_verde_id=$1 ORDER BY c.created_at,c.id`,[uid]);
    const {rows:solicitudes}=await client.query(`SELECT s.*,op.nombre AS operador_nombre FROM lb_solicitudes_pago s LEFT JOIN lb_usuarios op ON op.id=s.atendido_por WHERE s.usuario_id=$1 ORDER BY s.created_at,s.id`,[uid]);
    const {rows:auditoria}=await client.query(`SELECT a.*, (SELECT string_agg(DISTINCT t.tipo,', ') FROM lb_transacciones t WHERE t.usuario_id=a.usuario_id AND t.tx_group=a.tx_group) AS conceptos, (SELECT string_agg(DISTINCT op.nombre,', ') FROM lb_transacciones t JOIN lb_usuarios op ON op.id=t.created_by WHERE t.usuario_id=a.usuario_id AND t.tx_group=a.tx_group) AS operadores FROM lb_auditoria_saldos a WHERE a.usuario_id=$1 ORDER BY a.id`,[uid]);
    const {rows:auditoriaApuestas}=await client.query('SELECT a.*, p.numero_pelea FROM lb_auditoria_apuestas a LEFT JOIN lb_peleas p ON p.id=a.pelea_id WHERE a.usuario_1_id=$1 OR a.usuario_2_id=$1 ORDER BY a.id',[uid]);
    const {rows:[coverage]}=await client.query('SELECT MIN(created_at) AS desde FROM lb_auditoria_saldos');
    const {rows:historialSolicitudes}=await client.query('SELECT h.*,op.nombre AS operador_nombre FROM lb_solicitud_historial h JOIN lb_solicitudes_pago s ON s.id=h.solicitud_id LEFT JOIN lb_usuarios op ON op.id=h.operador_id WHERE s.usuario_id=$1 ORDER BY h.id',[uid]);
    const {rows:entregasCaja}=await client.query('SELECT e.*,a.titulo,a.evento,op.nombre AS operador_nombre FROM lb_caja_entregas e JOIN lb_caja_avisos a ON a.id=e.aviso_id LEFT JOIN lb_usuarios op ON op.id=e.registrado_por WHERE a.usuario_id=$1 ORDER BY e.id',[uid]);
    const {rows:historialAcceso}=await client.query('SELECT m.id,m.activo_anterior,m.activo_nuevo,m.motivo,m.created_at,op.nombre AS operador_nombre FROM lb_cuenta_moderaciones m JOIN lb_usuarios op ON op.id=m.operador_id WHERE m.usuario_id=$1 ORDER BY m.id',[uid]);
    const {rows:historialNombres}=await client.query('SELECT c.id,c.nombre_anterior,c.nombre_nuevo,c.motivo,c.created_at,c.operador_nombre FROM lb_cuenta_correcciones_nombre c WHERE c.usuario_id=$1 ORDER BY c.id',[uid]);
    const data={historialAcceso,historialNombres,historialSolicitudes,entregasCaja,usuario,transacciones,ordenes,cazadas,solicitudes,auditoria,auditoriaApuestas,auditoriaDesde:coverage?.desde||null,generadoEn:new Date().toISOString()};
    return {...data,resumen:summarize(data)};
  });
}
function writePdf(data,res,operatorName='Operador') {
  const PDFDocument=require('pdfkit');
  const doc=new PDFDocument({size:'A4',layout:'landscape',margin:34,bufferPages:true,info:{Title:`Estado de cuenta - Folio ${data.usuario.folio}`,Author:'GenesisPro'}});
  res.set({'Content-Type':'application/pdf','Content-Disposition':`attachment; filename="estado-cuenta-folio-${data.usuario.folio}.pdf"`,'Cache-Control':'no-store'});
  doc.on('error',()=>{if(!res.destroyed)res.destroy();});
  doc.pipe(res);
  const width=doc.page.width-68;
  const safe=v=>String(v??'-').replace(/[\u0000-\u0008\u000b-\u001f]/g,' ');
  const room=h=>{if(doc.y+h>doc.page.height-48)doc.addPage();};
  const title=t=>{room(50);doc.moveDown(.7).font('Helvetica-Bold').fontSize(13).fillColor('#123149').text(t);doc.moveDown(.4);};
  const text=t=>{room(35);doc.font('Helvetica').fontSize(9).fillColor('#26394a').text(safe(t),{width});};
  function table(headers,rows,weights){
    if(!rows.length){text('Sin registros.');return;}
    const total=weights.reduce((a,b)=>a+b,0),sizes=weights.map(w=>width*w/total);
    function row(cells,header=false){
      const height=Math.max(19,...cells.map((cell,i)=>doc.font(header?'Helvetica-Bold':'Helvetica').fontSize(header?8:7.5).heightOfString(safe(cell),{width:sizes[i]-8})+10));
      if(doc.y+height>doc.page.height-48){doc.addPage();if(!header)row(headers,true);}
      const y=doc.y;let x=34;
      cells.forEach((cell,i)=>{
        if(header)doc.rect(x,y,sizes[i],height).fill('#e4edf2');
        doc.font(header?'Helvetica-Bold':'Helvetica').fontSize(header?8:7.5).fillColor('#182d3e').text(safe(cell),x+4,y+5,{width:sizes[i]-8});
        x+=sizes[i];
      });
      doc.moveTo(34,y+height).lineTo(34+width,y+height).strokeColor('#dce3e9').lineWidth(.4).stroke();doc.x=34;doc.y=y+height;
    }
    row(headers,true);rows.forEach(cells=>row(cells));doc.moveDown(.4);
  }
  doc.font('Helvetica-Bold').fontSize(22).fillColor('#123149').text('GENESISPRO | Estado de cuenta');
  doc.fontSize(15).text(`Folio #${data.usuario.folio} - ${safe(data.usuario.nombre)}`);
  text(`Usuario: ${data.usuario.username} | Teléfono: ${data.usuario.telefono||'-'} | Emisión: ${date(data.generadoEn)} (Ciudad de México)`);
  text(`Generado por: ${operatorName}. Historial completo, sin límite de movimientos ni filtro de evento.`);
  text('Estado de acceso: '+(data.usuario.activo===false?'Suspendido':'Activo')+'. El estado de acceso se administra por separado de los saldos y liquidaciones.');
  title('1. Resumen del monedero');
  table(['Disponible','En juego / retenido','En retiro','Ganancia neta liquidada','Pérdidas liquidadas','Corretaje aplicado'],[[money(data.usuario.saldo),money(data.usuario.saldo_retenido),money(data.usuario.saldo_retiro_pendiente),money(data.resumen.gananciaNeta),money(data.resumen.perdidas),money(data.resumen.corretaje)]],[1,1,1,1,1,1]);
  text(`Conciliación de disponible: apertura registrada ${money(data.resumen.saldoInicial)}; cierre calculado ${money(data.resumen.saldoCalculado)}; saldo actual ${money(data.usuario.saldo)}; diferencia ${money(data.resumen.diferencia)}.`);
  if(data.resumen.incidencias.length)text(`Revisar continuidad del libro en transacciones: ${data.resumen.incidencias.join(', ')}. No se han corregido ni fabricado movimientos históricos.`);
  text(`Retiros pagados: neto transferido ${money(data.resumen.retirosNetosPagados)}; cargos de retiro ${money(data.resumen.cargosRetiro)} (separados del corretaje de apuestas).`);
  text('Forma A: el corretaje se descuenta de la utilidad ganadora y ya está incluido en el pago neto. No se vuelve a restar del saldo en este informe. Tablas y cancelaciones no generan comisión.');
  title('2. Libro de movimientos de saldo disponible');
  table(['ID / Fecha','Concepto / Referencia / Respaldo','Cargo o abono','Saldo anterior','Saldo posterior','Operador'],data.transacciones.map(t=>[`${t.id}\n${date(t.created_at)}`,`${t.tipo}${t.numero_pelea?' | Pelea #'+t.numero_pelea:''}\n${t.referencia||''}\nMedio: ${t.metodo_pago||'no_especificado'}${t.entregado_por?' | Entregó: '+t.entregado_por:''}${t.comprobante_url?'\nTicket: '+proofAddress(t.comprobante_url):''}`,money(t.monto),money(t.saldo_anterior),money(t.saldo_nuevo),t.operador_nombre||'Sistema / registro histórico']),[1.2,3.6,1,1,1,1.1]);
  title('3. Saldos registrados por pelea');
  const fights=new Map();
  for(const o of data.ordenes)if(!fights.has(o.pelea_id))fights.set(o.pelea_id,o);
  table(['Evento / Pelea','Partidos','Apostado (posturas vigentes*)','Antes de primera postura','Después del último movimiento de pelea','Resultado'],[...fights].map(([id,o])=>{const tx=data.transacciones.filter(t=>Number(t.pelea_id)===Number(id));const sum=data.ordenes.filter(x=>Number(x.pelea_id)===Number(id)).reduce((n,x)=>n+Number(x.monto_total),0);return [o.evento_nombre+'\n#'+o.numero_pelea,o.partido_rojo_nombre+' vs '+o.partido_verde_nombre,money(sum),tx.length?money(tx[0].saldo_anterior):'Sin registro histórico',tx.length?money(tx.at(-1).saldo_nuevo):'Sin registro histórico',o.ganador||o.pelea_estado];}),[1.4,2,1.1,1.2,1.5,1]);
  text('* Las órdenes pueden haber sido modificadas por devolución de montos no cazados. El libro de movimientos conserva los cargos y devoluciones reales. Los saldos de esta sección corresponden al primer y último movimiento registrado de la pelea; otros depósitos o peleas simultáneas pueden intercalarse.');
  title('4. Detalle completo de posturas');
  table(['Orden / Fecha','Evento / Pelea','Color / Momio','Monto actual','Cazado','Pendiente','Estado'],data.ordenes.map(o=>[o.id+'\n'+date(o.created_at),o.evento_nombre+'\n#'+o.numero_pelea,o.color+' / '+o.modalidad,money(o.monto_total),money(o.monto_cazado),money(o.monto_pendiente),o.estado]),[1.2,1.7,1.3,1,1,1,1.2]);
  title('5. Apuestas P2P amarradas, premios y corretaje');
  table(['Cazada / Pelea','Mi postura / Contraparte','Arriesgado','Estado','Premio bruto*','Corretaje','Pago neto'],data.cazadas.map(c=>{const red=Number(c.usuario_rojo_id)===Number(data.usuario.id);const winner=Number(c.ganador_usuario_id)===Number(data.usuario.id);return [c.id+' / #'+c.numero_pelea,(red?'rojo / '+c.modalidad_rojo:'verde / '+c.modalidad_verde)+'\nRival #'+(red?c.folio_verde:c.folio_rojo),money(red?c.monto_rojo:c.monto_verde),c.estado,winner?money(c.pago_bruto):'-',winner?money(c.comision_casa):money(0),winner?money(c.pago_neto_ganador):['tabla','cancelada'].includes(c.estado)?'Reembolso según libro':'-'];}),[1,2,1,1.2,1,1,1]);
  text('* Premio bruto incluye la postura devuelta al ganador; pago neto incluye esa postura más la utilidad después del corretaje.');
  title('6. Solicitudes de depósito y retiro, aprobadas, rechazadas y pendientes');
  table(['ID / Fecha','Tipo / Referencia','Importe / Neto','Estado / Operador','Comprobante / Notas'],data.solicitudes.map(x=>[x.id+'\n'+date(x.created_at),x.tipo+'\n'+(x.referencia_pago||x.referencia_spei||x.clabe_destino||'')+'\nBanco: '+(x.banco||'-')+'\nBeneficiario: '+(x.beneficiario||'-'),money(x.monto)+' / '+money(x.monto_neto||x.monto)+'\nCargo de retiro: '+money(x.comision_retiro||0),x.estado+'\n'+(x.operador_nombre||'-')+'\nResuelta: '+date(x.atendido_at)+'\nLímite 24h: '+date(x.vence_at),(x.comprobante_url?proofAddress(x.comprobante_url)+'\n':'')+(x.comprobante_pago_url?proofAddress(x.comprobante_pago_url)+'\n':'')+(x.notas||'')+'\nResolución: '+(x.notas_resolucion||'')]),[1.1,1.8,1.2,1.5,3]);
  title('7. Auditoría de todos los componentes del monedero');
  text(`Captura detallada de disponible, retenido y retiros desde: ${data.auditoriaDesde?date(data.auditoriaDesde):'la activación de esta auditoría'}. Los movimientos anteriores conservan los saldos disponibles del libro; no existen instantáneas históricas de todos los componentes y no se reconstruyen como si fueran originales.`);
  table(['ID / Fecha','Disponible antes / después','Retenido antes / después','Retiro antes / después','Conceptos / Operador'],data.auditoria.map(a=>[a.id+'\n'+date(a.created_at),money(a.disponible_anterior)+' / '+money(a.disponible_nuevo),money(a.retenido_anterior)+' / '+money(a.retenido_nuevo),money(a.retiro_anterior)+' / '+money(a.retiro_nuevo),(a.conceptos||'Cambio registrado automáticamente')+'\n'+(a.operadores||'Sistema')]),[1.2,1.5,1.5,1.5,2.5]);
  title('8. Historial de cambios de apuestas, liquidaciones y corretaje');
  text('Se conservan las versiones nuevas de cada postura y apuesta amarrada, incluidas correcciones de sentencia. Este registro comienza con la activación de la auditoría; no sustituye ni inventa versiones históricas anteriores.');
  const betLog=data.auditoriaApuestas||[];
  function betVersion(a,value){
    if(!value)return 'Alta inicial';
    if(a.entidad==='orden')return `Estado: ${value.estado}\nColor: ${value.color} | Momio: ${value.modalidad}\nMonto: ${money(value.monto_total)}\nCazado: ${money(value.monto_cazado)} | Pendiente: ${money(value.monto_pendiente)}\nRegistrada: ${date(value.created_at)}`;
    const record=data.cazadas.find(c=>Number(c.id)===Number(a.registro_id));
    const winner=value.ganador_usuario_id?(Number(value.ganador_usuario_id)===Number(value.usuario_rojo_id)?record?.folio_rojo:record?.folio_verde):null;
    return `Estado: ${value.estado}\nRojo: ${money(value.monto_rojo)} (${value.modalidad_rojo})\nVerde: ${money(value.monto_verde)} (${value.modalidad_verde})\nGanador: ${winner?'#'+winner:'Sin ganador'}\nPremio bruto: ${money(value.pago_bruto)}\nCorretaje: ${money(value.comision_casa)}\nPago neto: ${money(value.pago_neto_ganador)}\nUtilidad neta: ${money(value.ganancia_neta_ganador)}\nLiquidación: ${date(value.settled_at)}`;
  }
  table(['Fecha / Registro','Pelea / Tipo','Antes','Después','Corretaje de cazada antes / después'],betLog.map(a=>[date(a.created_at)+'\n#'+a.registro_id,'#'+a.numero_pelea+' / '+(a.entidad==='orden'?'Postura':'Apuesta amarrada'),betVersion(a,a.anterior),betVersion(a,a.nuevo),a.entidad==='cazada'?money(a.anterior?.comision_casa||0)+' / '+money(a.nuevo?.comision_casa||0):'-']),[1,1,3.5,3.5,1.5]);
  title('9. Seguimiento de solicitudes y entrega de tickets');
  table(['Solicitud / Fecha','Acción','Responsable','Detalle'],(data.historialSolicitudes||[]).map(h=>['#'+h.solicitud_id+' / '+date(h.created_at),h.accion,h.operador_nombre||'Apostador / sistema',JSON.stringify(h.detalle)]),[1.5,1.2,1.3,3]);
  table(['Ticket / Canal','Destino','Estado / Fecha','Responsable / Proveedor'],(data.entregasCaja||[]).map(e=>['GP-'+e.aviso_id+' / '+e.canal,e.destino||'Sin dato',e.estado+'\n'+date(e.enviado_at),(e.operador_nombre||'Sistema')+'\n'+(e.proveedor_id||'')+'\n'+(e.ultimo_error||'')]),[1.3,2,1.7,2]);
  title('10. Historial de suspensión y reactivación del acceso');
  table(['Fecha','Estado anterior','Estado nuevo','Motivo','Responsable'],(data.historialAcceso||[]).map(m=>[date(m.created_at),m.activo_anterior?'Activo':'Suspendido',m.activo_nuevo?'Activo':'Suspendido',m.motivo,m.operador_nombre]),[1.2,1,1,3,1.5]);
  if((data.historialNombres||[]).length){
    title('10b. Auditoría de correcciones de nombre');
    table(['Fecha','Nombre anterior','Nombre nuevo','Motivo','Responsable'],data.historialNombres.map(c=>[date(c.created_at),c.nombre_anterior,c.nombre_nuevo,c.motivo,c.operador_nombre]),[1.2,1.5,1.5,2.5,1.5]);
  }
  const proofs=[...new Set([...data.transacciones,...data.solicitudes].flatMap(x=>[x.comprobante_url,x.comprobante_pago_url]).filter(Boolean))];
  if(proofs.length)title('11. Respaldo de tickets y comprobantes');
  for(const proof of proofs){
    if(!/^\/uploads\/comprobantes\/[a-zA-Z0-9_.-]+\.(jpg|jpeg|png|webp)$/.test(proof))continue;
    doc.addPage();text('Comprobante original: '+proofAddress(proof));
    const filename=path.join(__dirname,'../../uploads/comprobantes',proof.split('/').pop());
    if(/\.webp$/.test(proof)){text('El original WebP se conserva en el archivo indicado. Este formato no se incrusta en el PDF.');continue;}
    if(!fs.existsSync(filename)){text('No se encontró el archivo original en este servidor. Se conserva su referencia histórica.');continue;}
    try{doc.image(filename,34,doc.y+12,{fit:[width,doc.page.height-doc.y-70],align:'center',valign:'top'});}catch(_){text('El archivo original no se pudo incrustar. Consulta su referencia.');}
  }
  const pages=doc.bufferedPageRange();
  for(let i=0;i<pages.count;i++){doc.switchToPage(i);doc.font('Helvetica').fontSize(7).fillColor('#607080').text(`GenesisPro | Folio #${data.usuario.folio} | ${date(data.generadoEn)} | Página ${i+1} de ${pages.count}`,34,doc.page.height-28,{width,align:'right',lineBreak:false});}
  doc.end();
}
module.exports={loadStatement,writePdf,summarize};
