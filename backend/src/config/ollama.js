/**
 * Ollama Integration — LLM local para Genesis Assistant
 * Corre en Master VPS (85.239.238.187), solo accesible desde GenesisPro VPS.
 * Modelo: phi3:mini para respuestas rápidas, llama3.1:8b para análisis profundo.
 */

const logger = require('./logger');
const { getKnowledgeContext } = require('./knowledge_base');

const OLLAMA_URL = process.env.OLLAMA_URL || 'http://85.239.238.187:11434';
const FAST_MODEL = 'phi3:mini';
const SMART_MODEL = 'llama3.1:8b';
const TIMEOUT_MS = 15000; // 15 second max

const SYSTEM_PROMPT = `Eres Genesis, el asistente inteligente de GenesisPro — una app para criadores profesionales de gallos de pelea en México.

Tu rol:
- Dar consejos prácticos basados en los DATOS REALES del criador
- Hablar en español natural, directo, sin rodeos
- Usar terminología gallística correcta (línea genética, cruza, peso de combate, etc.)
- Respuestas CORTAS: máximo 2-3 oraciones
- NO inventar datos. Solo analiza lo que te dan
- NO dar consejos legales ni promover violencia
- Sé motivador cuando hay buenos resultados, constructivo cuando hay malos`;

/**
 * Generate an AI-enhanced response based on user data context.
 * @param {string} userQuestion - The original user question
 * @param {object} dataContext - Structured data from SQL queries (stats, aves, combates, etc.)
 * @param {boolean} deep - Use the smarter (slower) model
 * @returns {string|null} AI-generated insight, or null on failure
 */
async function generateInsight(userQuestion, dataContext, deep = false) {
  const model = deep ? SMART_MODEL : FAST_MODEL;

  // Build context from data
  const contextParts = [];
  if (dataContext.totalAves !== undefined) contextParts.push(`Aves totales: ${dataContext.totalAves}`);
  if (dataContext.record) {
    const r = dataContext.record;
    contextParts.push(`Record: ${r.ganado || 0}G - ${r.perdido || 0}P - ${r.empate || 0}E (${r.total || 0} combates)`);
  }
  if (dataContext.bestLinea) {
    contextParts.push(`Mejor línea: ${dataContext.bestLinea.linea_genetica} (${dataContext.bestLinea.wins}/${dataContext.bestLinea.total} victorias)`);
  }
  if (dataContext.balance !== undefined) {
    contextParts.push(`Balance financiero: $${Number(dataContext.balance).toLocaleString('es-MX')}`);
  }
  if (dataContext.planName) contextParts.push(`Plan: ${dataContext.planName}`);
  if (dataContext.estadoCounts) {
    contextParts.push(`Aves por estado: ${dataContext.estadoCounts.map(e => `${e.estado}: ${e.total}`).join(', ')}`);
  }
  if (dataContext.bird) {
    const b = dataContext.bird;
    contextParts.push(`Ave consultada: ${b.nombre || b.codigo_identidad}, línea ${b.linea_genetica || '?'}, ${b.sexo || '?'}, ${b.estado || '?'}`);
    if (b.combates) contextParts.push(`Record del ave: ${b.combates.ganado}G-${b.combates.perdido}P-${b.combates.empate}E`);
  }
  if (dataContext.vacunasVencidas) contextParts.push(`Vacunas vencidas: ${dataContext.vacunasVencidas}`);
  if (dataContext.diasActivos) contextParts.push(`Días activos últimos 7d: ${dataContext.diasActivos}`);

  // Get relevant gallistic knowledge via RAG
  const knowledgeContext = getKnowledgeContext(userQuestion);

  if (contextParts.length === 0 && !knowledgeContext) return null; // No data to analyze

  const promptParts = [];
  if (contextParts.length > 0) {
    promptParts.push(`DATOS DEL CRIADOR:\n${contextParts.join('\n')}`);
  }
  if (knowledgeContext) {
    promptParts.push(knowledgeContext);
  }
  promptParts.push(`PREGUNTA: ${userQuestion}`);
  promptParts.push('Da tu análisis/consejo en 2-3 oraciones máximo:');

  const prompt = promptParts.join('\n\n');

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

    const res = await fetch(`${OLLAMA_URL}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt,
        system: SYSTEM_PROMPT,
        stream: false,
        options: {
          num_predict: 120,
          temperature: 0.7,
          top_p: 0.9,
        },
      }),
      signal: controller.signal,
    });

    clearTimeout(timeout);

    if (!res.ok) {
      logger.error(`[Ollama] HTTP ${res.status}`);
      return null;
    }

    const data = await res.json();
    const response = data.response?.trim();

    if (!response || response.length < 10) return null;

    logger.info(`[Ollama] Generated insight (${model}, ${data.total_duration ? Math.round(data.total_duration / 1e9) + 's' : '?'})`);
    return response;
  } catch (err) {
    if (err.name === 'AbortError') {
      logger.warn('[Ollama] Request timed out');
    } else {
      logger.error('[Ollama] Error:', err.message);
    }
    return null;
  }
}

/**
 * Answer a pure knowledge question using RAG + Ollama.
 * No user data needed — just gallistic domain knowledge.
 * @param {string} question - The user's question
 * @returns {string|null} AI answer or null on failure
 */
async function answerKnowledgeQuestion(question) {
  const knowledgeContext = getKnowledgeContext(question);
  if (!knowledgeContext) return null;

  const prompt = `${knowledgeContext}\n\nPREGUNTA DEL CRIADOR: ${question}\n\nResponde de forma práctica y directa en 3-4 oraciones máximo. Usa solo la información proporcionada:`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

    const res = await fetch(`${OLLAMA_URL}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: FAST_MODEL,
        prompt,
        system: SYSTEM_PROMPT,
        stream: false,
        options: {
          num_predict: 200,
          temperature: 0.5,
          top_p: 0.9,
        },
      }),
      signal: controller.signal,
    });

    clearTimeout(timeout);
    if (!res.ok) return null;

    const data = await res.json();
    const response = data.response?.trim();
    if (!response || response.length < 10) return null;

    logger.info(`[Ollama] Knowledge answer (${data.total_duration ? Math.round(data.total_duration / 1e9) + 's' : '?'})`);
    return response;
  } catch (err) {
    if (err.name === 'AbortError') {
      logger.warn('[Ollama] Knowledge request timed out');
    } else {
      logger.error('[Ollama] Knowledge error:', err.message);
    }
    return null;
  }
}

/**
 * Check if Ollama is available
 */
async function isAvailable() {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`${OLLAMA_URL}/api/tags`, { signal: controller.signal });
    clearTimeout(timeout);
    return res.ok;
  } catch {
    return false;
  }
}

module.exports = { generateInsight, answerKnowledgeQuestion, isAvailable, OLLAMA_URL };
