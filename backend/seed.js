const db = require('./src/config/database');
const { v4: uuidv4 } = require('uuid');

async function seed() {
  try {
    const { rows: users } = await db.query("SELECT id FROM usuarios WHERE email LIKE '%eduardo%' OR plan_actual='empresario' LIMIT 1");
    const userId = users[0]?.id;
    if (!userId) { console.log('User not found'); process.exit(1); }

    const eventoId = uuidv4();
    const codigo = Math.random().toString(36).substring(2, 8).toUpperCase();
    await db.query(`INSERT INTO eventos (id, creador_id, nombre, fecha, lugar, tipo_derby, codigo_acceso, estado, es_publico) VALUES ($1, $2, 'Gran Derby Elite', CURRENT_DATE, 'Palenque VIP', 'torneo', $3, 'en_curso', true)`, [eventoId, userId, codigo]);

    const p1 = uuidv4(); const p2 = uuidv4();
    await db.query(`INSERT INTO participantes_evento (id, evento_id, usuario_id, nombre_equipo, estado) VALUES ($1, $2, $3, 'Hacienda El Rey', 'confirmado')`, [p1, eventoId, userId]);
    await db.query(`INSERT INTO participantes_evento (id, evento_id, usuario_id, nombre_equipo, estado) VALUES ($1, $2, $3, 'Gallera La Rosa', 'confirmado')`, [p2, eventoId, userId]);

    const a1 = uuidv4(); const a2 = uuidv4();
    await db.query(`INSERT INTO aves (id, propietario_id, placa, anillo, peso, sexo) VALUES ($1, $2, 'PL10', 'A-01', 2000, 'macho')`, [a1, userId]);
    await db.query(`INSERT INTO aves (id, propietario_id, placa, anillo, peso, sexo) VALUES ($1, $2, 'PL20', 'B-01', 2050, 'macho')`, [a2, userId]);

    await db.query(`INSERT INTO peleas (id, evento_id, ave_local_id, ave_visitante_id, peso_acordado, ronda, estado, numero_pelea) VALUES ($1, $2, $3, $4, 2025, 1, 'en_curso', 1)`, [uuidv4(), eventoId, a1, a2]);
    await db.query(`UPDATE eventos SET pelea_actual = 1 WHERE id = $1`, [eventoId]);

    console.log('=== TEST EVENT CREATED ===');
    console.log('EVENT_CODE: ' + codigo);
    process.exit(0);
  } catch(e) {
    console.error(e);
    process.exit(1);
  }
}
seed();
