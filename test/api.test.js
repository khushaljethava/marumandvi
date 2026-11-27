// API tests against an in-memory database. Run: npm test
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';
import { openDb } from '../server/db.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let server, base, db;

before(async () => {
  db = openDb(':memory:');
  db.prepare("INSERT INTO places (city, source_id, name, category, lat, lon) VALUES ('mandvi', 'x1', 'Test Temple', 'Hindu temple', 22.83, 69.35)").run();
  server = http.createServer(createApp({ db, root }));
  await new Promise(r => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});
after(() => { server.close(); db.close(); });

const call = (method, url, { body, token, headers = {} } = {}) => fetch(base + url, {
  method,
  headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }), ...headers },
  body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
});

test('create player, save and load progress', async () => {
  const r = await call('POST', '/api/players', { body: { name: '  Khushi  Patel ' } });
  assert.equal(r.status, 201);
  const p = await r.json();
  assert.equal(p.name, 'Khushi Patel');
  assert.match(p.token, /^[a-f0-9]{64}$/);

  const me = await (await call('GET', '/api/me', { token: p.token })).json();
  assert.deepEqual(me, { id: p.id, name: 'Khushi Patel' });

  const empty = await (await call('GET', '/api/progress/mandvi', { token: p.token })).json();
  assert.deepEqual(empty, { xp: 0, coins: 0, data: {}, updatedAt: null });

  const save = { xp: 340, coins: 120, data: { got: ['kite1', 'kite7'], owned: ['walk', 'scooter'], pos: [1.5, -20] } };
  assert.equal((await call('PUT', '/api/progress/mandvi', { token: p.token, body: save })).status, 204);
  const back = await (await call('GET', '/api/progress/mandvi', { token: p.token })).json();
  assert.equal(back.xp, 340); assert.equal(back.coins, 120); assert.deepEqual(back.data, save.data);
  assert.ok(back.updatedAt);

  const renamed = await (await call('PATCH', '/api/me', { token: p.token, body: { name: 'Khushi' } })).json();
  assert.equal(renamed.name, 'Khushi');
});

test('players cannot read or write without a valid token', async () => {
  assert.equal((await call('GET', '/api/progress/mandvi')).status, 401);
  assert.equal((await call('GET', '/api/progress/mandvi', { token: 'f'.repeat(64) })).status, 401);
  assert.equal((await call('PUT', '/api/progress/mandvi', { token: 'not-hex', body: { xp: 1, coins: 1, data: {} } })).status, 401);
});

test('progress is validated', async () => {
  const { token } = await (await call('POST', '/api/players', { body: { name: 'Val' } })).json();
  for (const bad of [{ xp: -1, coins: 0, data: {} }, { xp: 1.5, coins: 0, data: {} }, { xp: 1, coins: 0, data: [] },
    { xp: 1, coins: '5', data: {} }, { xp: 2e9, coins: 0, data: {} }]) {
    assert.equal((await call('PUT', '/api/progress/mandvi', { token, body: bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call('PUT', '/api/progress/mandvi', { token, body: '{nope' })).status, 400);
  assert.equal((await call('PUT', '/api/progress/mandvi', { token, body: { xp: 1, coins: 1, data: { big: 'x'.repeat(70000) } } })).status, 413);
  assert.equal((await call('GET', '/api/progress/Bad_City!', { token })).status, 400);
});

test('names are validated', async () => {
  for (const name of ['', '   ', 'x'.repeat(25), '<script>', 42]) {
    assert.equal((await call('POST', '/api/players', { body: { name } })).status, 400, String(name));
  }
  assert.equal((await call('POST', '/api/players', { body: { name: 'માંડવી Raj' } })).status, 201, 'Gujarati names allowed');
});

test('places come from sqlite', async () => {
  const r = await call('GET', '/api/cities/mandvi/places');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), [{ n: 'Test Temple', c: 'Hindu temple', lat: 22.83, lon: 69.35, r: null }]);
  assert.deepEqual(await (await call('GET', '/api/cities/nowhere/places')).json(), []);
});

test('map data is served gzipped, path traversal is blocked', async () => {
  const r = await call('GET', '/cities/mandvi/meta.json', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).origin.lat, 22.833334);
  const big = await call('GET', '/cities/mandvi/buildings.json', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(big.headers.get('content-encoding'), 'gzip');
  await big.arrayBuffer();
  for (const bad of ['/cities/../package.json', '/cities/%2e%2e/package.json', '/cities/..%2fpackage.json',
    '/..%2f..%2fpackage.json', '/cities/..%2f..%2fserver%2fapp.js']) {
    const r2 = await call('GET', bad); // 404, or the SPA's index.html once built: never the real file
    const text = await r2.text();
    assert(!text.includes('"people-of-mandvi"') && !text.includes('createApp'), `${bad} leaked a project file`);
  }
  assert.equal((await call('GET', '/api/nope')).status, 404);
});
