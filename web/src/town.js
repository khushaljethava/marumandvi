// Street life at the REAL shops (scraped places, lat/lon → map): a stall with goods and a shopkeeper at the
// road edge in front of each shop, handcarts by fruit & food places, people chatting in small groups, and cows
// resting on the road (traffic weaves round them). Blender clay models: market.glb + traffic.glb (people).
import * as THREE from 'three';
import { inBuilding, isWet, onRoad } from './city.js';
import { kitGeo, clayMat } from './life.js';

const FOOD = /restaurant|food|snack|tea|cafe|café|bakery|sweet|ice cream|juice|dhaba|farsan|namkeen|chai|pan|paan/i;
const FRUIT = /fruit|vegetable/i;
const SHOP = /store|shop|tailor|salon|parlou?r|pharmacy|chemist|repair|studio|jewel|mart|boutique|supplier|dealer|wholesale|market|agency|optic|stationer/i;
const AWNINGS = { fruit: [0x55a630, 0x8ac926, 0x2b9348], food: [0xff8c1a, 0xe63946, 0xffb703], shop: [0x1982c4, 0x6a4c93, 0xff70a6, 0x2a9d8f, 0xffd166, 0xe63946] };
const KURTA = [0xffffff, 0xfff1d0, 0xbde0fe, 0xffd6a5, 0xcaffbf];
const COWS = [0xffffff, 0xf0e6d8, 0xc8a27a, 0xdddddd];
export const shopKind = c => (FRUIT.test(c) ? 'fruit' : FOOD.test(c) ? 'food' : SHOP.test(c) ? 'shop' : null);

// nearest point on a road edge (within maxD m) and the road's direction there
function roadEdge(w, x, z, maxD = 40) {
  let best = null;
  for (let dx = -50; dx <= 50; dx += 25) for (let dz = -50; dz <= 50; dz += 25) {
    for (const s of w.rGrid.near(x + dx, z + dz)) {
      const vx = s.bx - s.ax, vz = s.bz - s.az, L2 = vx * vx + vz * vz || 1;
      const t = Math.max(0, Math.min(1, ((x - s.ax) * vx + (z - s.az) * vz) / L2));
      const cx = s.ax + vx * t, cz = s.az + vz * t, d = Math.hypot(x - cx, z - cz);
      if (d < maxD && (!best || d < best.d)) best = { d, cx, cz, vx, vz, hw: Math.sqrt(s.hw2) };
    }
  }
  return best;
}

export function buildTown(scene, w, places, market, people, rand) {
  if (!market) return { obstacles: [], counts: {} };
  const pick = a => a[(rand() * a.length) | 0], mat = clayMat({ vertexColors: true, depth: 0 });
  const taken = []; // spots already used, so stalls don't stack
  const free = (x, z, r) => !taken.some(([tx, tz, tr]) => Math.hypot(tx - x, tz - z) < r + tr);
  const stalls = [], carts = [], groups = [], resting = [];

  for (const p of places) {
    const kind = shopKind(p.c || '');
    if (!kind) continue;
    const e = roadEdge(w, p.x, p.z);
    if (!e) continue;
    // stand on the shop's side of the road, just off the tarmac, front facing the road
    let nx = p.x - e.cx, nz = p.z - e.cz, nl = Math.hypot(nx, nz);
    if (nl < 0.5) { nx = -e.vz; nz = e.vx; nl = Math.hypot(nx, nz); }
    nx /= nl; nz /= nl;
    const tl = Math.hypot(e.vx, e.vz) || 1, tx = e.vx / tl, tz = e.vz / tl;
    for (const slide of [0, 3, -3, 6, -6]) { // slide along the kerb if the spot is taken / inside a house
      const x = e.cx + nx * (e.hw + 1.1) + tx * slide, z = e.cz + nz * (e.hw + 1.1) + tz * slide;
      if (!free(x, z, 1.4) || inBuilding(w, x, z) || isWet(w, x, z) || onRoad(w, x, z)) continue;
      const rot = Math.atan2(-nx, -nz); // stall front (+z in game) faces the road
      taken.push([x, z, 1.4]);
      stalls.push({ x, z, rot, kind, awning: pick(AWNINGS[kind]), kurta: pick(KURTA), name: p.n });
      // a handcart parked by fruit & food places, sometimes
      if ((kind === 'fruit' || kind === 'food') && rand() < 0.5) {
        const cx = x + tx * 3.2, cz = z + tz * 3.2;
        if (free(cx, cz, 1.3) && !inBuilding(w, cx, cz) && !onRoad(w, cx, cz)) { taken.push([cx, cz, 1.3]); carts.push({ x: cx, z: cz, rot: rot + Math.PI / 2, tint: pick(AWNINGS.shop) }); }
      }
      // people chatting outside, now and then (2–3 in a little circle, facing the middle)
      if (rand() < 0.18) {
        const gx = x + nx * 2.6 - tx * 2.5, gz = z + nz * 2.6 - tz * 2.5, n = 2 + ((rand() * 2) | 0);
        if (free(gx, gz, 1.2) && !inBuilding(w, gx, gz) && !onRoad(w, gx, gz)) {
          taken.push([gx, gz, 1.2]);
          for (let i = 0; i < n; i++) {
            const a = (i / n) * 2 * Math.PI + rand() * 0.4, r = 0.65;
            groups.push({ x: gx + Math.cos(a) * r, z: gz + Math.sin(a) * r, rot: Math.atan2(-Math.cos(a), -Math.sin(a)),
              woman: rand() < 0.5, tint: pick(KURTA) });
          }
        }
      }
      break;
    }
  }

  // cows resting in the road near busy shops (a very Mandvi traffic hazard)
  for (let n = 0; n < 400 && resting.length < 28 && stalls.length; n++) {
    const st = pick(stalls), e = roadEdge(w, st.x, st.z, 15);
    if (!e) continue;
    const t = (rand() - 0.5) * 30, tl = Math.hypot(e.vx, e.vz) || 1, x = e.cx + e.vx / tl * t, z = e.cz + e.vz / tl * t;
    if (!onRoad(w, x, z) || resting.some(c => Math.hypot(c.x - x, c.z - z) < 25)) continue;
    resting.push({ x, z, r: 1.4, rot: Math.atan2(e.vx, e.vz) + (rand() - 0.5) * 1.2, tint: pick(COWS) });
  }

  // ---------- instancing (300 m chunks so far ones are culled) ----------
  const o = new THREE.Object3D(), col = new THREE.Color();
  function add(geo, list, tintOf) {
    if (!geo || !list.length) return;
    const chunks = new Map();
    for (const it of list) { const k = `${Math.floor(it.x / 300)},${Math.floor(it.z / 300)}`; (chunks.get(k) || chunks.set(k, []).get(k)).push(it); }
    for (const items of chunks.values()) {
      const m = new THREE.InstancedMesh(geo, mat, items.length);
      items.forEach((it, i) => {
        o.position.set(it.x, 0, it.z); o.rotation.set(0, it.rot, 0); o.updateMatrix(); m.setMatrixAt(i, o.matrix);
        if (tintOf) m.setColorAt(i, col.setHex(tintOf(it)));
      });
      m.computeBoundingSphere(); m.castShadow = m.receiveShadow = true; scene.add(m);
    }
  }
  add(kitGeo(market, 'stall'), stalls, s => s.awning);
  for (const k of ['fruit', 'food', 'shop']) add(kitGeo(market, `goods_${k}`), stalls.filter(s => s.kind === k), k === 'shop' ? s => s.awning : null);
  add(kitGeo(market, 'vendor'), stalls, s => s.kurta);
  add(kitGeo(market, 'lari'), carts, c => c.tint);
  add(kitGeo(market, 'cow_lie'), resting, c => c.tint);
  add(kitGeo(people, 'man_a'), groups.filter(g => !g.woman), g => g.tint);
  add(kitGeo(people, 'woman_a'), groups.filter(g => g.woman), g => g.tint);

  // traffic + pedestrians steer round these (resting cows sit ON the road; chatting groups at the kerb)
  const obstacles = [...resting, ...groups.map(g => ({ x: g.x, z: g.z, r: 0.45 }))];
  return { obstacles, stalls, counts: { stalls: stalls.length, carts: carts.length, people: groups.length, cows: resting.length } };
}
