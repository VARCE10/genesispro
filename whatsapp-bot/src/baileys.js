'use strict';

const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  downloadMediaMessage
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const QRCode = require('qrcode');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const gemini = require('./gemini');

const AUTH_DIR = path.join(__dirname, '../auth_info');
const UPLOADS_DIR = process.env.UPLOADS_DIR || '/app/uploads/comprobantes';

// In-memory bot state
const botState = {
  status: 'disconnected', // 'disconnected', 'scanning', 'connected'
  qrDataUrl: null,
  phoneNumber: null,
  userName: null,
  startedAt: null,
  connectedAt: null,
  messagesProcessed: 0,
  receiptsProcessed: 0,
};

let sock = null;

// Temporary cache for users who sent a receipt but haven't provided their folio yet
// phone -> { receiptData, filePath, timestamp }
const pendingFolioMap = new Map();

// Temporary map for users in the registration process: phone -> { step: 'awaiting_name', timestamp }
const pendingRegistrationMap = new Map();
const PENDING_REG_FILE = path.join(AUTH_DIR, 'pending_registrations.json');

// Temporary map for newly registered users awaiting follow-up confirmation: phone -> { userId, nombre, timestamp }
const onboardingFollowupMap = new Map();

function savePendingRegistrations() {
  try {
    const obj = {};
    for (const [k, v] of pendingRegistrationMap.entries()) {
      obj[k] = v;
    }
    fs.writeFileSync(PENDING_REG_FILE, JSON.stringify(obj, null, 2), 'utf8');
  } catch (_) {}
}

function loadPendingRegistrations() {
  try {
    if (fs.existsSync(PENDING_REG_FILE)) {
      const obj = JSON.parse(fs.readFileSync(PENDING_REG_FILE, 'utf8'));
      for (const [k, v] of Object.entries(obj)) {
        pendingRegistrationMap.set(k, v);
      }
    }
  } catch (_) {}
}
loadPendingRegistrations();


// Temporary map for users awaiting bet line confirmation:
// phone -> { peleaId, numeroPelea, anillo, color, monto, partidoNombre, partidoRojo, partidoVerde, timestamp }
const pendingBetMap = new Map();

// In-memory rate limiting map: phone -> array of message timestamps
const rateLimitMap = new Map();

function isRateLimited(phone) {
  const now = Date.now();
  const windowMs = 60 * 1000; // 1 minute window
  const maxMessages = 15; // Max 15 messages/min per phone

  let timestamps = rateLimitMap.get(phone) || [];
  timestamps = timestamps.filter(t => now - t < windowMs);
  if (timestamps.length >= maxMessages) {
    return true;
  }
  timestamps.push(now);
  rateLimitMap.set(phone, timestamps);
  return false;
}

// Cache of processed message IDs to prevent duplicate responses
const processedMsgIds = new Set();

function markMessageProcessed(msgId) {
  if (!msgId) return false;
  if (processedMsgIds.has(msgId)) return true;
  processedMsgIds.add(msgId);
  // Keep bounded to last 2000 messages
  if (processedMsgIds.size > 2000) {
    const firstItem = processedMsgIds.values().next().value;
    processedMsgIds.delete(firstItem);
  }
  return false;
}

function resolvePhoneNumber(jid) {
  if (!jid) return '';
  if (jid.endsWith('@s.whatsapp.net')) {
    return jid.replace('@s.whatsapp.net', '').replace(/\D/g, '');
  }
  if (jid.endsWith('@lid')) {
    const lid = jid.replace('@lid', '').replace(/\D/g, '');
    const reverseFile = path.join(AUTH_DIR, `lid-mapping-${lid}_reverse.json`);
    if (fs.existsSync(reverseFile)) {
      try {
        const pn = JSON.parse(fs.readFileSync(reverseFile, 'utf8'));
        if (pn) return String(pn).replace(/\D/g, '');
      } catch (_) {}
    }
    try {
      const files = fs.readdirSync(AUTH_DIR);
      for (const f of files) {
        if (f.startsWith('lid-mapping-') && !f.includes('_reverse') && f.endsWith('.json')) {
          const content = fs.readFileSync(path.join(AUTH_DIR, f), 'utf8');
          if (content.includes(lid)) {
            const pn = f.replace('lid-mapping-', '').replace('.json', '');
            return pn.replace(/\D/g, '');
          }
        }
      }
    } catch (_) {}
    return lid;
  }
  return String(jid).replace(/\D/g, '');
}

function detectAccountIntent(text) {
  if (!text) return false;
  const clean = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  const patterns = [
    /\b(hacer(me)?|hazme|hacer)\s+(un\s+|una\s+)?(usuario|cuenta|folio|perfil)\b/,
    /\b(crear|crear(me)?)\s+(un\s+|una\s+)?(usuario|cuenta|folio|perfil)\b/,
    /\b(abrir|abrir(me)?)\s+(un\s+|una\s+)?(usuario|cuenta|folio|perfil)\b/,
    /\b(quiero|ocupo|necesito|deseo)\s+(un\s+|una\s+)?(usuario|cuenta|folio)\b/,
    /\b(dame|asignar|generar)\s+(un\s+|una\s+)?(usuario|cuenta|folio)\b/,
    /\b(registrar(me)?|registro|inscribir(me)?|inscripcion)\b/,
    /\b(darme\s+de\s+alta|alta|dame\s+alta)\b/,
    /\bcomo\s+(me\s+registro|creo\s+cuenta|hago\s+cuenta|obtengo\s+folio|juego|apuesto)\b/,
    /\b(nueva\s+cuenta|nuevo\s+usuario|cuenta\s+nueva|usuario\s+nuevo)\b/,
    /\b(quiero\s+jugar|quiero\s+apostar|quiero\s+entrar)\b/
  ];

  return patterns.some(p => p.test(clean));
}

function detectPasswordRecoveryIntent(text) {
  if (!text) return false;
  const clean = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  const patterns = [
    /\b(clave|contrasena|password|nip|pin)\b/,
    /\b(recuperar|restablecer|olvide|perdi)\b/,
    /\b(cual\s+es\s+mi\s+(clave|contrasena|password))\b/,
    /\b(nueva\s+(clave|contrasena|password))\b/
  ];

  return patterns.some(p => p.test(clean));
}

function extractBankName(text) {
  if (!text) return null;
  const clean = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (/bbva|bancomer/i.test(clean)) return 'BBVA';
  if (/citibanamex|banamex/i.test(clean)) return 'Citibanamex';
  if (/santander/i.test(clean)) return 'Santander';
  if (/banorte/i.test(clean)) return 'Banorte';
  if (/azteca|banco\s+azteca/i.test(clean)) return 'Banco Azteca';
  if (/coppel|bancoppel/i.test(clean)) return 'BanCoppel';
  if (/hsbc/i.test(clean)) return 'HSBC';
  if (/scotiabank/i.test(clean)) return 'Scotiabank';
  if (/inbursa/i.test(clean)) return 'Inbursa';
  if (/\bnu\b|nubank/i.test(clean)) return 'Nu';
  if (/mercado\s*pago/i.test(clean)) return 'Mercado Pago';
  if (/hey\s*banco/i.test(clean)) return 'Hey Banco';
  if (/\bstp\b/i.test(clean)) return 'STP';
  if (/bienestar/i.test(clean)) return 'Banco del Bienestar';
  if (/bajio|banbajio/i.test(clean)) return 'BanBajio';
  if (/afirme/i.test(clean)) return 'Afirme';
  if (/spin/i.test(clean)) return 'Spin by OXXO';
  return null;
}

function detectWithdrawalIntent(text) {
  if (!text) return false;
  const clean = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  const patterns = [
    /\b(a\s+esa\s+cuenta\s+(me\s+)?deposita|a\s+esta\s+cuenta\s+(me\s+)?deposita|a\s+esa\s+cuenta\s+deposita)\b/,
    /\b(mandame|mandar|mande)\s+(mi\s+)?(dinero|saldo|premio|ganancia)\b/,
    /\b(me\s+depositas|depositenme|deposita(me)?|depositame)\b/,
    /\b(quiero|ocupo|necesito|deseo)\s+(retirar|cobrar|mi\s+retiro|mi\s+dinero)\b/,
    /\b(hacer(me)?|hacer)\s+(un\s+)?retiro\b/,
    /\b(retirar\s+saldo|retirar\s+fondos|retirar\s+dinero|cobro\s+de\s+premio|cobrar\s+premio)\b/,
    /\b(paguenme|ya\s+pagame|paga(me)?|transferirme\s+mis\s+ganancias)\b/,
    /\b(mi\s+retiro|estado\s+de\s+(mi\s+)?retiro|que\s+paso\s+con\s+(mi\s+)?(retiro|dinero))\b/,
    /\b(cuando\s+(me\s+)?(llega|depositan|transfieren|pagan)|ya\s+(me\s+)?(depositaron|transfirieron|pagaron))\b/,
    /\b(retirar\s+(todo|\d+))\b/,
    /\b(cuenta\s+(para|de)\s+retiro|datos\s+para\s+retiro)\b/
  ];

  return patterns.some(p => p.test(clean));
}

function isRefusalOrGreeting(text) {
  if (!text) return false;
  const clean = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  const exactRefusals = [
    'no', 'nop', 'nel', 'no gracias', 'no muchas gracias', 'no todo bien',
    'no todo bien muchas gracias', 'todo bien', 'todo bien gracias', 'todo bien muchas gracias',
    'nada gracias', 'ninguno', 'ninguna', 'despues', 'luego', 'mas tarde',
    'solo preguntaba', 'solo quiero ver', 'solo miraba', 'curiosidad',
    'gracias', 'muchas gracias', 'adios', 'bye', 'hasta luego', 'nos vemos',
    'cancelar', 'olvidalo', 'dejalo asi', 'ya no', 'no ocupo', 'no necesito'
  ];

  if (exactRefusals.includes(clean)) return true;

  if (/^no\s+(gracias|muchas\s+gracias|por\s+ahora|todo\s+bien|ocupo|necesito|quiero|amigo|compadre|hermano)/i.test(clean)) {
    return true;
  }
  if (/^(solo|nada\s+mas)\s+(preguntaba|miraba|viendo|curiosidad)/i.test(clean)) {
    return true;
  }
  return false;
}

function isConfirmation(text) {
  if (!text) return false;
  const clean = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  const confirmations = [
    'si', 'sii', 'siii', 'sip', 'si por favor', 'correcto', 'confirmo',
    'confirmado', 'afirmativo', 'ok', 'claro', 'dale', 'va', 'simon',
    'asi es', 'esta bien', 'adelante', 'creala', 'crear', 'listo',
    'por favor', 'me gustaria', 'si adelante', 'si gracias', 'si deseo',
    'de acuerdo', 'claro que si', 'acepto', 'abrir cuenta', 'apertura'
  ];

  return confirmations.includes(clean) || /^(si|correcto|confirmo|afirmativo|adelante|claro|acepto)\b/i.test(clean);
}

function cleanAndCapitalizeName(text) {
  if (!text) return '';
  let clean = text
    .replace(/^(mi nombre es|me llamo|soy|a nombre de)\s+/i, '')
    .replace(/\s*\([\d\s\-\+]+\)/g, '')
    .replace(/[^\w\s\u00C0-\u017F]/gi, '')
    .trim();
  clean = clean.replace(/[\d]/g, '').trim();
  if (/^apostador\b/i.test(clean)) {
    clean = clean.replace(/^apostador\s*/i, '').trim();
  }
  if (!clean) return 'Apostador';
  return clean
    .split(/\s+/)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

function isLikelyHumanName(text) {
  if (!text) return false;
  const clean = text.trim();
  // If it's a refusal or conversational courtesy, it is NOT a name
  if (isRefusalOrGreeting(clean)) return false;

  // Name with introductory prefix
  if (/^(mi nombre es|me llamo|soy|a nombre de)\s+[a-záéíóúñÁÉÍÓÚÑ\s]{3,60}$/i.test(clean)) {
    return true;
  }
  // If it contains punctuation, numbers, links, questions, emojis, it's not a standalone name
  if (/[\d\?!:;,\.\$\#\%\&\*\(\)\/\\\_@\n\r]/.test(clean)) return false;

  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 5) return false;

  // Non-name common keywords in palenque / betting chat
  const blacklist = [
    'no', 'todo', 'bien', 'muchas', 'muchos', 'nada', 'ninguno', 'ninguna',
    'despues', 'luego', 'tarde', 'solo', 'viendo', 'mirando', 'curiosidad',
    'adios', 'bye', 'nel', 'nop', 'cuanto', 'cuanta', 'como', 'donde', 'cuando',
    'porque', 'por', 'que', 'quien', 'minimo', 'maximo', 'apuesta', 'apostar',
    'jugar', 'jugada', 'gallo', 'gallos', 'verde', 'rojo', 'partido', 'pelea',
    'derby', 'derbi', 'tomatlan', 'anillo', 'deposito', 'depositar', 'retiro',
    'retirar', 'banco', 'bbva', 'oxxo', 'spei', 'cuenta', 'usuario', 'clave',
    'password', 'folio', 'saldo', 'link', 'transmision', 'enlace', 'video',
    'vivo', 'live', 'gratis', 'gratuito', 'costo', 'hola', 'buenas', 'tardes',
    'dias', 'noches', 'saludos', 'amigo', 'compadre', 'gracias', 'ok', 'va',
    'listo', 'favor', 'ayuda', 'soporte', 'cancelar', 'registro', 'registrar'
  ];

  const lowerWords = words.map(w => w.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
  const hasBlacklisted = lowerWords.some(w => blacklist.includes(w));
  if (hasBlacklisted) return false;

  // Each word should be valid letters (at least 2 chars)
  const allValidWords = words.every(w => /^[a-zA-ZáéíóúñÁÉÍÓÚÑ]{2,25}$/.test(w));
  return allValidWords;
}

async function sendMessageToPhone(phoneRaw, text) {
  if (!sock) throw new Error('WhatsApp no está conectado');
  let clean = String(phoneRaw).replace(/\D/g, '');
  if (clean.length === 10) clean = '52' + clean;
  let targetJid = `${clean}@s.whatsapp.net`;
  try {
    const candidates = [];
    if (clean.startsWith('52') && !clean.startsWith('521') && clean.length === 12) {
      candidates.push(`521${clean.slice(2)}@s.whatsapp.net`, `${clean}@s.whatsapp.net`);
    } else if (clean.startsWith('521') && clean.length === 13) {
      candidates.push(`${clean}@s.whatsapp.net`, `52${clean.slice(3)}@s.whatsapp.net`);
    } else {
      candidates.push(`${clean}@s.whatsapp.net`);
    }
    const verified = await sock.onWhatsApp(...candidates);
    const valid = verified?.find(v => v.exists);
    if (valid?.jid) {
      targetJid = valid.jid;
    }
  } catch (e) {
    console.warn('[sendMessageToPhone onWhatsApp check warn]:', e.message);
  }
  return await sock.sendMessage(targetJid, { text });
}

async function sendImageToPhone(phoneRaw, imageBuffer, caption) {
  if (!sock) throw new Error('WhatsApp no está conectado');
  let clean = String(phoneRaw).replace(/\D/g, '');
  if (clean.length === 10) clean = '52' + clean;
  let targetJid = `${clean}@s.whatsapp.net`;
  try {
    const candidates = [];
    if (clean.startsWith('52') && !clean.startsWith('521') && clean.length === 12) {
      candidates.push(`521${clean.slice(2)}@s.whatsapp.net`, `${clean}@s.whatsapp.net`);
    } else if (clean.startsWith('521') && clean.length === 13) {
      candidates.push(`${clean}@s.whatsapp.net`, `52${clean.slice(3)}@s.whatsapp.net`);
    } else {
      candidates.push(`${clean}@s.whatsapp.net`);
    }
    const verified = await sock.onWhatsApp(...candidates);
    const valid = verified?.find(v => v.exists);
    if (valid?.jid) {
      targetJid = valid.jid;
    }
  } catch (e) {
    console.warn('[sendImageToPhone onWhatsApp check warn]:', e.message);
  }
  return await sock.sendMessage(targetJid, { image: imageBuffer, caption });
}

const CASHIER_ADMIN_TARGETS = [
  { name: 'Admin GenesisPro', phone: '5623655099' },
  { name: 'David Michel (Bancomer)', phone: '3221167469' }
];

function isAuthorizedCashier(phoneStr) {
  if (!phoneStr) return false;
  const clean10 = String(phoneStr).replace(/\D/g, '').slice(-10);
  return CASHIER_ADMIN_TARGETS.some(auth => auth.phone.slice(-10) === clean10);
}

function getCashierName(phoneStr) {
  const clean10 = String(phoneStr).replace(/\D/g, '').slice(-10);
  if (clean10 === '3221167469') return 'Don David Michel';
  if (clean10 === '5623655099') return 'Administración';
  return 'Cajero Autorizado';
}

function generateQuickActionToken(solicitudId) {
  return crypto.createHash('md5').update('caja_quick_' + solicitudId + '_genesis_2026').digest('hex').slice(0, 8);
}

async function notifyAdminDeposit({ folio, nombre, monto, banco, referencia, comprobanteUrl, solicitudId }) {
  if (!sock) return;
  try {
    const montoFmt = Number(monto || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const solIdText = solicitudId ? `#${solicitudId}` : '--';

    let actionBlock = '';
    if (solicitudId) {
      const token = generateQuickActionToken(solicitudId);
      const approveUrl = `https://genesispro.vip/api/whatsapp/quick-approve?id=${solicitudId}&token=${token}`;
      const rejectUrl = `https://genesispro.vip/api/whatsapp/quick-reject?id=${solicitudId}&token=${token}`;

      actionBlock =
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `⚡ *GESTIÓN CON 1 SOLO CLIC:*\n\n` +
        `✅ *Toca aquí para APROBAR:* 👇\n` +
        `👉 ${approveUrl}\n\n` +
        `❌ *Toca aquí para RECHAZAR:* 👇\n` +
        `👉 ${rejectUrl}\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `💡 *(O responde a este chat con:* *1* o *APROBAR ${solicitudId}*)`;
    }

    const caption = `🔔 *¡NUEVO DEPÓSITO REPORTADO EN CAJA!* 💸\n\n` +
      `📌 *ID Solicitud:* *${solIdText}*\n` +
      `👤 *Apostador:* ${nombre || 'Apostador'} (Folio #${folio || '--'})\n` +
      `💰 *Monto a Validar:* *$${montoFmt} MXN*\n` +
      `🏦 *Banco:* ${banco || 'Bancario'}\n` +
      `🔢 *Referencia:* \`${referencia || 'Sin ref'}\`\n\n` +
      actionBlock;

    // Local check for receipt image
    let localFile = null;
    if (comprobanteUrl) {
      const filename = path.basename(comprobanteUrl);
      const possiblePath = path.join(UPLOADS_DIR, filename);
      if (fs.existsSync(possiblePath)) {
        localFile = possiblePath;
      }
    }

    for (const target of CASHIER_ADMIN_TARGETS) {
      try {
        let clean = String(target.phone).replace(/\D/g, '');
        if (clean.length === 10) clean = '52' + clean;
        let targetJid = `${clean}@s.whatsapp.net`;
        try {
          const candidates = [];
          if (clean.startsWith('52') && !clean.startsWith('521') && clean.length === 12) {
            candidates.push(`521${clean.slice(2)}@s.whatsapp.net`, `${clean}@s.whatsapp.net`);
          } else if (clean.startsWith('521') && clean.length === 13) {
            candidates.push(`${clean}@s.whatsapp.net`, `52${clean.slice(3)}@s.whatsapp.net`);
          } else {
            candidates.push(`${clean}@s.whatsapp.net`);
          }
          const verified = await sock.onWhatsApp(...candidates);
          const valid = verified?.find(v => v.exists);
          if (valid?.jid) targetJid = valid.jid;
        } catch (_) {}

        if (localFile) {
          await sock.sendMessage(targetJid, {
            image: fs.readFileSync(localFile),
            caption
          });
        } else {
          await sock.sendMessage(targetJid, { text: caption });
        }
        console.log(`[notifyAdminDeposit] Alerta de depósito enviada con éxito a ${target.name} (${targetJid})`);
      } catch (err) {
        console.error(`[notifyAdminDeposit Error enviando a ${target.name}]:`, err.message);
      }
    }
  } catch (err) {
    console.error('[notifyAdminDeposit Error]:', err.message);
  }
}

async function notifyWithdrawalToAdmins({
  solicitudId,
  folio,
  nombre,
  telefono,
  monto,
  banco,
  clabeDestino,
  beneficiario,
  origen = 'WhatsApp Asistente'
}) {
  if (!sock) {
    console.warn('[notifyWithdrawalToAdmins] Socket de WhatsApp no conectado.');
    return;
  }

  const montoNum = Number(monto || 0);
  const montoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(montoNum);
  const cleanCard = String(clabeDestino || '').trim();
  const conceptoSpei = `RET${solicitudId || ''}-${folio || ''}`;

  const message =
    `🚨 *ORDEN DE PAGO SPEI (RETIRO DE CAJA)* 💸\n\n` +
    `📌 *ID Retiro:* *#${solicitudId || '--'}*\n` +
    `👤 *Apostador:* ${nombre || 'Apostador'} (Folio #${folio || '--'})\n` +
    `📱 *WhatsApp Apostador:* ${telefono || 'No registrado'}\n\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `💰 *MONTO A TRANSFERIR:* *${montoFmt} MXN*\n` +
    `🏦 *Banco Receptor:* *${banco || 'Bancarizado'}*\n` +
    `👤 *Beneficiario Titular:* *${beneficiario || nombre || 'No especificado'}*\n` +
    `━━━━━━━━━━━━━━━━━━━━\n\n` +
    `💳 *TARJETA / CUENTA:*\n\`\`\`\n${cleanCard}\n\`\`\`\n\n` +
    `🏷️ *CONCEPTO BANCOMER:*\n\`\`\`\n${conceptoSpei}\n\`\`\`\n\n` +
    `📲 *Instrucción para Don David / Operador:* \n` +
    `1. Copia la tarjeta y concepto de los mensajes que te envío aquí abajo.\n` +
    `2. Realiza la transferencia SPEI en tu app Bancomer.\n` +
    `3. *Al terminar, solo envía la foto o captura del comprobante a este chat.*\n` +
    `   El asistente registrará el pago y se lo entregará en automático al apostador.`;

  for (const target of CASHIER_ADMIN_TARGETS) {
    try {
      await sendMessageToPhone(target.phone, message);
      if (cleanCard) {
        await sendMessageToPhone(target.phone, cleanCard);
      }
      if (conceptoSpei) {
        await sendMessageToPhone(target.phone, conceptoSpei);
      }
      console.log(`[notifyWithdrawalToAdmins] Alerta y datos de copiado enviados con éxito a ${target.name} (${target.phone})`);
    } catch (err) {
      console.error(`[notifyWithdrawalToAdmins Error enviando a ${target.name} (${target.phone})]:`, err.message);
    }
  }
}

async function sendMessageToGroup(groupId, text) {
  if (!sock) throw new Error('WhatsApp no está conectado');
  if (!groupId) throw new Error('ID de grupo requerido');
  let cleanJid = groupId.trim();
  if (!cleanJid.includes('@')) {
    cleanJid = `${cleanJid}@g.us`;
  }
  return await sock.sendMessage(cleanJid, { text });
}

async function getParticipatingGroups() {
  if (!sock) return [];
  try {
    const groups = await sock.groupFetchAllParticipating();
    return Object.values(groups).map(g => ({
      id: g.id,
      subject: g.subject || 'Sin nombre',
      participantsCount: Array.isArray(g.participants) ? g.participants.length : 0,
      creation: g.creation,
      owner: g.owner
    }));
  } catch (err) {
    console.error('[Baileys getParticipatingGroups error]:', err.message);
    return [];
  }
}

async function joinGroupViaInvite(inviteUrlOrCode) {
  if (!sock) throw new Error('WhatsApp no está conectado');
  if (!inviteUrlOrCode) throw new Error('Código o enlace de invitación requerido');

  let code = String(inviteUrlOrCode).trim();
  const match = code.match(/chat\.whatsapp\.com\/([0-9A-Za-z_-]+)/);
  if (match) {
    code = match[1];
  }
  code = code.split('?')[0].replace(/[^0-9A-Za-z_-]/g, '');

  let info = null;
  try {
    info = await sock.groupGetInviteInfo(code);
  } catch (err) {
    console.warn('[groupGetInviteInfo warning]:', err.message);
  }

  let groupId = null;
  try {
    groupId = await sock.groupAcceptInvite(code);
  } catch (err) {
    console.warn('[groupAcceptInvite warning]:', err.message);
    if (info?.id) {
      groupId = info.id;
    } else {
      throw err;
    }
  }

  if (groupId && !groupId.includes('@')) {
    groupId = `${groupId}@g.us`;
  }

  return {
    success: true,
    groupId: groupId || (info?.id ? `${info.id}@g.us` : null),
    subject: info?.subject || 'Grupo de WhatsApp',
    size: info?.size || info?.participants?.length || 0,
    code
  };
}

async function resolveGroupInviteUrl(evento) {
  if (evento?.whatsapp_grupo_url && String(evento.whatsapp_grupo_url).trim().startsWith('http')) {
    return String(evento.whatsapp_grupo_url).trim();
  }
  const jid = evento?.whatsapp_grupo_jid || '120363414487198161@g.us';
  if (sock && jid) {
    try {
      const code = await sock.groupInviteCode(jid);
      if (code) return `https://chat.whatsapp.com/${code}`;
    } catch (e) {
      console.warn(`[resolveGroupInviteUrl auto-detect warn]:`, e.message);
    }
  }
  return evento?.whatsapp_grupo_url ? String(evento.whatsapp_grupo_url).trim() : '';
}

async function startWhatsApp() {
  if (!fs.existsSync(AUTH_DIR)) {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
  }
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }

  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  botState.startedAt = new Date().toISOString();
  botState.status = 'connecting';

  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    generateHighQualityLinkPreview: true,
    syncFullHistory: false,
    defaultQueryTimeoutMs: 60000,
  });

  // Global WhatsApp formatting wrapper for all outgoing text and caption messages
  const originalSendMessage = sock.sendMessage.bind(sock);
  sock.sendMessage = async (jid, content, options) => {
    if (content && typeof content.text === 'string') {
      content.text = gemini.formatForWhatsApp(content.text);
    }
    if (content && typeof content.caption === 'string') {
      content.caption = gemini.formatForWhatsApp(content.caption);
    }
    return await originalSendMessage(jid, content, options);
  };

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      botState.status = 'scanning';
      try {
        botState.qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
      } catch (err) {
        console.error('[Baileys QR Error]:', err.message);
      }
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      botState.status = 'disconnected';
      botState.qrDataUrl = null;
      botState.phoneNumber = null;

      console.log(`[Baileys Connection Closed]: code ${statusCode}. Reconnecting: ${shouldReconnect}`);

      if (shouldReconnect) {
        setTimeout(startWhatsApp, 5000);
      } else {
        console.log('[Baileys Logged Out]: Session terminated.');
      }
    } else if (connection === 'open') {
      botState.status = 'connected';
      botState.qrDataUrl = null;
      botState.connectedAt = new Date().toISOString();

      const userJid = sock.user?.id || '';
      botState.phoneNumber = userJid.split(':')[0].replace(/\D/g, '');
      botState.userName = sock.user?.name || 'GenesisPro Bot';

      console.log(`[Baileys Connected]: WhatsApp listo en +${botState.phoneNumber} (${botState.userName})`);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      if (!msg.message || msg.key.fromMe) continue;
      const remoteJid = msg.key.remoteJid;

      // Ignore broadcast status and group messages (keep support 1-on-1 private)
      if (remoteJid.includes('@broadcast') || remoteJid.endsWith('@g.us')) continue;

      // Anti-stale replay check: ignore messages older than 5 minutes on socket reconnect
      const msgTimeMs = (Number(msg.messageTimestamp) || 0) * 1000;
      if (msgTimeMs > 0 && (Date.now() - msgTimeMs) > 300000) {
        console.log(`[Baileys Anti-Replay]: Mensaje antiguo recibido con ${Math.round((Date.now() - msgTimeMs) / 1000)}s de retraso. Ignorado.`);
        continue;
      }

      // Deduplicate messages by ID to prevent duplicate bot replies
      if (msg.key.id && markMessageProcessed(msg.key.id)) continue;

      const realPhone = resolvePhoneNumber(remoteJid);
      const rawPhone = realPhone || remoteJid.replace('@s.whatsapp.net', '');
      botState.messagesProcessed++;

      try {
        await handleIncomingMessage(msg, remoteJid, rawPhone, realPhone);
      } catch (err) {
        console.error(`[Error Handling Message from ${remoteJid}]:`, err);
      }
    }
  });
}

async function handleIncomingMessage(msg, remoteJid, rawPhone, realPhone = '') {
  // Anti-Flood / Rate Limiting defense
  if (isRateLimited(rawPhone)) {
    console.warn(`[Security RateLimit]: Mensajes excedidos desde ${rawPhone}`);
    return;
  }

  const m = msg.message;
  const isImage = !!(m.imageMessage || (m.viewOnceMessageV2?.message?.imageMessage));
  const textBody = (m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || '').trim();

  // 1. Identify user and dual-mode event state from GenesisPro Database
  const [user, eventState] = await Promise.all([
    db.findUserByPhone(rawPhone),
    db.getEventState()
  ]);
  const { liveEvent, proximoEvento, ultimoEvento } = eventState;
  const evento = liveEvent || proximoEvento || null;

  // 1A. Handle Cashier Commands (APROBAR / RECHAZAR / 1 / SI / 👍) from Authorized Cashiers
  const isCashier = isAuthorizedCashier(rawPhone) || (realPhone && isAuthorizedCashier(realPhone));
  if (isCashier && textBody && !isImage) {
    const approveMatch = textBody.match(/^\s*(aprobar|autorizar|liberar)\s+#?(\d+)(?:[\s,.-]+.*)?$/i);
    const rejectMatch = textBody.match(/^\s*(rechazar|denegar)\s+#?(\d+)(?:[\s,.-]+(.*))?$/i);

    let solId = null;
    let isApprove = false;
    let isReject = false;
    let rejectMotivo = 'No se refleja el importe en la app BBVA Bancomer';

    if (approveMatch) {
      solId = parseInt(approveMatch[2], 10);
      isApprove = true;
    } else if (/^\s*(1|si|ok|👍)\s*$/i.test(textBody)) {
      const latestPending = await db.pool.query(
        "SELECT id FROM lb_solicitudes_pago WHERE tipo = 'deposito' AND estado = 'pendiente' ORDER BY id DESC LIMIT 1"
      );
      if (latestPending.rows.length > 0) {
        solId = latestPending.rows[0].id;
        isApprove = true;
      } else {
        await sock.sendMessage(remoteJid, {
          text: `ℹ️ *No hay depósitos pendientes por aprobar en este momento.* Todo está al día.`
        });
        return;
      }
    } else if (rejectMatch) {
      solId = parseInt(rejectMatch[2], 10);
      rejectMotivo = rejectMatch[3] ? rejectMatch[3].trim() : rejectMotivo;
      isReject = true;
    } else if (/^\s*(2|no)\s*$/i.test(textBody)) {
      const latestPending = await db.pool.query(
        "SELECT id FROM lb_solicitudes_pago WHERE tipo = 'deposito' AND estado = 'pendiente' ORDER BY id DESC LIMIT 1"
      );
      if (latestPending.rows.length > 0) {
        solId = latestPending.rows[0].id;
        isReject = true;
      } else {
        await sock.sendMessage(remoteJid, {
          text: `ℹ️ *No hay depósitos pendientes por rechazar en este momento.*`
        });
        return;
      }
    }

    if (isApprove && solId) {
      const cashierName = getCashierName(realPhone || rawPhone);
      const cashierPhone = realPhone || rawPhone;

      try {
        const result = await db.approveDepositFromWhatsApp({
          solicitudId: solId,
          operatorPhone: cashierPhone,
          operatorName: cashierName
        });

        if (result.status === 'not_found') {
          await sock.sendMessage(remoteJid, {
            text: `⚠️ *Solicitud #${solId} no encontrada* en la base de datos de Caja.`
          });
          return;
        }

        if (result.status === 'already_resolved') {
          await sock.sendMessage(remoteJid, {
            text: `⚠️ *La Solicitud #${solId} ya fue procesada anteriormente.*\n` +
                  `Estado actual: *${result.estado.toUpperCase()}*`
          });
          return;
        }

        if (result.status === 'invalid_type') {
          await sock.sendMessage(remoteJid, {
            text: `⚠️ *La Solicitud #${solId} no es un depósito* (Tipo: ${result.tipo}).`
          });
          return;
        }

        if (result.status === 'success') {
          const { user: apostador, amount, saldoNuevo } = result;
          const montoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(amount);
          const nuevoSaldoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(saldoNuevo);

          // 1. Confirm to Cashiers (David Michel and Admin)
          const cashierNotice =
            `✅ *SOLICITUD #${solId} APROBADA CON ÉXITO* 💸\n\n` +
            `👤 *Aprobado por:* ${cashierName}\n` +
            `👤 *Apostador:* ${apostador.nombre} (Folio #${apostador.folio})\n` +
            `💰 *Monto Acreditado:* *${montoFmt} MXN*\n` +
            `💵 *Nuevo Saldo del Apostador:* *${nuevoSaldoFmt} MXN*\n\n` +
            `📲 *Estatus:* Saldo liberado y cliente notificado en su WhatsApp.`;

          for (const target of CASHIER_ADMIN_TARGETS) {
            try {
              await sendMessageToPhone(target.phone, cashierNotice);
            } catch (_) {}
          }

          // 2. Notify the APOSTADOR / CLIENT on WhatsApp
          const apostadorPhone = apostador.telefono || result.solicitud?.contacto_whatsapp;
          if (apostadorPhone) {
            try {
              const apostadorMsg =
                `✅ *¡Tu Depósito ha sido Acreditado!* 💸🐓\n\n` +
                `👤 *Apostador:* ${apostador.nombre} (Folio #${apostador.folio})\n` +
                `💰 *Monto Acreditado:* *${montoFmt} MXN*\n` +
                `💵 *Tu Saldo Disponible:* *${nuevoSaldoFmt} MXN*\n\n` +
                `🎉 Tu pago fue verificado exitosamente en nuestra cuenta bancaria Bancomer.\n` +
                `👉 *Ya puedes apostar en vivo en la sala:*\n` +
                `https://genesispro.vip/palenque/live\n\n` +
                `¡Mucho éxito en tus jugadas, compa! 🤠`;

              await sendMessageToPhone(apostadorPhone, apostadorMsg);
              console.log(`[Cashier WhatsApp Approval] Notificación enviada al apostador ${apostador.nombre} (${apostadorPhone})`);
            } catch (err) {
              console.warn(`[Cashier WhatsApp Approval warn apostador]:`, err.message);
            }
          }
          return;
        }
      } catch (err) {
        console.error('[Cashier WhatsApp Approval Error]:', err);
        await sock.sendMessage(remoteJid, {
          text: `❌ *Error al procesar la aprobación de la solicitud #${solId}:* ${err.message}`
        });
        return;
      }
    }

    if (isReject && solId) {
      const motivo = rejectMotivo;
      const cashierName = getCashierName(realPhone || rawPhone);
      const cashierPhone = realPhone || rawPhone;

      try {
        const result = await db.rejectDepositFromWhatsApp({
          solicitudId: solId,
          operatorPhone: cashierPhone,
          operatorName: cashierName,
          motivo
        });

        if (result.status === 'not_found') {
          await sock.sendMessage(remoteJid, {
            text: `⚠️ *Solicitud #${solId} no encontrada* en la base de datos de Caja.`
          });
          return;
        }

        if (result.status === 'already_resolved') {
          await sock.sendMessage(remoteJid, {
            text: `⚠️ *La Solicitud #${solId} ya fue procesada anteriormente.*\n` +
                  `Estado actual: *${result.estado.toUpperCase()}*`
          });
          return;
        }

        if (result.status === 'success') {
          const { user: apostador, solicitud } = result;
          const montoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(solicitud.monto);

          // 1. Confirm to Cashiers
          const cashierNotice =
            `⛔ *SOLICITUD #${solId} RECHAZADA* 🛑\n\n` +
            `👤 *Rechazado por:* ${cashierName}\n` +
            `👤 *Apostador:* ${apostador?.nombre || 'Apostador'} (Folio #${apostador?.folio || '--'})\n` +
            `💰 *Monto:* ${montoFmt} MXN\n` +
            `📝 *Motivo:* ${motivo}\n\n` +
            `📲 *Estatus:* Notificado al apostador.`;

          for (const target of CASHIER_ADMIN_TARGETS) {
            try {
              await sendMessageToPhone(target.phone, cashierNotice);
            } catch (_) {}
          }

          // 2. Notify the APOSTADOR / CLIENT on WhatsApp
          const apostadorPhone = apostador?.telefono || solicitud?.contacto_whatsapp;
          if (apostadorPhone) {
            try {
              const apostadorMsg =
                `⚠️ *Aviso de Caja sobre tu Comprobante de Depósito:* 📑\n\n` +
                `👤 *Apostador:* ${apostador?.nombre || 'Apostador'} (Folio #${apostador?.folio || '--'})\n` +
                `💰 *Monto reportado:* *${montoFmt} MXN*\n` +
                `❌ *Motivo:* ${motivo}\n\n` +
                `Si tu transferencia ya fue descontada de tu banco, por favor comparte aquí la carátula o clave de rastreo SPEI completa para que el cajero lo revise nuevamente.`;

              await sendMessageToPhone(apostadorPhone, apostadorMsg);
            } catch (err) {
              console.warn(`[Cashier WhatsApp Reject warn apostador]:`, err.message);
            }
          }
          return;
        }
      } catch (err) {
        console.error('[Cashier WhatsApp Reject Error]:', err);
        await sock.sendMessage(remoteJid, {
          text: `❌ *Error al rechazar la solicitud #${solId}:* ${err.message}`
        });
        return;
      }
    }

    const payoutMatch = textBody.match(/^\s*(pagar|pagado|liquidar)\s+#?(\d+)(?:[\s,.-]+(.*))?$/i);
    if (payoutMatch) {
      const payoutSolId = parseInt(payoutMatch[2], 10);
      const refText = payoutMatch[3] ? payoutMatch[3].trim() : 'Liquidado vía WhatsApp por Cajero';
      const cashierName = getCashierName(realPhone || rawPhone);
      const cashierPhone = realPhone || rawPhone;

      try {
        const res = await db.completeWithdrawalWithProof({
          solicitudId: payoutSolId,
          operatorPhone: cashierPhone,
          operatorName: cashierName,
          comprobanteUrl: '',
          referenciaSpei: refText
        });

        if (res.status === 'not_found') {
          await sock.sendMessage(remoteJid, {
            text: `⚠️ *Solicitud de retiro #${payoutSolId} no encontrada* en la base de datos de Caja.`
          });
          return;
        }

        if (res.status === 'already_resolved') {
          await sock.sendMessage(remoteJid, {
            text: `⚠️ *El Retiro #${payoutSolId} ya fue procesado anteriormente.*\nEstado actual: *${res.estado?.toUpperCase() || 'PAGADO'}*`
          });
          return;
        }

        const montoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(res.montoNeto);

        await sock.sendMessage(remoteJid, {
          text: `✅ *¡RETIRO #${payoutSolId} LIQUIDADO MANUALMENTE!* 💸\n\n` +
                `👤 *Apostador:* ${res.user.nombre || 'Apostador'} (Folio #${res.user.folio})\n` +
                `💵 *Monto:* *${montoFmt} MXN*\n` +
                `🔢 *Referencia:* \`${refText}\`\n\n` +
                `📲 *Estatus:* Retiro cerrado y cliente notificado.`
        });

        const apostadorPhone = res.user.telefono || res.solicitud?.contacto_whatsapp;
        if (apostadorPhone) {
          try {
            await sendMessageToPhone(
              apostadorPhone,
              `🎉 *¡Tu Retiro #${payoutSolId} por ${montoFmt} MXN ha sido transferido!* 💸\n\n` +
              `Banco: ${res.solicitud?.banco || 'BBVA'} • Ref: \`${refText}\`\n\n` +
              `Por favor verifica en tu aplicación bancaria. ¡Muchas gracias por jugar con nosotros en GenesisPro! 🐓🏇`
            );
          } catch (_) {}
        }
        return;
      } catch (err) {
        await sock.sendMessage(remoteJid, {
          text: `❌ *Error al liquidar retiro #${payoutSolId}:* ${err.message}`
        });
        return;
      }
    }
  }

  // 1B. Handle Direct Withdrawal Request Intent & Bank Details
  const accountMatch = textBody ? textBody.match(/\b(\d{16}|\d{18})\b/) : null;
  const isWithdrawalIntent = textBody && detectWithdrawalIntent(textBody);

  if (textBody && (isWithdrawalIntent || (accountMatch && user))) {
    const cleanName = user ? db.sanitizeDisplayName(user.nombre) : 'compa';
    const saldoNum = Number(user?.saldo || 0);
    const saldoRetiroPendiente = Number(user?.saldo_retiro_pendiente || 0);

    // Case 1: User sends an account number (16 or 18 digits)
    if (accountMatch && user) {
      const accNum = accountMatch[1];
      const detectedBank = extractBankName(textBody) || user.retiro_banco || 'Bancarizado';
      const titularMatch = textBody.replace(accNum, '').replace(new RegExp(detectedBank, 'gi'), '').trim();
      const detectedTitular = (titularMatch && titularMatch.length >= 4 && !/retirar|cuenta|clabe|banco|tarjeta/i.test(titularMatch))
        ? titularMatch.replace(/[^a-zA-ZáéíóúÁÉÍÓÚñÑ\s]/g, '').trim()
        : (user.retiro_titular || user.nombre);

      // If user has a pending withdrawal, update it in DB
      if (saldoRetiroPendiente > 0 && user.retiro_estado === 'pendiente' && user.retiro_id) {
        await db.updatePendingWithdrawalAccount({
          solicitudId: user.retiro_id,
          banco: detectedBank,
          clabeDestino: accNum,
          beneficiario: detectedTitular
        });

        const montoRetiro = Number(user.retiro_monto || saldoRetiroPendiente);
        const montoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(montoRetiro);

        notifyWithdrawalToAdmins({
          solicitudId: user.retiro_id,
          folio: user.folio,
          nombre: detectedTitular || user.nombre,
          telefono: user.telefono || rawPhone,
          monto: montoRetiro,
          banco: detectedBank,
          clabeDestino: accNum,
          beneficiario: detectedTitular,
          origen: 'WhatsApp Asistente (Datos Bancarios Actualizados)'
        }).catch(e => console.warn('[notifyWithdrawalToAdmins warn]:', e.message));

        await sock.sendMessage(remoteJid, {
          text: `✅ *Datos Bancarios Actualizados para tu Retiro* 💳\n\n` +
                `👤 *Titular:* ${detectedTitular}\n` +
                `🏦 *Banco:* ${detectedBank}\n` +
                `💳 *Cuenta / CLABE:* •••• ${accNum.slice(-4)}\n` +
                `💰 *Monto en Proceso de Pago:* *${montoFmt} MXN*\n` +
                `⏱️ *Estado:* ⏳ *Pendiente de Transferencia SPEI*\n\n` +
                `🔒 *Tu solicitud en Caja ya cuenta con tus nuevos datos.* El cajero realizará la transferencia SPEI directa a esta cuenta al concluir la jornada.`
        });
        return;
      }

      // If user has available balance, create or offer withdrawal
      if (saldoNum > 0) {
        let montoARetirar = 0;
        if (/\b(todo|completo)\b/i.test(textBody)) {
          montoARetirar = saldoNum;
        } else {
          const montoMatch = textBody.match(/\b(?:retirar\s+)?\$?(\d+(?:\.\d{1,2})?)\b/i);
          if (montoMatch && Number(montoMatch[1]) > 0 && Number(montoMatch[1]) <= saldoNum) {
            montoARetirar = Number(montoMatch[1]);
          }
        }

        if (montoARetirar > 0) {
          const newSol = await db.createWithdrawalRequest({
            eventoId: evento ? evento.id : null,
            usuarioId: user.id,
            monto: montoARetirar,
            banco: detectedBank,
            clabeDestino: accNum,
            beneficiario: detectedTitular,
            whatsappNumber: rawPhone
          });

          notifyWithdrawalToAdmins({
            solicitudId: newSol?.id,
            folio: user.folio,
            nombre: detectedTitular || user.nombre,
            telefono: user.telefono || rawPhone,
            monto: montoARetirar,
            banco: detectedBank,
            clabeDestino: accNum,
            beneficiario: detectedTitular,
            origen: 'WhatsApp Asistente'
          }).catch(e => console.warn('[notifyWithdrawalToAdmins warn]:', e.message));

          const montoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(montoARetirar);
          await sock.sendMessage(remoteJid, {
            text: `✅ *¡Solicitud de Retiro Registrada con Éxito!* 💸\n\n` +
                  `👤 *Titular:* ${detectedTitular}\n` +
                  `🏦 *Banco:* ${detectedBank}\n` +
                  `💳 *Cuenta / CLABE:* •••• ${accNum.slice(-4)}\n` +
                  `💰 *Monto Solicitado:* *${montoFmt} MXN*\n` +
                  `⏱️ *Estado:* ⏳ *Pendiente de Transferencia SPEI*\n\n` +
                  `🔒 *Tu saldo ha sido apartado en Caja y queda en fila para transferencia directa por SPEI al concluir la jornada.*`
          });
          return;
        } else {
          const saldoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(saldoNum);
          await sock.sendMessage(remoteJid, {
            text: `💳 *Cuenta Bancaria Recibida:* •••• ${accNum.slice(-4)} (${detectedBank}) a nombre de *${detectedTitular}*\n\n` +
                  `💵 *Tu Saldo Disponible en Cuenta:* *${saldoFmt} MXN*\n\n` +
                  `¿Cuánto deseas retirar a esta cuenta?\n` +
                  `👉 Responde: *Retirar todo* o escribe el monto (ejemplo: *Retirar 1000*).`
          });
          return;
        }
      }
    }

    // Case 2: User requests to withdraw by text ("retirar todo", "retirar 1000") and already has registered account
    if (user && saldoNum > 0 && user.retiro_clabe) {
      let montoARetirar = 0;
      if (/\b(todo|completo|saldo\s+completo)\b/i.test(textBody)) {
        montoARetirar = saldoNum;
      } else {
        const montoMatch = textBody.match(/\bretirar\s+\$?(\d+(?:\.\d{1,2})?)\b/i);
        if (montoMatch && Number(montoMatch[1]) > 0 && Number(montoMatch[1]) <= saldoNum) {
          montoARetirar = Number(montoMatch[1]);
        }
      }

      if (montoARetirar > 0) {
        const newSol = await db.createWithdrawalRequest({
          eventoId: evento ? evento.id : null,
          usuarioId: user.id,
          monto: montoARetirar,
          banco: user.retiro_banco || 'Bancarizado',
          clabeDestino: user.retiro_clabe,
          beneficiario: user.retiro_titular || user.nombre,
          whatsappNumber: rawPhone
        });

        notifyWithdrawalToAdmins({
          solicitudId: newSol?.id,
          folio: user.folio,
          nombre: user.retiro_titular || user.nombre,
          telefono: user.telefono || rawPhone,
          monto: montoARetirar,
          banco: user.retiro_banco || 'Registrado',
          clabeDestino: user.retiro_clabe,
          beneficiario: user.retiro_titular || user.nombre,
          origen: 'WhatsApp Asistente'
        }).catch(e => console.warn('[notifyWithdrawalToAdmins warn]:', e.message));

        const montoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(montoARetirar);
        await sock.sendMessage(remoteJid, {
          text: `✅ *¡Solicitud de Retiro Registrada con Éxito!* 💸\n\n` +
                `👤 *Titular:* ${user.retiro_titular || user.nombre}\n` +
                `🏦 *Banco:* ${user.retiro_banco || 'Registrado'}\n` +
                `💳 *Cuenta de Depósito:* •••• ${String(user.retiro_clabe).slice(-4)}\n` +
                `💰 *Monto Solicitado:* *${montoFmt} MXN*\n` +
                `⏱️ *Estado:* ⏳ *Pendiente de Transferencia SPEI*\n\n` +
                `🔒 *Tu saldo ha sido apartado en Caja y queda en fila para transferencia directa por SPEI al concluir la jornada.*`
        });
        return;
      }
    }

    // Case 3: User already has a withdrawal in process in Caja (like Usuario #17)
    if (user && saldoRetiroPendiente > 0 && user.retiro_estado === 'pendiente') {
      const montoRetiro = Number(user.retiro_monto || saldoRetiroPendiente);
      const montoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(montoRetiro);
      const clabeMask = user.retiro_clabe
        ? `•••• ${String(user.retiro_clabe).slice(-4)}`
        : 'Registrada';
      const bancoFmt = user.retiro_banco || 'Bancarizado';
      const titularFmt = user.retiro_titular || cleanName;

      await sock.sendMessage(remoteJid, {
        text: `👋 ¡Hola, *${cleanName}*!\n\n` +
              `📌 *Tu solicitud de retiro ya se encuentra registrada y en proceso en Caja:* ⏳\n\n` +
              `💰 *Monto en Proceso de Pago:* *${montoFmt} MXN*\n` +
              `🏦 *Banco Destino:* *${bancoFmt}*\n` +
              `💳 *Cuenta de Depósito:* *${clabeMask}* (${titularFmt})\n` +
              `⏱️ *Estado:* ⏳ *Pendiente de Transferencia SPEI*\n\n` +
              `🔒 *Tu dinero está 100% seguro y respaldado.* El cajero realiza las transferencias SPEI directas a tu cuenta al concluir la jornada del evento.\n\n` +
              `_(Si necesitas cambiar tu cuenta de destino, solo envíame por aquí tu nueva CLABE o número de tarjeta)._`
      });
      return;
    }

    // Case 4: User has available balance and has a previously used account
    if (user && saldoNum > 0 && user.retiro_clabe) {
      const saldoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(saldoNum);
      const clabeMask = `•••• ${String(user.retiro_clabe).slice(-4)}`;
      const bancoFmt = user.retiro_banco || 'Banco registrado';
      const titularFmt = user.retiro_titular || cleanName;

      await sock.sendMessage(remoteJid, {
        text: `👋 ¡Hola, *${cleanName}*! Con todo gusto gestionamos tu retiro.\n\n` +
              `💵 *Tu Saldo Disponible:* *${saldoFmt} MXN*\n\n` +
              `🏦 *Cuenta Guardada en Sistema:* *${bancoFmt}* (${clabeMask}) a nombre de *${titularFmt}*\n\n` +
              `👉 *¿Deseas retirar a esta misma cuenta o a una diferente?*\n` +
              `• *Para esta misma cuenta:* Escribe cuánto deseas retirar (ej: *Retirar todo* o *Retirar $${Math.floor(saldoNum)}*).\n` +
              `• *Para otra cuenta:* Compártenos la nueva CLABE (18 dígitos) o Tarjeta (16 dígitos), Banco y Titular.\n\n` +
              `_(O si lo prefieres, solicita tu retiro directo desde tu panel web en https://genesispro.vip/palenque/live)_`
      });
      return;
    }

    // Case 5: User has balance but NO registered account
    if (user && saldoNum > 0) {
      const saldoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(saldoNum);
      await sock.sendMessage(remoteJid, {
        text: `👋 ¡Hola, *${cleanName}*! Con todo gusto gestionamos tu retiro.\n\n` +
              `💵 *Tu Saldo Actual en Cuenta:* *${saldoFmt} MXN*\n\n` +
              `🔒 *Tu dinero y ganancias están 100% seguros y respaldados en Caja.*\n\n` +
              `📋 *Para proceder con tu transferencia SPEI de retiro, por favor compártenos por aquí:*\n` +
              `1️⃣ *Tu cuenta CLABE interbancaria (18 dígitos) o Tarjeta de débito (16 dígitos)*\n` +
              `2️⃣ *Nombre del Banco receptor*\n` +
              `3️⃣ *Nombre completo del titular de la cuenta*\n\n` +
              `*(O si lo prefieres, puedes solicitar tu retiro directamente desde tu panel web en https://genesispro.vip/palenque/live).*\n\n` +
              `⚡ Los retiros se realizan mediante transferencia SPEI directa al concluir la jornada del derby.`
      });
      return;
    }

    // Case 6: User has $0 and no pending withdrawal: let it fall through to Gemini conversational handler if needed
  }

  // 1C. Handle Post-Registration Courtesy Follow-up
  const followupEntry = user && (
    onboardingFollowupMap.get(rawPhone) ||
    onboardingFollowupMap.get(remoteJid) ||
    (realPhone && onboardingFollowupMap.get(realPhone))
  );

  if (followupEntry && textBody && !isImage) {
    const isNegativeOrSatisfied = /^(no|no gracias|todo bien|ninguna|as[ií] est[aá] bien|nada m[aá]s|gracias|muchas gracias|todo en orden|ninguna duda|estoy bien|as[ií] d[eé]jalo|ok gracias|perfecto gracias)[\s.!,]*$/i.test(textBody.trim());
    if (isNegativeOrSatisfied) {
      onboardingFollowupMap.delete(rawPhone);
      onboardingFollowupMap.delete(remoteJid);
      if (realPhone) onboardingFollowupMap.delete(realPhone);

      const groupInviteLink = await resolveGroupInviteUrl(evento);
      const groupSection = groupInviteLink
        ? `\n\n💬 *Te invito a unirte a nuestro Grupo Oficial de WhatsApp:*\n` +
          `Recibe avisos de peleas, fotos de partidos y resultados al instante:\n` +
          `👉 ${groupInviteLink}`
        : '';

      await sock.sendMessage(remoteJid, {
        text: `¡Excelente, *${user.nombre}*! Quedo a tu entera disposición por este chat para cualquier recarga de saldo o duda que tengas. Mucho éxito en tus jugadas.` +
              groupSection
      });
      return;
    } else {
      // User asked something or sent another message: clear follow-up state and continue to normal processing
      onboardingFollowupMap.delete(rawPhone);
      onboardingFollowupMap.delete(remoteJid);
      if (realPhone) onboardingFollowupMap.delete(realPhone);
    }
  }

  // 2. Handle Image: Cashier Payout Receipt OR Apostador Deposit Receipt
  if (isImage) {
    botState.receiptsProcessed++;

    // 2A. Especial: Don David Michel o Cajero Autorizado envía comprobante de transferencia SPEI de retiro
    if (isCashier) {
      await sock.sendMessage(remoteJid, {
        text: '🔍 *Analizando comprobante de transferencia SPEI...* Verificando datos con IA.'
      });

      try {
        const buffer = await downloadMediaMessage(msg, 'buffer', {});
        const base64 = buffer.toString('base64');
        const filename = `payout_${Date.now()}_${Math.floor(Math.random() * 10000)}.jpg`;
        const fullPath = path.join(UPLOADS_DIR, filename);
        fs.writeFileSync(fullPath, buffer);
        const relativeUrl = `/uploads/comprobantes/${filename}`;

        const analysis = await gemini.analyzePayoutReceipt(base64, 'image/jpeg');

        if (!analysis.es_comprobante_pago) {
          await sock.sendMessage(remoteJid, {
            text: `⚠️ *No pude reconocer esta imagen como un comprobante de transferencia bancaria.*\n\nMotivo: ${analysis.motivo_rechazo || 'No se aprecian datos de transferencia exitosa'}.\n\nSi deseas liquidar el retiro manualmente, puedes escribir:\n👉 *PAGAR #ID_RETIRO*`
          });
          return;
        }

        const pendingSol = await db.findPendingWithdrawalForPayout({
          concepto: analysis.concepto || textBody,
          clabeDestino: analysis.cuenta_o_tarjeta_destino,
          monto: analysis.monto
        });

        if (!pendingSol) {
          await sock.sendMessage(remoteJid, {
            text: `⚠️ *Comprobante analizado con éxito por $${analysis.monto}*, pero no encontré ninguna solicitud de retiro pendiente que coincida con la cuenta terminación *${analysis.cuenta_o_tarjeta_destino?.slice(-4) || 'XXXX'}* o concepto *${analysis.concepto || 'S/N'}*.\n\nPor favor indica a qué retiro corresponde escribiendo:\n👉 *PAGAR #ID_RETIRO*`
          });
          return;
        }

        const cashierName = getCashierName(realPhone || rawPhone);
        const cashierPhone = realPhone || rawPhone;
        const res = await db.completeWithdrawalWithProof({
          solicitudId: pendingSol.id,
          operatorPhone: cashierPhone,
          operatorName: cashierName,
          comprobanteUrl: relativeUrl,
          referenciaSpei: analysis.clave_rastreo || analysis.folio_operacion || analysis.concepto || ''
        });

        if (res.status === 'already_resolved') {
          await sock.sendMessage(remoteJid, {
            text: `ℹ️ El retiro *#${pendingSol.id}* ya había sido marcado como ${res.estado?.toUpperCase() || 'PAGADO'} anteriormente.`
          });
          return;
        }

        const montoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(res.montoNeto);

        // 1. Confirmación al cajero (David Michel o Admin)
        await sock.sendMessage(remoteJid, {
          text: `✅ *¡RETIRO #${pendingSol.id} LIQUIDADO CON ÉXITO!* 💸\n\n` +
                `👤 *Apostador:* ${res.user.nombre || 'Apostador'} (Folio #${res.user.folio})\n` +
                `💵 *Monto Transferido:* *${montoFmt} MXN*\n` +
                `🏦 *Banco:* ${pendingSol.banco} (${pendingSol.clabe_destino?.slice(-4) ? 'terminación ...' + pendingSol.clabe_destino.slice(-4) : ''})\n` +
                `👤 *Beneficiario:* ${pendingSol.beneficiario}\n` +
                `🔢 *Rastreo SPEI:* \`${res.referenciaSpei || 'Registrado'}\`\n\n` +
                `📲 *El comprobante bancario oficial ya fue enviado al apostador por WhatsApp.*`
        });

        // 2. Notificar al otro cajero/admin para sincronización
        for (const target of CASHIER_ADMIN_TARGETS) {
          const cleanT = String(target.phone).replace(/\D/g, '').slice(-10);
          const cleanR = String(cashierPhone).replace(/\D/g, '').slice(-10);
          if (cleanT !== cleanR) {
            try {
              await sendMessageToPhone(
                target.phone,
                `📢 *Aviso de Caja:* ${cashierName} liquidó el *Retiro #${pendingSol.id}* por *${montoFmt} MXN* (Folio #${res.user.folio} - ${res.user.nombre}). Comprobante archivado.`
              );
            } catch (_) {}
          }
        }

        // 3. Enviar comprobante oficial y felicitación al APOSTADOR
        const apostadorPhone = res.user.telefono || pendingSol.contacto_whatsapp;
        if (apostadorPhone) {
          try {
            const clientMsg =
              `🎉 *¡TU RETIRO HA SIDO TRANSFERIDO CON ÉXITO!* 💸\n\n` +
              `👤 *Apostador:* ${res.user.nombre || 'Apostador'} (Folio #${res.user.folio})\n` +
              `💵 *Monto Transferido:* *${montoFmt} MXN*\n` +
              `🏦 *Banco Receptor:* ${pendingSol.banco}\n` +
              `💳 *Cuenta Destino:* \`${pendingSol.clabe_destino}\`\n` +
              `👤 *Beneficiario Titular:* ${pendingSol.beneficiario}\n` +
              `🔢 *Clave de Rastreo SPEI:* \`${res.referenciaSpei || 'SPEI-BBVA'}\`\n\n` +
              `Aquí tienes tu comprobante bancario oficial de Bancomer. ¡Muchas gracias por jugar con nosotros en GenesisPro! 🐓🏇`;

            await sendImageToPhone(apostadorPhone, buffer, clientMsg);
            console.log(`[Payout] Comprobante de retiro #${pendingSol.id} enviado con éxito al apostador (${apostadorPhone})`);
          } catch (clientErr) {
            console.error('[Payout Error enviando a apostador]:', clientErr.message);
          }
        }

        return;
      } catch (err) {
        console.error('[Payout Cashier Error]:', err.message);
        await sock.sendMessage(remoteJid, {
          text: `⚠️ *Error procesando comprobante de pago:* ${err.message}`
        });
        return;
      }
    }

    // 2B. Flujo Normal: Apostador enviando comprobante de depósito
    await sock.sendMessage(remoteJid, {
      text: '🔍 *Analizando tu comprobante con Inteligencia Artificial...* Dame un segundito.'
    });

    try {
      const buffer = await downloadMediaMessage(msg, 'buffer', {});
      const base64 = buffer.toString('base64');
      const filename = `wa_${Date.now()}_${Math.floor(Math.random() * 10000)}.jpg`;
      const fullPath = path.join(UPLOADS_DIR, filename);
      fs.writeFileSync(fullPath, buffer);
      const relativeUrl = `/uploads/comprobantes/${filename}`;

      // Gemini Vision analysis
      const analysis = await gemini.analyzeReceipt(base64, 'image/jpeg');

      if (!analysis.es_comprobante_valido || !analysis.monto || Number(analysis.monto) <= 0) {
        await sock.sendMessage(remoteJid, {
          text: `⚠️ *Comprobante no reconocido*\n\nMotivo: ${analysis.motivo_rechazo || 'No se aprecia con claridad el importe o la fecha'}.\n\nPor favor envía una captura de pantalla completa y nítida o foto directa del ticket bancario.`
        });
        return;
      }

      // Check anti-fraud digital manipulation detection
      if (analysis.posible_fraude) {
        await sock.sendMessage(remoteJid, {
          text: `⛔ *Alerta de Seguridad:* El comprobante enviado presenta inconsistencias en tipografía o posibles alteraciones digitales.\n\nPor protocolo de seguridad, no se procesará de forma automática. Un operador de caja lo verificará manualmente.`
        });
        return;
      }

      // Check anti-fraud duplicate reference
      if (analysis.clave_rastreo && (await db.isReferenceDuplicate(analysis.clave_rastreo))) {
        await sock.sendMessage(remoteJid, {
          text: `⛔ *Atención:* Este comprobante (Folio/Rastreo: ${analysis.clave_rastreo}) ya fue registrado anteriormente en nuestro sistema. Si crees que es un error, contacta a un cajero.`
        });
        return;
      }

      const montoFormat = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(analysis.monto);

      // If user is already identified by phone number
      if (user) {
        if (!evento) {
          await sock.sendMessage(remoteJid, {
            text: `¡Hola ${user.nombre}! Recibí tu comprobante por *${montoFormat}*, pero actualmente no hay un evento en curso. Lo mantendremos en espera.`
          });
          return;
        }

        const depRes = await db.createDepositRequest({
          eventoId: evento.id,
          usuarioId: user.id,
          monto: analysis.monto,
          banco: analysis.banco_emisor || 'BBVA',
          referencia: analysis.clave_rastreo || analysis.folio_operacion || '',
          comprobanteUrl: relativeUrl,
          whatsappNumber: rawPhone
        });

        notifyAdminDeposit({
          solicitudId: depRes?.id,
          folio: user.folio,
          nombre: user.nombre,
          monto: analysis.monto,
          banco: analysis.banco_emisor || 'BBVA',
          referencia: analysis.clave_rastreo || analysis.folio_operacion || '',
          comprobanteUrl: relativeUrl
        }).catch(e => console.warn('[notifyAdminDeposit warn]:', e.message));

        await sock.sendMessage(remoteJid, {
          text: `✅ *¡Depósito Recibido por ${montoFormat}!* 💸\n\n` +
                `👤 *Apostador:* ${user.nombre} (Folio #${user.folio})\n` +
                `🏦 *Banco:* ${analysis.banco_emisor || 'Bancario'} • Ref: \`${analysis.clave_rastreo || 'Sin ref'}\`\n\n` +
                `⏳ *Estado:* Tu saldo aparece como *En Verificación* en la plataforma. En cuanto el cajero confirme el dinero en el banco, se liberará para tus apuestas.\n\n` +
                `👉 Consulta tu saldo en: https://genesispro.vip/palenque/live`
        });
      } else {
        // User phone is not registered yet: save in memory and ask for Folio
        pendingFolioMap.set(rawPhone, {
          analysis,
          relativeUrl,
          monto: analysis.monto,
          timestamp: Date.now()
        });

        await sock.sendMessage(remoteJid, {
          text: `🎉 *¡Excelente jugada compa! Recibimos tu comprobante por ${montoFormat}* 👏🐓\n\n` +
                `¡Bienvenido a *GenesisPro Live*! Tu dinero ya está asegurado en caja.\n\n` +
                `👉 *Para activarte de inmediato y entregarte tus accesos a la sala de apuestas, solo dime:*\n` +
                `*¿A qué Nombre o Apodo registramos tu cuenta?*\n\n` +
                `*(Escribe tu nombre o apodo aquí abajo y en 3 segundos te entrego tu Folio oficial y tu PIN para que entres a apostar al instante).* 🤠\n\n` +
                `_💡 Si ya jugabas con nosotros y tienes un Folio anterior, solo escríbelo aquí (ej: #1045)._`
        });
      }
    } catch (e) {
      console.error('[Error processing receipt]:', e);
      await sock.sendMessage(remoteJid, {
        text: 'Hubo un inconveniente al procesar la imagen del ticket. Un operador de caja lo revisará manualmente en breve.'
      });
    }
    return;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // 2B. SISTEMA RED VIP: INVITACIONES NOMINALES DE 1 SOLO USO & CUSTODIA
  // ══════════════════════════════════════════════════════════════════════════
  if (!global.__pendingVipInviteMap) {
    global.__pendingVipInviteMap = new Map();
  }
  const pendingVipInviteMap = global.__pendingVipInviteMap;

  // A) CANJE DE TOKEN DE INVITACIÓN VIP DE 1 SOLO USO (INV_VIP_XXXXXXXX)
  const vipTokenMatch = textBody && textBody.match(/\b(INV_VIP_[A-Z0-9]{6,16})\b/i);
  if (vipTokenMatch) {
    const tokenCode = vipTokenMatch[1].toUpperCase();
    const senderPhoneForCheck = realPhone || rawPhone;
    try {
      const redeem = await db.redeemVipInvitationToken({
        token: tokenCode,
        senderPhone: senderPhoneForCheck
      });

      if (redeem.status === 'not_found') {
        await sock.sendMessage(remoteJid, {
          text: `⛔ *Enlace no válido*\n\nEl código de invitación VIP proporcionado no existe en el sistema. Por favor verifica con la persona que te recomendó.`
        });
        return;
      }

      if (redeem.status === 'unauthorized_phone') {
        // 1. Mensaje al remitente no autorizado (exactamente como se diseñó)
        await sock.sendMessage(remoteJid, {
          text: `⛔ *Acceso No Autorizado*\n\n` +
                `No está autorizado para crear su cuenta a través de este enlace de referenciado.\n\n` +
                `Por favor comuníquese directamente con la persona que lo está recomendando para que valide su número celular.`
        });

        // 2. Alerta inmediata de seguridad al VIP Primario por WhatsApp
        const primPhoneRaw = String(redeem.inv?.primario_telefono || '').replace(/\D/g, '');
        if (primPhoneRaw.length >= 10) {
          const primPhoneJid = (primPhoneRaw.length === 10 ? '52' + primPhoneRaw : primPhoneRaw) + '@s.whatsapp.net';
          try {
            await sock.sendMessage(primPhoneJid, {
              text: `🚨 *Aviso de Seguridad Red VIP*\n\n` +
                    `Don *${redeem.inv.primario_nombre}*, el número *${redeem.senderPhone10 || rawPhone}* intentó utilizar el enlace de invitación que usted solicitó para *${redeem.inv.nombre_invitado}* (autorizado exclusivamente para el celular *${redeem.authPhone10}*).\n\n` +
                    `🛡️ *Por su seguridad, el registro fue bloqueado automáticamente.* El enlace sigue reservado únicamente para el número que usted autorizó.`
            });
          } catch (_) {}
        }
        return;
      }

      if (redeem.status === 'already_used') {
        await sock.sendMessage(remoteJid, {
          text: `⚠️ *Enlace de 1 Solo Uso Ya Utilizado*\n\n` +
                `Este enlace de invitación VIP ya fue canjeado anteriormente por el titular autorizado.\n\n` +
                `🔑 Si tú eres el titular y olvidaste tu clave de acceso, escribe la palabra *CLAVE* y te enviaremos una nueva al instante.`
        });
        return;
      }

      if (redeem.status === 'success') {
        const u = redeem.user;
        const inv = redeem.inv;
        await sock.sendMessage(remoteJid, {
          text: `👑 *¡BIENVENIDO A LA RED VIP DE GENESISPRO!* 🐓\n\n` +
                `Hola *${u.nombre}*, tu identidad y número celular (*${u.telefono}*) han sido verificados con éxito bajo la recomendación directa de Don *${inv.primario_nombre}*.\n\n` +
                `🎫 *Tu Folio VIP Oficial:* #${u.folio}\n` +
                `📱 *Celular / Usuario:* \`${u.telefono}\`\n` +
                `🔑 *Tu Contraseña de acceso:* \`${redeem.password}\`\n\n` +
                `✨ *Privilegios VIP Activados en tu Cuenta:*\n` +
                `• Transmisión en vivo ilimitada sin cortes de tiempo.\n` +
                `• Sin requisito de apuesta mínima ni envío de comprobantes.\n` +
                `• Recepción instantánea de saldo bajo custodia de tu Socio Aval.\n\n` +
                `👉 *Entra ahora a la transmisión en vivo:*\n` +
                `https://genesispro.vip/palenque/live`
        });

        // Notificar al VIP Primario que su invitado ya creó su cuenta
        const primPhoneRaw = String(inv.primario_telefono || '').replace(/\D/g, '');
        if (primPhoneRaw.length >= 10) {
          const primPhoneJid = (primPhoneRaw.length === 10 ? '52' + primPhoneRaw : primPhoneRaw) + '@s.whatsapp.net';
          try {
            await sock.sendMessage(primPhoneJid, {
              text: `👑 *¡Su Invitado VIP ya está Activo!*\n\n` +
                    `Don *${inv.primario_nombre}*, le confirmamos que *${u.nombre}* (Cel: \`${u.telefono}\`) ya activó su cuenta oficial con el *Folio #${u.folio}* bajo su aval.\n\n` +
                    `💸 *¿Desea asignarle saldo bajo su custodia?*\n` +
                    `Solo escriba en este chat:\n` +
                    `*Asignar 10000 a #${u.folio}* (o *Asignar 10000 a ${u.nombre}*)`
            });
          } catch (_) {}
        }
        return;
      }
    } catch (err) {
      console.error('[VIP Token Redeem Error]:', err);
      await sock.sendMessage(remoteJid, {
        text: 'Ocurrió un inconveniente al verificar tu invitación VIP. Por favor intenta nuevamente en unos segundos.'
      });
      return;
    }
  }

  // B) ACEPTACIÓN BIPERSONAL DE SALDO EN CUSTODIA POR PARTE DEL SECUNDARIO ("ACEPTAR" / "CONFIRMAR")
  if (user && textBody) {
    const cleanAccept = textBody.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
    if (/^(aceptar|acepto|confirmar|confirmo|si aceptar|si acepto|recibir saldo)$/i.test(cleanAccept)) {
      const pendingSol = await db.getPendingCustodyForSecundario(user.id);
      if (pendingSol) {
        try {
          const acc = await db.acceptPendingCustodyInDb({ secundarioId: user.id, solicitudId: pendingSol.id });
          if (acc.ok) {
            const montoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(acc.monto);
            const nuevoSaldoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(acc.secundario.saldo);
            const nuevaCustodiaFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(acc.primario.saldo_custodia);

            await sock.sendMessage(remoteJid, {
              text: `✅ *¡SALDO VIP ACREDITADO AL INSTANTE!* 👑💸\n\n` +
                    `Has aceptado la asignación de *${montoFmt} MXN* bajo la custodia de Don *${acc.primario.nombre}* (Folio #${acc.primario.folio}).\n\n` +
                    `💵 *Tu Nuevo Saldo Disponible para Apostar:* *${nuevoSaldoFmt} MXN*\n\n` +
                    `👉 *Juega en tiempo real aquí:*\nhttps://genesispro.vip/palenque/live`
            });

            // Avisar al VIP Primario al instante
            const primPhoneRaw = String(acc.primario.telefono || '').replace(/\D/g, '');
            if (primPhoneRaw.length >= 10) {
              const primPhoneJid = (primPhoneRaw.length === 10 ? '52' + primPhoneRaw : primPhoneRaw) + '@s.whatsapp.net';
              try {
                await sock.sendMessage(primPhoneJid, {
                  text: `🤝 *¡Asignación en Custodia Confirmada!*\n\n` +
                        `Don *${acc.primario.nombre}*, su invitado *${acc.secundario.nombre}* (Folio #${acc.secundario.folio}) acaba de *ACEPTAR* los *${montoFmt} MXN*.\n\n` +
                        `📊 *Resumen de su Cuenta VIP Primario:*\n` +
                        `• 💼 *Su Saldo Propio de Apuesta:* $${Number(acc.primario.saldo || 0).toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN\n` +
                        `• 🤝 *Saldo Total en Custodia de su Red:* *${nuevaCustodiaFmt} MXN*`
                });
              } catch (_) {}
            }
            return;
          }
        } catch (err) {
          console.error('[VIP Custody Accept Error]:', err);
        }
      }
    }
  }

  // C) FLUJO EXCLUSIVO DE ATENCIÓN PARA SOCIOS VIP PRIMARIOS (INVITAR AMIGO, ASIGNAR SALDO EN CUSTODIA, CONSULTAR RED)
  if (user && (user.rol_vip === 'primario' || user.rol === 'admin')) {
    const activeVipInviteStep = pendingVipInviteMap.get(rawPhone);

    // Si el Primario está a mitad de los 2 pasos para generar link de referenciado
    if (activeVipInviteStep && textBody) {
      if (isRefusalOrGreeting(textBody)) {
        pendingVipInviteMap.delete(rawPhone);
        await sock.sendMessage(remoteJid, {
          text: '👑 Solicitud de enlace cancelada, Don ' + user.nombre + '. Quedo a su entera disposición.'
        });
        return;
      }

      if (activeVipInviteStep.step === 'awaiting_guest_name') {
        // Si escribió nombre y teléfono juntos en el mismo mensaje
        const digitsInMsg = textBody.replace(/\D/g, '');
        const textWithoutDigits = textBody.replace(/[\d\-\+\(\)]/g, '').trim();
        if (digitsInMsg.length >= 10 && textWithoutDigits.length >= 2) {
          const guestName = cleanAndCapitalizeName(textWithoutDigits);
          const guestPhone10 = digitsInMsg.slice(-10);
          pendingVipInviteMap.delete(rawPhone);
          const inv = await db.createVipInvitation({
            primarioId: user.id,
            nombreInvitado: guestName,
            telefonoAutorizado: guestPhone10
          });
          const botNum = (botState.phoneNumber || (evento?.whatsapp_cajero || '')).replace(/\D/g, '');
          const cleanBotNum = botNum.length === 10 ? '52' + botNum : botNum;
          const waLink = cleanBotNum
            ? `https://wa.me/${cleanBotNum}?text=${encodeURIComponent(inv.codigo_token)}`
            : `Código directo: ${inv.codigo_token}`;

          await sock.sendMessage(remoteJid, {
            text: `👑 *¡Enlace Único de Referenciado VIP Generado!*\n\n` +
                  `👤 *Invitado Autorizado:* ${inv.nombre_invitado}\n` +
                  `📱 *Celular Blindado (10 dígitos):* \`${inv.telefono_autorizado}\`\n` +
                  `🔒 *Seguridad:* De 1 solo uso exclusivo para ese número de WhatsApp.\n\n` +
                  `👉 *Comparte este enlace directo con ${inv.nombre_invitado}:*\n` +
                  `${waLink}`
          });
          return;
        }

        const guestName = cleanAndCapitalizeName(textBody);
        if (guestName.length >= 2) {
          pendingVipInviteMap.set(rawPhone, {
            step: 'awaiting_guest_phone',
            guestName,
            timestamp: Date.now()
          });
          await sock.sendMessage(remoteJid, {
            text: `📱 Excelente, Don *${user.nombre}*.\n\n` +
                  `Ahora escríbame el *número de celular a 10 dígitos* de *${guestName}*.\n\n` +
                  `*(Por seguridad, el enlace de 1 solo uso quedará candado exclusivamente a ese WhatsApp; si alguien más intenta abrirlo, será rechazado y le avisaremos al instante)*:`
          });
          return;
        }
      } else if (activeVipInviteStep.step === 'awaiting_guest_phone') {
        const digits = textBody.replace(/\D/g, '');
        if (digits.length >= 10) {
          const guestPhone10 = digits.slice(-10);
          const guestName = activeVipInviteStep.guestName;
          pendingVipInviteMap.delete(rawPhone);

          const inv = await db.createVipInvitation({
            primarioId: user.id,
            nombreInvitado: guestName,
            telefonoAutorizado: guestPhone10
          });
          const botNum = (botState.phoneNumber || (evento?.whatsapp_cajero || '')).replace(/\D/g, '');
          const cleanBotNum = botNum.length === 10 ? '52' + botNum : botNum;
          const waLink = cleanBotNum
            ? `https://wa.me/${cleanBotNum}?text=${encodeURIComponent(inv.codigo_token)}`
            : `Código directo: ${inv.codigo_token}`;

          await sock.sendMessage(remoteJid, {
            text: `👑 *¡Enlace Único de Referenciado VIP Listo!*\n\n` +
                  `👤 *Invitado Autorizado:* ${inv.nombre_invitado}\n` +
                  `📱 *Celular Blindado:* \`${inv.telefono_autorizado}\`\n` +
                  `🔒 *Seguridad:* Exclusivo de 1 solo uso para ese número.\n\n` +
                  `👉 *Reenvíale este enlace a ${inv.nombre_invitado} para que active su cuenta en 1 clic:*\n` +
                  `${waLink}`
          });
          return;
        } else {
          await sock.sendMessage(remoteJid, {
            text: `⚠️ Por favor ingrese los *10 dígitos* del número celular de *${activeVipInviteStep.guestName}* (o escriba *CANCELAR* para salir):`
          });
          return;
        }
      }
    }

    // Comando directo 1-paso o 2-pasos para solicitar link de referenciado VIP
    const cleanVipCmd = (textBody || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
    const isInviteIntent = /\b(invitar|referir|recomendar|link\s+de\s+referenciado|link\s+referido|link\s+vip|invitacion\s+vip|nuevo\s+referido)\b/i.test(cleanVipCmd);
    if (isInviteIntent) {
      const digits = textBody.replace(/\D/g, '');
      const nameCandidate = textBody
        .replace(/\b(quiero|solicito|dame|generar|un|link|enlace|de|referenciado|referido|vip|invitar|recomendar|referir|a|mi|amigo|compadre|celular|cel|tel)\b/gi, ' ')
        .replace(/[\d\-\+\(\):,]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (digits.length >= 10 && nameCandidate.length >= 2) {
        const guestName = cleanAndCapitalizeName(nameCandidate);
        const guestPhone10 = digits.slice(-10);
        const inv = await db.createVipInvitation({
          primarioId: user.id,
          nombreInvitado: guestName,
          telefonoAutorizado: guestPhone10
        });
        const botNum = (botState.phoneNumber || (evento?.whatsapp_cajero || '')).replace(/\D/g, '');
        const cleanBotNum = botNum.length === 10 ? '52' + botNum : botNum;
        const waLink = cleanBotNum
          ? `https://wa.me/${cleanBotNum}?text=${encodeURIComponent(inv.codigo_token)}`
          : `Código directo: ${inv.codigo_token}`;

        await sock.sendMessage(remoteJid, {
          text: `👑 *¡Enlace Único de Referenciado VIP Listo!*\n\n` +
                `👤 *Invitado Autorizado:* ${inv.nombre_invitado}\n` +
                `📱 *Celular Blindado:* \`${inv.telefono_autorizado}\`\n` +
                `🔒 *Seguridad:* Exclusivo de 1 solo uso para ese número.\n\n` +
                `👉 *Comparte este enlace directo con ${inv.nombre_invitado}:*\n` +
                `${waLink}`
        });
        return;
      }

      pendingVipInviteMap.set(rawPhone, { step: 'awaiting_guest_name', timestamp: Date.now() });
      await sock.sendMessage(remoteJid, {
        text: `👑 *Atención Ejecutiva VIP — Nuevo Referenciado*\n\n` +
              `Con todo gusto, Don *${user.nombre}*. Para generarle su enlace único de 1 solo uso blindado:\n\n` +
              `👉 Por favor escríbame el *Nombre completo* (y si gusta el celular a 10 dígitos) de la persona que va a recomendar:`
      });
      return;
    }

    // Comando de Asignación de Saldo en Custodia: ej. "asignar 20000 a Roberto" / "asignar $15,000 a #1045" / "abonar 10000 a Carlos"
    const assignMatch = textBody.match(/^(?:asignar|asignale|abonar|abonale|pasar|pasale|acreditar)\s+\$?([\d,]+(?:\.\d{1,2})?)\s*(?:pesos|mxn)?(?:\s+(?:a|para|al\s+folio)\s+(.+))?$/i);
    if (assignMatch) {
      const rawAmount = Number(String(assignMatch[1]).replace(/,/g, ''));
      const targetQuery = (assignMatch[2] || '').trim();
      if (rawAmount > 0) {
        const resCust = await db.createVipCustodyRequestFromBot({
          primarioId: user.id,
          targetQuery,
          monto: rawAmount
        });

        if (!resCust.ok) {
          let listStr = '';
          if (resCust.referidos && resCust.referidos.length > 0) {
            listStr = `\n\n👥 *Sus invitados registrados son:*\n` +
              resCust.referidos.map(r => `• *${r.nombre}* (Folio #${r.folio} • Cel: ${r.telefono})`).join('\n') +
              `\n\n👉 Ejemplo: *Asignar ${rawAmount} a #${resCust.referidos[0].folio}*`;
          }
          await sock.sendMessage(remoteJid, {
            text: `⚠️ *${resCust.error}*${listStr}`
          });
          return;
        }

        const sec = resCust.secundario;
        const montoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(rawAmount);

        // Enviar solicitud de confirmación por WhatsApp al Secundario
        const secPhoneRaw = String(sec.telefono || '').replace(/\D/g, '');
        if (secPhoneRaw.length >= 10) {
          const secJid = (secPhoneRaw.length === 10 ? '52' + secPhoneRaw : secPhoneRaw) + '@s.whatsapp.net';
          try {
            await sock.sendMessage(secJid, {
              text: `👑 *Asignación de Saldo VIP bajo Custodia*\n\n` +
                    `Hola *${sec.nombre}* (Folio #${sec.folio}), Don *${user.nombre}* ha autorizado acreditarte *${montoFmt} MXN* de saldo inmediato bajo su custodia.\n\n` +
                    `👉 *Responde ACEPTAR* en este mensaje para acreditar el saldo en tu cuenta en este mismo instante.`
            });
          } catch (_) {}
        }

        await sock.sendMessage(remoteJid, {
          text: `🤝 *Solicitud de Custodia Enviada al Instante*\n\n` +
                `Don *${user.nombre}*, ya le enviamos la notificación por WhatsApp y en pantalla a su invitado *${sec.nombre}* (Folio #${sec.folio}) por *${montoFmt} MXN*.\n\n` +
                `⚡ En el segundo exacto en que *${sec.nombre}* responda *ACEPTAR*, el saldo quedará acreditado en su cuenta y registrado en su *Saldo en Custodia de Red*.`
        });
        return;
      }
    }

    // Comando para consultar Estado de Cuenta Dual y Red VIP ("custodia", "red vip", "mis referidos")
    if (/^(custodia|mi\s+custodia|red\s+vip|mis\s+referidos|mis\s+invitados|estado\s+vip)$/i.test(cleanVipCmd)) {
      const net = await db.getVipPrimarioNetwork(user.id);
      const saldoPropioFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(user.saldo || 0));
      const saldoCustodiaFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(user.saldo_custodia || 0));

      const refLines = net.referidos.length > 0
        ? net.referidos.map(r => `• *${r.nombre}* (Folio #${r.folio}) — Saldo actual: $${Number(r.saldo || 0).toLocaleString('es-MX', { minimumFractionDigits: 2 })}`).join('\n')
        : '• Aún no tiene invitados registrados.';

      await sock.sendMessage(remoteJid, {
        text: `👑 *ESTADO DE CUENTA EJECUTIVO — SOCIO VIP PRIMARIO*\n` +
              `👤 *Titular:* Don ${user.nombre} (Folio #${user.folio})\n\n` +
              `💼 *1. Saldo de Apuesta Vigente (Propio):* *${saldoPropioFmt} MXN*\n` +
              `🤝 *2. Saldo en Custodia de Red (Avalado):* *${saldoCustodiaFmt} MXN*\n\n` +
              `👥 *Invitados Activos bajo su Aval (${net.referidos.length}):*\n${refLines}\n\n` +
              `💡 *Comandos Rápidos VIP:*\n` +
              `• Escriba *INVITAR* para generar un enlace único blindado a un amigo.\n` +
              `• Escriba *ASIGNAR 10000 A [NOMBRE]* para acreditar saldo en custodia.`
      });
      return;
    }
  }

  // 3. Handle Registration Flow: Explicit Two-Step Confirmation Architecture
  const pendingReg = !user && (
    pendingRegistrationMap.get(rawPhone) ||
    pendingRegistrationMap.get(remoteJid) ||
    (realPhone && pendingRegistrationMap.get(realPhone))
  );

  const isRefusal = textBody && isRefusalOrGreeting(textBody);

  // If user says "no gracias", "no todo bien muchas gracias", "cancelar", etc.
  if (isRefusal) {
    if (pendingReg) {
      pendingRegistrationMap.delete(rawPhone);
      pendingRegistrationMap.delete(remoteJid);
      if (realPhone) pendingRegistrationMap.delete(realPhone);
      savePendingRegistrations();
      await sock.sendMessage(remoteJid, {
        text: '¡Con gusto compadre! 👍 Aquí estamos a la orden. Si quieres consultar los horarios de pesaje, peleas o la transmisión del derbi, solo pregúntame.'
      });
      return;
    }
    // If not in registration flow, let it fall through to Gemini to answer politely.
  }

  // SUBSTEP A: User was asked to CONFIRM their name (step === 'confirm_name')
  if (pendingReg && pendingReg.step === 'confirm_name') {
    if (isConfirmation(textBody)) {
      // User explicitly confirmed! Create account in PostgreSQL
      try {
        const targetPhone = realPhone || rawPhone;
        const finalName = pendingReg.proposedName;
        const isVipTitular = !!pendingReg.isVipTitular;
        const { user: newUser, password } = await db.createUserAccount({
          nombre: finalName,
          phoneRaw: targetPhone,
          esVip: isVipTitular,
          rolVip: isVipTitular ? 'primario' : 'ninguno'
        });
        pendingRegistrationMap.delete(rawPhone);
        pendingRegistrationMap.delete(remoteJid);
        if (realPhone) pendingRegistrationMap.delete(realPhone);
        savePendingRegistrations();

        let depositMsg = '';
        if (pendingFolioMap.has(rawPhone) || pendingFolioMap.has(targetPhone)) {
          const pending = pendingFolioMap.get(rawPhone) || pendingFolioMap.get(targetPhone);
          pendingFolioMap.delete(rawPhone);
          pendingFolioMap.delete(targetPhone);
          if (evento) {
            const depRes = await db.createDepositRequest({
              eventoId: evento.id,
              usuarioId: newUser.id,
              monto: pending.monto,
              banco: pending.analysis.banco_emisor || 'BBVA',
              referencia: pending.analysis.clave_rastreo || pending.analysis.folio_operacion || '',
              comprobanteUrl: pending.relativeUrl,
              whatsappNumber: targetPhone
            });
            notifyAdminDeposit({
              solicitudId: depRes?.id,
              folio: newUser.folio,
              nombre: newUser.nombre,
              monto: pending.monto,
              banco: pending.analysis.banco_emisor || 'BBVA',
              referencia: pending.analysis.clave_rastreo || pending.analysis.folio_operacion || '',
              comprobanteUrl: pending.relativeUrl
            }).catch(e => console.warn('[notifyAdminDeposit warn]:', e.message));
            const montoFormat = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(pending.monto);
            depositMsg = `\n\n💸 *¡Tu comprobante de ${montoFormat} quedó asociado automáticamente a tu nuevo Folio!* El cajero lo liberará en unos momentos.`;
          }
        }

        if (isVipTitular) {
          await sock.sendMessage(remoteJid, {
            text: `👑 *¡DISTINGUIDO DON ${newUser.nombre.toUpperCase()}, BIENVENIDO A GENESISPRO PALENQUE!* 🐓\n\n` +
                  `Es un verdadero honor contar con su presencia. Su cuenta exclusiva ha sido confirmada y activada formalmente con rango de *SOCIO TITULAR VIP*:\n\n` +
                  `🎫 *Su Folio Oficial:* #${newUser.folio}\n` +
                  `📱 *Celular Registrado:* \`${newUser.telefono}\`\n` +
                  `🔑 *Su Contraseña de Acceso:* \`${password}\`\n\n` +
                  `👉 *Plataforma en Vivo:* https://genesispro.vip/palenque/live\n\n` +
                  `──────────────────────────\n` +
                  `🌟 *SUS PRIVILEGIOS EXCLUSIVOS COMO SOCIO TITULAR:*\n` +
                  `• *Estatus VIP Total (Usted y sus Invitados):* Tanto usted como todos los miembros que incorpore a su red gozan de categoría VIP: transmisión en vivo 100% continua, sin interrupciones, sin límites de tiempo y sin exigencia de jugadas forzosas ni depósitos mínimos para disfrutar de todo el evento.\n` +
                  `• *Distintivo Dorado en Pizarra:* Su Folio porta la corona 👑 VIP ante la mesa de control.\n` +
                  `• *Atención Ejecutiva Prioritaria:* Línea directa y custodia financiera permanente por este canal de WhatsApp.\n\n` +
                  `──────────────────────────\n` +
                  `👥 *CÓMO FUNCIONA SU RED PRIVADA (MIEMBROS REFERENCIADOS):*\n` +
                  `Como Socio Titular, usted tiene la facultad exclusiva de autorizar a sus personas de confianza para que disfruten del palenque y jueguen bajo su honorable aval:\n\n` +
                  `1. *Metodología de Enlace Nominal Blindado:*\n` +
                  `Cada invitación que usted solicite genera un enlace único (*INV_VIP_...*) enlazado *únicamente al número de celular* de su invitado. Si un tercero intenta utilizarlo, el sistema lo bloquea automáticamente y le envía a usted una alerta inmediata de seguridad. Esto garantiza que nadie ajeno entre bajo su nombre.\n\n` +
                  `2. *Custodia Bipersonal de Saldos:*\n` +
                  `Usted mantiene perfectamente separados su *Saldo Propio* (para sus apuestas personales) y su *Saldo en Custodia de Red* (saldo que usted respalda para sus invitados).\n\n` +
                  `3. *Asignación Inmediata de Saldo:*\n` +
                  `Para transferir saldo a un invitado, solo escriba en este chat:\n` +
                  `*Asignar 20000 a [Nombre o #Folio]*\n` +
                  `El sistema enviará una notificación a su invitado; en el momento en que él acepte, el saldo se acredita al instante.\n\n` +
                  `──────────────────────────\n` +
                  `📱 *COMANDOS DIRECTOS POR WHATSAPP:*\n` +
                  `• *SALDO* — Consulta de su saldo propio y en custodia.\n` +
                  `• *MI RED* — Lista de sus miembros referenciados activos y sus balances.\n` +
                  `• *INVITAR* — Para solicitar un nuevo enlace de invitación para un amigo (el sistema le solicitará el nombre y celular de su recomendado).\n\n` +
                  `Estamos completamente a sus órdenes para cualquier requerimiento o asistencia en mesa de control.`
          });
          return;
        }

        await sock.sendMessage(remoteJid, {
          text: `🎉 *¡Felicidades ${newUser.nombre}! Tu cuenta oficial ha sido confirmada y activada:* 🐓\n\n` +
                `👤 *Nombre:* ${newUser.nombre}\n` +
                `🎫 *Tu Folio Oficial:* #${newUser.folio}\n` +
                `📱 *Celular registrado:* \`${newUser.telefono}\`\n` +
                `🔑 *Tu Contraseña de acceso:* \`${password}\`\n\n` +
                `*(Guarda esta contraseña. Puedes cambiarla cuando gustes desde tu perfil en la web).*` +
                depositMsg + `\n\n` +
                `👉 *Inicia sesión y disfruta la jugada en vivo:* \n` +
                `https://genesispro.vip/palenque/live\n\n` +
                `──────────────────────────\n` +
                `💬 *¿Hay algo más en lo que te pueda apoyar por ahora?* (Por ejemplo: cómo depositar saldo, cómo apostar o reglas del palenque)`
        });

        onboardingFollowupMap.set(rawPhone, { userId: newUser.id, nombre: newUser.nombre, timestamp: Date.now() });
        onboardingFollowupMap.set(remoteJid, { userId: newUser.id, nombre: newUser.nombre, timestamp: Date.now() });
        if (realPhone) onboardingFollowupMap.set(realPhone, { userId: newUser.id, nombre: newUser.nombre, timestamp: Date.now() });
        return;
      } catch (err) {
        console.error('[Registration Error]:', err);
        pendingRegistrationMap.delete(rawPhone);
        pendingRegistrationMap.delete(remoteJid);
        if (realPhone) pendingRegistrationMap.delete(realPhone);
        savePendingRegistrations();
        await sock.sendMessage(remoteJid, {
          text: 'Hubo un inconveniente al generar tu cuenta. Por favor intenta de nuevo escribiendo tu nombre o regístrate en https://genesispro.vip/palenque/live'
        });
        return;
      }
    } else if (isLikelyHumanName(textBody)) {
      // User sent a corrected name instead of "Sí"
      const newProposed = cleanAndCapitalizeName(textBody);
      pendingReg.proposedName = newProposed;
      pendingReg.timestamp = Date.now();
      savePendingRegistrations();

      await sock.sendMessage(remoteJid, {
        text: `✏️ Nombre corregido.\n\n` +
              `👤 ¿Confirmas que tu nombre oficial es: *${newProposed}*?\n\n` +
              `👉 Responde *SÍ* para generarte tu Folio oficial y contraseña:`
      });
      return;
    } else {
      // User asked something else or didn't confirm: cancel registration step and let Gemini answer
      pendingRegistrationMap.delete(rawPhone);
      pendingRegistrationMap.delete(remoteJid);
      if (realPhone) pendingRegistrationMap.delete(realPhone);
      savePendingRegistrations();
      // Continue to next sections so bot answers their query!
    }
  }

  // SUBSTEP B: User was in 'awaiting_name' OR typed something that looks like a name
  const isAwaitingName = pendingReg && pendingReg.step === 'awaiting_name';
  const looksLikeName = textBody && !user && isLikelyHumanName(textBody);

  if (isAwaitingName || looksLikeName) {
    // Guard: command words like "quiero cuenta"
    const lowerBody = textBody.toLowerCase();
    const commandWords = ['usuario', 'cuenta', 'para crear', 'crear', 'hacer', 'hacerme', 'hazme', 'abrir', 'registro', 'registrar'];
    const isCommand = detectAccountIntent(textBody) || commandWords.some(w => lowerBody.includes(w));

    if (isCommand) {
      await sock.sendMessage(remoteJid, {
        text: '¡Entendido compadre! Para poder asignarte tu cuenta y tu Folio oficial, por favor escribe tu *Nombre y Apellido* (ejemplo: Roberto Peña):'
      });
      return;
    }

    if (isLikelyHumanName(textBody)) {
      const proposedName = cleanAndCapitalizeName(textBody);
      const regObj = { step: 'confirm_name', proposedName, timestamp: Date.now() };
      pendingRegistrationMap.set(rawPhone, regObj);
      pendingRegistrationMap.set(remoteJid, regObj);
      if (realPhone) pendingRegistrationMap.set(realPhone, regObj);
      savePendingRegistrations();

      await sock.sendMessage(remoteJid, {
        text: `👋 ¡Excelente! Para que tus depósitos y cobro de premios en Caja se registren con exactitud a tu nombre:\n\n` +
              `👤 *¿Confirmas que tu nombre oficial es: "${proposedName}"?*\n\n` +
              `👉 *Responde SÍ* para generarte tu Folio oficial y contraseña de inmediato,\n` +
              `o escribe tu nombre corregido si hubo algún error de dedo:`
      });
      return;
    } else if (isAwaitingName) {
      // Was awaiting name but text is not a valid human name (e.g. general question)
      // Clear awaiting name so user is not stuck
      pendingRegistrationMap.delete(rawPhone);
      pendingRegistrationMap.delete(remoteJid);
      if (realPhone) pendingRegistrationMap.delete(realPhone);
      savePendingRegistrations();
      // Falls through to Gemini
    }
  }

  // 4A. Intent to Recover Password / PIN
  if (detectPasswordRecoveryIntent(textBody)) {
    if (user) {
      try {
        const newPin = await db.resetUserPassword(user.id);
        await sock.sendMessage(remoteJid, {
          text: `🔑 *¡Tu contraseña ha sido restablecida con éxito!* 🔒\n\n` +
                `👤 *Nombre:* ${user.nombre}\n` +
                `🎫 *Tu Folio Oficial:* #${user.folio}\n` +
                `👤 *Usuario:* \`${user.username}\`\n` +
                `🔐 *Tu Nueva Contraseña de acceso:* \`${newPin}\`\n\n` +
                `👉 *Inicia sesión ahora en la plataforma:*\n` +
                `https://genesispro.vip/palenque/live\n\n` +
                `*(Por tu seguridad, puedes cambiar esta clave cuando gustes desde tu perfil en la web).*`
        });
        return;
      } catch (err) {
        console.error('[Password Reset Error]:', err);
        await sock.sendMessage(remoteJid, {
          text: 'Hubo un inconveniente al restablecer tu contraseña. Un operador de caja te atenderá en unos momentos.'
        });
        return;
      }
    } else {
      await sock.sendMessage(remoteJid, {
        text: `⚠️ Tu número de WhatsApp no se encuentra registrado aún.\n\n` +
              `👉 Para crear tu cuenta en 5 segundos y obtener tu Folio y contraseña oficial, solo escribe tu *Nombre completo*:`
      });
      pendingRegistrationMap.set(rawPhone, { step: 'awaiting_name', timestamp: Date.now() });
      return;
    }
  }

  // 4B. Intent to Create Account or Inquire about User / Registration
  if (detectAccountIntent(textBody)) {
    // IF THE NUMBER IS ALREADY REGISTERED IN GENESISPRO:
    if (user) {
      const saldoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(user.saldo || 0));
      const phoneDisplay = user.telefono || rawPhone.slice(-10);
      const emailDisplay = user.email ? `📧 *Correo:* \`${user.email}\`\n` : '';

      await sock.sendMessage(remoteJid, {
        text: `👋 ¡Hola, *${user.nombre}*! 🐓\n\n` +
              `Revisamos tu número (*${rawPhone.slice(-10)}*) en nuestro sistema y *ya cuentas con una cuenta activa en GenesisPro Palenque*:\n\n` +
              `🎫 *Tu Folio Oficial:* #${user.folio}\n` +
              `👤 *Usuario:* \`${user.username}\`\n` +
              `📱 *Teléfono:* \`${phoneDisplay}\`\n` +
              emailDisplay +
              `💵 *Saldo disponible:* *${saldoFmt} MXN*\n\n` +
              `────────────────────────\n` +
              `👉 *1. Para entrar a ver las peleas en vivo y apostar:*\n` +
              `https://genesispro.vip/palenque/live\n\n` +
              `🔑 *2. ¿Olvidaste tu contraseña de acceso?*\n` +
              `Escribe la palabra *CLAVE* o *RECUPERAR* y te enviaremos una nueva contraseña de 6 dígitos de inmediato por aquí.\n` +
              `────────────────────────\n` +
              `¿En qué más te puedo apoyar hoy compadre?`
      });
      return;
    }

    // IF THE NUMBER IS NOT REGISTERED YET:
    const displayPhone = (rawPhone.length >= 10 ? rawPhone.slice(-10) : rawPhone);
    pendingRegistrationMap.set(rawPhone, { step: 'awaiting_name', timestamp: Date.now() });
    if (remoteJid) pendingRegistrationMap.set(remoteJid, { step: 'awaiting_name', timestamp: Date.now() });
    if (realPhone) pendingRegistrationMap.set(realPhone, { step: 'awaiting_name', timestamp: Date.now() });
    savePendingRegistrations();

    await sock.sendMessage(remoteJid, {
      text: `👋 ¡Con gusto compadre! Te creamos tu cuenta oficial en GenesisPro Palenque 🐓 en 5 segundos.\n\n` +
            `Revisamos tu número (*${displayPhone}*) y aún no tiene un Folio asignado.\n\n` +
            `👉 *Por favor escríbeme tu Nombre completo* (o tu apodo de palenquero) para generarte tu Folio oficial y contraseña de inmediato:`
    });
    return;
  }


  // 5. Handle Pending Deposit: Unregistered user sent a receipt and now sends Folio OR their Name
  if (textBody && pendingFolioMap.has(rawPhone) && !user) {
    const folioMatch = textBody.match(/#?(\d{2,8})/);
    if (folioMatch) {
      const folioNum = folioMatch[1];
      const matchedUser = await db.findUserByFolio(folioNum);

      if (matchedUser) {
        const pending = pendingFolioMap.get(rawPhone);
        pendingFolioMap.delete(rawPhone);

        if (!evento) {
          await sock.sendMessage(remoteJid, {
            text: `Folio #${matchedUser.folio} confirmado (${matchedUser.nombre}), pero no hay un evento en curso activo.`
          });
          return;
        }

        const montoFormat = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(pending.monto);

        const depRes = await db.createDepositRequest({
          eventoId: evento.id,
          usuarioId: matchedUser.id,
          monto: pending.monto,
          banco: pending.analysis.banco_emisor || 'BBVA',
          referencia: pending.analysis.clave_rastreo || pending.analysis.folio_operacion || '',
          comprobanteUrl: pending.relativeUrl,
          whatsappNumber: rawPhone
        });

        notifyAdminDeposit({
          solicitudId: depRes?.id,
          folio: matchedUser.folio,
          nombre: matchedUser.nombre,
          monto: pending.monto,
          banco: pending.analysis.banco_emisor || 'BBVA',
          referencia: pending.analysis.clave_rastreo || pending.analysis.folio_operacion || '',
          comprobanteUrl: pending.relativeUrl
        }).catch(e => console.warn('[notifyAdminDeposit warn]:', e.message));

        await sock.sendMessage(remoteJid, {
          text: `🎉 *¡Excelente ${matchedUser.nombre}!* Folio #${matchedUser.folio} vinculado.\n\n` +
                `Tu comprobante de *${montoFormat}* ha sido ingresado a Caja para su validación bancaria.\n\n` +
                `👉 Revisa tu saldo en vivo: https://genesispro.vip/palenque/live`
        });
        return;
      } else {
        const pending = pendingFolioMap.get(rawPhone);
        const montoFormat = pending ? new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(pending.monto) : '';
        await sock.sendMessage(remoteJid, {
          text: `🔎 No encontramos el Folio *#${folioNum}* en el sistema.\n\n` +
                `¡No te preocupes compa! Tu comprobante de *${montoFormat}* está 100% seguro en caja. 💸\n\n` +
                `👉 *Para generarte tu cuenta oficial y darte tus accesos en este instante, solo escribe aquí tu Nombre completo o Apodo:*`
        });
        return;
      }
    } else if (textBody.length >= 3 && !textBody.includes('http')) {
      // User typed a name instead of a folio! Create account and link the deposit
      const rawName = textBody.replace(/^(mi nombre es|me llamo|soy)\s+/i, '').replace(/[^\w\s\u00C0-\u017F]/gi, '').trim();
      if (rawName.length >= 2) {
        try {
          const { user: newUser, password } = await db.createUserAccount({
            nombre: rawName,
            phoneRaw: rawPhone
          });
          const pending = pendingFolioMap.get(rawPhone);
          pendingFolioMap.delete(rawPhone);

          let depositMsg = '';
          if (evento) {
            const depRes = await db.createDepositRequest({
              eventoId: evento.id,
              usuarioId: newUser.id,
              monto: pending.monto,
              banco: pending.analysis.banco_emisor || 'BBVA',
              referencia: pending.analysis.clave_rastreo || pending.analysis.folio_operacion || '',
              comprobanteUrl: pending.relativeUrl,
              whatsappNumber: rawPhone
            });
            notifyAdminDeposit({
              solicitudId: depRes?.id,
              folio: newUser.folio,
              nombre: newUser.nombre,
              monto: pending.monto,
              banco: pending.analysis.banco_emisor || 'BBVA',
              referencia: pending.analysis.clave_rastreo || pending.analysis.folio_operacion || '',
              comprobanteUrl: pending.relativeUrl
            }).catch(e => console.warn('[notifyAdminDeposit warn]:', e.message));
            const montoFormat = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(pending.monto);
            depositMsg = `\n\n💸 *¡Tu comprobante de ${montoFormat} quedó asociado automáticamente a tu nuevo Folio!* El cajero lo liberará en unos momentos.`;
          }

          const groupInviteLink = await resolveGroupInviteUrl(evento);
          const groupSection = groupInviteLink
            ? `\n\n💬 *Únete a nuestra Comunidad Oficial de WhatsApp:*\n` +
              `Recibe avisos de peleas, fotos de partidos y resultados al instante:\n` +
              `👉 ${groupInviteLink}`
            : '';

          await sock.sendMessage(remoteJid, {
            text: `🎉 *¡Felicidades ${newUser.nombre}! Tu cuenta ha sido creada exitosamente:* 🐓\n\n` +
                  `👤 *Nombre:* ${newUser.nombre}\n` +
                  `🎫 *Tu Folio Oficial:* #${newUser.folio}\n` +
                  `📱 *Celular:* ${newUser.telefono}\n` +
                  `🔑 *Tu Contraseña de acceso:* \`${password}\`\n\n` +
                  `*(Guarda esta contraseña. Puedes cambiarla cuando gustes desde tu perfil en la web).*` +
                  depositMsg + `\n\n` +
                  `👉 *Inicia sesión en:* \n` +
                  `https://genesispro.vip/palenque/live` +
                  groupSection + `\n\n` +
                  `¡Mucho éxito en tus apuestas!`
          });
          return;
        } catch (err) {
          console.error('[Auto-Register with Deposit Error]:', err);
        }
      }
    }
  }

  // 6. Handle Pending Bet Line Confirmation (User chooses 1: Parejo, 2: Doy 80, 3: Agarro 80, or CANCELAR)
  if (textBody && pendingBetMap.has(rawPhone) && user) {
    const cleanChoice = textBody.toLowerCase().trim();
    if (cleanChoice === 'cancelar' || cleanChoice === 'no' || cleanChoice === 'cancel') {
      pendingBetMap.delete(rawPhone);
      await sock.sendMessage(remoteJid, {
        text: '❌ *Apuesta cancelada.* No se descontó saldo de tu cuenta.'
      });
      return;
    }

    let selectedModalidad = null;
    if (cleanChoice === '1' || cleanChoice.includes('parejo')) selectedModalidad = 'parejo';
    else if (cleanChoice === '2' || cleanChoice.includes('doy')) selectedModalidad = 'doy80';
    else if (cleanChoice === '3' || cleanChoice.includes('agarro')) selectedModalidad = 'agarro80';

    if (selectedModalidad) {
      const pending = pendingBetMap.get(rawPhone);
      pendingBetMap.delete(rawPhone);

      try {
        const token = await db.ensureUserSessionToken(user.id);
        const res = await db.placeBetOrder({
          sessionToken: token,
          peleaId: pending.peleaId,
          color: pending.color,
          modalidad: selectedModalidad,
          monto: pending.monto
        });

        if (!res.ok) {
          const errDetail = res.json?.error?.message || 'Las apuestas para esta pelea se acaban de cerrar.';
          await sock.sendMessage(remoteJid, {
            text: `⛔ *No se pudo registrar la apuesta:*\n\n${errDetail}\n\nTu saldo no fue descontado.`
          });
          return;
        }

        const orden = res.json.data?.orden;
        const nuevoSaldo = res.json.data?.saldo;

        let estadoTexto = '';
        if (orden?.estado === 'cazada') {
          const rivalNombre = pending.color === 'rojo' ? pending.partidoVerde : pending.partidoRojo;
          estadoTexto = `🤝 *Cazada al 100% en firme* vs ${rivalNombre}`;
        } else if (orden?.estado === 'parcial') {
          estadoTexto = `⏳ *Cazada parcial:* $${orden.monto_cazado} en firme y $${orden.monto_pendiente} esperando rival en pizarra.`;
        } else {
          estadoTexto = `📋 *En Pizarra:* Buscando rival en tiempo real.`;
        }

        const modName = selectedModalidad === 'parejo' ? 'Parejo (1:1)' : selectedModalidad === 'doy80' ? 'Doy 80 (Favorito)' : 'Agarro 80 (Underdog)';
        const montoFormat = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(pending.monto);
        const saldoFormat = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(nuevoSaldo != null ? nuevoSaldo : (Number(user.saldo) - pending.monto));

        await sock.sendMessage(remoteJid, {
          text: `✅ *¡APUESTA REGISTRADA EXITOSAMENTE!* 🎯\n\n` +
                `🥊 *Pelea #${pending.numeroPelea}* (${pending.anillo === 2 ? 'Anillo 2' : 'Anillo 1'})\n` +
                `💰 *Tu Jugada:* ${montoFormat} al *${pending.color.toUpperCase()}* (${pending.partidoNombre})\n` +
                `⚖️ *Línea:* ${modName}\n` +
                `📊 *Estado:* ${estadoTexto}\n` +
                `💵 *Tu Saldo Restante:* ${saldoFormat}\n\n` +
                `👉 *Síguela en vivo:* https://genesispro.vip/palenque/live\n` +
                `¡Mucha suerte en el combate! 🐓🍀`
        });
        return;
      } catch (err) {
        console.error('[Error placing bet]:', err);
        await sock.sendMessage(remoteJid, {
          text: '⚠️ Ocurrió un inconveniente al conectar con el motor de apuestas. Tu saldo permanece intacto.'
        });
        return;
      }
    } else {
      await sock.sendMessage(remoteJid, {
        text: 'Por favor responde con el número de tu elección:\n\n1️⃣ *Parejo (1:1)*\n2️⃣ *Doy 80 (Favorito)*\n3️⃣ *Agarro 80 (Underdog)*\n\nO escribe *CANCELAR* si te equivocaste.'
      });
      return;
    }
  }

  // 7. Handle New Bet Placement (Direct 1-step or 2-step interactive)
  // Check for direct bets with modality: e.g. "rojo 200 parejo", "verde 500 doy 80", "100 rojo doy80"
  const directBetMatch = textBody.match(/^(?:voy\s+al\s+|voy\s+|apuesto\s+|juego\s+)?(rojo|verde)\s*[$]?\s*(\d{2,6})\s*(parejo|doy\s*80|doy80|agarro\s*80|agarro80)$/i) ||
                         textBody.match(/^[$]?\s*(\d{2,6})\s*(?:al\s+)?(rojo|verde)\s*(parejo|doy\s*80|doy80|agarro\s*80|agarro80)$/i);

  // Check for 2-step bets: e.g. "rojo 200", "verde 500", "200 al rojo", "voy 300 verde"
  const simpleBetMatch = !directBetMatch && (
    textBody.match(/^(?:voy\s+al\s+|voy\s+|apuesto\s+|juego\s+)?(rojo|verde)\s*[$]?\s*(\d{2,6})$/i) ||
    textBody.match(/^[$]?\s*(\d{2,6})\s*(?:al\s+)?(rojo|verde)$/i)
  );

  if (directBetMatch || simpleBetMatch) {
    let color = '';
    let monto = 0;
    let directModalidad = null;

    if (directBetMatch) {
      if (isNaN(directBetMatch[1])) {
        color = directBetMatch[1].toLowerCase();
        monto = Number(directBetMatch[2]);
      } else {
        monto = Number(directBetMatch[1]);
        color = directBetMatch[2].toLowerCase();
      }
      const rawMod = directBetMatch[3].toLowerCase().replace(/\s+/g, '');
      directModalidad = rawMod.includes('parejo') ? 'parejo' : rawMod.includes('doy') ? 'doy80' : 'agarro80';
    } else {
      if (isNaN(simpleBetMatch[1])) {
        color = simpleBetMatch[1].toLowerCase();
        monto = Number(simpleBetMatch[2]);
      } else {
        monto = Number(simpleBetMatch[1]);
        color = simpleBetMatch[2].toLowerCase();
      }
    }

    if (color && monto > 0) {
      // 1. Must be a registered user
      if (!user) {
        pendingRegistrationMap.set(rawPhone, { step: 'awaiting_name', timestamp: Date.now() });
        await sock.sendMessage(remoteJid, {
          text: `⚠️ *Aún no tienes cuenta registrada para apostar.*\n\n` +
                `👉 Escribe tu *Nombre completo* (ej. Juan Pérez) y te genero tu cuenta oficial con Folio y contraseña en 5 segundos para que juegues de inmediato:`
        });
        return;
      }

      // 2. Query open fight
      const pelea = await db.getOpenFight();
      if (!pelea) {
        await sock.sendMessage(remoteJid, {
          text: `⛔ *Apuestas Cerradas*\n\nEn este momento no hay peleas abiertas para apostar. Los gallos están en combate o en preparación.\n\nEn cuanto se abran apuestas para la siguiente pelea podrás jugar al instante.`
        });
        return;
      }

      // 3. Check user balance
      const saldoDisponible = Number(user.saldo) - Number(user.saldo_retenido || 0);
      if (saldoDisponible < monto) {
        const saldoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Math.max(0, saldoDisponible));
        const montoFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(monto);
        await sock.sendMessage(remoteJid, {
          text: `⚠️ *Saldo insuficiente*\n\nTienes *${saldoFmt}* disponible y tu jugada requiere *${montoFmt}*.\n\n` +
                `👉 Para recargar, transfiere a nuestra cuenta oficial y manda la foto de tu comprobante por aquí:`
        });
        return;
      }

      const partidoNombre = color === 'rojo' ? pelea.partido_rojo_nombre : pelea.partido_verde_nombre;

      // If direct mode with modality already specified: execute directly!
      if (directModalidad) {
        try {
          const token = await db.ensureUserSessionToken(user.id);
          const res = await db.placeBetOrder({
            sessionToken: token,
            peleaId: pelea.id,
            color,
            modalidad: directModalidad,
            monto
          });

          if (!res.ok) {
            const errDetail = res.json?.error?.message || 'Las apuestas para esta pelea se acaban de cerrar.';
            await sock.sendMessage(remoteJid, {
              text: `⛔ *No se pudo registrar la apuesta:*\n\n${errDetail}\n\nTu saldo no fue descontado.`
            });
            return;
          }

          const orden = res.json.data?.orden;
          const nuevoSaldo = res.json.data?.saldo;
          let estadoTexto = '';
          if (orden?.estado === 'cazada') {
            const rivalNombre = color === 'rojo' ? pelea.partido_verde_nombre : pelea.partido_rojo_nombre;
            estadoTexto = `🤝 *Cazada al 100% en firme* vs ${rivalNombre}`;
          } else if (orden?.estado === 'parcial') {
            estadoTexto = `⏳ *Cazada parcial:* $${orden.monto_cazado} en firme y $${orden.monto_pendiente} buscando rival.`;
          } else {
            estadoTexto = `📋 *En Pizarra:* Buscando rival en tiempo real.`;
          }

          const modName = directModalidad === 'parejo' ? 'Parejo (1:1)' : directModalidad === 'doy80' ? 'Doy 80 (Favorito)' : 'Agarro 80 (Underdog)';
          const montoFormat = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(monto);
          const saldoFormat = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(nuevoSaldo != null ? nuevoSaldo : (saldoDisponible - monto));

          await sock.sendMessage(remoteJid, {
            text: `✅ *¡APUESTA REGISTRADA EXITOSAMENTE!* 🎯\n\n` +
                  `🥊 *Pelea #${pelea.numero_pelea}* (${pelea.anillo_ruedo === 2 ? 'Anillo 2' : 'Anillo 1'})\n` +
                  `💰 *Tu Jugada:* ${montoFormat} al *${color.toUpperCase()}* (${partidoNombre})\n` +
                  `⚖️ *Línea:* ${modName}\n` +
                  `📊 *Estado:* ${estadoTexto}\n` +
                  `💵 *Tu Saldo Restante:* ${saldoFormat}\n\n` +
                  `👉 *Síguela en vivo:* https://genesispro.vip/palenque/live\n` +
                  `¡Mucha suerte en el combate! 🐓🍀`
          });
          return;
        } catch (err) {
          console.error('[Error direct bet]:', err);
          await sock.sendMessage(remoteJid, {
            text: '⚠️ Ocurrió un inconveniente al conectar con el motor de apuestas. Tu saldo permanece intacto.'
          });
          return;
        }
      }

      // Interactive 2-step bet: save pending bet and ask for modality
      pendingBetMap.set(rawPhone, {
        peleaId: pelea.id,
        numeroPelea: pelea.numero_pelea,
        anillo: pelea.anillo_ruedo,
        color,
        monto,
        partidoNombre,
        partidoRojo: pelea.partido_rojo_nombre,
        partidoVerde: pelea.partido_verde_nombre,
        timestamp: Date.now()
      });

      const montoFormat = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(monto);
      const saldoFormat = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(saldoDisponible);
      const ganaParejo = montoFormat;
      const ganaDoy80 = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Math.round(monto * 0.8));
      const ganaAgarro80 = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Math.round(monto * 1.25));

      await sock.sendMessage(remoteJid, {
        text: `🥊 *PELEA #${pelea.numero_pelea} — ${pelea.anillo_ruedo === 2 ? 'ANILLO 2' : 'ANILLO 1'}*\n` +
              `🔴 *Rojo:* ${pelea.partido_rojo_nombre}\n` +
              `🟢 *Verde:* ${pelea.partido_verde_nombre}\n\n` +
              `👤 *Apostador:* ${user.nombre} (Folio #${user.folio})\n` +
              `💰 *Tu Apuesta:* *${montoFormat}* al *${color.toUpperCase()}* (${partidoNombre})\n` +
              `💵 *Saldo disponible:* ${saldoFormat}\n\n` +
              `👉 *Elige tu modalidad para confirmar:*\n` +
              `1️⃣ *Parejo (1:1)* — Ganas ${ganaParejo}\n` +
              `2️⃣ *Doy 80 (Favorito)* — Ganas ${ganaDoy80}\n` +
              `3️⃣ *Agarro 80 (Underdog)* — Ganas ${ganaAgarro80}\n\n` +
              `❌ Escribe *CANCELAR* si te equivocaste.`
      });
      return;
    }
  }

  // 8. Handle Standard Text: Conversational Assistant via Gemini 2.5 Flash
  if (textBody) {
    try {
      await sock.sendPresenceUpdate('composing', remoteJid);
    } catch (_) {}

    const reply = await gemini.chatReply({
      userMessage: textBody,
      user,
      evento,
      liveEvent,
      proximoEvento,
      ultimoEvento
    });

    try {
      await sock.sendPresenceUpdate('paused', remoteJid);
    } catch (_) {}

    await sock.sendMessage(remoteJid, { text: reply });
  }
}

async function logoutSession() {
  if (sock) {
    try {
      await sock.logout();
    } catch (e) {}
  }
  if (fs.existsSync(AUTH_DIR)) {
    fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  }
  botState.status = 'disconnected';
  botState.qrDataUrl = null;
  botState.phoneNumber = null;
  setTimeout(startWhatsApp, 2000);
}

async function initiateVipTitularWelcome(phoneRaw, name = 'Sergio') {
  if (!sock) throw new Error('WhatsApp no está conectado');
  let clean = String(phoneRaw).replace(/\D/g, '');
  if (clean.length === 10) clean = '52' + clean;

  const phone10 = clean.slice(-10);
  const candidates = [
    `521${phone10}@s.whatsapp.net`,
    `52${phone10}@s.whatsapp.net`,
    `${clean}@s.whatsapp.net`
  ];

  let targetJid = `521${phone10}@s.whatsapp.net`;
  try {
    const verified = await sock.onWhatsApp(...candidates);
    const valid = verified?.find(v => v.exists);
    if (valid?.jid) targetJid = valid.jid;
  } catch (e) {
    console.warn('[initiateVipTitularWelcome onWhatsApp warn]:', e.message);
  }

  // Save in pendingRegistrationMap across multiple key variants
  const regObj = {
    step: 'confirm_name',
    proposedName: name,
    isVipTitular: true,
    targetJid,
    timestamp: Date.now()
  };

  pendingRegistrationMap.set(phone10, regObj);
  pendingRegistrationMap.set(clean, regObj);
  pendingRegistrationMap.set(targetJid, regObj);
  pendingRegistrationMap.set(targetJid.split('@')[0], regObj);
  savePendingRegistrations();

  const welcomeText =
    `👑 *DISTINGUIDO DON ${name.toUpperCase()}, SEA CORDIALMENTE BIENVENIDO A GENESISPRO PALENQUE.* 🐓\n\n` +
    `Le saluda la Asistencia Ejecutiva Oficial de GenesisPro.\n\n` +
    `Nos complace informarle que ha sido distinguido de manera exclusiva para incorporarse a nuestra selecta red como *SOCIO TITULAR VIP*.\n\n` +
    `En atención a su estatus preferencial y para brindarle el más alto nivel de confidencialidad, transmisiones en vivo continuas sin cortes y custodia directa de saldos:\n\n` +
    `¿Desea que en este momento aperturemos y configuremos formalmente su cuenta oficial y Folio exclusivo?\n\n` +
    `👉 *Para autorizar la creación inmediata de su cuenta, solo responda: SÍ*`;

  const sent = await sock.sendMessage(targetJid, { text: welcomeText });
  return { jid: targetJid, messageId: sent?.key?.id, phone: phone10 };
}

async function getGroupInviteCode(groupId = '120363414487198161@g.us') {
  if (!sock) throw new Error('WhatsApp no conectado');
  try {
    const code = await sock.groupInviteCode(groupId);
    return { success: true, code, url: `https://chat.whatsapp.com/${code}` };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

module.exports = {
  startWhatsApp,
  getBotState: () => ({ ...botState }),
  logoutSession,
  sendMessageToPhone,
  sendImageToPhone,
  sendMessageToGroup,
  getParticipatingGroups,
  getGroupInviteCode,
  joinGroupViaInvite,
  initiateVipTitularWelcome,
  notifyAdminDeposit,
  notifyWithdrawalToAdmins,
  generateQuickActionToken,
  CASHIER_ADMIN_TARGETS
};
