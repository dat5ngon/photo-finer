// Run: node --test feedback/test
import assert from 'node:assert/strict';
import { test } from 'node:test';

import worker, { parseRating } from '../src/worker.js';

const ORIGIN = 'https://example.github.io';
const good = { rating: 'up', modelVersion: 'v2', backend: 'webgpu', device: 'desktop', mode: 'upscale', scale: 4 };

function fakeEnv({ limited = false } = {}) {
  const inserts = [];
  return {
    inserts,
    ALLOWED_ORIGINS: `${ORIGIN}, https://other.example`,
    RATE_LIMITER: { limit: async () => ({ success: !limited }) },
    DB: {
      prepare(sql) {
        return {
          bind: (...args) => ({ run: async () => inserts.push({ sql, args }) }),
          all: async () => ({ results: [{ model_version: 'v2', backend: 'webgpu', device: 'desktop', up: 3, down: 1, total: 4 }] }),
        };
      },
    },
  };
}

function post(body, { origin = ORIGIN, type = 'application/json' } = {}) {
  const headers = { 'Content-Type': type };
  if (origin) headers.Origin = origin;
  return new Request('https://feedback.example/ratings', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
}

test('accepts a valid rating and stores it with bound parameters', async () => {
  const env = fakeEnv();
  const response = await worker.fetch(post(good), env);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal(env.inserts.length, 1);
  assert.match(env.inserts[0].sql, /VALUES \(\?1, \?2, \?3, \?4, \?5, \?6, \?7\)/);
  assert.deepEqual(env.inserts[0].args.slice(1), ['v2', 'up', 'webgpu', 'desktop', 'upscale', 4]);
  assert.match(env.inserts[0].args[0], /^\d{4}-\d{2}-\d{2}$/);
});

test('rejects bad values, extra fields and missing fields', () => {
  assert.equal(parseRating(JSON.stringify({ ...good, rating: 'meh' })), null);
  assert.equal(parseRating(JSON.stringify({ ...good, modelVersion: "v1'; DROP TABLE ratings;--" })), null);
  assert.equal(parseRating(JSON.stringify({ ...good, scale: '4' })), null);
  assert.equal(parseRating(JSON.stringify({ ...good, mode: 'other' })), null);
  assert.deepEqual(parseRating(JSON.stringify({ ...good, mode: 'finer', scale: 1 })), { ...good, mode: 'finer', scale: 1 });
  assert.equal(parseRating(JSON.stringify({ ...good, photo: 'data:image/jpeg;base64,AAAA' })), null);
  const { device, ...missing } = good;
  assert.equal(parseRating(JSON.stringify(missing)), null);
  assert.equal(parseRating('not json'), null);
  assert.equal(parseRating('[]'), null);
  assert.deepEqual(parseRating(JSON.stringify(good)), good);
});

test('refuses unknown origins, wrong content type, big bodies and rate-limited clients', async () => {
  assert.equal((await worker.fetch(post(good, { origin: 'https://evil.example' }), fakeEnv())).status, 403);
  assert.equal((await worker.fetch(post(good, { origin: null }), fakeEnv())).status, 403);
  assert.equal((await worker.fetch(post(good, { type: 'text/plain' }), fakeEnv())).status, 415);
  assert.equal((await worker.fetch(post('x'.repeat(2000)), fakeEnv())).status, 400);
  assert.equal((await worker.fetch(post(good), fakeEnv({ limited: true }))).status, 429);
});

test('answers CORS preflight only for allowed origins', async () => {
  const preflight = (origin) => new Request('https://feedback.example/ratings', { method: 'OPTIONS', headers: { Origin: origin } });
  const ok = await worker.fetch(preflight(ORIGIN), fakeEnv());
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('Access-Control-Allow-Headers'), 'Content-Type');
  assert.equal((await worker.fetch(preflight('https://evil.example'), fakeEnv())).status, 403);
});

test('serves totals per version and 404 elsewhere', async () => {
  const stats = await worker.fetch(new Request('https://feedback.example/stats'), fakeEnv());
  assert.equal(stats.status, 200);
  assert.equal((await stats.json()).stats[0].total, 4);
  assert.equal((await worker.fetch(new Request('https://feedback.example/'), fakeEnv())).status, 404);
});
