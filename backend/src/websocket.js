'use strict';
const {WebSocketServer}=require('ws');const logger=require('./config/logger');const realtime=require('./services/realtimeAccess');
const rooms=new Map();
function broadcast(event,message){const room=rooms.get(String(event));if(!room)return 0;const payload=JSON.stringify(message);let sent=0;for(const ws of room)if(ws.readyState===1&&(message.type!=='cashier_alert'||['admin','cajero'].includes(ws.identity?.rol))){ws.send(payload);sent++;}return sent;}
function leave(ws){const event=ws.eventoId,room=rooms.get(event);if(room){room.delete(ws);if(!room.size)rooms.delete(event);else broadcast(event,{type:'viewer_count',count:room.size});}ws.eventoId=null;}
function sendToUser(event,userId,message){const room=rooms.get(String(event));if(!room)return 0;const payload=JSON.stringify(message);let sent=0;for(const ws of room)if(ws.readyState===1&&ws.identity&&Number(ws.userId)===Number(userId)){ws.send(payload);sent++;if(['session_kicked','account_suspended'].includes(message.type)){ws.identity=null;ws.userId=null;ws.close(4001,'Session invalidated');}}return sent;}
function getClientCount(event){return rooms.get(String(event))?.size||0;}
function setupWebSocket(server,options={}){
 const db=options.db||require('./config/database');const origins=options.origins||['https://genesispro.vip','https://api.genesispro.vip'];
 const wss=new WebSocketServer({server,path:'/ws/semillas',maxPayload:16384,perMessageDeflate:false,verifyClient:info=>origins.includes(String(info.origin||''))});
 function error(ws,code,message){if(ws.readyState===1)ws.send(JSON.stringify({type:'security_error',code,message}));}
 wss.on('connection',ws=>{
  ws.isAlive=true;ws.eventoId=null;ws.identity=null;ws.userId=null;ws.rate={start:Date.now(),count:0,joins:0,chatStart:Date.now(),chats:0};ws.sequence=Promise.resolve();
  ws.on('pong',()=>{ws.isAlive=true;});
  ws.on('message',data=>{ws.sequence=ws.sequence.then(async()=>{
   if(ws.readyState!==1)return;const now=Date.now();if(now-ws.rate.start>10000){ws.rate.start=now;ws.rate.count=0;ws.rate.joins=0;}if(++ws.rate.count>60){ws.close(1008,'Rate limit');return;}
   let msg;try{msg=JSON.parse(data.toString());}catch(e){error(ws,'BAD_MESSAGE','Mensaje inválido.');return;}
   if(msg.type==='ping'){ws.send(JSON.stringify({type:'pong'}));return;}
   if(msg.type==='join'){
    if(++ws.rate.joins>6){ws.close(1008,'Join rate limit');return;}
    const event=String(msg.eventoId||'');if(!/^[A-Za-z0-9:_-]{1,64}$/.test(event)){ws.close(1008,'Invalid room');return;}
    let identity=null,item=null;
    if(msg.ticket){item=realtime.consume(msg.ticket,event);if(!item||(identity=await realtime.validate(db,item))===null){error(ws,'SESSION_INVALID','Vuelve a iniciar sesión para conectar tu cuenta.');ws.close(4001,'Invalid session');return;}}
    // La identidad declarada por el cliente se ignora. Invitados reciben únicamente mensajes públicos.
    leave(ws);if(ws.readyState!==1)return;ws.identity=identity;ws.authRecord=item;ws.userId=identity?.id||null;ws.eventoId=event;
    if(!rooms.has(event))rooms.set(event,new Set());rooms.get(event).add(ws);ws.send(JSON.stringify({type:'joined',eventoId:event,viewers:rooms.get(event).size,authenticated:!!identity}));broadcast(event,{type:'viewer_count',count:rooms.get(event).size});return;
   }
   if(msg.type==='chat'){
    if(!ws.identity||!ws.eventoId){error(ws,'AUTH_REQUIRED','Inicia sesión para escribir en el chat.');return;}
    const current=await realtime.validate(db,ws.authRecord);if(!current){ws.identity=null;ws.userId=null;ws.close(4001,'Session expired');return;}
    if(now-ws.rate.chatStart>10000){ws.rate.chatStart=now;ws.rate.chats=0;}if(++ws.rate.chats>6){error(ws,'RATE_LIMIT','Espera unos segundos antes de enviar otro mensaje.');return;}
    const text=String(msg.texto||'').trim().slice(0,200);if(!text)return;
    broadcast(ws.eventoId,{type:'chat',nombre:String(current.nombre||'Usuario').slice(0,60),folio:current.folio,texto:text,ts:Date.now()});
   }
  }).catch(()=>{logger.warn('[WS] Session validation failed');ws.close(1011,'Validation unavailable');});});
  ws.on('error',()=>{});ws.on('close',()=>leave(ws));
 });
 let validating=false;
 const validation=setInterval(async()=>{if(validating)return;validating=true;try{for(const ws of wss.clients){if(ws.readyState!==1||!ws.identity)continue;try{if(!await realtime.validate(db,ws.authRecord)){ws.identity=null;ws.userId=null;ws.send(JSON.stringify({type:'session_kicked',reason:'La sesión dejó de estar vigente. Inicia sesión nuevamente.'}));ws.close(4001,'Session expired');}}catch(e){ws.close(1011,'Validation unavailable');}}}finally{validating=false;}},15000);validation.unref();
 const heartbeat=setInterval(()=>{for(const ws of wss.clients){if(!ws.isAlive){ws.terminate();continue;}ws.isAlive=false;ws.ping();}},30000);heartbeat.unref();wss.on('close',()=>{clearInterval(heartbeat);clearInterval(validation);});
 logger.info('[WS] Authenticated realtime channel ready');return wss;
}
module.exports={setupWebSocket,broadcast,sendToUser,getClientCount};
