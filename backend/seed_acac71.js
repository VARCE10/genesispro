const { Pool } = require('pg');

const pool = new Pool();

async function seed() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    // Find event ACAC71
    const res = await client.query('SELECT id, organizador_id FROM eventos WHERE codigo_acceso = $1', ['ACAC71']);
    if (res.rows.length === 0) {
      console.log('No se encontró el evento ACAC71. Asegúrate de que existe.');
      return;
    }
    const eventoId = res.rows[0].id;
    console.log(`Evento encontrado: ${eventoId}`);

    // Limpiar peleas y partidos existentes de este evento para no duplicar si se corre varias veces
    await client.query('DELETE FROM peleas WHERE evento_id = $1', [eventoId]);
    await client.query('DELETE FROM aves_derby WHERE evento_id = $1', [eventoId]);
    await client.query('DELETE FROM partidos_derby WHERE evento_id = $1', [eventoId]);
    console.log('Limpieza previa de peleas y partidos del evento completada.');

    // Create 20 Partidos
    const partidosIds = [];
    const nombres = ['Rancho El Porvenir', 'Hacienda Don Miguel', 'Los Valientes', 'Gallos Finos MX', 'Cresta Roja', 'El Paraíso', 'La Cima', 'Espolones de Oro', 'Hermanos Rodriguez', 'Las Palmas', 'El Dorado', 'Pico de Plata', 'Gavilanes', 'Plumas Sangrientas', 'El Centenario', 'Tradición Gallera', 'La Fortaleza', 'Halcones Reales', 'Tierra Brava', 'Legado de Acero'];
    
    for (let i = 0; i < 20; i++) {
        const pRes = await client.query(`
            INSERT INTO partidos_derby (evento_id, nombre_partido, representante, estado)
            VALUES ($1, $2, $3, 'aprobado')
            RETURNING id, nombre_partido
        `, [eventoId, nombres[i], `Rep. ${nombres[i]}`]);
        partidosIds.push(pRes.rows[0]);
    }
    console.log('20 Partidos creados.');

    // Create aves
    const avesDePartidos = [];
    for (let i = 0; i < partidosIds.length; i++) {
        const p = partidosIds[i];
        const avesParaEstePartido = [];
        for (let j = 1; j <= 2; j++) {
            const peso = (Math.random() * (2.4 - 2.0) + 2.0).toFixed(2);
            const aRes = await client.query(`
                INSERT INTO aves_derby (evento_id, partido_id, anillo, placa, peso_kg, estado)
                VALUES ($1, $2, $3, $4, $5, 'pesado')
                RETURNING id, anillo, placa, peso_kg
            `, [eventoId, `A-${(i+1)*100 + j}`, p.nombre_partido, peso]);
            avesParaEstePartido.push(aRes.rows[0]);
        }
        avesDePartidos.push({ partido: p, aves: avesParaEstePartido });
    }
    console.log('Aves (40) creadas y pesadas.');

    // Generate 10 peleas
    for (let i = 0; i < 10; i++) {
        const pRojo = avesDePartidos[i];
        const pVerde = avesDePartidos[19 - i]; 
        
        const aveRojo = pRojo.aves[0];
        const aveVerde = pVerde.aves[0];

        await client.query(`
            INSERT INTO peleas (
                evento_id, numero_pelea, ronda, 
                ave_rojo_id, partido_rojo_id, peso_rojo, placa_rojo, anillo_rojo,
                ave_verde_id, partido_verde_id, peso_verde, placa_verde, anillo_verde,
                estado
            ) VALUES (
                $1, $2, 1,
                $3, $4, $5, $6, $7,
                $8, $9, $10, $11, $12,
                'programada'
            )
        `, [
            eventoId, i + 1,
            aveRojo.id, pRojo.partido.id, aveRojo.peso_kg, aveRojo.placa, aveRojo.anillo,
            aveVerde.id, pVerde.partido.id, aveVerde.peso_kg, aveVerde.placa, aveVerde.anillo
        ]);
    }
    console.log('10 Peleas creadas para la Ronda 1.');

    // Actualizar evento
    await client.query("UPDATE eventos SET estado = 'programado' WHERE id = $1", [eventoId]);
    
    await client.query('COMMIT');
    console.log('¡Evento ACAC71 rellenado con datos exitosamente!');
  } catch(e) {
    await client.query('ROLLBACK');
    console.error('Error durante la inserción:', e);
  } finally {
    client.release();
    pool.end();
  }
}

seed();
