'use strict';

/**
 * Recording Service — controls OME FILE publisher via REST API.
 *
 * OME API docs: https://airensoft.gitbook.io/ovenmediaengine/rest-api/v1/virtualhost/application/recording
 *
 * Flow:
 *   1. iniciar-pelea  → startRecording(streamKey)  → POST OME /recording:start
 *   2. resultado-pelea → stopRecording(streamKey)   → POST OME /recording:stop
 *   3. cron/post-hook  → transferToMaster()         → rsync MP4 to Master VPS
 */

const OME_API_BASE = 'http://genesispro-ome:8081/v1';
const OME_ACCESS_TOKEN = process.env.OME_API_SECRET || process.env.OME_API_TOKEN || 'genesispro_ome_api_2024';
const VHOST = 'default';
const APP = 'live';

async function omeRequest(method, path, body) {
  const url = `${OME_API_BASE}${path}`;
  const options = {
    method,
    headers: {
      'Authorization': `Basic ${Buffer.from(OME_ACCESS_TOKEN).toString('base64')}`,
      'Content-Type': 'application/json',
    },
  };
  if (body) options.body = JSON.stringify(body);

  try {
    const res = await fetch(url, options);
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
    console.log(`[recording] ${method} ${path} → ${res.status}`, JSON.stringify(data).slice(0, 200));
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    console.error(`[recording] ${method} ${path} error:`, err.message);
    return { ok: false, status: 0, data: null, error: err.message };
  }
}

/**
 * Start recording a stream.
 * @param {string} streamKey - e.g. "evento_127C4D_anilloA"
 * @returns {object} { success, data }
 */
async function startRecording(streamKey) {
  const result = await omeRequest(
    'POST',
    `/vhosts/${VHOST}/apps/${APP}:startRecord`,
    {
      id: streamKey,
      stream: {
        name: streamKey,
      },
    }
  );
  return { success: result.ok, data: result.data };
}

/**
 * Stop recording a stream.
 * @param {string} streamKey - e.g. "evento_127C4D_anilloA"
 * @returns {object} { success, data }
 */
async function stopRecording(streamKey) {
  const result = await omeRequest(
    'POST',
    `/vhosts/${VHOST}/apps/${APP}:stopRecord`,
    {
      id: streamKey,
    }
  );
  return { success: result.ok, data: result.data };
}

/**
 * List active recordings.
 */
async function listRecordings() {
  const result = await omeRequest(
    'POST',
    `/vhosts/${VHOST}/apps/${APP}:records`,
    {}
  );
  return { success: result.ok, data: result.data };
}

module.exports = { startRecording, stopRecording, listRecordings };
