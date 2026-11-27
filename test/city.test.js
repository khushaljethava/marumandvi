// Run: node city.test.mjs [cityId]   — checks game logic against the real generated map data.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  toLocal, makeWorld, blocked, inBuilding, isWet, onRoad, pointInPoly, findNear,
  xpForLevel, levelOf, nextStreak, nearest, sunPos, sunTimes,
} from '../web/src/city.js';

const id = process.argv[2] || 'mandvi';
const load = f => JSON.parse(readFileSync(new URL(`../cities/${id}/${f}.json`, import.meta.url)));
const data = Object.fromEntries(['meta', 'buildings', 'ground', 'roads'].map(f => [f, load(f)]));
try { data.places = load('places'); } catch { data.places = []; } // optional, supplied later
const { meta } = data;

// Projection: JS must agree with the Python pipeline.
assert.deepEqual(toLocal(meta.origin.lat, meta.origin.lon, meta), [0, -0]);
const [x1, y1, x2, y2] = meta.bbox;
const [ax, az] = toLocal(y1, x1, meta), [bx, bz] = toLocal(y2, x2, meta);
assert(Math.abs(ax - meta.extentM.x[0]) < 0.2 && Math.abs(bx - meta.extentM.x[1]) < 0.2, 'x extent mismatch');
assert(Math.abs(az - meta.extentM.z[1]) < 0.2 && Math.abs(bz - meta.extentM.z[0]) < 0.2, 'z extent mismatch');
assert(Math.abs(Math.abs(toLocal(meta.origin.lat + 0.01, meta.origin.lon, meta)[1]) - 1106) < 10, '0.01° lat ≈ 1.1 km');

// Geometry primitives.
assert(pointInPoly(5, 5, [0, 0, 10, 0, 10, 10, 0, 10]) && !pointInPoly(15, 5, [0, 0, 10, 0, 10, 10, 0, 10]));

const w = makeWorld(data);

// Every building's interior blocks; pick each footprint's first-triangle centroid (inside for convex-ish shapes).
let inside = 0;
for (const b of data.buildings.slice(0, 500)) {
  const cx = (b[1] + b[3] + b[5]) / 3, cz = (b[2] + b[4] + b[6]) / 3;
  if (pointInPoly(cx, cz, b, 1)) { inside++; assert(blocked(w, cx, cz), 'building interior must block'); }
}
assert(inside > 300, 'sampled enough building interiors');

// Sea: far south edge of the map is the Gulf of Kutch.
assert(isWet(w, 0, meta.extentM.z[1] - 5), 'south edge should be sea');
assert(blocked(w, 0, meta.extentM.z[1] - 5) && !blocked(w, 0, meta.extentM.z[1] - 5, 'water'), 'sea: boats only');
// Outside the map always blocks.
assert(blocked(w, meta.extentM.x[1] + 50, 0) && blocked(w, meta.extentM.x[1] + 50, 0, 'water'));

// Bridges: some road vertex sits over water and must stay walkable.
const bridge = data.roads.flatMap(r => r.p.flatMap((v, i) => (i % 2 ? [] : [[v, r.p[i + 1]]])))
  .find(([x, z]) => isWet(w, x, z) && onRoad(w, x, z) && !inBuilding(w, x, z));
assert(bridge, 'expected at least one road crossing water (Rukmavati bridge)');
assert(!blocked(w, ...bridge), 'bridge must be walkable');

// Spawn search finds a walkable point near the origin.
const spawn = findNear(0, 0, (x, z) => !blocked(w, x, z) && onRoad(w, x, z), 300, 3);
assert(spawn && !blocked(w, ...spawn), 'spawn near origin');

// Places are real points inside the map.
for (const p of data.places) {
  const [x, z] = toLocal(p.lat, p.lon, meta);
  assert(p.n && Math.abs(x) < 4000 && Math.abs(z) < 3000, `place ${p.n} missing name or outside map`);
}

// Progression.
assert.equal(xpForLevel(1), 0); assert.equal(xpForLevel(2), 100); assert.equal(xpForLevel(5), 1000);
assert.equal(levelOf(0), 1); assert.equal(levelOf(99), 1); assert.equal(levelOf(100), 2); assert.equal(levelOf(1000), 5);
assert.deepEqual(nextStreak(null, '2026-11-24'), { day: '2026-11-24', count: 1, bonus: 10 });
assert.equal(nextStreak({ day: '2026-11-23', count: 3 }, '2026-11-24').count, 4);
assert.equal(nextStreak({ day: '2026-11-20', count: 3 }, '2026-11-24').count, 1);
assert.equal(nextStreak({ day: '2026-11-24', count: 3 }, '2026-11-24').bonus, 0);
assert.equal(nextStreak({ day: '2026-11-23', count: 9 }, '2026-11-24').bonus, 70, 'bonus caps at 7 days');
assert.equal(nearest(0, 0, [{ x: 50, z: 0 }], 10), null);
// Sun over Mandvi (22.83 N, 69.35 E, IST = UTC+5:30). Reference: NOAA solar calculator.
{
  const [lat, lon] = [22.83, 69.35];
  const noon = sunPos(Date.UTC(2026, 5, 21, 7, 24), lat, lon); // solar noon ~12:54 IST, June solstice
  assert(noon.el > 88 && noon.el <= 90.5, `solstice noon el ${noon.el}`);
  assert(sunPos(Date.UTC(2026, 11, 21, 19, 0), lat, lon).el < -30); // 00:30 IST: deep night
  const morn = sunPos(Date.UTC(2026, 2, 20, 3, 30), lat, lon); // 09:00 IST equinox: low in the east
  assert(morn.el > 20 && morn.el < 40 && morn.az > 80 && morn.az < 120, `morning ${JSON.stringify(morn)}`);
  const { rise, set } = sunTimes(new Date(Date.UTC(2026, 2, 19, 18, 30)), lat, lon); // from 00:00 IST, 20 Mar
  const ist = d => (d.getUTCHours() * 60 + d.getUTCMinutes() + 330) % 1440;
  assert(Math.abs(ist(rise) - (6 * 60 + 56)) < 6, `sunrise ${rise.toISOString()}`); // solar noon ~13:00 IST − 6h04m
  assert(Math.abs(ist(set) - (19 * 60 + 4)) < 6, `sunset ${set.toISOString()}`); // solar noon ~13:00 IST + 6h04m
}

console.log(`ok: ${id} (${data.buildings.length} buildings, ${data.places.length} places, bridge at ${bridge.map(Math.round)}, spawn ${spawn.map(Math.round)})`);
