// Cloudflare Worker: receives AI result ratings and serves per-version totals.
// Stores no IP, no user agent and no exact time: only the day, the rating and its context.
const MAX_BODY_BYTES = 512;
const MODES = ['finer', 'denoise-light', 'denoise-strong', 'upscale'];
const FIELDS = {
  rating: (v) => v === 'up' || v === 'down',
  modelVersion: (v) => typeof v === 'string' && /^v\d{1,4}$/.test(v),
  backend: (v) => v === 'webgpu' || v === 'wasm',
  device: (v) => v === 'mobile' || v === 'desktop',
  mode: (v) => MODES.includes(v),
  scale: (v) => v === 1 || v === 2 || v === 4,
};

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!origin || !allowed.includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(body, status, headers = {}) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}

/** Returns the rating when the body has exactly the expected fields with allowed values, else null. */
export function parseRating(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const keys = Object.keys(data);
  if (keys.length !== Object.keys(FIELDS).length) return null;
  for (const key of keys) {
    if (!Object.hasOwn(FIELDS, key) || !FIELDS[key](data[key])) return null;
  }
  return data;
}

async function readBody(request) {
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_BODY_BYTES) return null;
  const text = await request.text();
  return new TextEncoder().encode(text).length > MAX_BODY_BYTES ? null : text;
}

async function postRating(request, env, cors) {
  if (!(request.headers.get('Content-Type') || '').startsWith('application/json')) return json({ error: 'expected JSON' }, 415, cors);
  if (env.RATE_LIMITER) {
    const { success } = await env.RATE_LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
    if (!success) return json({ error: 'too many ratings' }, 429, cors);
  }
  const text = await readBody(request);
  const rating = text === null ? null : parseRating(text);
  if (!rating) return json({ error: 'invalid rating' }, 400, cors);

  const day = new Date().toISOString().slice(0, 10);
  await env.DB.prepare('INSERT INTO ratings (day, model_version, rating, backend, device, mode, scale) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
    .bind(day, rating.modelVersion, rating.rating, rating.backend, rating.device, rating.mode, rating.scale)
    .run();
  return json(null, 204, cors);
}

async function getStats(env, cors) {
  const { results } = await env.DB.prepare(
    `SELECT model_version, mode, backend, device,
            SUM(rating = 'up') AS up, SUM(rating = 'down') AS down, COUNT(*) AS total
       FROM ratings GROUP BY model_version, mode, backend, device ORDER BY model_version, mode, backend, device`,
  ).all();
  return json({ stats: results }, 200, cors ?? {});
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const cors = corsHeaders(request, env);

    if (request.method === 'OPTIONS') return cors ? new Response(null, { status: 204, headers: cors }) : new Response(null, { status: 403 });
    if (pathname === '/ratings' && request.method === 'POST') {
      if (!cors) return json({ error: 'origin not allowed' }, 403);
      return postRating(request, env, cors);
    }
    if (pathname === '/stats' && request.method === 'GET') return getStats(env, cors);
    return json({ error: 'not found' }, 404, cors ?? {});
  },
};
