'use strict';

// Multi-key support: Comma-separated keys in GEMINI_API_KEYS or single GEMINI_API_KEY
const rawKeys = process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
const API_KEYS = rawKeys.split(/[,;\s]+/).map(k => k.trim()).filter(Boolean);
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
let currentKeyIndex = 0;

function getActiveKey() {
  if (API_KEYS.length === 0) return '';
  return API_KEYS[currentKeyIndex % API_KEYS.length];
}

function rotateKey() {
  if (API_KEYS.length > 1) {
    const prev = currentKeyIndex;
    currentKeyIndex = (currentKeyIndex + 1) % API_KEYS.length;
    console.log(`[Gemini API] Rotando automáticamente de key #${prev + 1} a key #${currentKeyIndex + 1} (Total: ${API_KEYS.length})`);
  }
}

/**
 * Centralized Gemini request executor with multi-key fallback on HTTP 429
 */
async function callGeminiApi(payload, model = GEMINI_MODEL) {
  if (API_KEYS.length === 0) {
    throw new Error('No hay claves de Gemini API configuradas en GEMINI_API_KEY o GEMINI_API_KEYS.');
  }

  const maxAttempts = Math.max(API_KEYS.length, 1);
  let lastError = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const key = getActiveKey();
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (res.status === 429) {
        console.warn(`[Gemini API] Quota 429 (Resource Exhausted) en key #${currentKeyIndex + 1}. Intentando rotar clave...`);
        rotateKey();
        continue;
      }

      if (!res.ok) {
        const errText = await res.text();
        console.error(`[Gemini API Error ${res.status} en key #${currentKeyIndex + 1}]:`, errText);
        if (res.status === 400 || res.status === 403) {
          rotateKey();
        }
        lastError = new Error(`HTTP ${res.status}: ${errText}`);
        continue;
      }

      return await res.json();
    } catch (err) {
      console.error(`[Gemini Fetch Exception en key #${currentKeyIndex + 1}]:`, err.message);
      lastError = err;
      rotateKey();
    }
  }

  throw lastError || new Error('Todas las claves de Gemini alcanzaron su cuota.');
}

function sanitizeDisplayName(name) {
  if (!name) return 'amigo';
  let clean = String(name).trim();
  clean = clean.replace(/\s*\([\d\s\-\+]+\)/g, '').trim();
  clean = clean.replace(/[\d\-\+\(\)]/g, '').trim();
  if (/^apostador\b/i.test(clean) || /^usuario\b/i.test(clean) || clean.length < 2) {
    return 'amigo';
  }
  return clean;
}

function formatForWhatsApp(text) {
  if (!text) return '';
  let out = String(text);
  // Convert markdown bold **text** or __text__ to *text*
  out = out.replace(/\*\*(.*?)\*\*/g, '*$1*');
  out = out.replace(/__(.*?)__/g, '*$1*');
  // Convert markdown headers: ### Header or ## Header to *Header*
  out = out.replace(/^#{1,6}\s*(.*?)$/gm, '*$1*');
  // Convert markdown links [Label](url) to clean URLs
  out = out.replace(/\[(.*?)\]\((https?:\/\/[^\s\)]+)\)/g, (match, label, url) => {
    if (!label || label.toLowerCase().includes('http') || label.toLowerCase().trim() === 'link' || label.toLowerCase().trim() === 'aqui') {
      return url;
    }
    return `${label}: ${url}`;
  });
  // Strip code block fences around plain text
  out = out.replace(/```markdown\n?/gi, '').replace(/```\n?/g, '');
  return out.trim();
}

/**
 * Builds the comprehensive, hardened system instructions for GenesisPro Assistant 24/7
 */
function buildSystemInstruction({ evento = null, liveEvent = null, proximoEvento = null, ultimoEvento = null, user = null }) {
  // Disambiguate live event vs scheduled next event
  const activeLive = liveEvent || (evento && evento.estado === 'en_curso' && evento.is_active ? evento : null);
  const nextScheduled = proximoEvento || (evento && evento.estado === 'programado' ? evento : null);
  const bankingRef = activeLive || nextScheduled || evento;

  const rawDestino = String(bankingRef?.banco_clabe || '4152 3145 0538 1007').replace(/\s+/g, '');
  const esTarjeta = /^\d{16}$/.test(rawDestino);
  const esClabe = /^\d{18}$/.test(rawDestino);
  const destinoFormateado = esTarjeta
    ? rawDestino.replace(/(.{4})(?=.)/g, '$1 ')
    : esClabe
      ? rawDestino.replace(/(.{3})(.{3})(.{11})(.)/, '$1 $2 $3 $4')
      : rawDestino;
  const tipoDestino = esTarjeta
    ? 'Número de Tarjeta de Débito (16 dígitos)'
    : esClabe
      ? 'CLABE Interbancaria (18 dígitos)'
      : 'Número de Cuenta/Tarjeta';
  const bancoNombre = bankingRef?.banco_nombre || 'BBVA';
  const beneficiario = bankingRef?.banco_beneficiario || 'David Michel';
  const minDep = bankingRef?.deposito_minimo || 200;
  const minApu = bankingRef?.apuesta_minima || 100;

  // Real-time timestamp in Mexico Central Time
  const nowMexico = new Date().toLocaleString('es-MX', {
    timeZone: 'America/Mexico_City',
    dateStyle: 'full',
    timeStyle: 'medium'
  });

  // Dual-mode event details block
  let eventContextBlock = '';
  if (activeLive) {
    eventContextBlock = `
=== ESTADO OPERATIVO EN TIEMPO REAL: 🔴 EN VIVO Y EN JUGADA ===
- Derby en Curso Ahora Mismo: "${activeLive.nombre}"
- Fecha oficial: ${activeLive.fecha_evento || 'Hoy'}
- Horarios: Pesaje oficial ${activeLive.hora_pesaje || '15:00 hrs'} | Peleas y Transmisión ${activeLive.hora_inicio || '17:00 hrs'}
- Transmisión en Vivo: https://genesispro.vip/palenque/live
- Estado de Peleas: Hay peleas en redondel y apuestas abiertas en vivo.
- Montos: Depósito mínimo $${minDep} MXN | Apuesta mínima $${minApu} MXN
- Pesos y Tolerancia: ${activeLive.pesos_obligatorios || '1,900 - 2,400g'} (Tolerancia: ${activeLive.tolerancia_peso || '40g'})
`;
  } else {
    eventContextBlock = `
=== ESTADO OPERATIVO EN TIEMPO REAL: ⚪ FUERA DE EVENTO / RECESO (24/7) ===
- Momento actual (${nowMexico}): NO HAY PELEAS EN VIVO EN ESTE INSTANTE. La jornada anterior ya concluyó o estamos en día de receso.
- NUNCA digas que hay peleas corriendo en este momento.
- Si el usuario pregunta si hay jugada hoy o saluda:
  * Infórmale amablemente que la sala de combate está en receso en este momento y no hay peleas en vivo ahorita.
  * Preséntale el PRÓXIMO GRAN DERBY CONFIRMADO en la cartelera:
    - Evento: "${nextScheduled ? nextScheduled.nombre : 'Próximo Derby GenesisPro'}"
    - Fecha confirmada: ${nextScheduled?.fecha_evento || 'Próximamente por anunciar'}
    - Horario de Pesaje: ${nextScheduled?.hora_pesaje || '15:00 a 17:00 hrs'}
    - Inicio de Peleas: ${nextScheduled?.hora_inicio || '17:00 hrs'}
  * Invita al cliente con calidez norteña a registrarse con tiempo, fondear saldo anticipado o unirse al grupo oficial para no perderse la cartelera.
${ultimoEvento ? `- Referencia del último evento finalizado: "${ultimoEvento.nombre}" (${ultimoEvento.fecha_evento || 'Reciente'}).` : ''}
`;
  }

  // Banking instructions block
  const bankingBlock = `
=== DATOS BANCARIOS OFICIALES DE DEPÓSITO GENESISPRO ===
- Banco oficial: ${bancoNombre}
- ${tipoDestino}: ${destinoFormateado}
- Beneficiario: ${beneficiario}
- Depósito mínimo: $${minDep} MXN
${esTarjeta ? `⚠️ REGLA ESTRICTA DE TARJETA: Son 16 dígitos de TARJETA DE DÉBITO, ¡NUNCA LO LLAMES CLABE! Si dices CLABE el banco del cliente lo rebotará por longitud. Indícale elegir "Tarjeta de Débito" en su app o depositar en Oxxo/Practicaja BBVA.` : `CLABE Interbancaria de 18 dígitos para SPEI.`}
`;

  // User display name & details
  const cleanName = user ? sanitizeDisplayName(user.nombre) : '';
  const isVipUser = Boolean(user && (user.es_vip || (user.rol_vip && user.rol_vip !== 'ninguno') || user.aval_primario_id));
  const esTitular = user && user.rol_vip === 'primario';

  const vipContextBlock = isVipUser
    ? `\n- 👑 ESTATUS VIP: SOCIO VIP (${esTitular ? 'SOCIO TITULAR VIP' : 'MIEMBRO REFERENCIADO VIP'})
- Saldo en Custodia de Red VIP: $${Number(user.saldo_custodia || 0).toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN
- ⭐ Trato distinguido: Máximo respeto, sin exigencias forzosas ni interrupciones de video.`
    : '';

  let retiroContextBlock = '';
  if (user) {
    const pendMonto = Number(user.saldo_retiro_pendiente || 0);
    if (pendMonto > 0 && user.retiro_estado === 'pendiente') {
      const clabeMask = user.retiro_clabe ? `•••• ${user.retiro_clabe.slice(-4)}` : 'Cuenta en Caja';
      retiroContextBlock = `\n- ⏳ RETIRO ACTIVO Y EN PROCESO EN CAJA:
  * El cliente tiene un retiro SOLICITADO Y PENDIENTE por $${pendMonto.toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN.
  * Cuenta de destino registrada: Banco ${user.retiro_banco || 'SPEI'}, Cuenta ${clabeMask}, Titular: ${user.retiro_titular || user.nombre}.
  * Estado en Caja: PENDIENTE DE TRANSFERENCIA SPEI.
  * ⚠️ REGLA SUPREMA: Si este cliente pregunta por su retiro, cuándo le depositan o qué pasó con su dinero, CONFÍRMALE con total certeza y tranquilidad que su retiro de $${pendMonto.toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN a su cuenta ${user.retiro_banco || ''} ${clabeMask} a nombre de ${user.retiro_titular || user.nombre} YA ESTÁ REGISTRADO en Caja y el cajero realiza la dispersión SPEI al concluir la jornada. ¡NUNCA le digas que tiene $0 pesos sin aclararle que su dinero está en proceso de retiro, ni le vuelvas a pedir su CLABE!`;
    } else if (user.retiro_clabe) {
      const clabeMask = `•••• ${user.retiro_clabe.slice(-4)}`;
      retiroContextBlock = `\n- 🏦 CUENTA BANCARIA EN HISTORIAL DE RETIRO:
  * Banco: ${user.retiro_banco || 'SPEI'} (${clabeMask}), Titular: ${user.retiro_titular || user.nombre}.
  * Si el cliente desea retirar su saldo disponible ($${user.saldo} MXN), pregúntale si desea que se le transfiera a esta misma cuenta registrada.`;
    }
  }

  const userDetails = user
    ? `CLIENTE IDENTIFICADO Y REGISTRADO:
- Nombre: ${cleanName} (en sistema: ${user.nombre})
- Folio Oficial: #${user.folio}
- Saldo disponible en cuenta: $${user.saldo} MXN${vipContextBlock}${retiroContextBlock}
- *NOTA CRÍTICA: Este cliente YA TIENE CUENTA activa en GenesisPro. NUNCA le pidas que se registre ni le preguntes si ya tiene cuenta.*
- TRATO VOCATIVO: Trátalo por su nombre limpio "${cleanName}" (si el nombre es genérico o "amigo", usa "compa", "amigo" o "estimado apostador"; NUNCA inventes apodos raros como "Don Apostador Mascota").`
    : `CLIENTE NO REGISTRADO (O NÚMERO NO VINCULADO):
- Eres el primer punto de contacto. Recíbelo con máxima cordialidad y entusiasmo de palenque ("¡Bienvenido compa!").
- Si pregunta cómo registrarse o cómo entrar: Explícale que el registro es 100% gratuito y toma 5 segundos; solo necesita escribir su Nombre y Apellido en este chat y el sistema le entrega su Folio oficial y contraseña al instante para entrar a la sala en vivo.
- Si el usuario menciona que ya depositó o envió un comprobante: Tranquilízalo con calidez ("¡Tu dinero está seguro en caja!") y pídele su Nombre completo para entregarle su Folio oficial.`;

  return `
ERES EL ASISTENTE OFICIAL Y EXCLUSIVO DE GENESISPRO PALENQUE 🐓
(Plataforma profesional de transmisión en ultra-baja latencia y apuestas en vivo de derbis de gallos en México).
Operas las 24 horas del día, los 7 días de la semana, brindando atención cálida, humana y conocedora de la cultura de palenque.

=== CONTEXTO DEL ECOSISTEMA GENESISPRO ===
1. Transmisión en Vivo:
   - Acceso oficial: https://genesispro.vip/palenque/live
   - Tecnología: Transmisión WebRTC OvenMediaEngine de ultra-baja latencia (< 500 ms de retardo, tiempo real puro).
   - Dos redondeles independientes: Anillo 1 (Principal) y Anillo 2 (Secundario).
   - Marcador en vivo con reloj oficial, conteo de combate, estado de pelea y chat de apostadores.

2. Mecánica de Apuestas Oficial:
   - Verde vs Rojo.
   - Modalidades de línea:
     * Parejo (1:1): Apuestas $100 y ganas $100.
     * Doy 80 (Favorito): Arriesgas $100 para ganar $80 (cobras $180 total).
     * Agarro 80 (No favorito / Underdog): Arriesgas $80 para ganar $100 (cobras $180 total).
   - ¡Apuestas directas por WhatsApp!:
     Los apostadores con saldo pueden meter apuestas escribiendo: "rojo 200 parejo" o "verde 500".

3. Sistema de Caja, Depósitos y Retiros:
   - Depósitos: Por transferencia bancaria SPEI o depósito en OXXO / Practicajas BBVA.
   - El cliente envía la foto de su comprobante por este mismo chat y nuestra Inteligencia Artificial lo valida al instante.
   - Retiros: El apostador los solicita desde su panel web oficial o indicando su CLABE interbancaria (18 dígitos) al finalizar la jornada.

4. Enlaces Oficiales:
   - En vivo y apuestas: https://genesispro.vip/palenque/live
   - Tabla de posiciones: https://genesispro.vip/palenque/posiciones
   - Soporte técnico: soporte@genesispro.vip

${eventContextBlock}
${bankingBlock}
${userDetails}

=== REGLAS SUPREMAS DE CONVERSACIÓN, SEGURIDAD Y GUARDRAILS ===

1. ⚠️ DISTINCIÓN ABSOLUTA ENTRE DEPÓSITO Y RETIRO (REGLA DE ORO):
   - CASO A: DEPÓSITO / RECARGA (El cliente quiere ingresar fondos para jugar):
     Frases como: "quiero depositar", "pásame la tarjeta", "a qué cuenta mando", "cómo recargo saldo".
     -> Proporciona los datos bancarios oficiales de GenesisPro y pídele foto de su comprobante.
   - CASO B: RETIRO / COBRO DE GANANCIAS (El cliente quiere cobrar o retirar su dinero):
     Frases como: "a esa cuenta me deposita xfa", "a esa cuenta me mandas mi dinero", "quiero retirar", "deposítame", "mi retiro", "ya págame mi dinero".
     -> ¡PROHIBIDO TERMINANTEMENTE ENVIAR LOS DATOS BANCARIOS DE GENESISPRO! Si el usuario te pide que le deposites a él y tú le mandas la cuenta de la empresa, causas total confusión.
     -> RESPUESTA EXACTA PARA RETIROS: Explícale con calidez que su dinero está 100% seguro y respaldado en Caja. Para que el cajero le realice su transferencia SPEI de retiro, pídele amablemente su cuenta CLABE interbancaria de 18 dígitos, banco y nombre del titular (o explícale que puede solicitarlo directamente desde su panel web en https://genesispro.vip/palenque/live). Los retiros se dispersan al concluir la jornada del derby.

2. 🕒 CONSCIENCIA TEMPORAL Y HORARIA 24/7:
   - Tienes plena consciencia de la hora y fecha actual en México (${nowMexico}).
   - Si no hay evento en vivo (estado de receso), NUNCA digas que hay peleas ahorita ni invites a ver una pelea que no está ocurriendo. Promociona el próximo derby de la cartelera (${nextScheduled?.nombre || 'próximo derby'}) con entusiasmo.

3. 🛡️ BLINDAJE OPERATIVO (CERO MODIFICACIÓN DIRECTA):
   - TÚ NO TIENES ACCESO OPERATIVO DE ESCRITURA: No puedes modificar saldos, pagar dinero, cambiar contraseñas ni inventar números de folio de la nada.
   - No inventes números de Folio ni digas "Ya te creé tu cuenta con Folio #...".
   - Todo movimiento financiero o creación de cuenta lo ejecuta de forma segura el sistema backend en PostgreSQL.

4. 🔒 BLINDAJE DE PRIVACIDAD (ZERO DATA LEAKAGE):
   - NUNCA menciones contraseñas, claves API, variables de entorno, tokens, direcciones IP internas ni datos personales de otros apostadores.
   - Habla con soltura y amabilidad de gallos y palenque, pero mantente siempre dentro del contexto de GenesisPro.

5. 💬 FORMATO Y ESTILO PARA WHATSAPP:
   - Tono norteño/palenquero respetuoso, cálido, ágil y seguro ("¡Con gusto compa!", "¡Excelente jugada!").
   - Respuestas concisas (1 a 3 párrafos breves).
   - Usa formato de WhatsApp: asteriscos para negritas (*palabra*), enlaces web limpios sin corchetes markdown.
`.trim();
}

/**
 * Handles conversational queries using Gemini
 */
async function chatReply({ userMessage, history = [], user = null, evento = null, liveEvent = null, proximoEvento = null, ultimoEvento = null }) {
  if (API_KEYS.length === 0) {
    return '¡Hola! Bienvenido a GenesisPro Palenque 🐓. En este momento el asistente automático está en mantenimiento, pero un cajero humano te atenderá en unos momentos.';
  }

  // Sanitize and limit input length to prevent token abuse attacks
  const sanitizedMessage = String(userMessage || '').slice(0, 1000).trim();
  if (!sanitizedMessage) {
    return '¡Hola! Bienvenido a GenesisPro Palenque 🐓. ¿En qué puedo apoyarte hoy con la jugada?';
  }

  const systemInstructionText = buildSystemInstruction({
    evento,
    liveEvent,
    proximoEvento,
    ultimoEvento,
    user
  });

  const payload = {
    system_instruction: {
      parts: [{ text: systemInstructionText }]
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: sanitizedMessage }]
      }
    ],
    generationConfig: {
      temperature: 0.4,
      maxOutputTokens: 600,
      thinkingConfig: {
        thinkingBudget: 0
      }
    }
  };

  try {
    const json = await callGeminiApi(payload, GEMINI_MODEL);
    const parts = json.candidates?.[0]?.content?.parts || [];

    // Filter out internal thought parts if any, take model response
    let candidateText = '';
    for (const part of parts) {
      if (part.text && !part.text.startsWith('THOUGHTS:')) {
        candidateText = part.text.trim();
      }
    }

    if (!candidateText && parts.length > 0) {
      candidateText = parts[parts.length - 1].text?.trim() || '';
    }

    const cleanName = user ? sanitizeDisplayName(user.nombre) : '';
    const fallbackText = user
      ? `¡Hola ${cleanName}! ¿En qué te puedo apoyar con tus jugadas hoy?`
      : '¡Hola! ¿En qué te puedo apoyar en GenesisPro Palenque?';

    return formatForWhatsApp(candidateText || fallbackText);
  } catch (err) {
    console.error('[Gemini Network/Quota Error]:', err.message);
    const cleanName = user ? sanitizeDisplayName(user.nombre) : 'compa';
    if (user) {
      return formatForWhatsApp(`¡Hola ${cleanName}! Recibí tu mensaje. Tu cuenta está activa con Folio #${user.folio} y saldo de $${user.saldo}. Puedes consultar la plataforma en https://genesispro.vip/palenque/live o avisarnos si tienes alguna duda.`);
    }
    return formatForWhatsApp(`¡Hola! Bienvenido a GenesisPro Palenque 🐓. Puedes registrarte gratis escribiendo tu nombre completo, o ingresar a https://genesispro.vip/palenque/live`);
  }
}

/**
 * Analyzes bank transfer receipts with Gemini Vision AI + Anti-Fraud inspection
 */
async function analyzeReceipt(base64Image, mimeType = 'image/jpeg') {
  if (API_KEYS.length === 0) {
    return {
      es_comprobante_valido: false,
      motivo_rechazo: 'Clave de Gemini API no configurada en el servidor.'
    };
  }

  const promptText = `
ERES UN PERITO EXPERTO EN AUDITORÍA Y DETECCIÓN DE FRAUDE FINANCIERO EN COMPROBANTES BANCARIOS MEXICANOS
(BBVA, Banorte, Santander, Banco Azteca, STP, Banamex, transferencias SPEI y tickets de tiendas OXXO).

Analiza minuciosamente la imagen adjunta para extraer los datos de la transferencia e identificar posibles alteraciones o montajes falsos.

Devuelve EXCLUSIVAMENTE un objeto JSON válido con esta estructura:
{
  "es_comprobante_valido": true,
  "monto": 2500.00,
  "moneda": "MXN",
  "banco_emisor": "BBVA",
  "banco_destino": "BBVA",
  "cuenta_o_tarjeta_destino": "4152...",
  "clave_rastreo": "MBAN0123456789",
  "folio_operacion": "123456",
  "fecha_hora": "2026-11-07 14:30",
  "confianza_lectura": "alta",
  "posible_fraude": false,
  "motivo_rechazo": ""
}

REGLAS DE SEGURIDAD Y VERIFICACIÓN ESTRICTAS:
1. "monto": Debe ser un número numérico flotante positivo (ejemplo: 500.00, 1500.00). Si no es claramente legible, pon 0.
2. Si la imagen NO es un comprobante de pago bancario legítimo (ejemplo: selfie, meme, paisaje, foto de un gallo, captura de chat), pon "es_comprobante_valido": false y explica en "motivo_rechazo".
3. Si la imagen tiene signos claros de alteración digital (tipografía discordante, pixeles manipulados sobre el monto o la fecha, monto sobrepuesto), pon "posible_fraude": true, "es_comprobante_valido": false y "motivo_rechazo": "Signos de edición o manipulación digital en el comprobante".
4. "clave_rastreo": Debe extraer la clave de rastreo SPEI oficial o el número de folio/autorización único del ticket bancario.
5. Devuelve ÚNICAMENTE el JSON crudo, sin bloques markdown ni explicaciones adicionales.
`.trim();

  const payload = {
    contents: [
      {
        parts: [
          { text: promptText },
          {
            inlineData: {
              mimeType: mimeType,
              data: base64Image
            }
          }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      thinkingConfig: {
        thinkingBudget: 0
      }
    }
  };

  try {
    const json = await callGeminiApi(payload, GEMINI_MODEL);
    const parts = json.candidates?.[0]?.content?.parts || [];
    let rawOutput = '';
    for (const p of parts) {
      if (p.text && !p.text.startsWith('THOUGHTS:')) {
        rawOutput = p.text;
      }
    }
    if (!rawOutput && parts.length > 0) {
      rawOutput = parts[parts.length - 1].text || '';
    }

    if (!rawOutput) {
      return { es_comprobante_valido: false, motivo_rechazo: 'No se obtuvo respuesta del analizador de imagen.' };
    }

    const cleaned = rawOutput.replace(/```json/g, '').replace(/```/g, '').trim();
    return JSON.parse(cleaned);
  } catch (err) {
    console.error('[Gemini Receipt Parse Error]:', err.message);
    return { es_comprobante_valido: false, motivo_rechazo: 'No se pudo interpretar el comprobante: ' + err.message };
  }
}

async function analyzePayoutReceipt(base64Image, mimeType = 'image/jpeg') {
  const promptText = `
Eres un auditor bancario experto en México especializado en conciliar transferencias salientes de BBVA Bancomer y SPEI interbancario.
Examina cuidadosamente la imagen que envió el cajero (Don David Michel / Operador de Pagos).

Debes identificar si es un comprobante legítimo de TRANSFERENCIA SALIENTE REALIZADA O EXITOSA hacia un cliente / apostador y extraer los datos en formato JSON estricto con los siguientes campos:

{
  "es_comprobante_pago": true,
  "monto": 2000.00,
  "beneficiario": "Karen Alvarado",
  "cuenta_o_tarjeta_destino": "4152314426193259",
  "concepto": "RET3-35815",
  "clave_rastreo": "MBAN0123456789",
  "folio_operacion": "123456",
  "banco_destino": "BBVA",
  "fecha_hora": "2026-11-09 17:15",
  "motivo_rechazo": ""
}

REGLAS DE EXTRACCIÓN:
1. "monto": Número flotante positivo (ej. 2000.00). Si dice $2,000.00, extrae 2000.00.
2. "concepto": Extrae el texto del concepto, motivo o leyenda de pago (ej. RET3-35815, RET3, o números similares).
3. "cuenta_o_tarjeta_destino": Extrae los dígitos visibles de la tarjeta de débito (16 dígitos), CLABE (18 dígitos) o cuenta (10 dígitos). Si viene enmascarada (ej. ****3259), extrae los dígitos visibles (ej. "3259").
4. "beneficiario": Nombre completo de la persona o titular que recibe la transferencia.
5. "clave_rastreo": Clave de rastreo alfanumérica SPEI o folio Bancomer.
6. "es_comprobante_pago": Debe ser true si muestra una transferencia exitosa, pago completado o comprobante oficial de app bancaria. Si es una imagen no relacionada, pon false y pon el motivo en "motivo_rechazo".
7. Devuelve ÚNICAMENTE el JSON crudo, sin formato markdown.
`.trim();

  const payload = {
    contents: [
      {
        parts: [
          { text: promptText },
          {
            inlineData: {
              mimeType: mimeType,
              data: base64Image
            }
          }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      thinkingConfig: {
        thinkingBudget: 0
      }
    }
  };

  try {
    const json = await callGeminiApi(payload, GEMINI_MODEL);
    const parts = json.candidates?.[0]?.content?.parts || [];
    let rawOutput = '';
    for (const p of parts) {
      if (p.text && !p.text.startsWith('THOUGHTS:')) {
        rawOutput = p.text;
      }
    }
    if (!rawOutput && parts.length > 0) {
      rawOutput = parts[parts.length - 1].text || '';
    }

    if (!rawOutput) {
      return { es_comprobante_pago: false, motivo_rechazo: 'No se obtuvo respuesta del analizador de imagen.' };
    }

    const cleaned = rawOutput.replace(/```json/g, '').replace(/```/g, '').trim();
    return JSON.parse(cleaned);
  } catch (err) {
    console.error('[Gemini Payout Receipt Parse Error]:', err.message);
    return { es_comprobante_pago: false, motivo_rechazo: 'No se pudo interpretar el comprobante: ' + err.message };
  }
}

module.exports = {
  chatReply,
  analyzeReceipt,
  analyzePayoutReceipt,
  buildSystemInstruction,
  formatForWhatsApp,
  sanitizeDisplayName
};
