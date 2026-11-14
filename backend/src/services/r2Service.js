'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const util = require('util');
const execFileAsync = util.promisify(execFile);

const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID || '9972f748f0b0e766a4e6814243bf82ad';
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID || '1c32a17b7e271f98a368d53f319a4166';
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY || '061c4622bc9cf5b509c19296dfd03f467214d2733a5eb1bc2387cc8bbe7f14e0';
const R2_BUCKET_NAME = process.env.R2_BUCKET_NAME || 'genesispro-peleas';
const R2_PUBLIC_DOMAIN = (process.env.R2_PUBLIC_DOMAIN || 'https://pub-bf891459787e4100ab40446b977e6523.r2.dev').replace(/\/+$/, '');
const R2_S3_ENDPOINT = (process.env.R2_S3_ENDPOINT || `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`).replace(/\/+$/, '');

const OME_API_HOST = process.env.OME_API_HOST || 'genesispro-ome';
const OME_API_PORT = process.env.OME_API_PORT || '8081';
const OME_API_TOKEN = process.env.OME_API_SECRET || process.env.OME_API_TOKEN || 'genesispro_ome_api_2024';
const RECORDINGS_DIR = process.env.RECORDINGS_DIR || '/recordings';

// In-memory tracker for fights undergoing ring transfers (peleaId -> currentSegmentIndex)
const fightSegmentsMap = new Map();

function hmac(key, string) {
  return crypto.createHmac('sha256', key).update(string).digest();
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Uploads a buffer or file to Cloudflare R2 using native AWS SigV4
 */
async function uploadToR2({ key, fileBuffer, filePath, contentType = 'video/mp4' }) {
  const content = fileBuffer || (filePath ? fs.readFileSync(filePath) : null);
  if (!content) throw new Error('Se requiere fileBuffer o filePath para subir a R2.');

  const date = new Date();
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto';

  const endpointUrl = new URL(R2_S3_ENDPOINT);
  const host = endpointUrl.host;
  const cleanKey = String(key).replace(/^\/+/, '');
  const uri = `/${R2_BUCKET_NAME}/${cleanKey}`;

  const payloadHash = sha256(content);
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = ['PUT', uri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256(canonicalRequest)].join('\n');

  const kDate = hmac('AWS4' + R2_SECRET_ACCESS_KEY, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authHeader = `AWS4-HMAC-SHA256 Credential=${R2_ACCESS_KEY_ID}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await fetch(`${R2_S3_ENDPOINT}${uri}`, {
    method: 'PUT',
    headers: {
      'Host': host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      'Authorization': authHeader,
      'Content-Type': contentType
    },
    body: content
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Error R2 HTTP ${res.status}: ${errBody}`);
  }

  const publicUrl = `${R2_PUBLIC_DOMAIN}/${cleanKey}`;
  return {
    success: true,
    key: cleanKey,
    publicUrl,
    sizeBytes: content.length
  };
}

/**
 * Starts a live recording in OvenMediaEngine for a specific fight segment
 */
async function startFightRecording({ peleaId, numeroPelea, streamName = 'anillo_a', segment = 1 }) {
  try {
    fightSegmentsMap.set(peleaId, segment);
    const recordId = `pelea_${peleaId}_seg_${segment}`;
    const endpoint = `http://${OME_API_HOST}:${OME_API_PORT}/v1/vhosts/default/apps/live:startRecord`;
    const authHeader = 'Basic ' + Buffer.from(OME_API_TOKEN).toString('base64');

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authHeader
      },
      body: JSON.stringify({
        id: recordId,
        stream: {
          name: streamName
        },
        filePath: `${RECORDINGS_DIR}/peleas/pelea_${peleaId}_seg_${segment}.mp4`,
        infoPath: `${RECORDINGS_DIR}/peleas/pelea_${peleaId}_seg_${segment}.info`
      })
    });

    const json = await res.json().catch(() => ({}));
    console.log(`[R2 Recording Service] StartRecord Pelea #${numeroPelea} (ID ${peleaId}, Seg ${segment}, Stream ${streamName}):`, json);
    return { ok: res.ok, recordId, json };
  } catch (err) {
    console.warn(`[R2 Recording Service Warning] startFightRecording failed:`, err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * Transfers a fight recording when moved between Anillo 1 and Anillo 2
 */
async function transferFightRing({ peleaId, numeroPelea, toRing }) {
  try {
    const curSeg = fightSegmentsMap.get(peleaId) || 1;
    const oldRecordId = `pelea_${peleaId}_seg_${curSeg}`;

    // 1. Stop current segment in OME
    const stopEndpoint = `http://${OME_API_HOST}:${OME_API_PORT}/v1/vhosts/default/apps/live:stopRecord`;
    const authHeader = 'Basic ' + Buffer.from(OME_API_TOKEN).toString('base64');
    await fetch(stopEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': authHeader },
      body: JSON.stringify({ id: oldRecordId })
    }).catch(e => console.warn('[R2 transferFightRing stopRecord warn]:', e.message));

    // 2. Start next segment in target ring stream
    const nextSeg = curSeg + 1;
    fightSegmentsMap.set(peleaId, nextSeg);
    const newStream = (Number(toRing) === 2) ? 'anillo_b' : 'anillo_a';

    await new Promise(r => setTimeout(r, 600));
    const startRes = await startFightRecording({
      peleaId,
      numeroPelea,
      streamName: newStream,
      segment: nextSeg
    });
    console.log(`[R2 Recording Service] Pelea #${numeroPelea} transferida a Anillo ${toRing} (Seg #${nextSeg}):`, startRes);
    return { ok: true, segment: nextSeg };
  } catch (err) {
    console.warn('[R2 transferFightRing error]:', err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * Stops OME recording, concatenates multi-ring segments if needed with FFmpeg,
 * uploads the complete MP4 clip to Cloudflare R2 and updates DB
 */
async function stopAndUploadFightRecording({ peleaId, numeroPelea, eventoId, partidoRojo, partidoVerde, ganador, dbClient }) {
  try {
    const curSeg = fightSegmentsMap.get(peleaId) || 1;
    const recordId = `pelea_${peleaId}_seg_${curSeg}`;
    const endpoint = `http://${OME_API_HOST}:${OME_API_PORT}/v1/vhosts/default/apps/live:stopRecord`;
    const authHeader = 'Basic ' + Buffer.from(OME_API_TOKEN).toString('base64');

    await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authHeader
      },
      body: JSON.stringify({ id: recordId })
    }).catch(e => console.warn('[R2 Recording Service stopRecord warn]:', e.message));

    // Wait 2.5 seconds for OME to close and flush MP4 container
    await new Promise(r => setTimeout(r, 2500));

    const peleasDir = path.join(RECORDINGS_DIR, 'peleas');
    if (!fs.existsSync(peleasDir)) {
      console.warn(`[R2 Recording Service] Directorio ${peleasDir} no encontrado.`);
      return null;
    }

    // Discover all segment files for this fight
    const allFiles = fs.readdirSync(peleasDir);
    const segFiles = allFiles
      .filter(f => (f.startsWith(`pelea_${peleaId}_seg_`) || f === `pelea_${peleaId}.mp4`) && f.endsWith('.mp4'))
      .sort();

    if (segFiles.length === 0) {
      console.warn(`[R2 Recording Service] No se encontraron archivos de video para Pelea #${numeroPelea} (ID ${peleaId}).`);
      return null;
    }

    let finalMp4Path = path.join(peleasDir, segFiles[0]);
    let mergedTempPath = null;

    // Multi-segment concatenation (Pelea transferred between rings)
    if (segFiles.length > 1) {
      console.log(`[R2 Recording Service] Concatenando ${segFiles.length} segmentos para Pelea #${numeroPelea}...`);
      const concatListFile = path.join(peleasDir, `concat_${peleaId}.txt`);
      const listContent = segFiles.map(f => `file '${path.join(peleasDir, f)}'`).join('\n');
      fs.writeFileSync(concatListFile, listContent, 'utf8');

      mergedTempPath = path.join(peleasDir, `pelea_${peleaId}_merged.mp4`);
      try {
        await execFileAsync('ffmpeg', [
          '-y',
          '-f', 'concat',
          '-safe', '0',
          '-i', concatListFile,
          '-c', 'copy',
          mergedTempPath
        ]);
        finalMp4Path = mergedTempPath;
        console.log(`[R2 Recording Service] ¡Fusión completada con éxito para Pelea #${numeroPelea}!`);
      } catch (ffErr) {
        console.error('[R2 FFmpeg Concat Error]:', ffErr.message);
        // Fallback to latest segment if concat fails
        finalMp4Path = path.join(peleasDir, segFiles[segFiles.length - 1]);
      } finally {
        if (fs.existsSync(concatListFile)) fs.unlinkSync(concatListFile);
      }
    }

    if (!fs.existsSync(finalMp4Path)) {
      console.warn(`[R2 Recording Service] Archivo final ${finalMp4Path} no existe.`);
      return null;
    }

    const stats = fs.statSync(finalMp4Path);
    if (stats.size < 50000) {
      console.warn(`[R2 Recording Service] Archivo ${finalMp4Path} es demasiado pequeño (${stats.size} bytes).`);
      return null;
    }

    // Clean names for friendly S3 key
    const cleanRojo = String(partidoRojo || 'Rojo')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9]/g, '_')
      .slice(0, 30);
    const cleanVerde = String(partidoVerde || 'Verde')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9]/g, '_')
      .slice(0, 30);

    const r2Key = `evento_${eventoId || 'gral'}/Pelea_${numeroPelea}_${cleanRojo}_vs_${cleanVerde}_id${peleaId}.mp4`;

    console.log(`[R2 Recording Service] Subiendo Pelea #${numeroPelea} a Cloudflare R2 (${(stats.size / 1024 / 1024).toFixed(2)} MB)...`);
    const uploadRes = await uploadToR2({
      key: r2Key,
      filePath: finalMp4Path,
      contentType: 'video/mp4'
    });

    console.log(`[R2 Recording Service] ¡Pelea #${numeroPelea} subida con éxito! URL: ${uploadRes.publicUrl}`);

    // Update database
    if (dbClient) {
      await dbClient.query(
        `UPDATE lb_peleas
         SET video_url = $1,
             video_size_bytes = $2,
             grabacion_estado = 'disponible'
         WHERE id = $3`,
        [uploadRes.publicUrl, stats.size, peleaId]
      );
    }

    // Safely delete all local segment files and merged temp to preserve VPS SSD space
    try {
      for (const f of segFiles) {
        const pth = path.join(peleasDir, f);
        if (fs.existsSync(pth)) fs.unlinkSync(pth);
        const infoPth = pth.replace('.mp4', '.info');
        if (fs.existsSync(infoPth)) fs.unlinkSync(infoPth);
      }
      if (mergedTempPath && fs.existsSync(mergedTempPath)) {
        fs.unlinkSync(mergedTempPath);
      }
      fightSegmentsMap.delete(peleaId);
      console.log(`[R2 Recording Service] Archivos locales liberados del disco SSD.`);
    } catch (_) {}

    return uploadRes;
  } catch (err) {
    console.error(`[R2 Recording Service Error in stopAndUploadFightRecording]:`, err);
    return null;
  }
}

module.exports = {
  uploadToR2,
  startFightRecording,
  transferFightRing,
  stopAndUploadFightRecording,
  R2_PUBLIC_DOMAIN,
  R2_BUCKET_NAME
};
