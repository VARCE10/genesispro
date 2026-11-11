'use strict';
const net=require('net'),dns=require('dns');
function clean(value){const ip=String(value||'').trim().replace(/^::ffff:/i,'');return net.isIP(ip)?ip:'';}
function createClientIp(trustedProxies){
 return req=>{const peer=clean(req.socket?.remoteAddress||req.connection?.remoteAddress);if(!trustedProxies.has(peer))return peer||'0.0.0.0';
  // Nginx reconstruye estos encabezados después de validar los rangos oficiales de Cloudflare.
  const cf=clean(req.headers['cf-connecting-ip']),real=clean(req.headers['x-real-ip']);
  if(cf&&cf===real)return cf;
  const forwarded=clean(req.headers['x-forwarded-for']);return real||forwarded||peer||'0.0.0.0';
 };
}
const trustedProxies=new Set();
function resolveProxy(){dns.lookup('genesispro-nginx',{all:true},(error,addresses)=>{if(error)return;const next=addresses.map(a=>clean(a.address)).filter(Boolean);if(next.length){trustedProxies.clear();next.forEach(a=>trustedProxies.add(a));}});}
resolveProxy();const timer=setInterval(resolveProxy,60000);timer.unref();
module.exports={address:createClientIp(trustedProxies),createClientIp,clean};
