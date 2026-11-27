// HTTP API + static files. Zero dependencies: node:http handler, node:sqlite db.
import { createHash, randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const CITY_RE = /^[a-z0-9-]{1,40}$/;
const NAME_RE = /^[\p{L}\p{M}\p{N} ._'-]{1,24}$/u; // \p{M}: Gujarati/Devanagari vowel signs
const MAX_BODY = 64 * 1024;
const MAX_INT = 1e9;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.glb': 'model/gltf-binary', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};
const COMPRESS = new Set(['.html', '.js', '.css', '.json', '.svg', '.txt']);
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data: blob:",
  "connect-src 'self' https://api.open-meteo.com https://air-quality-api.open-meteo.com", "frame-ancestors 'none'",
].join('; ');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const sha256 = s => createHash('sha256').update(s).digest('hex');

function send(res, status, body, headers = {}) {
  const json = body === undefined ? undefined : JSON.stringify(body);
  res.writeHead(status, { ...(json !== undefined && { 'Content-Type': TYPES['.json'] }), 'Cache-Control': 'no-store', ...headers });
  res.end(json);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => { size += c.length; if (size <= MAX_BODY) chunks.push(c); }); // drain extra so the 413 reaches the client
    req.on('end', () => {
      if (size > MAX_BODY) return reject(new HttpError(413, 'body too large'));
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new HttpError(400, 'invalid JSON')); }
    });
    req.on('error', reject);
  });
}

const isInt = (v, max = MAX_INT) => Number.isInteger(v) && v >= 0 && v <= max;
const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

export function createApp({ db, root }) {
  const dist = path.join(root, 'web', 'dist');
  const citiesDir = path.join(root, 'cities');
  const q = {
    newPlayer: db.prepare('INSERT INTO players (name, token_hash) VALUES (?, ?) RETURNING id, name'),
    playerByToken: db.prepare('SELECT id, name FROM players WHERE token_hash = ?'),
    rename: db.prepare('UPDATE players SET name = ? WHERE id = ?'),
    getProgress: db.prepare('SELECT xp, coins, data, updated_at FROM progress WHERE player_id = ? AND city = ?'),
    putProgress: db.prepare(`INSERT INTO progress (player_id, city, xp, coins, data, updated_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT (player_id, city) DO UPDATE SET xp = excluded.xp, coins = excluded.coins, data = excluded.data, updated_at = excluded.updated_at`),
    places: db.prepare('SELECT name, category, lat, lon, rating FROM places WHERE city = ? ORDER BY id'),
  };

  // ponytail: in-memory limiter, per process. Move to a shared store if we run more than one instance.
  const signups = new Map();
  function limitSignup(ip) {
    const now = Date.now(), recent = (signups.get(ip) || []).filter(t => now - t < 3600e3);
    if (recent.length >= 20) throw new HttpError(429, 'too many new players from this address, try later');
    recent.push(now);
    signups.set(ip, recent);
  }

  function auth(req) {
    const m = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '');
    const player = m && q.playerByToken.get(sha256(m[1]));
    if (!player) throw new HttpError(401, 'unknown or missing player token');
    return player;
  }
  const cityParam = c => { if (!CITY_RE.test(c)) throw new HttpError(400, 'bad city id'); return c; };
  const cleanName = n => {
    const name = typeof n === 'string' ? n.trim().replace(/\s+/g, ' ') : '';
    if (!NAME_RE.test(name)) throw new HttpError(400, 'name must be 1-24 letters, numbers, spaces or . _ \' -');
    return name;
  };

  async function api(req, res, parts) {
    const [resource, a, b] = parts; // /api/<resource>/<a>/<b>
    const M = req.method;

    if (resource === 'health' && M === 'GET') return send(res, 200, { ok: true });

    if (resource === 'players' && !a && M === 'POST') {
      const body = await readJson(req);
      const name = cleanName(body.name);
      limitSignup(req.socket.remoteAddress);
      const token = randomBytes(32).toString('hex');
      const p = q.newPlayer.get(name, sha256(token));
      return send(res, 201, { id: p.id, name: p.name, token });
    }

    if (resource === 'me' && !a) {
      const p = auth(req);
      if (M === 'GET') return send(res, 200, p);
      if (M === 'PATCH') {
        const name = cleanName((await readJson(req)).name);
        q.rename.run(name, p.id);
        return send(res, 200, { ...p, name });
      }
    }

    if (resource === 'progress' && a && !b) {
      const p = auth(req), city = cityParam(a);
      if (M === 'GET') {
        const row = q.getProgress.get(p.id, city);
        return send(res, 200, row ? { xp: row.xp, coins: row.coins, data: JSON.parse(row.data), updatedAt: row.updated_at }
          : { xp: 0, coins: 0, data: {}, updatedAt: null });
      }
      if (M === 'PUT') {
        const { xp, coins, data } = await readJson(req);
        // ponytail: trusts the client's totals (solo game). Validate per-event server-side before adding leaderboards.
        if (!isInt(xp) || !isInt(coins) || !isPlainObject(data)) throw new HttpError(400, 'xp and coins must be integers >= 0, data an object');
        const json = JSON.stringify(data);
        if (json.length > 48 * 1024) throw new HttpError(413, 'progress data too large');
        q.putProgress.run(p.id, city, xp, coins, json);
        return send(res, 204);
      }
    }

    if (resource === 'cities' && a && b === 'places' && M === 'GET') {
      const rows = q.places.all(cityParam(a));
      return send(res, 200, rows.map(r => ({ n: r.name, c: r.category || 'place', lat: r.lat, lon: r.lon, r: r.rating })),
        { 'Cache-Control': 'public, max-age=300' });
    }

    throw new HttpError(404, 'no such endpoint');
  }

  // Static files with in-memory gzip cache keyed by mtime.
  const cache = new Map();
  async function serveFile(req, res, file, cacheControl) {
    let st;
    try { st = await stat(file); } catch { return false; }
    if (!st.isFile()) return false;
    const ext = path.extname(file).toLowerCase();
    let hit = cache.get(file);
    if (!hit || hit.mtimeMs !== st.mtimeMs) {
      const body = await readFile(file);
      hit = { mtimeMs: st.mtimeMs, body, gz: COMPRESS.has(ext) && body.length > 1024 ? gzipSync(body) : null, etag: `"${st.size}-${st.mtimeMs}"` };
      cache.set(file, hit);
    }
    const headers = { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': cacheControl, ETag: hit.etag, Vary: 'Accept-Encoding' };
    if (ext === '.html') headers['Content-Security-Policy'] = CSP;
    if (req.headers['if-none-match'] === hit.etag) { res.writeHead(304, headers); res.end(); return true; }
    const useGz = hit.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    if (useGz) headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : useGz ? hit.gz : hit.body);
    return true;
  }
  const safeJoin = (base, p) => {
    const full = path.resolve(base, '.' + path.posix.normalize('/' + p));
    return full === base || full.startsWith(base + path.sep) ? full : null;
  };

  return async function handler(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    try {
      const url = new URL(req.url, 'http://x');
      let pathname;
      try { pathname = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'bad url'); }

      if (pathname.startsWith('/api/')) return await api(req, res, pathname.slice(5).split('/').filter(Boolean));
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method not allowed');

      if (pathname.startsWith('/cities/')) {
        const file = safeJoin(citiesDir, pathname.slice('/cities/'.length));
        if (file && await serveFile(req, res, file, 'public, max-age=3600')) return;
        throw new HttpError(404, 'not found');
      }

      const file = safeJoin(dist, pathname);
      const hashed = pathname.startsWith('/assets/');
      if (file && pathname !== '/' && await serveFile(req, res, file, hashed ? 'public, max-age=31536000, immutable' : 'public, max-age=300')) return;
      if (hashed) throw new HttpError(404, 'not found');
      // SPA fallback
      if (await serveFile(req, res, path.join(dist, 'index.html'), 'no-cache')) return;
      throw new HttpError(503, 'frontend not built: run `npm run build`, or use `npm run dev`');
    } catch (err) {
      const status = err.status || 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) send(res, status, { error: status === 500 ? 'internal error' : err.message });
      else res.end();
    }
  };
}
