/**
 * GenesisPro — Base de Conocimiento Gallística
 * Fuente de verdad para Genesis Assistant + Ollama.
 * Organizado por categorías para RAG (Retrieval Augmented Generation).
 */

const KNOWLEDGE = {
  lineas_geneticas: {
    title: 'Líneas Genéticas Principales',
    content: `
LÍNEAS AMERICANAS:
- Kelso: Inteligente, esquivador, buen cortador. Plumaje rojo-dorado. Pelea de medio a largo rango. Excelente para cruzas por su versatilidad. Creada por Walter Kelso.
- Hatch: Potente, agresivo, pelea de poder. Plumaje oscuro. Busca el cuerpo. Resistente. Línea de Dean Hatch. Buena base para cruzas de poder.
- Sweater: Cortador lateral, rápido, inteligente. Plumaje rojo. Creada por Carol Nesmith. Muy popular en Filipinas y México. Excelente golpeador.
- Roundhead: Pelea aérea, volador, buen pechador. Plumaje giro/cenizo. Línea de Allan Roundhead. Buena estamina.
- Albany: Pelea rápida, cortador certero. Plumaje blanco-rojo. Buena velocidad inicial. Creada por Floyd Gurley.
- Claret: Potente, resistencia extrema, pelea de fondo. Plumaje oscuro/claret. Línea de Carol Nesmith. Nunca se rinde.
- Lemon: Cortador fino, inteligente. Plumaje limón/dorado. Buena velocidad y precisión.
- Grey/Gris: Pelea técnica, buen esquivador. Plumaje gris. Varias sub-líneas (Leiper, Jumper, etc.).
- Radio: Velocidad explosiva, cortador rápido. Plumaje rojo. Creada por Johnny Jumper.
- Butcher: Pelea sucia, busca las patas y el cuerpo bajo. Resistente. Plumaje variado.

LÍNEAS ORIENTALES:
- Asil/Aseel: Línea antigua de India. Potente, pelea larga, resistente. Base de muchas líneas modernas.
- Shamo: Japonés. Grande, pelea de poder. Estructura corporal grande y musculosa.
- Thai: Tailandés. Pelea técnica, buen cortador. Alta resistencia.

CRUZAS POPULARES EN MÉXICO:
- Kelso x Hatch: Equilibrio entre inteligencia y poder. Muy popular.
- Sweater x Kelso: Velocidad + inteligencia. Excelente cortador.
- Hatch x Claret: Poder + resistencia. Para peleas largas.
- Roundhead x Sweater: Pelea aérea + cortador lateral.
- Kelso x Grey: Técnica + esquiva. Para peleas calculadas.
`
  },

  genetica_cria: {
    title: 'Genética y Cría',
    content: `
PRINCIPIOS DE CRÍA:
- Consanguinidad (inbreeding): Cruza entre parientes cercanos (padre-hija, hermano-hermana). Fija características pero aumenta defectos. Máximo 2-3 generaciones seguidas.
- Linebreeding: Cruza entre parientes lejanos (primo-prima, tío-sobrina). Mantiene línea sin tantos riesgos. Método preferido.
- Outcross: Cruza entre líneas completamente diferentes. Introduce vigor híbrido. Usar cuando la línea pierde fuerza.

SELECCIÓN:
- Gallos de combate: Seleccionar por record (mínimo 3 peleas ganadas), estamina, velocidad de corte, inteligencia.
- Gallinas de cría: Seleccionar por línea genética, hijos ganadores, conformación física. La gallina aporta ~60% de las características de pelea.
- Regla 500-80-30: De 500 pollos nacidos, 80 llegan a entrenamiento, 30 son gallos de pelea. Selección rigurosa.

REPRODUCCIÓN:
- Proporción ideal: 1 gallo por cada 4-6 gallinas.
- Edad de reproducción: Gallos 1.5-3 años, gallinas 1-4 años.
- Temporada: En México, octubre a marzo (clima fresco).
- Incubación: 21 días. Temperatura 37.5°C, humedad 55-65%.
- Anillado: Al nacer, anillo en pata con fecha y código de padres.
`
  },

  nutricion: {
    title: 'Nutrición y Alimentación',
    content: `
FASES DE ALIMENTACIÓN:

1. MANTENIMIENTO (fuera de temporada):
- Maíz quebrado: 60%
- Concentrado 16% proteína: 25%
- Verduras (alfalfa, lechuga): 10%
- Suplemento vitamínico: 5%
- Agua limpia siempre disponible

2. PRE-PELEA (4-6 semanas antes):
- Aumentar proteína a 20-22%
- Agregar huevo cocido o carne magra
- Reducir grasa (menos maíz entero)
- Vitaminas B12, E, hierro
- Electrolitos en agua

3. PUNTO (últimas 2 semanas):
- Dieta controlada por peso objetivo
- Proteína alta: pollo cocido, sardina
- Carbohidratos complejos: arroz integral, avena
- Eliminar alimentos que retengan agua
- Pesaje diario para ajustar

4. DÍA DE PELEA:
- Ayuno 12h antes (solo agua)
- 2-3 horas antes: pequeña porción de carbohidratos simples
- Hidratación con electrolitos

5. POST-PELEA:
- Rehidratación inmediata
- Proteína para recuperación muscular
- Vitaminas C y E (antioxidantes)
- Descanso mínimo 30 días antes de otra pelea

SUPLEMENTOS COMUNES:
- Vitamina B12: Energía y recuperación
- Vitamina E + Selenio: Antioxidante, fertilidad
- Hierro: Oxigenación muscular
- Calcio: Huesos fuertes (especialmente gallinas)
- Probióticos: Salud digestiva
`
  },

  salud: {
    title: 'Salud y Prevención',
    content: `
ENFERMEDADES COMUNES:
- Newcastle: Viral, altamente contagiosa. Síntomas: respiratorios, nerviosos, diarrea verde. Vacunar cada 3-4 meses.
- Viruela aviar: Lesiones en cresta/piel. Vacunar al mes de edad. No tiene cura, solo prevención.
- Coccidiosis: Parásito intestinal. Diarrea con sangre. Tratar con amprolium o sulfas.
- Coriza infecciosa: Bacteriana. Hinchazón facial, secreción nasal. Antibióticos.
- Bronquitis infecciosa: Viral. Tos, estornudos. Vacunar preventivamente.
- Micoplasmosis: Crónica. Problemas respiratorios recurrentes. Difícil de eliminar.

CALENDARIO DE VACUNACIÓN:
- Día 1-7: Marek (en incubadora o primera semana)
- Día 7-10: Newcastle + Bronquitis (ocular o nasal)
- Día 21: Gumboro
- Día 28: Viruela aviar (alar)
- Cada 3-4 meses: Refuerzo Newcastle
- Cada 6 meses: Desparasitación interna (levamisol, albendazol)
- Cada 3 meses: Desparasitación externa (piojos, ácaros)

DESPARASITACIÓN:
- Interna: Levamisol, albendazol, ivermectina. Cada 3-6 meses.
- Externa: Permetrina, cipermetrina. Revisar periódicamente plumas y piel.
- Coccidiostatos: Amprolium preventivo en agua. Especialmente pollos jóvenes.

SEÑALES DE ALERTA:
- Plumas erizadas, ojos cerrados, letargia
- Diarrea (especialmente con sangre)
- Pérdida de peso repentina
- Secreción nasal o ocular
- Hinchazón en cara o patas
- Cambio en color de cresta (pálida o morada)
`
  },

  preparacion_combate: {
    title: 'Preparación para Combate',
    content: `
ENTRENAMIENTO FÍSICO (4-6 semanas):

Semana 1-2 (Acondicionamiento):
- Carrera libre en corral amplio: 30 min/día
- Voladas cortas: 10-15 repeticiones
- Sparring suave con guantes: 2-3 min
- Pesaje inicial para establecer peso objetivo

Semana 3-4 (Intensidad):
- Carrera con inclinación o escalones
- Voladas más largas: 20-25 repeticiones
- Sparring con muflas: 5-7 min, 3 veces/semana
- Trabajo de fuerza: sujetar y soltar
- Ajuste de dieta según peso

Semana 5-6 (Punto):
- Reducir intensidad gradualmente
- Sparring solo para evaluar, no cansar
- Pesaje diario — ajustar alimentación gramo a gramo
- Descanso adecuado — no sobre-entrenar
- Últimos 3 días: solo mantenimiento suave

PESO DE COMBATE:
- El peso correcto es donde el gallo pelea mejor, no el más bajo posible
- Margen típico: ±50g del peso natural del gallo
- Pesar siempre a la misma hora (mañana, en ayunas)
- Un gallo deshidratado pierde fuerza. Mejor 20g arriba que deshidratado.

OBSERVACIONES DURANTE SPARRING:
- Velocidad de ataque inicial (primeros 5 segundos)
- Precisión de corte (¿pega donde apunta?)
- Inteligencia táctica (¿esquiva? ¿contraataca?)
- Resistencia (¿mantiene nivel después de 3 minutos?)
- Gameness (¿sigue peleando bajo presión?)
`
  },

  tipos_evento: {
    title: 'Tipos de Evento y Derby',
    content: `
TIPOS DE DERBY:
- Derby: Cada participante (partido) presenta N gallos. Se pesan y sortean parejas por peso. Gana quien acumule más victorias.
- Compromiso: Pelea acordada entre dos criadores. Se pactan peso, número de gallos y reglas.
- Octerola: Derby de 8 gallos por partido. Formato tradicional mexicano. Eliminación progresiva.
- Quintupla: 5 gallos por partido.
- Hack fight: Peleas sueltas sin formato de derby. Individual.

FORMATO DE DERBY TÍPICO:
1. Inscripción: Se paga cuota fija por partido (ej: $5,000-$50,000 MXN)
2. Pesaje: Se pesan todos los gallos, se registran pesos
3. Sorteo: Parejas se forman por peso similar (±50g margen)
4. Peleas: Se ejecutan en orden, resultado por pelea
5. Campeonato: Partido con más victorias gana la bolsa
6. Corretaje: El organizador cobra 10% de cada apuesta (ingreso del palenque)

ROLES EN EVENTO:
- Empresario/Organizador: Administra evento, cobra corretaje, maneja streaming
- Juez: Determina resultados, controla tiempos
- Soltador: Persona que suelta los gallos al ruedo
- Amarrador: Prepara las espuelas/navajas
- Partido: Criador o equipo que inscribe gallos
`
  },

  consejos_experto: {
    title: 'Consejos de Experto',
    content: `
REGLAS DE ORO DEL CRIADOR:
1. Registra TODO. Lo que no se mide no se mejora. Peso, combates, cruzas, salud.
2. La gallina es el 60% de la cruza. Invierte en buenas gallinas de línea probada.
3. No repitas cruzas que no funcionaron. Analiza los datos antes de decidir.
4. El mejor gallo de pelea no siempre es el mejor reproductor. Busca consistencia en la línea.
5. La nutrición es el 50% de la preparación. Un gallo mal alimentado no gana.
6. Desparasita religiosamente. Los parásitos roban rendimiento silenciosamente.
7. Selección temprana: a los 6-8 meses ya puedes ver quién tiene potencial.
8. No sobre-entrenes. El descanso es parte del entrenamiento.
9. Aprende a leer a tu gallo: cada uno tiene su estilo. No todos pelean igual.
10. La paciencia es virtud. Construir una línea ganadora toma 3-5 años mínimo.

ERRORES COMUNES:
- Criar solo por color/apariencia en lugar de por rendimiento
- No llevar registros y repetir errores
- Sobre-entrenar (el gallo llega cansado al combate)
- Cambiar de línea genética cada temporada sin dar tiempo
- No vacunar preventivamente
- Alimentar igual a todos sin considerar peso objetivo individual
- Pelear gallos que no están listos (por presión social o apuestas)
`
  },
};

/**
 * Search knowledge base by keywords.
 * Returns relevant knowledge chunks for RAG.
 */
function searchKnowledge(query) {
  const q = query.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const results = [];

  const CATEGORY_KEYWORDS = {
    lineas_geneticas: ['linea', 'genetica', 'kelso', 'hatch', 'sweater', 'roundhead', 'albany', 'claret', 'grey', 'gris', 'lemon', 'radio', 'cruza', 'raza', 'asil', 'shamo'],
    genetica_cria: ['cria', 'crianza', 'reproduccion', 'consanguinidad', 'cruza', 'gallina', 'seleccion', 'inbreeding', 'linebreeding', 'outcross', 'reproducir', 'hijo', 'hija'],
    nutricion: ['alimentacion', 'nutricion', 'comida', 'dieta', 'formula', 'vitamina', 'proteina', 'maiz', 'suplemento', 'peso', 'punto'],
    salud: ['vacuna', 'enfermedad', 'salud', 'newcastle', 'viruela', 'coccidiosis', 'parasito', 'desparasit', 'tratamiento', 'medicina', 'sintoma'],
    preparacion_combate: ['entrenamiento', 'preparacion', 'sparring', 'volada', 'carrera', 'punto', 'combate', 'pelea', 'peso combate'],
    tipos_evento: ['derby', 'evento', 'compromiso', 'octerola', 'hack', 'sorteo', 'corretaje', 'empresario', 'palenque'],
    consejos_experto: ['consejo', 'tip', 'recomendacion', 'error', 'regla', 'mejorar', 'como'],
  };

  for (const [category, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
    const matchCount = keywords.filter(kw => q.includes(kw)).length;
    if (matchCount > 0) {
      results.push({
        category,
        relevance: matchCount,
        ...KNOWLEDGE[category],
      });
    }
  }

  // Sort by relevance
  results.sort((a, b) => b.relevance - a.relevance);

  return results.slice(0, 2); // Top 2 most relevant
}

/**
 * Get knowledge context string for Ollama prompt.
 */
function getKnowledgeContext(query) {
  const results = searchKnowledge(query);
  if (results.length === 0) return '';

  return '\n\nCONOCIMIENTO GALLÍSTICO RELEVANTE:\n' +
    results.map(r => `[${r.title}]\n${r.content.trim()}`).join('\n\n');
}

module.exports = { KNOWLEDGE, searchKnowledge, getKnowledgeContext };
