/**
 * Seed: Derby 7 Gallos $100,000 - San Marcos Aguascalientes
 * Crea evento de prueba con 14 partidos y 16 peleas (cotejo BugarinLive)
 *
 * Ejecutar: node scripts/seed-bugarin-test.js
 */

const { Pool } = require('pg');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://genesispro_user:GenesisPro2025!@localhost:5432/genesispro_db'
});

// Generate random 6-char uppercase code (sin I/O/0/1)
function generarCodigoAcceso() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

const TEAMS = [
  'LAS MORAS',
  'SER-PER-LOP',
  'EL HUIZACHE',
  'GJA NATALIA',
  'SAN JUDAS Y LA LAJA',
  'LAS YESCA Y LOS GERAS',
  'HACIENDA LAS TROJES',
  'LIBANO PABLO Y BENJAS 2',
  'CASA BLANCA',
  'RCHO Mc COY',
  'LIBANO PABLO Y BENJAS 1',
  'LA PUENTE CALIFORNIA',
  'LA COYOTERA',
  'SANTA MARIA'
];

// Peleas definition: [numero_pelea, ronda, rojo_team_index, verde_team_index, estado, resultado]
// Team indices are 0-based into TEAMS array
const PELEAS = [
  [1,  1, 0,  7,  'finalizada', 'rojo'],   // LAS MORAS vs LIBANO PABLO Y BENJAS 2
  [2,  1, 1,  8,  'finalizada', 'rojo'],   // SER-PER-LOP vs CASA BLANCA
  [3,  1, 2,  9,  'finalizada', 'verde'],  // EL HUIZACHE vs RCHO Mc COY
  [4,  1, 3,  10, 'programada', null],      // GJA NATALIA vs LIBANO PABLO Y BENJAS 1
  [5,  1, 4,  11, 'programada', null],      // SAN JUDAS Y LA LAJA vs LA PUENTE CALIFORNIA
  [6,  1, 5,  12, 'programada', null],      // LAS YESCA Y LOS GERAS vs LA COYOTERA
  [7,  1, 6,  13, 'programada', null],      // HACIENDA LAS TROJES vs SANTA MARIA
  [8,  2, 1,  7,  'programada', null],      // SER-PER-LOP vs LIBANO PABLO Y BENJAS 2
  [9,  2, 9,  11, 'programada', null],      // RCHO Mc COY vs LA PUENTE CALIFORNIA
  [10, 2, 8,  12, 'programada', null],      // CASA BLANCA vs LA COYOTERA
  [11, 2, 6,  0,  'programada', null],      // HACIENDA LAS TROJES vs LAS MORAS
  [12, 2, 3,  13, 'programada', null],      // GJA NATALIA vs SANTA MARIA
  [13, 2, 4,  10, 'programada', null],      // SAN JUDAS Y LA LAJA vs LIBANO PABLO Y BENJAS 1
  [14, 2, 5,  2,  'programada', null],      // LAS YESCA Y LOS GERAS vs EL HUIZACHE
  [15, 3, 0,  8,  'programada', null],      // LAS MORAS vs CASA BLANCA
  [16, 3, 6,  7,  'programada', null],      // HACIENDA LAS TROJES vs LIBANO PABLO Y BENJAS 2
];

async function seed() {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // 1. Get admin user
    const { rows: adminRows } = await client.query(
      `SELECT id FROM usuarios WHERE email = 'admin@genesispro.vip' AND deleted_at IS NULL LIMIT 1`
    );
    if (adminRows.length === 0) {
      throw new Error('Admin user (admin@genesispro.vip) not found');
    }
    const adminId = adminRows[0].id;
    console.log(`✓ Admin user found: ${adminId}`);

    // 2. Create evento
    const codigoAcceso = generarCodigoAcceso();
    const { rows: eventoRows } = await client.query(
      `INSERT INTO eventos_palenque (
        organizador_id, nombre, descripcion, lugar, direccion,
        fecha, estado, modo, tipo_derby, total_peleas,
        costo_inscripcion, codigo_acceso, pelea_actual
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      RETURNING id, nombre, codigo_acceso`,
      [
        adminId,
        'Derby 7 Gallos $100,000 - San Marcos Aguascalientes',
        'Derby de 7 gallos con bolsa de $100,000. Evento de prueba con transmisión de BugarinLive.',
        'San Marcos, Aguascalientes',
        'San Marcos, Aguascalientes',
        '2026-04-19',
        'en_curso',
        'manual',
        'derby',
        16,
        100000,
        codigoAcceso,
        4 // pelea_actual = 4 (first 3 finalized)
      ]
    );
    const evento = eventoRows[0];
    console.log(`✓ Evento created: ${evento.nombre}`);
    console.log(`  ID: ${evento.id}`);
    console.log(`  Código acceso: ${evento.codigo_acceso}`);

    // 3. Create 14 partidos derby
    const partidoIds = {};
    for (let i = 0; i < TEAMS.length; i++) {
      const codigoPartido = generarCodigoAcceso();
      const { rows } = await client.query(
        `INSERT INTO partidos_derby (evento_id, nombre, numero_partido, codigo_acceso, puntos)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, nombre, numero_partido, codigo_acceso`,
        [evento.id, TEAMS[i], i + 1, codigoPartido, 0]
      );
      partidoIds[i] = rows[0].id;
      console.log(`  ✓ Partido #${i + 1}: ${TEAMS[i]} (${rows[0].codigo_acceso})`);
    }
    console.log(`✓ ${TEAMS.length} partidos created`);

    // 4. Create rondas_derby for rounds 1, 2, 3
    const rondaIds = {};
    for (const rondaNum of [1, 2, 3]) {
      const { rows } = await client.query(
        `INSERT INTO rondas_derby (evento_id, numero_ronda, ganadores_vs_perdedores)
         VALUES ($1, $2, false)
         RETURNING id`,
        [evento.id, rondaNum]
      );
      rondaIds[rondaNum] = rows[0].id;
    }
    console.log(`✓ 3 rondas created`);

    // 5. Create 16 peleas
    let finalizadas = 0;
    let programadas = 0;

    for (const [numPelea, ronda, rojoIdx, verdeIdx, estado, resultado] of PELEAS) {
      const partidoRojoId = partidoIds[rojoIdx];
      const partidoVerdeId = partidoIds[verdeIdx];
      const rondaId = rondaIds[ronda];

      await client.query(
        `INSERT INTO peleas (
          evento_id, numero_pelea, ronda_id,
          partido_derby_rojo_id, placa_rojo, anillo_rojo,
          partido_derby_verde_id, placa_verde, anillo_verde,
          estado, resultado, anillo
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          evento.id, numPelea, rondaId,
          partidoRojoId, TEAMS[rojoIdx], 'A',
          partidoVerdeId, TEAMS[verdeIdx], 'A',
          estado, resultado, 'A'
        ]
      );

      if (estado === 'finalizada') {
        finalizadas++;
      } else {
        programadas++;
      }
    }
    console.log(`✓ 16 peleas created (${finalizadas} finalizadas, ${programadas} programadas)`);

    // 6. Update puntos for finished fights
    // Pelea 1: rojo wins → LAS MORAS (idx 0) +1
    // Pelea 2: rojo wins → SER-PER-LOP (idx 1) +1
    // Pelea 3: verde wins → RCHO Mc COY (idx 9) +1
    const winners = [
      { idx: 0, name: 'LAS MORAS' },
      { idx: 1, name: 'SER-PER-LOP' },
      { idx: 9, name: 'RCHO Mc COY' },
    ];

    for (const w of winners) {
      await client.query(
        `UPDATE partidos_derby SET puntos = COALESCE(puntos, 0) + 1 WHERE id = $1`,
        [partidoIds[w.idx]]
      );
      console.log(`  ✓ ${w.name}: +1 punto`);
    }
    console.log(`✓ Puntos updated for 3 winners`);

    await client.query('COMMIT');

    console.log('\n========================================');
    console.log('SEED COMPLETADO');
    console.log('========================================');
    console.log(`Evento: Derby 7 Gallos $100,000 - San Marcos Aguascalientes`);
    console.log(`ID:     ${evento.id}`);
    console.log(`Código: ${evento.codigo_acceso}`);
    console.log(`Estado: en_curso`);
    console.log(`Peleas: 16 (3 finalizadas, 13 programadas)`);
    console.log(`Partidos: 14`);
    console.log(`Rondas: 3`);
    console.log('========================================');

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('ERROR — rollback ejecutado:', err.message);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

seed();
