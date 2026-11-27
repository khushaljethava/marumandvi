// Pure game/world logic: no DOM, no three.js, so city.test.mjs runs it under node on the real map data.

// Real lat/lon -> local metres. Same formula as tools/build_city.py; scales come from cities/<id>/meta.json.
export const toLocal = (lat, lon, m) =>
  [(lon - m.origin.lon) * m.mPerDegLon, -(lat - m.origin.lat) * m.mPerDegLat];

// Sun position (NOAA low-precision formulas, ~0.5° accurate). el/az in degrees, az clockwise from north.
const RAD = Math.PI / 180;
export function sunPos(date, lat, lon) {
  const d = date / 864e5 + 2440587.5 - 2451545; // days since J2000
  const g = (357.529 + 0.98560028 * d) * RAD, q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD, e = (23.439 - 3.6e-7 * d) * RAD;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
  const H = ((18.697374558 + 24.06570982441908 * d) * 15 + lon) * RAD - ra, phi = lat * RAD;
  const el = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(-Math.sin(H), Math.tan(dec) * Math.cos(phi) - Math.sin(phi) * Math.cos(H));
  return { el: el / RAD, az: ((az / RAD) + 360) % 360 };
}
// Next sunrise and sunset after `date` (upper limb at the horizon). ponytail: 2-minute scan, fine at once a minute.
export function sunTimes(date, lat, lon) {
  const out = {}, H0 = -0.833;
  let prev = sunPos(date, lat, lon).el;
  for (let t = +date + 12e4; t < +date + 864e5 && !(out.rise && out.set); t += 12e4) {
    const el = sunPos(t, lat, lon).el;
    if (prev < H0 && el >= H0) out.rise ??= new Date(t);
    if (prev >= H0 && el < H0) out.set ??= new Date(t);
    prev = el;
  }
  return out;
}

export function weatherText(code) {
  if (code === 0) return 'Clear';
  if (code <= 3) return 'Cloudy';
  if (code <= 48) return 'Fog';
  if (code <= 67) return 'Rain';
  if (code <= 82) return 'Showers';
  return 'Storm';
}

export function rng(seed) { // mulberry32: same seed -> same world layout for every player
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function nearest(x, z, items, maxD) {
  let best = null, bd = maxD;
  for (const it of items) {
    const d = Math.hypot(it.x - x, it.z - z);
    if (d < bd) { bd = d; best = it; }
  }
  return best;
}

// ---------- geometry ----------
// Polygons are flat arrays [x0, z0, x1, z1, ...] starting at `off`.
export function pointInPoly(x, z, p, off = 0) {
  let inside = false;
  for (let i = off, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function segDist2(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
  const ex = ax + t * dx - px, ez = az + t * dz - pz;
  return ex * ex + ez * ez;
}

function bounds(p, off = 0) {
  let x1 = Infinity, z1 = Infinity, x2 = -Infinity, z2 = -Infinity;
  for (let i = off; i < p.length; i += 2) {
    x1 = Math.min(x1, p[i]); x2 = Math.max(x2, p[i]);
    z1 = Math.min(z1, p[i + 1]); z2 = Math.max(z2, p[i + 1]);
  }
  return [x1, z1, x2, z2];
}

class Grid { // uniform spatial hash so collision checks only look at nearby shapes
  constructor(cell) { this.cell = cell; this.m = new Map(); }
  key(cx, cz) { return (cx + 50000) * 100000 + (cz + 50000); }
  add(item, [x1, z1, x2, z2]) {
    const c = this.cell;
    for (let cx = Math.floor(x1 / c); cx <= Math.floor(x2 / c); cx++)
      for (let cz = Math.floor(z1 / c); cz <= Math.floor(z2 / c); cz++) {
        const k = this.key(cx, cz);
        (this.m.get(k) || this.m.set(k, []).get(k)).push(item);
      }
  }
  near(x, z) { return this.m.get(this.key(Math.floor(x / this.cell), Math.floor(z / this.cell))) || []; }
}

const ROAD_W = { trunk: 10, primary: 9, secondary: 8, tertiary: 7, residential: 5, unclassified: 5, service: 3.5 };
export const roadWidth = c => ROAD_W[c] ?? 4;

// ---------- world ----------
export function makeWorld({ meta, buildings, ground, roads }) {
  const w = {
    meta, buildings, roads, ground,
    bbox: buildings.map(b => bounds(b, 1)),
    land: ground.land.filter(l => l.k === 'poly'),
    water: ground.water.filter(l => l.k === 'poly'),
    bGrid: new Grid(25), lGrid: new Grid(100), wGrid: new Grid(100), rGrid: new Grid(25),
    ext: { x1: meta.extentM.x[0], x2: meta.extentM.x[1], z1: meta.extentM.z[0], z2: meta.extentM.z[1] },
  };
  w.bbox.forEach((b, i) => w.bGrid.add(i, b));
  w.land.forEach(l => w.lGrid.add(l, bounds(l.p)));
  w.water.forEach(l => w.wGrid.add(l, bounds(l.p)));
  roads.forEach(r => {
    const hw = roadWidth(r.c) / 2;
    for (let i = 0; i + 3 < r.p.length; i += 2) {
      const [ax, az, bx, bz] = [r.p[i], r.p[i + 1], r.p[i + 2], r.p[i + 3]];
      w.rGrid.add({ ax, az, bx, bz, hw2: hw * hw }, [Math.min(ax, bx) - hw, Math.min(az, bz) - hw, Math.max(ax, bx) + hw, Math.max(az, bz) + hw]);
    }
  });
  return w;
}

export function inBuilding(w, x, z) {
  for (const i of w.bGrid.near(x, z)) {
    const [x1, z1, x2, z2] = w.bbox[i];
    if (x >= x1 && x <= x2 && z >= z1 && z <= z2 && pointInPoly(x, z, w.buildings[i], 1)) return true;
  }
  return false;
}

export const landClass = (w, x, z) => w.lGrid.near(x, z).find(l => pointInPoly(x, z, l.p))?.c ?? null;

// Wet = outside every land polygon (sea) or inside a water polygon (river, lake, pond).
export const isWet = (w, x, z) => !landClass(w, x, z) || w.wGrid.near(x, z).some(l => pointInPoly(x, z, l.p));

export const onRoad = (w, x, z) => w.rGrid.near(x, z).some(s => segDist2(x, z, s.ax, s.az, s.bx, s.bz) <= s.hw2);

export const outside = (w, x, z) => x < w.ext.x1 || x > w.ext.x2 || z < w.ext.z1 || z > w.ext.z2;

// mode 'land': walk/drive anywhere dry, plus roads over water (bridges). mode 'water': boats.
export function blocked(w, x, z, mode = 'land') {
  if (outside(w, x, z) || inBuilding(w, x, z)) return true;
  const wet = isWet(w, x, z);
  return mode === 'water' ? !wet || onRoad(w, x, z) : wet && !onRoad(w, x, z);
}

// Nearest point (ring search) that passes `ok`; used for spawn, boarding and leaving a boat.
export function findNear(x, z, ok, maxR = 15, step = 1.5) {
  if (ok(x, z)) return [x, z];
  for (let r = step; r <= maxR; r += step)
    for (let a = 0; a < 16; a++) {
      const px = x + Math.cos((a / 16) * 2 * Math.PI) * r, pz = z + Math.sin((a / 16) * 2 * Math.PI) * r;
      if (ok(px, pz)) return [px, pz];
    }
  return null;
}

// ---------- progression ----------
export const xpForLevel = n => 50 * n * (n - 1); // total XP to reach level n: 0, 100, 300, 600, 1000...
export function levelOf(xp) {
  let n = 1;
  while (xp >= xpForLevel(n + 1)) n++;
  return n;
}

// Daily streak: same day = no bonus; consecutive day = +1; gap = reset to 1.
export function nextStreak(prev, today) {
  if (prev?.day === today) return { ...prev, bonus: 0 };
  const y = new Date(Date.parse(today + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10);
  const count = prev?.day === y ? prev.count + 1 : 1;
  return { day: today, count, bonus: Math.min(count, 7) * 10 };
}
