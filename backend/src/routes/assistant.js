/**
 * Smart Query Assistant
 * Parses user messages via keyword matching and runs scoped DB queries.
 * No external AI API — all logic is pattern matching + SQL.
 */

const express = require('express');
const router = express.Router();
const db = require('../config/database');
const logger = require('../config/logger');
const { authenticateJWT } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/errorHandler');
const { getUserAlerts, markAlertRead } = require('../cron/smartAlerts');
const { generateInsight, answerKnowledgeQuestion } = require('../config/ollama');
const { searchKnowledge } = require('../config/knowledge_base');

// ─── Intent Detection ───────────────────────────────────────────────

const INTENT_KEYWORDS = {
  genealogy: ['hijos', 'crias', 'descendencia', 'nietos', 'cruzas', 'padre', 'madre', 'genealogia', 'arbol', 'familia'],
  stats: ['estadistica', 'stats', 'record', 'rendimiento', 'linea ganadora', 'linea perdedora', 'mejor linea', 'peor linea'],
  health: ['vacuna', 'salud', 'tratamiento', 'desparasit', 'veterinar', 'consulta', 'enferm'],
  plan: ['plan', 'suscripcion', 'limite', 'cuantas aves puedo', 'fotos', 'premium', 'pro'],
  combates: ['combate', 'pelea', 'fight', 'resultado', 'ganado', 'perdido'],
  finances: ['finanza', 'gasto', 'ingreso', 'dinero', 'costo', 'transaccion'],
  summary: ['resumen', 'informe', 'reporte', 'general', 'todo'],
  help: ['ayuda', 'help', 'que puedes', 'como funciona'],
  alimentacion: ['alimentacion', 'formula', 'dieta', 'comida', 'nutricion'],
  bird_search: ['buscar', 'encontrar', 'donde esta'],
  actividad: ['actividad', 'uso', 'que he hecho', 'historial', 'reporte de uso', 'informe de uso'],
  greeting: ['hola', 'buenos dias', 'buenas tardes', 'buenas noches', 'hey', 'que tal', 'como estas'],
  knowledge: [
    'que es', 'que son', 'como se', 'para que sirve', 'diferencia entre',
    'kelso', 'hatch', 'sweater', 'roundhead', 'albany', 'claret', 'asil', 'shamo',
    'consanguinidad', 'linebreeding', 'outcross', 'cruza genetica',
    'newcastle', 'viruela aviar', 'coccidiosis', 'coriza', 'micoplasmosis',
    'calendario vacunacion', 'desparasitar',
    'entrenamiento', 'sparring', 'punto de pelea', 'peso combate',
    'derby', 'octerola', 'compromiso', 'hack fight', 'corretaje',
    'consejo', 'error comun', 'regla de oro', 'tip de cria',
    'alimentar', 'formula alimentacion', 'suplemento', 'vitamina b12',
    'linea genetica', 'raza de gallo',
  ],
};

function detectIntent(message) {
  const lower = message.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const lowerOriginal = message.toLowerCase();

  for (const [intent, keywords] of Object.entries(INTENT_KEYWORDS)) {
    for (const kw of keywords) {
      const kwNorm = kw.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (lower.includes(kwNorm)) {
        // Extract search term: remove the matched keyword and common filler words
        let searchTerm = lowerOriginal
          .replace(new RegExp(kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '')
          .replace(/\b(de|del|la|el|los|las|mi|mis|un|una|que|es|tiene|como|esta|para|por|con|en|al|a)\b/gi, '')
          .trim();
        return { intent, searchTerm };
      }
    }
  }

  // Default: try as bird search
  return { intent: 'bird_search', searchTerm: lowerOriginal.trim() };
}

// ─── Personality Layer ──────────────────────────────────────────────

const TIPS = [
  'Registra el peso antes de cada combate. La diferencia de gramos puede marcar la victoria.',
  'Usa las fórmulas de alimentación para estandarizar la dieta entre aves de la misma línea.',
  'Desde la sección Genealogía puedes ver qué cruzas dan mejores resultados.',
  'Las vacunas vencidas bajan el rendimiento. Revisa el módulo de Salud regularmente.',
  'Puedes asignar zonas y sub-zonas a tus aves para organizarlas mejor en la gallera.',
  'Toma fotos de tus aves desde la app — ayuda a identificarlas y llevar historial visual.',
  'La línea genética con mejor porcentaje de victorias es la que deberías reproducir más.',
  'Registra cada combate, aunque sea derrota. Los datos completos dan mejores estadísticas.',
  'En el calendario puedes ver todas tus actividades programadas en un solo lugar.',
  'Marca las aves dadas de baja con motivo. Te ayuda a analizar patrones después.',
  'El anillo metálico es la forma más confiable de identificar un ave. Regístralo siempre.',
  'Revisa tu resumen semanal cada lunes para ver cómo va tu gallera.',
];

function getRandomTip() {
  return TIPS[Math.floor(Math.random() * TIPS.length)];
}

function getTimeGreeting() {
  const hour = new Date().getHours();
  if (hour < 6) return 'Buenas madrugadas';
  if (hour < 12) return 'Buenos días';
  if (hour < 19) return 'Buenas tardes';
  return 'Buenas noches';
}

// Add smart commentary to responses based on data
function addInsight(data) {
  if (!data || !data.type) return data;

  const insights = [];

  if (data.type === 'stats' && data.items) {
    const { record, bestLinea, totalAves } = data.items;
    if (record && record.total > 0) {
      const winPct = Math.round((record.ganado / record.total) * 100);
      if (winPct >= 70) insights.push(`Excelente rendimiento — ${winPct}% de victorias.`);
      else if (winPct >= 50) insights.push(`Buen balance con ${winPct}% de victorias.`);
      else if (winPct < 40 && record.total >= 5) insights.push(`${winPct}% de victorias. Revisa preparación o líneas genéticas.`);
    }
    if (bestLinea && parseInt(bestLinea.wins) > 0) {
      const pct = Math.round((parseInt(bestLinea.wins) / parseInt(bestLinea.total)) * 100);
      if (pct >= 75) insights.push(`Tu línea ${bestLinea.linea_genetica} es oro puro — ${pct}% victorias.`);
    }
    if (totalAves === 0) insights.push('Aún no tienes aves registradas. Empieza agregando tu primer gallo.');
  }

  if (data.type === 'combates' && data.record) {
    const { ganado, perdido, total } = data.record;
    if (total >= 3 && ganado > perdido * 2) insights.push('Vas con racha ganadora. Sigue así.');
    if (total >= 3 && perdido > ganado * 2) insights.push('Racha complicada. Revisa la preparación.');
  }

  if (data.type === 'health') {
    const vCount = data.items?.vacunas?.length || 0;
    const tCount = data.items?.tratamientos?.length || 0;
    if (vCount === 0 && tCount === 0) {
      insights.push('Todo limpio en salud. Mantén el registro al día.');
    }
  }

  if (data.type === 'summary' && data.items) {
    const { totalAves, record } = data.items;
    if (totalAves > 0 && record?.total === 0) {
      insights.push('Tienes aves registradas pero sin combates aún. Registra tus peleas para ver estadísticas.');
    }
  }

  if (data.type === 'bird_card' && data.items?.[0]) {
    const bird = data.items[0];
    if (bird.combates?.total > 0) {
      const winPct = Math.round((bird.combates.ganado / bird.combates.total) * 100);
      if (winPct >= 80) insights.push(`Guerrero probado — ${winPct}% de victorias.`);
      else if (winPct === 0 && bird.combates.total >= 2) insights.push('Sin victorias aún. Considera evaluar su preparación.');
    }
    if (bird.estado === 'activo' && !bird.anillo_metalico) {
      insights.push('Sin anillo metálico registrado. Te recomiendo agregarlo para identificación segura.');
    }
  }

  // Append insights to content
  if (insights.length > 0) {
    data.content = (data.content || '') + '\n\n💡 ' + insights.join('\n💡 ');
  }

  // Add a tip occasionally (30% chance)
  if (Math.random() < 0.3) {
    data.content = (data.content || '') + '\n\n📌 Tip: ' + getRandomTip();
  }

  return data;
}

// ─── Helpers ─────────────────────────────────────────────────────────

function formatWeight(grams) {
  if (!grams) return 'N/A';
  return `${Number(grams).toLocaleString('es-MX')}g`;
}

function calcAge(fechaNacimiento) {
  if (!fechaNacimiento) return null;
  const birth = new Date(fechaNacimiento);
  const now = new Date();
  const months = (now.getFullYear() - birth.getFullYear()) * 12 + (now.getMonth() - birth.getMonth());
  if (months < 1) return 'Menos de 1 mes';
  if (months < 12) return `${months} meses`;
  const years = Math.floor(months / 12);
  const rem = months % 12;
  return rem > 0 ? `${years} año${years > 1 ? 's' : ''} y ${rem} mes${rem > 1 ? 'es' : ''}` : `${years} año${years > 1 ? 's' : ''}`;
}

async function getBirdCombatesRecord(birdId) {
  const { rows } = await db.query(
    `SELECT resultado, COUNT(*)::int as total
     FROM combates WHERE macho_id = $1 AND deleted_at IS NULL
     GROUP BY resultado`,
    [birdId]
  );
  const record = { ganado: 0, perdido: 0, empate: 0, tabla: 0, total: 0 };
  for (const r of rows) {
    if (record.hasOwnProperty(r.resultado)) record[r.resultado] = r.total;
    record.total += r.total;
  }
  return record;
}

function formatBirdCard(bird, record) {
  return {
    id: bird.id,
    nombre: bird.codigo_identidad,
    codigo_identidad: bird.codigo_identidad,
    linea_genetica: bird.linea_genetica,
    sexo: bird.sexo,
    peso: formatWeight(bird.peso_actual),
    estado: bird.estado,
    color: bird.color,
    edad: calcAge(bird.fecha_nacimiento),
    anillo_metalico: bird.anillo_metalico,
    anillo_color: bird.anillo_color,
    anillo_codigo: bird.anillo_codigo,
    anillo_pata: bird.anillo_pata,
    criadero_origen: bird.criadero_origen,
    combates: record,
  };
}

// ─── Intent Handlers ─────────────────────────────────────────────────

async function handleBirdSearch(userId, searchTerm) {
  if (!searchTerm || searchTerm.length < 1) {
    return {
      type: 'not_found',
      title: 'Búsqueda de aves',
      content: 'Dime el nombre, código o anillo del ave que buscas.',
      suggestions: ['Buscar Cenizo', 'Mis aves activas', 'Resumen general'],
    };
  }

  const pattern = `%${searchTerm}%`;
  const { rows } = await db.query(
    `SELECT * FROM aves
     WHERE usuario_id = $1 AND deleted_at IS NULL
       AND (codigo_identidad ILIKE $2 OR anillo_metalico ILIKE $2
            OR anillo_codigo ILIKE $2 OR linea_genetica ILIKE $2 OR color ILIKE $2)
     ORDER BY codigo_identidad ASC LIMIT 10`,
    [userId, pattern]
  );

  if (rows.length === 0) {
    return {
      type: 'not_found',
      title: 'Sin resultados',
      content: `No encontré aves que coincidan con "${searchTerm}".`,
      suggestions: ['Mis aves activas', 'Estadísticas', 'Ayuda'],
    };
  }

  if (rows.length === 1) {
    const bird = rows[0];
    const record = await getBirdCombatesRecord(bird.id);
    return {
      type: 'bird_card',
      title: bird.codigo_identidad,
      content: `Encontré a ${bird.codigo_identidad}.`,
      items: [formatBirdCard(bird, record)],
      suggestions: [
        `Hijos de ${bird.codigo_identidad}`,
        `Combates de ${bird.codigo_identidad}`,
        `Salud de ${bird.codigo_identidad}`,
      ],
    };
  }

  const items = [];
  for (const bird of rows) {
    const record = await getBirdCombatesRecord(bird.id);
    items.push(formatBirdCard(bird, record));
  }

  return {
    type: 'bird_list',
    title: `${rows.length} aves encontradas`,
    content: `Encontré ${rows.length} aves que coinciden con "${searchTerm}".`,
    items,
    suggestions: ['Estadísticas', 'Resumen general'],
  };
}

async function handleGenealogy(userId, searchTerm) {
  if (!searchTerm || searchTerm.length < 1) {
    return {
      type: 'not_found',
      title: 'Genealogía',
      content: 'Dime el nombre del ave para consultar su genealogía. Ejemplo: "Hijos de Cenizo"',
      suggestions: ['Hijos de ...', 'Cruzas de ...', 'Árbol de ...'],
    };
  }

  // Find the bird first
  const pattern = `%${searchTerm}%`;
  const { rows: birds } = await db.query(
    `SELECT * FROM aves WHERE usuario_id = $1 AND deleted_at IS NULL
     AND (codigo_identidad ILIKE $2 OR linea_genetica ILIKE $2) LIMIT 1`,
    [userId, pattern]
  );

  if (birds.length === 0) {
    return {
      type: 'not_found',
      title: 'Ave no encontrada',
      content: `No encontré un ave llamada "${searchTerm}".`,
      suggestions: ['Buscar ave', 'Mis aves activas'],
    };
  }

  const bird = birds[0];
  const birdName = bird.codigo_identidad;

  // Get children
  const { rows: children } = await db.query(
    `SELECT * FROM aves WHERE usuario_id = $1 AND deleted_at IS NULL
     AND (padre_id = $2 OR madre_id = $2) ORDER BY fecha_nacimiento DESC`,
    [userId, bird.id]
  );

  // Get parents
  let padre = null;
  let madre = null;
  if (bird.padre_id) {
    const { rows } = await db.query('SELECT id, codigo_identidad, linea_genetica FROM aves WHERE id = $1 AND usuario_id = $2', [bird.padre_id, userId]);
    if (rows[0]) padre = { ...rows[0], nombre: rows[0].codigo_identidad };
  }
  if (bird.madre_id) {
    const { rows } = await db.query('SELECT id, codigo_identidad, linea_genetica FROM aves WHERE id = $1 AND usuario_id = $2', [bird.madre_id, userId]);
    if (rows[0]) madre = { ...rows[0], nombre: rows[0].codigo_identidad };
  }

  // Get grandchildren
  const childIds = children.map(c => c.id);
  let grandchildren = [];
  if (childIds.length > 0) {
    const { rows } = await db.query(
      `SELECT a.id FROM aves a
       WHERE a.usuario_id = $1 AND a.deleted_at IS NULL
         AND (a.padre_id = ANY($2) OR a.madre_id = ANY($2))`,
      [userId, childIds]
    );
    grandchildren = rows;
  }

  // Get unique mates (cruzas)
  const { rows: mates } = await db.query(
    `SELECT DISTINCT ON (mate.id) mate.id, mate.codigo_identidad, mate.linea_genetica, mate.sexo,
       COUNT(*) OVER (PARTITION BY mate.id) as crias_juntos
     FROM aves cria
     JOIN aves mate ON (
       (cria.padre_id = $2 AND cria.madre_id = mate.id) OR
       (cria.madre_id = $2 AND cria.padre_id = mate.id)
     )
     WHERE cria.usuario_id = $1 AND cria.deleted_at IS NULL AND mate.usuario_id = $1
     ORDER BY mate.id`,
    [userId, bird.id]
  );

  const items = children.map(c => ({
    id: c.id,
    nombre: c.codigo_identidad,
    codigo_identidad: c.codigo_identidad,
    sexo: c.sexo,
    linea_genetica: c.linea_genetica,
    estado: c.estado,
    edad: calcAge(c.fecha_nacimiento),
  }));

  const parts = [];
  if (padre) parts.push(`Padre: ${padre.codigo_identidad}`);
  if (madre) parts.push(`Madre: ${madre.codigo_identidad}`);
  parts.push(`${children.length} hijo${children.length !== 1 ? 's' : ''} directos`);
  if (grandchildren.length > 0) parts.push(`${grandchildren.length} nieto${grandchildren.length !== 1 ? 's' : ''}`);
  if (mates.length > 0) parts.push(`Cruzado con ${mates.length} ave${mates.length !== 1 ? 's' : ''}`);

  return {
    type: 'bird_list',
    title: `Genealogía de ${birdName}`,
    content: parts.join(' | '),
    items,
    parents: { padre, madre },
    grandchildren_count: grandchildren.length,
    mates: mates.map(m => ({
      id: m.id,
      nombre: m.codigo_identidad,
      linea_genetica: m.linea_genetica,
      crias_juntos: m.crias_juntos,
    })),
    suggestions: [
      `Buscar ${birdName}`,
      `Combates de ${birdName}`,
      'Estadísticas',
    ],
  };
}

async function handleStats(userId) {
  // Aves by estado
  const { rows: estadoCounts } = await db.query(
    `SELECT estado, COUNT(*)::int as total FROM aves
     WHERE usuario_id = $1 AND deleted_at IS NULL GROUP BY estado ORDER BY total DESC`,
    [userId]
  );

  const totalAves = estadoCounts.reduce((sum, r) => sum + r.total, 0);

  // Overall combates record
  const { rows: combateRecord } = await db.query(
    `SELECT c.resultado, COUNT(*)::int as total FROM combates c
     JOIN aves a ON c.macho_id = a.id
     WHERE a.usuario_id = $1 AND c.deleted_at IS NULL
     GROUP BY c.resultado`,
    [userId]
  );
  const record = { ganado: 0, perdido: 0, empate: 0, tabla: 0, total: 0 };
  for (const r of combateRecord) {
    if (record.hasOwnProperty(r.resultado)) record[r.resultado] = r.total;
    record.total += r.total;
  }

  // Best and worst linea_genetica
  const { rows: lineaStats } = await db.query(
    `SELECT a.linea_genetica,
       COUNT(*) FILTER (WHERE c.resultado = 'ganado')::int as wins,
       COUNT(*) FILTER (WHERE c.resultado = 'perdido')::int as losses,
       COUNT(*)::int as total
     FROM combates c
     JOIN aves a ON c.macho_id = a.id
     WHERE a.usuario_id = $1 AND c.deleted_at IS NULL
       AND a.linea_genetica IS NOT NULL AND a.linea_genetica != ''
     GROUP BY a.linea_genetica
     HAVING COUNT(*) >= 1
     ORDER BY wins DESC`,
    [userId]
  );

  const bestLinea = lineaStats.length > 0 ? lineaStats[0] : null;
  const worstLinea = lineaStats.length > 0 ? lineaStats[lineaStats.length - 1] : null;

  const parts = [`${totalAves} aves en total`];
  for (const e of estadoCounts) {
    parts.push(`${e.estado}: ${e.total}`);
  }
  if (record.total > 0) {
    parts.push(`Record: ${record.ganado}G - ${record.perdido}P - ${record.empate}E (${record.total} combates)`);
  }
  if (bestLinea) {
    parts.push(`Mejor línea: ${bestLinea.linea_genetica} (${bestLinea.wins}/${bestLinea.total} ganados)`);
  }
  if (worstLinea && worstLinea.linea_genetica !== (bestLinea && bestLinea.linea_genetica)) {
    parts.push(`Línea con más derrotas: ${worstLinea.linea_genetica} (${worstLinea.losses}/${worstLinea.total} perdidos)`);
  }

  return {
    type: 'stats',
    title: 'Estadísticas generales',
    content: parts.join('\n'),
    items: {
      totalAves,
      estadoCounts,
      record,
      lineaStats,
      bestLinea,
      worstLinea,
    },
    suggestions: ['Resumen general', 'Combates recientes', 'Mis aves activas'],
  };
}

async function handleHealth(userId, searchTerm) {
  const items = [];

  // If a specific bird is mentioned, scope to it
  let birdFilter = '';
  let params = [userId];
  if (searchTerm && searchTerm.length > 1) {
    const { rows: birds } = await db.query(
      `SELECT id, codigo_identidad FROM aves WHERE usuario_id = $1 AND deleted_at IS NULL
       AND (codigo_identidad ILIKE $2 OR linea_genetica ILIKE $2) LIMIT 1`,
      [userId, `%${searchTerm}%`]
    );
    if (birds.length > 0) {
      birdFilter = ' AND v.ave_id = $2';
      params.push(birds[0].id);
    }
  }

  // Upcoming vaccines
  const { rows: vacunas } = await db.query(
    `SELECT v.id, v.tipo_vacuna as nombre, v.fecha_aplicacion as fecha, v.proxima_dosis as proxima_fecha, a.codigo_identidad as ave_nombre
     FROM vacunas v JOIN aves a ON v.ave_id = a.id
     WHERE a.usuario_id = $1${birdFilter}
     ORDER BY v.proxima_dosis ASC NULLS LAST LIMIT 10`,
    params
  );

  // Recent treatments
  const tBirdFilter = birdFilter.replace(/v\./g, 't.');
  const { rows: tratamientos } = await db.query(
    `SELECT t.id, t.diagnostico as tipo, t.medicamentos as descripcion, t.fecha_inicio as fecha, a.codigo_identidad as ave_nombre
     FROM tratamientos t JOIN aves a ON t.ave_id = a.id
     WHERE a.usuario_id = $1${tBirdFilter}
     ORDER BY t.fecha_inicio DESC LIMIT 10`,
    params
  );

  // Desparasitaciones
  const dBirdFilter = birdFilter.replace(/v\./g, 'd.');
  const { rows: despars } = await db.query(
    `SELECT d.id, d.producto as nombre, d.fecha_aplicacion as fecha, d.proxima_aplicacion as proxima_fecha, a.codigo_identidad as ave_nombre
     FROM desparasitaciones d JOIN aves a ON d.ave_id = a.id
     WHERE a.usuario_id = $1${dBirdFilter}
     ORDER BY d.proxima_aplicacion ASC NULLS LAST LIMIT 10`,
    params
  );

  const content = [];
  if (vacunas.length > 0) content.push(`${vacunas.length} vacuna(s) registrada(s)`);
  if (tratamientos.length > 0) content.push(`${tratamientos.length} tratamiento(s) reciente(s)`);
  if (despars.length > 0) content.push(`${despars.length} desparasitación(es)`);
  if (content.length === 0) content.push('No hay registros de salud encontrados.');

  return {
    type: 'health',
    title: 'Registros de salud',
    content: content.join(' | '),
    items: { vacunas, tratamientos, desparasitaciones: despars },
    suggestions: ['Estadísticas', 'Buscar ave', 'Resumen general'],
  };
}

async function handlePlan(userId) {
  const { rows: userRows } = await db.query(
    `SELECT u.plan_actual, u.plan_elegido, p.nombre as plan_nombre, p.max_aves, p.max_fotos_por_ave
     FROM usuarios u
     LEFT JOIN planes p ON u.plan_actual = p.nombre OR u.plan_elegido = p.nombre
     WHERE u.id = $1 LIMIT 1`,
    [userId]
  );

  const { rows: aveCount } = await db.query(
    'SELECT COUNT(*)::int as total FROM aves WHERE usuario_id = $1 AND deleted_at IS NULL',
    [userId]
  );

  const user = userRows[0] || {};
  const total = aveCount[0]?.total || 0;
  const maxAves = user.max_aves || 10;
  const remaining = Math.max(0, maxAves - total);
  const planName = user.plan_actual || user.plan_elegido || 'basico';

  const content = [
    `Plan actual: ${planName.charAt(0).toUpperCase() + planName.slice(1)}`,
    `Aves registradas: ${total} de ${maxAves} permitidas`,
    `Disponibles: ${remaining}`,
  ];

  if (user.max_fotos_por_ave) {
    content.push(`Fotos por ave: ${user.max_fotos_por_ave}`);
  }

  if (remaining <= 3 && remaining > 0) {
    content.push('⚠ Estás cerca del límite. Considera actualizar tu plan.');
  } else if (remaining === 0) {
    content.push('⚠ Llegaste al límite de aves. Actualiza tu plan para registrar más.');
  }

  return {
    type: 'plan',
    title: `Plan ${planName}`,
    content: content.join('\n'),
    items: { planName, total, maxAves, remaining, maxFotos: user.max_fotos_por_ave },
    suggestions: ['Ver planes disponibles', 'Estadísticas', 'Resumen general'],
  };
}

async function handleCombates(userId, searchTerm) {
  let birdCondition = '';
  let params = [userId];

  if (searchTerm && searchTerm.length > 1) {
    const { rows: birds } = await db.query(
      `SELECT id, codigo_identidad FROM aves WHERE usuario_id = $1 AND deleted_at IS NULL
       AND (codigo_identidad ILIKE $2 OR linea_genetica ILIKE $2) LIMIT 1`,
      [userId, `%${searchTerm}%`]
    );
    if (birds.length > 0) {
      birdCondition = ' AND c.macho_id = $2';
      params.push(birds[0].id);
    }
  }

  const { rows: combates } = await db.query(
    `SELECT c.id, c.resultado, c.fecha_combate as fecha, c.ubicacion, c.peso_combate,
       c.duracion_minutos, c.oponente_codigo, c.notas,
       a.codigo_identidad as ave_nombre
     FROM combates c
     JOIN aves a ON c.macho_id = a.id
     WHERE a.usuario_id = $1 AND c.deleted_at IS NULL${birdCondition}
     ORDER BY c.fecha_combate DESC LIMIT 20`,
    params
  );

  // Record summary
  const { rows: recordRows } = await db.query(
    `SELECT c.resultado, COUNT(*)::int as total FROM combates c
     JOIN aves a ON c.macho_id = a.id
     WHERE a.usuario_id = $1 AND c.deleted_at IS NULL${birdCondition}
     GROUP BY c.resultado`,
    params
  );
  const record = { ganado: 0, perdido: 0, empate: 0, tabla: 0, total: 0 };
  for (const r of recordRows) {
    record[r.resultado] = r.total;
    record.total += r.total;
  }

  const items = combates.map(c => ({
    ...c,
    peso_combate: formatWeight(c.peso_combate),
  }));

  return {
    type: 'combates',
    title: `Combates${searchTerm ? ` de "${searchTerm}"` : ''}`,
    content: `Record: ${record.ganado}G - ${record.perdido}P - ${record.empate}E | ${record.total} combates`,
    items,
    record,
    suggestions: ['Estadísticas', 'Mejor línea', 'Resumen general'],
  };
}

async function handleFinances(userId) {
  const { rows: summary } = await db.query(
    `SELECT tipo, SUM(monto)::numeric as total, COUNT(*)::int as cantidad
     FROM transacciones WHERE usuario_id = $1 GROUP BY tipo`,
    [userId]
  );

  let totalIngresos = 0;
  let totalEgresos = 0;
  let cantIngresos = 0;
  let cantEgresos = 0;
  for (const r of summary) {
    if (r.tipo === 'ingreso') { totalIngresos = Number(r.total); cantIngresos = r.cantidad; }
    if (r.tipo === 'egreso') { totalEgresos = Number(r.total); cantEgresos = r.cantidad; }
  }
  const balance = totalIngresos - totalEgresos;

  const { rows: recent } = await db.query(
    `SELECT id, tipo, monto, descripcion, fecha FROM transacciones
     WHERE usuario_id = $1 ORDER BY fecha DESC LIMIT 10`,
    [userId]
  );

  const formatMoney = (n) => `$${Number(n).toLocaleString('es-MX', { minimumFractionDigits: 2 })}`;

  return {
    type: 'finances',
    title: 'Resumen financiero',
    content: [
      `Ingresos: ${formatMoney(totalIngresos)} (${cantIngresos} transacciones)`,
      `Egresos: ${formatMoney(totalEgresos)} (${cantEgresos} transacciones)`,
      `Balance: ${formatMoney(balance)}`,
    ].join('\n'),
    items: recent,
    summary: { totalIngresos, totalEgresos, balance, cantIngresos, cantEgresos },
    suggestions: ['Estadísticas', 'Resumen general', 'Combates recientes'],
  };
}

async function handleSummary(userId) {
  // Total aves by estado
  const { rows: estadoCounts } = await db.query(
    `SELECT estado, COUNT(*)::int as total FROM aves
     WHERE usuario_id = $1 AND deleted_at IS NULL GROUP BY estado ORDER BY total DESC`,
    [userId]
  );
  const totalAves = estadoCounts.reduce((sum, r) => sum + r.total, 0);

  // Combates record
  const { rows: combateRecord } = await db.query(
    `SELECT c.resultado, COUNT(*)::int as total FROM combates c
     JOIN aves a ON c.macho_id = a.id
     WHERE a.usuario_id = $1 AND c.deleted_at IS NULL
     GROUP BY c.resultado`,
    [userId]
  );
  const record = { ganado: 0, perdido: 0, empate: 0, tabla: 0, total: 0 };
  for (const r of combateRecord) {
    if (record.hasOwnProperty(r.resultado)) record[r.resultado] = r.total;
    record.total += r.total;
  }

  // Plan info
  const { rows: userRows } = await db.query(
    `SELECT plan_actual FROM usuarios WHERE id = $1 LIMIT 1`,
    [userId]
  );
  const plan = userRows[0]?.plan_actual || 'basico';
  const maxAves = plan === 'premium' ? 999 : plan === 'pro' ? 100 : 20;

  // Recent activity (last 5 aves added)
  const { rows: recentAves } = await db.query(
    `SELECT codigo_identidad, created_at FROM aves
     WHERE usuario_id = $1 AND deleted_at IS NULL
     ORDER BY created_at DESC LIMIT 5`,
    [userId]
  );

  // Finances balance
  let ingresos = 0, egresos = 0;
  try {
    const { rows: finSummary } = await db.query(
      `SELECT tipo, SUM(monto)::numeric as total FROM transacciones
       WHERE usuario_id = $1 AND deleted_at IS NULL GROUP BY tipo`,
      [userId]
    );
    for (const r of finSummary) {
      if (r.tipo === 'ingreso') ingresos = Number(r.total);
      if (r.tipo === 'egreso') egresos = Number(r.total);
    }
  } catch {}
  // Actividad reciente (si hay tabla)
  let actividadStr = '';
  try {
    const { rows: actRows } = await db.query(`
      SELECT COUNT(*)::int as total FROM actividad_usuario
      WHERE usuario_id = $1 AND created_at >= NOW() - INTERVAL '7 days'
    `, [userId]);
    const actTotal = actRows[0]?.total || 0;
    if (actTotal > 0) {
      const { rows: topAction } = await db.query(`
        SELECT accion, COUNT(*)::int as total FROM actividad_usuario
        WHERE usuario_id = $1 AND created_at >= NOW() - INTERVAL '7 days'
        GROUP BY accion ORDER BY total DESC LIMIT 1
      `, [userId]);
      actividadStr = `Actividad (7d): ${actTotal} acciones` +
        (topAction.length > 0 ? ` (más frecuente: ${topAction[0].accion.replace(/_/g, ' ')})` : '');
    }
  } catch {}

  const content = [
    `Aves: ${totalAves} (${estadoCounts.map(e => `${e.estado}: ${e.total}`).join(', ')})`,
    `Plan: ${plan} (${totalAves}/${maxAves})`,
    `Record: ${record.ganado}G - ${record.perdido}P - ${record.empate}E (${record.total} combates)`,
    `Balance: $${(ingresos - egresos).toLocaleString('es-MX', { minimumFractionDigits: 2 })}`,
  ];
  if (actividadStr) content.push(actividadStr);

  return {
    type: 'summary',
    title: 'Resumen general',
    content: content.join('\n'),
    items: { totalAves, estadoCounts, record, plan, maxAves, recentAves, balance: ingresos - egresos },
    suggestions: ['Estadísticas detalladas', 'Mi actividad', 'Salud de mis aves'],
  };
}

function handleHelp() {
  return {
    type: 'help',
    title: 'Asistente GenesisPro',
    content: [
      'Puedo ayudarte con lo siguiente:',
      '',
      '🐓 Buscar aves — "Buscar Cenizo", "Donde está el 4521"',
      '🌳 Genealogía — "Hijos de Cenizo", "Cruzas de Negro"',
      '📊 Estadísticas — "Estadísticas", "Mejor línea", "Record"',
      '⚔️ Combates — "Combates de Cenizo", "Peleas recientes"',
      '💊 Salud — "Vacunas pendientes", "Tratamientos de Cenizo"',
      '💰 Finanzas — "Resumen financiero", "Gastos"',
      '🍽️ Alimentación — "Mis fórmulas", "Dietas"',
      '📋 Plan — "Mi plan", "Cuántas aves puedo tener"',
      '📊 Actividad — "Mi actividad", "Qué he hecho", "Reporte de uso"',
      '📄 Resumen — "Resumen general", "Reporte"',
    ].join('\n'),
    suggestions: ['Resumen general', 'Estadísticas', 'Buscar ave'],
  };
}

async function handleAlimentacion(userId) {
  const { rows: formulas } = await db.query(
    `SELECT id, nombre, descripcion, created_at FROM formulas
     WHERE usuario_id = $1 ORDER BY created_at DESC LIMIT 20`,
    [userId]
  );

  if (formulas.length === 0) {
    return {
      type: 'alimentacion',
      title: 'Alimentación',
      content: 'No tienes fórmulas de alimentación registradas aún.',
      items: [],
      suggestions: ['Crear fórmula', 'Resumen general', 'Ayuda'],
    };
  }

  return {
    type: 'alimentacion',
    title: `Fórmulas de alimentación (${formulas.length})`,
    content: `Tienes ${formulas.length} fórmula${formulas.length !== 1 ? 's' : ''} registrada${formulas.length !== 1 ? 's' : ''}.`,
    items: formulas,
    suggestions: ['Estadísticas', 'Resumen general', 'Salud de mis aves'],
  };
}

async function handleGreeting(userId) {
  const greeting = getTimeGreeting();

  // Get user name
  const { rows: userRows } = await db.query(
    'SELECT nombre FROM usuarios WHERE id = $1', [userId]
  );
  const nombre = userRows[0]?.nombre?.split(' ')[0] || 'criador';

  // Quick context
  const { rows: avesR } = await db.query(
    'SELECT COUNT(*)::int as total FROM aves WHERE usuario_id = $1 AND deleted_at IS NULL', [userId]
  );
  const totalAves = avesR[0]?.total || 0;

  let context = '';
  if (totalAves > 0) {
    context = ` Tienes ${totalAves} aves registradas.`;
  } else {
    context = ' Empieza registrando tu primera ave.';
  }

  return {
    type: 'greeting',
    title: 'Saludo',
    content: `${greeting}, ${nombre}!${context} Preguntame lo que necesites — aves, combates, estadísticas, salud, finanzas o tu plan.`,
    suggestions: ['Mi resumen general', 'Mis aves activas', 'Estadísticas', 'Ayuda'],
  };
}

async function handleActividad(userId) {
  // Resumen de actividad últimos 7 días
  const { rows: byAction } = await db.query(`
    SELECT accion, COUNT(*)::int as total
    FROM actividad_usuario
    WHERE usuario_id = $1 AND created_at >= NOW() - INTERVAL '7 days'
    GROUP BY accion
    ORDER BY total DESC
  `, [userId]);

  if (byAction.length === 0) {
    return {
      type: 'actividad',
      title: 'Tu actividad reciente',
      content: 'No tengo registros de actividad en los últimos 7 días. Conforme uses la app, podré darte informes de lo que haces más seguido.',
      items: [],
      suggestions: ['Resumen general', 'Estadísticas', 'Ayuda'],
    };
  }

  const totalActions = byAction.reduce((sum, r) => sum + r.total, 0);

  // Días activos
  const { rows: dayRows } = await db.query(`
    SELECT COUNT(DISTINCT DATE(created_at))::int as dias
    FROM actividad_usuario
    WHERE usuario_id = $1 AND created_at >= NOW() - INTERVAL '7 days'
  `, [userId]);
  const diasActivos = dayRows[0]?.dias || 0;

  // Aves más consultadas
  const { rows: topAves } = await db.query(`
    SELECT av.nombre, av.codigo_identidad, COUNT(*)::int as visitas
    FROM actividad_usuario a
    JOIN aves av ON a.entidad_id = av.id
    WHERE a.usuario_id = $1 AND a.accion = 'ver_ave'
      AND a.created_at >= NOW() - INTERVAL '7 days'
    GROUP BY av.nombre, av.codigo_identidad
    ORDER BY visitas DESC LIMIT 3
  `, [userId]);

  // Formatear acciones legibles
  const ACCION_LABELS = {
    ver_ave: 'Ver ave', crear_ave: 'Crear ave', editar_ave: 'Editar ave',
    ver_combates: 'Ver combates', registrar_combate: 'Registrar combate',
    ver_salud: 'Ver salud', registrar_vacuna: 'Registrar vacuna',
    registrar_tratamiento: 'Registrar tratamiento', registrar_desparasitacion: 'Registrar desparasitación',
    ver_finanzas: 'Ver finanzas', registrar_transaccion: 'Registrar transacción',
    ver_alimentacion: 'Ver alimentación', crear_formula: 'Crear fórmula',
    ver_evento: 'Ver evento', ver_streaming: 'Ver streaming',
    ver_calendario: 'Calendario', ver_estadisticas: 'Estadísticas',
    ver_genealogia: 'Genealogía', usar_asistente: 'Usar asistente',
    subir_foto: 'Subir foto', abrir_app: 'Abrir app',
  };

  const content = [];
  content.push(`Últimos 7 días: ${totalActions} acciones en ${diasActivos} día${diasActivos !== 1 ? 's' : ''}`);
  content.push('');
  content.push('Lo que más haces:');
  for (const a of byAction.slice(0, 5)) {
    content.push(`  ${ACCION_LABELS[a.accion] || a.accion}: ${a.total} veces`);
  }

  if (topAves.length > 0) {
    content.push('');
    content.push('Aves más consultadas:');
    for (const ave of topAves) {
      content.push(`  ${ave.nombre || ave.codigo_identidad}: ${ave.visitas} visitas`);
    }
  }

  return {
    type: 'actividad',
    title: 'Tu actividad reciente',
    content: content.join('\n'),
    items: { totalActions, diasActivos, byAction, topAves },
    suggestions: ['Resumen general', 'Estadísticas', 'Mi plan actual'],
  };
}

async function handleKnowledge(userMessage) {
  // Try knowledge base first (instant, no AI needed)
  const results = searchKnowledge(userMessage);

  if (results.length === 0) {
    return {
      type: 'knowledge',
      title: 'Consulta gallística',
      content: 'No encontré información específica sobre eso en mi base de conocimiento. Intenta preguntar sobre líneas genéticas, nutrición, salud, entrenamiento o tipos de eventos.',
      suggestions: ['Líneas genéticas', 'Calendario de vacunación', 'Consejos de cría', 'Ayuda'],
    };
  }

  // Build base response from knowledge chunks
  const kbContent = results.map(r => `**${r.title}**\n${r.content.trim()}`).join('\n\n');

  // Try AI-enhanced answer via Ollama (best-effort)
  let aiAnswer = null;
  try {
    aiAnswer = await answerKnowledgeQuestion(userMessage);
  } catch {}

  const content = aiAnswer
    ? `🤖 ${aiAnswer}`
    : kbContent.substring(0, 800) + (kbContent.length > 800 ? '...' : '');

  // Build contextual suggestions
  const category = results[0]?.category;
  const CATEGORY_SUGGESTIONS = {
    lineas_geneticas: ['Kelso vs Hatch', 'Cruzas populares en México', 'Líneas orientales'],
    genetica_cria: ['Consanguinidad vs outcross', 'Selección de gallinas', 'Regla 500-80-30'],
    nutricion: ['Dieta pre-pelea', 'Suplementos esenciales', 'Alimentación día de pelea'],
    salud: ['Calendario vacunación', 'Síntomas Newcastle', 'Desparasitación'],
    preparacion_combate: ['Entrenamiento semana 1-2', 'Peso de combate ideal', 'Qué observar en sparring'],
    tipos_evento: ['Formato derby típico', 'Qué es octerola', 'Roles en evento'],
    consejos_experto: ['Errores comunes', 'Reglas de oro', 'Cómo mejorar mi línea'],
  };

  return {
    type: 'knowledge',
    title: results[0].title,
    content,
    ai_enhanced: !!aiAnswer,
    kb_categories: results.map(r => r.category),
    suggestions: CATEGORY_SUGGESTIONS[category] || ['Líneas genéticas', 'Nutrición', 'Salud', 'Entrenamiento'],
  };
}

// ─── Main Route ──────────────────────────────────────────────────────

router.post('/query', authenticateJWT, asyncHandler(async (req, res) => {
  const { message } = req.body;
  const userId = req.userId;

  if (!message || typeof message !== 'string' || message.trim().length === 0) {
    return res.status(400).json({
      success: false,
      error: 'El mensaje no puede estar vacío.',
    });
  }

  const trimmed = message.trim();
  logger.info(`Assistant query from user ${userId}: "${trimmed}"`);

  const { intent, searchTerm } = detectIntent(trimmed);
  let data;

  switch (intent) {
    case 'bird_search':
      data = await handleBirdSearch(userId, searchTerm);
      break;
    case 'genealogy':
      data = await handleGenealogy(userId, searchTerm);
      break;
    case 'stats':
      data = await handleStats(userId);
      break;
    case 'health':
      data = await handleHealth(userId, searchTerm);
      break;
    case 'plan':
      data = await handlePlan(userId);
      break;
    case 'combates':
      data = await handleCombates(userId, searchTerm);
      break;
    case 'finances':
      data = await handleFinances(userId);
      break;
    case 'summary':
      data = await handleSummary(userId);
      break;
    case 'help':
      data = handleHelp();
      break;
    case 'alimentacion':
      data = await handleAlimentacion(userId);
      break;
    case 'actividad':
      data = await handleActividad(userId);
      break;
    case 'greeting':
      data = await handleGreeting(userId);
      break;
    case 'knowledge':
      data = await handleKnowledge(trimmed);
      break;
    default:
      data = await handleBirdSearch(userId, trimmed);
      break;
  }

  // Add rule-based personality — insights, tips, commentary
  data = addInsight(data);

  // AI enhancement via Ollama (non-blocking, best-effort)
  // Only for intents that benefit from analysis
  // Knowledge type already handles its own AI — skip double enhancement
  const AI_INTENTS = ['stats', 'summary', 'combates', 'bird_card', 'health', 'actividad'];
  if (AI_INTENTS.includes(data.type) && data.type !== 'knowledge') {
    try {
      const dataContext = {};

      // Build context from response data
      if (data.items) {
        if (data.items.totalAves !== undefined) dataContext.totalAves = data.items.totalAves;
        if (data.items.record) dataContext.record = data.items.record;
        if (data.items.bestLinea) dataContext.bestLinea = data.items.bestLinea;
        if (data.items.balance !== undefined) dataContext.balance = data.items.balance;
        if (data.items.planName) dataContext.planName = data.items.planName;
        if (data.items.estadoCounts) dataContext.estadoCounts = data.items.estadoCounts;
        if (data.items.diasActivos) dataContext.diasActivos = data.items.diasActivos;

        // Bird card
        if (Array.isArray(data.items) && data.items[0]?.combates) {
          dataContext.bird = data.items[0];
        }

        // Health
        if (data.items.vacunas) {
          dataContext.vacunasVencidas = data.items.vacunas.length;
        }
      }

      // Record from combates response
      if (data.record) dataContext.record = data.record;

      const aiInsight = await generateInsight(trimmed, dataContext);
      if (aiInsight) {
        data.content = (data.content || '') + '\n\n🤖 ' + aiInsight;
        data.ai_enhanced = true;
      }
    } catch (aiErr) {
      logger.error('[Assistant] Ollama enhancement failed:', aiErr.message);
      // Silent fail — rule-based response still works
    }
  }

  // Attach unread alerts count to every response
  try {
    const alerts = await getUserAlerts(userId, 5);
    if (alerts && alerts.length > 0) {
      data.alertas_pendientes = alerts.length;
      // If this is a help/summary query, include alert previews
      if (intent === 'help' || intent === 'summary') {
        data.alertas = alerts.map(a => ({
          id: a.id,
          tipo: a.tipo,
          titulo: a.titulo,
          mensaje: a.mensaje,
          prioridad: a.prioridad,
        }));
      }
    }
  } catch (alertErr) {
    logger.error('Error fetching alerts for assistant:', alertErr.message);
  }

  return res.json({ success: true, data });
}));

// GET /welcome — saludo contextual personalizado
router.get('/welcome', authenticateJWT, asyncHandler(async (req, res) => {
  const userId = req.userId;
  const greeting = getTimeGreeting();

  // User name
  const { rows: userRows } = await db.query(
    'SELECT nombre FROM usuarios WHERE id = $1', [userId]
  );
  const nombre = userRows[0]?.nombre?.split(' ')[0] || 'criador';

  // Quick stats for context
  const parts = [`${greeting}, ${nombre}!`];

  try {
    // Aves count
    const { rows: avesR } = await db.query(
      'SELECT COUNT(*)::int as total FROM aves WHERE usuario_id = $1 AND deleted_at IS NULL', [userId]
    );
    const totalAves = avesR[0]?.total || 0;

    // Last combate
    const { rows: lastCombate } = await db.query(`
      SELECT c.resultado, c.fecha_combate as fecha, a.codigo_identidad as ave_nombre
      FROM combates c JOIN aves a ON c.macho_id = a.id
      WHERE a.usuario_id = $1 AND c.deleted_at IS NULL
      ORDER BY c.fecha_combate DESC LIMIT 1
    `, [userId]);

    // Activity last 24h
    const { rows: actR } = await db.query(`
      SELECT COUNT(*)::int as total FROM actividad_usuario
      WHERE usuario_id = $1 AND created_at >= NOW() - INTERVAL '24 hours'
    `, [userId]);
    const act24h = actR[0]?.total || 0;

    // Build contextual message
    if (totalAves > 0) {
      parts.push(`Tienes ${totalAves} aves en tu gallera.`);
    } else {
      parts.push('Empieza registrando tu primera ave en la sección "Aves".');
    }

    if (lastCombate.length > 0) {
      const lc = lastCombate[0];
      const diasHace = Math.floor((Date.now() - new Date(lc.fecha).getTime()) / 86400000);
      if (diasHace === 0) {
        parts.push(`Hoy peleó ${lc.ave_nombre || 'un ave'} — resultado: ${lc.resultado}.`);
      } else if (diasHace <= 7) {
        parts.push(`Tu último combate fue hace ${diasHace} día${diasHace > 1 ? 's' : ''} (${lc.resultado}).`);
      }
    }

    if (act24h > 5) {
      parts.push('Has estado activo hoy. ¡Bien!');
    }
  } catch {}

  // Add tip
  parts.push('');
  parts.push('📌 ' + getRandomTip());

  res.json({
    success: true,
    data: {
      message: parts.join(' '),
      greeting,
      nombre,
    },
  });
}));

// GET /alerts — fetch unread smart alerts
router.get('/alerts', authenticateJWT, asyncHandler(async (req, res) => {
  const alerts = await getUserAlerts(req.userId, 20);
  res.json({
    success: true,
    data: {
      count: alerts.length,
      alerts: alerts.map(a => ({
        id: a.id,
        tipo: a.tipo,
        titulo: a.titulo,
        mensaje: a.mensaje,
        prioridad: a.prioridad,
        datos_extra: a.datos_extra,
        created_at: a.created_at,
      })),
    },
  });
}));

// POST /alerts/:id/read — mark alert as read
router.post('/alerts/:id/read', authenticateJWT, asyncHandler(async (req, res) => {
  const success = await markAlertRead(req.params.id, req.userId);
  res.json({ success, message: success ? 'Alerta marcada como leida' : 'Alerta no encontrada' });
}));

module.exports = router;
