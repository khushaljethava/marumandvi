// Import places into SQLite.
//   npm run import:places -- mandvi scrape/mandvi_places.geojson [--replace]
// Accepts GeoJSON (Point features with properties title|name, category, place_id, review_rating, review_count)
// or a JSON array of { n|name, c|category, lat, lon, id? }. Points outside the city's map are skipped.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [city, file, flag] = process.argv.slice(2);
if (!/^[a-z0-9-]{1,40}$/.test(city || '') || !file) {
  console.error('usage: node server/import-places.js <city> <places.geojson|json> [--replace]');
  process.exit(1);
}

const meta = JSON.parse(readFileSync(path.join(root, 'cities', city, 'meta.json'), 'utf8'));
const [x1, y1, x2, y2] = meta.bbox;
const raw = JSON.parse(readFileSync(file, 'utf8'));
const rows = (raw.type === 'FeatureCollection' ? raw.features : raw).map(f => {
  const p = f.properties || f;
  const [lon, lat] = f.geometry?.coordinates ?? [p.lon ?? p.longitude, p.lat ?? p.latitude];
  const num = v => (v === '' || v == null || Number.isNaN(+v) ? null : +v);
  return {
    id: String(p.place_id ?? p.id ?? `${lat},${lon}`), name: String(p.title ?? p.name ?? p.n ?? '').trim(),
    category: (p.category ?? p.c ?? null) || null, lat: +lat, lon: +lon, rating: num(p.review_rating ?? p.rating),
    reviews: num(p.review_count),
  };
});

const db = openDb(process.env.DB_FILE || path.join(root, 'data', 'game.db'));
const ins = db.prepare(`INSERT INTO places (city, source_id, name, category, lat, lon, rating, review_count)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (city, source_id) DO UPDATE SET name = excluded.name, category = excluded.category,
    lat = excluded.lat, lon = excluded.lon, rating = excluded.rating, review_count = excluded.review_count`);

let ok = 0;
const skipped = [];
db.exec('BEGIN');
try {
  if (flag === '--replace') db.prepare('DELETE FROM places WHERE city = ?').run(city);
  for (const r of rows) {
    const inside = r.lon >= x1 && r.lon <= x2 && r.lat >= y1 && r.lat <= y2;
    if (!r.name || !Number.isFinite(r.lat) || !Number.isFinite(r.lon) || !inside) { skipped.push(r.name || '(no name)'); continue; }
    ins.run(city, r.id, r.name.slice(0, 120), r.category?.slice(0, 60) ?? null, r.lat, r.lon, r.rating, r.reviews);
    ok++;
  }
  db.exec('COMMIT');
} catch (e) {
  db.exec('ROLLBACK');
  throw e;
}
const total = db.prepare('SELECT count(*) n FROM places WHERE city = ?').get(city).n;
console.log(`imported ${ok}, skipped ${skipped.length} (missing name/coords or outside the ${city} map), ${total} places in db`);
if (skipped.length) console.log('skipped:', skipped.slice(0, 15).join(' | '), skipped.length > 15 ? '…' : '');
