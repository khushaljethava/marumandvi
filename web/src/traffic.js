// Town traffic + pedestrians on the real road network. Clay models from Blender (traffic.glb), instanced.
// Classic game AI (no ML): every agent picks a real destination and A*-routes to it on the road graph, then
// steers: vehicles keep left (India), follow only same-direction traffic (no head-on deadlocks), overtake
// slow/stopped vehicles and the player on wide roads, take junctions one at a time (with a timeout), brake
// for people; people sidestep each other and step away from vehicles. A stuck detector U-turns or respawns.
// Only a pool near the player is simulated; agents that fall >260 m behind respawn nearby.
import * as THREE from 'three';
import { roadWidth, isWet } from './city.js';
import { kitGeo, clayMat } from './life.js';
import { night, lightPoolMat, POOL } from './world.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const NO_CARS = /footway|path|track|steps|pedestrian/, BUSY = /trunk|primary|secondary|tertiary/;
const KINDS = { // speed m/s and tints for the white parts (paint / shirts / saris)
  car: { v: [7, 11], tints: [0xffffff, 0xe63946, 0x8d99ae, 0x457b9d, 0xf4a261, 0x2a9d8f, 0x6d6875] },
  auto: { v: [6, 8], tints: [0xffffff] },
  scooter: { v: [6, 9], tints: [0xffffff, 0xffb4a2, 0xa8dadc, 0xffd166, 0xcdb4db, 0xb7e4c7] },
  bike: { v: [8, 12], tints: [0xffffff, 0xa8dadc, 0xf1faee, 0xffd166] },
  man: { v: [1.1, 1.6], ped: true, tints: [0xffffff, 0xfff1d0, 0xbde0fe, 0xffd6a5, 0xcaffbf] },
  woman: { v: [1.0, 1.4], ped: true, tints: [0xff595e, 0xffca3a, 0x8ac926, 0x1982c4, 0x6a4c93, 0xff70a6, 0xff924c] },
};
// Lamp spots per vehicle (game space: +z forward, y up), taken from the Blender models. pool: [length, width] ahead.
const LAMPS = {
  car: { head: [[-0.5, 0.72, 1.8], [0.5, 0.72, 1.8]], tail: [[-0.55, 0.75, -1.8], [0.55, 0.75, -1.8]], pool: [9, 4.5] },
  auto: { head: [[0, 0.95, 1.42]], tail: [[-0.55, 0.6, -1.08], [0.55, 0.6, -1.08]], pool: [7, 3.5] },
  scooter: { head: [[0, 1.05, 0.7]], tail: [[0, 0.75, -0.82]], pool: [6, 2.8] },
  bike: { head: [[0, 1.0, 0.76]], tail: [[0, 0.9, -0.86]], pool: [7, 3] },
};
// Indicator spots: [front, rear] on the LEFT side (+x is left of travel); the right side mirrors x.
const BLINK = { car: [[0.72, 0.7, 1.72], [0.72, 0.75, -1.72]], auto: [[0.6, 0.8, 1.15], [0.62, 0.65, -1.05]],
  scooter: [[0.28, 1.0, 0.62], [0.2, 0.8, -0.8]], bike: [[0.32, 1.0, 0.66], [0.22, 0.95, -0.85]] };
const bulbs = spots => mergeGeometries(spots.map(([x, y, z]) => new THREE.SphereGeometry(0.11, 8, 6).translate(x, y, z)));
const key = (x, z) => `${Math.round(x / 2)},${Math.round(z / 2)}`; // 2 m snap: OSM ways share junction vertices
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// tiny binary min-heap on [priority, value]
const push = (h, it) => { h.push(it); for (let i = h.length - 1; i > 0;) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } };
const pop = h => {
  const top = h[0], last = h.pop();
  if (h.length) {
    h[0] = last;
    for (let i = 0; ;) {
      const l = 2 * i + 1, r = l + 1; let m = i;
      if (l < h.length && h[l][0] < h[m][0]) m = l;
      if (r < h.length && h[r][0] < h[m][0]) m = r;
      if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m;
    }
  }
  return top;
};

export function buildTraffic(scene, w, glb, rand, counts, opts = {}) {
  if (!glb) return null;
  const pick = a => a[(rand() * a.length) | 0];

  // ---------- road graph: nodes = snapped road vertices, edges = road segments both ways ----------
  const ids = new Map(), NX = [], NZ = [], adj = [];
  const node = (x, z) => {
    const k = key(x, z); let id = ids.get(k);
    if (id === undefined) { id = NX.length; ids.set(k, id); NX.push(x); NZ.push(z); adj.push([]); }
    return id;
  };
  const cells = new Map(), cell = (x, z) => `${Math.floor(x / 50)},${Math.floor(z / 50)}`;
  for (const r of w.roads) {
    const drive = !NO_CARS.test(r.c), hw = roadWidth(r.c) / 2, busy = BUSY.test(r.c);
    for (let i = 0; i + 3 < r.p.length; i += 2) {
      const a = node(r.p[i], r.p[i + 1]), b = node(r.p[i + 2], r.p[i + 3]);
      const len = Math.hypot(NX[b] - NX[a], NZ[b] - NZ[a]);
      if (a === b || len < 0.3) continue;
      for (const [f, t] of [[a, b], [b, a]]) {
        const e = { from: f, to: t, len, drive, hw, busy, dx: (NX[t] - NX[f]) / len, dz: (NZ[t] - NZ[f]) / len };
        adj[f].push(e);
        const k = cell(NX[f], NZ[f]); (cells.get(k) || cells.set(k, []).get(k)).push(e);
      }
    }
  }
  const rev = e => adj[e.to].find(r => r.to === e.from) ?? e;
  const dist = (a, b) => Math.hypot(NX[a] - NX[b], NZ[a] - NZ[b]);

  // destinations: any street, the busy main roads (markets, bazaars) and the waterfront (beach, river bank)
  const allNodes = adj.map((_, i) => i).filter(i => adj[i].length);
  const busyNodes = allNodes.filter(i => adj[i].some(e => e.busy));
  const D8 = [...Array(8)].map((_, k) => [Math.cos(k * Math.PI / 4) * 35, Math.sin(k * Math.PI / 4) * 35]);
  const shoreNodes = [];
  for (let n = 0; n < 4000 && allNodes.length; n++) {
    const i = pick(allNodes);
    if (!isWet(w, NX[i], NZ[i]) && D8.some(([dx, dz]) => isWet(w, NX[i] + dx, NZ[i] + dz))) shoreNodes.push(i);
  }

  let hour = 12; // daily rhythm (set from the sky): who is out, and where they head
  function chooseGoal(a, from) {
    const r = rand();
    const list = a.ped && hour >= 16 && hour < 20 && r < 0.6 && shoreNodes.length ? shoreNodes // evening walk by the sea
      : !a.ped && hour >= 7 && hour < 12 && r < 0.5 && busyNodes.length ? busyNodes // morning: off to the bazaar
        : r < 0.25 && busyNodes.length ? busyNodes : allNodes;
    for (let t = 0; t < 30; t++) {
      const g = pick(list), d = dist(from, g);
      if (d > 120 && d < 450 && (a.ped || adj[g].some(e => e.drive))) return g;
    }
    return null;
  }
  function route(start, goal, drive) { // A* on the road graph, capped so one plan never stalls a frame
    const g = new Map([[start, 0]]), came = new Map(), open = [[dist(start, goal), start]];
    for (let n = 0; open.length && n < 4000; n++) {
      const [, u] = pop(open);
      if (u === goal) {
        const path = [];
        for (let c = goal; c !== start;) { const e = came.get(c); path.push(e); c = e.from; }
        return path.reverse();
      }
      for (const e of adj[u]) {
        if (drive && !e.drive) continue;
        const ng = g.get(u) + e.len;
        if (ng < (g.get(e.to) ?? Infinity)) { g.set(e.to, ng); came.set(e.to, e); push(open, [ng + dist(e.to, goal), e.to]); }
      }
    }
    return null;
  }

  // ---------- meshes (one InstancedMesh per kind/pose; lamps ride on the vehicle matrices) ----------
  const mat = clayMat({ vertexColors: true, depth: 0 }), hide = new THREE.Matrix4().makeScale(0, 0, 0);
  const meshes = {}, agents = [], lights = {}, blinkers = {};
  const amber = new THREE.MeshBasicMaterial({ color: 0xffa21f });
  const headMat = new THREE.MeshBasicMaterial({ color: 0x555555 }), tailMat = new THREE.MeshBasicMaterial({ color: 0x551111 });
  const poolMat = lightPoolMat(0xfff0c8), pm = new THREE.Matrix4(), ps = new THREE.Vector3(), pp = new THREE.Vector3();
  const inst = (geo, m, n, flat) => {
    const im = new THREE.InstancedMesh(geo, m, n);
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    im.frustumCulled = false; im.userData.flat = flat; // instances roam far from the base geometry
    for (let i = 0; i < n; i++) im.setMatrixAt(i, hide);
    scene.add(im); return im;
  };
  for (const [kind, def] of Object.entries(KINDS)) {
    const n = counts[kind] || 0;
    if (!n) continue;
    for (const pose of def.ped ? ['a', 'b'] : ['']) {
      const geo = kitGeo(glb, def.ped ? `${kind}_${pose}` : kind);
      if (geo) (meshes[kind] ||= []).push(inst(geo, mat, n, false));
    }
    if (!meshes[kind]) continue;
    if (LAMPS[kind]) {
      lights[kind] = [inst(bulbs(LAMPS[kind].head), headMat, n, true), inst(bulbs(LAMPS[kind].tail), tailMat, n, true)];
      if (poolMat) lights[kind].push(inst(POOL, poolMat, n, true));
      const sp = BLINK[kind];
      blinkers[kind] = [inst(bulbs(sp), amber, n, true), inst(bulbs(sp.map(([x, y, z]) => [-x, y, z])), amber, n, true)]; // [left, right]
    }
    for (let i = 0; i < n; i++) {
      const tint = new THREE.Color(pick(def.tints));
      for (const m of meshes[kind]) m.setColorAt(i, tint);
      agents.push({ id: agents.length, kind, slot: i, ped: !!def.ped, speed: def.v[0] + rand() * (def.v[1] - def.v[0]), phase: (rand() * 2) | 0,
        night: rand(), on: true, alive: false, x: 0, z: 0, v: 0 });
    }
  }

  // ---------- behaviour ----------
  const occ = new Map(); // junction node → Set of vehicles currently crossing it
  let now = 0, plansLeft = 0, honkAt = -99, onHonk = null;
  let obstacles = [], nearObs = []; // resting cows, chatting groups, wandering cows: { x, z, r? }
  const stats = { overlaps: 0, vv: 0, pv: 0, pp: 0, frames: 0, maxStuck: 0, respawns: 0, uturns: 0, forced: 0 };

  function spawn(a, px, pz, minD, maxD = 220) {
    for (let t = 0; t < 40; t++) {
      const ang = rand() * 2 * Math.PI, d = minD + rand() * (maxD - minD);
      const list = cells.get(cell(px + Math.cos(ang) * d, pz + Math.sin(ang) * d));
      if (!list) continue;
      const e = pick(list);
      if (!a.ped && !e.drive) continue;
      Object.assign(a, { edge: e, s: rand() * e.len, v: a.speed * 0.5, lane: e.hw * 0.5, dodge: 0, side: rand() < 0.5 ? 1 : -1,
        route: null, pause: 0, stuckT: 0, blockT: 0, overT: 0, waitT: 0, honkT: 0, next: null, move: null, jn: null, ind: 0 });
      a.yaw = Math.atan2(e.dx, e.dz);
      place(a);
      if (agents.some(b => b !== a && b.alive && b.on && Math.hypot(b.x - a.x, b.z - a.z) < (a.ped && b.ped ? 1.5 : 12))) continue; // free spot only
      return true;
    }
    return false;
  }
  function plan(a, from) {
    if (plansLeft <= 0) { a.route = null; return; } // over this frame's budget: wander a bit, plan at the next node
    plansLeft--;
    const goal = chooseGoal(a, from);
    a.route = goal === null ? null : route(from, goal, !a.ped);
  }
  // Which edge comes after this one (route first, else a fresh plan, else any way on). Cached until we take it.
  function peekNext(a) {
    const at = a.edge.to;
    if (a.next?.from === at) return a.next;
    let next = a.route?.shift();
    if (!next) { a.arrived = !!a.route; plan(a, at); next = a.route?.shift(); }
    if (!next || next.from !== at) {
      const opts = adj[at].filter(e => (a.ped || e.drive) && e.to !== a.edge.from);
      next = opts.length ? pick(opts) : rev(a.edge); // dead end: turn round
    }
    return (a.next = next);
  }
  const moveOf = (e, n) => { // straight / left / right (keeping left, the right turn crosses oncoming traffic)
    const dot = e.dx * n.dx + e.dz * n.dz;
    if (dot > 0.7) return 'straight';
    return dot < -0.7 || e.dx * n.dz - e.dz * n.dx > 0 ? 'right' : 'left';
  };
  function leaveJunction(a) { if (a.jn !== null) { occ.get(a.jn)?.delete(a); a.jn = null; } }
  function conflicts(a, o) { // would a's path through the junction cross o's?
    const dIn = a.inX * o.inX + a.inZ * o.inZ;
    if (dIn > 0.7) return false; // same approach: ordinary following handles it
    if (a.move === 'left' && o.move === 'left') return false; // two left turns never cross
    if (dIn < -0.7) return (a.move === 'right') !== (o.move === 'right'); // oncoming: only a right turn crosses
    return !(a.move === 'left' || o.move === 'left') || a.outTo === o.outTo; // side roads: cross unless one keeps left
  }
  function arrive(a) {
    const next = peekNext(a);
    if (a.arrived && a.ped) a.pause = 2 + rand() * 4; // made it: stand about for a moment
    a.arrived = false; a.next = null; a.waitT = 0;
    a.edge = next;
  }
  function place(a, dt = 0) {
    const e = a.edge, s = clamp(a.s, 0, e.len);
    const off = a.ped ? a.side * (e.hw + 0.4) + a.dodge : a.lane; // + = left of travel
    const tx = NX[e.from] + e.dx * s + e.dz * off, tz = NZ[e.from] + e.dz * s - e.dx * off;
    if (!dt || !a.ped) { a.x = tx; a.z = tz; return; } // vehicles: exact (following logic relies on it)
    // people: at corners the kerb offset swings round with the road, so ease towards the new spot
    // instead of jumping across the corner (which used to drop them inside vehicles)
    const dx = tx - a.x, dz = tz - a.z, d = Math.hypot(dx, dz), max = (a.v + 2) * dt;
    if (d <= max) { a.x = tx; a.z = tz; } else { a.x += dx / d * max; a.z += dz / d * max; }
  }

  function steer(a, px, pz, dt) {
    const e = a.edge, hx = e.dx, hz = e.dz;
    const rel = (x, z) => { const ox = x - a.x, oz = z - a.z; return [ox * hx + oz * hz, ox * hz - oz * hx]; }; // [ahead, right]
    let target = a.speed;
    if (!a.ped) {
      let blocked = false;
      // Physics braking: look further ahead the faster we go, and never go faster than lets us stop
      // `gap` metres short of what's in our path (plus that thing's own stopping distance if it's moving).
      const BRK = 9, look = 6 + (a.v * a.v) / (2 * BRK);
      const cap = (f, gap, otherV = 0) => { target = Math.min(target, Math.sqrt(otherV * otherV + 2 * BRK * Math.max(0, f - gap))); };
      const [pf, pl] = rel(px, pz);
      let byPlayer = false;
      if (pf > 0 && pf < look + 2 && Math.abs(pl) < 1.8) { cap(pf, 4); blocked = byPlayer = pf < 6; } // the player is in the way
      a.honkT = byPlayer && a.v < 0.5 ? a.honkT + dt : 0;
      if (a.honkT > 2 && now - honkAt > 5) { honkAt = now; a.honkT = 0; onHonk?.(a); } // peep peep!
      for (const b of agents) {
        if (b === a || !b.alive || !b.on) continue;
        const [f, l] = rel(b.x, b.z);
        if (f <= 0 || f > look + 4) continue;
        if (b.ped) { if (Math.abs(l) < 1.2) cap(f, 3); continue; } // someone crossing: brake
        const same = hx * b.edge.dx + hz * b.edge.dz;
        if (same > 0.5 && Math.abs(l) < 1.3) { // same-direction traffic ahead: follow at a safe distance
          cap(f, 3.5, b.v); blocked ||= b.v < 1 && f < 8;
        } else if (Math.abs(l) < 2.2) { // turning / crossing traffic in our path: yield…
          const bSeesA = (a.x - b.x) * b.edge.dx + (a.z - b.z) * b.edge.dz > 0;
          if (!bSeesA || a.id > b.id || b.v < 0.3) cap(f, 3); // …unless it is waiting on us and we have priority
        }
        if (a.overT > 0 && same < -0.5 && f < 18 && Math.abs(l + a.lane) < 2) a.overT = 0; // oncoming: abort the pass
      }
      // around the corner: whoever sits at the start of the road we're turning into is ahead of us too
      const toEnd = e.len - a.s;
      if (toEnd < look) {
        const n = peekNext(a);
        for (const b of agents) {
          if (b === a || !b.alive || !b.on || b.edge !== n || b.s > look) continue;
          const f = toEnd + b.s;
          if (b.ped) { if (Math.abs((b.side * (n.hw + 0.4) + b.dodge) - n.hw * 0.5) < 1.2) cap(f, 3); }
          else if (Math.abs(b.lane - n.hw * 0.5) < 1.4) { cap(f, 3.5, b.v); a.aheadNext = Math.min(a.aheadNext ?? Infinity, f); }
        }
      }
      a.blockT = blocked && a.v < 1 ? a.blockT + dt : 0;
      if (a.blockT > 1.2 && e.hw >= 3.4) { a.overT = 3; a.blockT = 0; } // pull out and pass (only where there's room)
      // junction rules: stop line 2 m out; straight/left go when nothing crossing is inside; right turns
      // also wait for oncoming straight/left traffic. Never wait more than 4 s (the hard gap still applies).
      const toNode = e.len - a.s;
      if (toNode < 25 && adj[e.to].length > 2 && a.jn !== e.to) {
        const n = peekNext(a);
        a.move = moveOf(e, n); a.inX = hx; a.inZ = hz; a.outTo = n.to;
        a.ind = a.move === 'left' ? 1 : a.move === 'right' ? -1 : 0;
        if (toNode < 7) {
          const inside = occ.get(e.to) || occ.set(e.to, new Set()).get(e.to);
          const jx = NX[e.to], jz = NZ[e.to], inBox = (o, r) => Math.hypot(o.x - jx, o.z - jz) < r;
          // only vehicles physically in the junction box count (one stuck out on its exit road doesn't hold it)
          let clear = ![...inside].some(o => o.alive && o.jn === e.to && inBox(o, 9) && conflicts(a, o));
          if (clear && a.move === 'right') clear = !agents.some(b => b !== a && b.alive && !b.ped && b.edge?.to === e.to
            && b.edge.len - b.s < 20 && b.move !== 'right' && hx * b.edge.dx + hz * b.edge.dz < -0.7); // oncoming has right of way
          // waited 4 s: go anyway — but only into an empty junction centre, never on top of someone
          if (!clear && (a.waitT += dt) > 4 && !agents.some(b => b !== a && b.alive && !b.ped && inBox(b, 5))) { clear = true; stats.forced++; }
          if (clear) { inside.add(a); a.jn = e.to; } else cap(toNode, 2);
        }
      }
      // obstacles in the road (a cow lying there, people chatting at the kerb): slow down and squeeze round,
      // keeping as far as the road allows; if there's no room, stop short and wait (stuck → turn round later)
      for (const ob of nearObs) {
        const [f, l] = rel(ob.x, ob.z), r = ob.r ?? 1.2, clear = r + 1.1;
        if (f <= -2 || f > look + 6 || Math.abs(l) >= clear) continue;
        const want = a.lane + (l > 0.15 ? clear - l : -(clear + l)); // + = left: pass on the side away from it
        if (Math.abs(want) <= e.hw * 0.9) { a.squeezeLane = want; a.squeezeT = 1.2; target = Math.min(target, 3.5); }
        else if (f > 0) { cap(f, r + 2.5); blocked = true; }
      }
      a.squeezeT = (a.squeezeT || 0) - dt;
      a.overT -= dt;
      const lane = a.overT > 0 ? -e.hw * 0.35 : a.squeezeT > 0 ? a.squeezeLane : e.hw * 0.5;
      // pull back in only when the spot alongside is free (else keep passing a little longer)
      if (a.overT <= 0 && Math.abs(a.lane - lane) > 0.2 && agents.some(b => b !== a && b.alive && !b.ped && b.edge === e
        && Math.abs(b.s - a.s) < 4.5 && Math.abs(b.lane - lane) < 1.2)) a.overT = 0.5;
      // sideways moves need forward motion: a stopped vehicle can't slide across lanes
      const lat = Math.min(2.5, 0.45 * a.v) * dt;
      a.lane += clamp(lane - a.lane, -lat, lat);
    } else {
      let dodge = 0;
      const [pf, pl] = rel(px, pz);
      if (pf > -1 && pf < 2.5 && Math.abs(pl) < 1.3) { dodge = pl > 0 ? 0.9 : -0.9; if (pf > 0 && pf < 1.2) target = Math.min(target, 0.3); } // make way
      for (const b of agents) {
        if (b === a || !b.alive || !b.on) continue;
        const d = Math.hypot(b.x - a.x, b.z - a.z);
        if (d > 3) continue;
        if (!b.ped) { dodge = a.side * 1.4; continue; } // a vehicle close by: step off the road
        const [f, l] = rel(b.x, b.z);
        if (d < 0.8) { // personal space: drift apart sideways, and don't walk into them
          dodge += (l > 0 ? -0.5 : 0.5);
          if (f > 0 && (!b.pause || b.pause <= 0 ? a.id > b.id : true)) target = Math.min(target, 0.3);
        }
        if (f > 0 && f < 1.8 && Math.abs(l) < 0.7) {
          if (hx * b.edge.dx + hz * b.edge.dz < 0) dodge = 0.6; // coming towards me: step to my left
          else target = Math.min(target, b.v); // slower walker ahead: fall in behind
        }
      }
      for (const ob of nearObs) { // step round a resting cow / a chatting group
        const [f, l] = rel(ob.x, ob.z), r = ob.r ?? 1.2;
        if (f > -0.5 && f < r + 1.8 && Math.abs(l) < r + 0.6) dodge += l > 0 ? -(r + 0.7) : r + 0.7;
      }
      a.dodge += clamp(dodge - a.dodge, -1.5 * dt, 1.5 * dt);
    }
    const acc = a.ped ? 3 : 4, brk = a.ped ? 4 : 9;
    a.v += clamp(target - a.v, -brk * dt, acc * dt);
    // Hard guarantee (soft braking can be surprised by a turn, U-turn or respawn): never move closer than
    // the body gap to anything in our path, even if that means stopping dead this frame.
    let free = Infinity;
    for (const b of agents) {
      if (b === a || !b.alive || !b.on) continue;
      const [f, l] = rel(b.x, b.z);
      if (f <= 0 || f > 8) continue;
      const gap = a.ped && b.ped ? 0.5 : a.ped || b.ped ? 1.8 : 3, lat = a.ped && b.ped ? 0.45 : a.ped || b.ped ? 1.3 : 1.4; // car bodies are 1.6 m wide
      if (Math.abs(l) < lat) free = Math.min(free, f - gap);
    }
    { const [f, l] = rel(px, pz); if (f > 0 && Math.abs(l) < (a.ped ? 0.8 : 1.6)) free = Math.min(free, f - (a.ped ? 0.9 : 3)); }
    if (a.aheadNext !== undefined) { free = Math.min(free, a.aheadNext - 3); a.aheadNext = undefined; } // around-the-corner hard gap
    for (const ob of nearObs) { // never walk/drive into a cow or a chatting group either
      const [f, l] = rel(ob.x, ob.z), r = ob.r ?? 1.2;
      if (f > 0 && Math.abs(l) < r + (a.ped ? 0.3 : 0.8)) free = Math.min(free, f - r - (a.ped ? 0.4 : 1.6));
    }
    a.v = Math.min(a.v, Math.max(0, free / dt));
    // stuck for 5 s: respawn if out of the way, else turn round
    a.stuckT = a.v < 0.2 ? a.stuckT + dt : 0;
    stats.maxStuck = Math.max(stats.maxStuck, a.stuckT);
    if (a.stuckT > 5) {
      a.stuckT = 0;
      const far = Math.hypot(a.x - px, a.z - pz) > 60, r = rev(e);
      // the lane we'd swing into must be clear for 10 m each way, else try again in a second
      const ox = a.x - e.dz * (a.lane + r.hw * 0.5), oz = a.z + e.dx * (a.lane + r.hw * 0.5);
      const clearLane = !agents.some(b => b !== a && b.alive && b.on && Math.hypot(b.x - ox, b.z - oz) < 10);
      if (far) { leaveJunction(a); a.alive = false; stats.respawns++; }
      else if (a.ped || clearLane) { // swing round: same spot, lane mirrored, then it eases into the new left lane
        leaveJunction(a); a.edge = r; a.s = e.len - a.s; a.lane = -a.lane; a.dodge = -a.dodge; a.side = -a.side;
        a.route = null; a.next = null; a.v = 0; stats.uturns++;
      } else a.stuckT = 4;
    }
  }

  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0), v3 = new THREE.Vector3(), ONE = new THREE.Vector3(1, 1, 1);
  function hideAgent(a) {
    for (const m of meshes[a.kind]) m.setMatrixAt(a.slot, hide);
    for (const m of [...(lights[a.kind] || []), ...(blinkers[a.kind] || [])]) m.setMatrixAt(a.slot, hide);
  }
  function draw(a, drawing, dt) {
    const e = a.edge;
    let dy = Math.atan2(e.dx, e.dz) - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); // shortest way round
    const rate = (a.ped ? 6 : 3.5) * dt;
    a.yaw += clamp(dy, -rate, rate); // turn smoothly, don't snap at corners
    m4.compose(v3.set(a.x, 0.1, a.z), q.setFromAxisAngle(UP, a.yaw), ONE);
    const ms = meshes[a.kind];
    if (a.ped && ms.length === 2) { // stop-motion walk: alternate two stride poses on twos (stand still = one pose)
      const p = a.v < 0.2 ? 0 : (((drawing + a.phase) % 2) + 2) % 2; // drawing is -1 before the first frame
      ms[p].setMatrixAt(a.slot, m4); ms[1 - p].setMatrixAt(a.slot, hide);
      return;
    }
    ms[0].setMatrixAt(a.slot, m4);
    const lm = lights[a.kind];
    if (!lm) return;
    lm[0].setMatrixAt(a.slot, m4); lm[1].setMatrixAt(a.slot, m4);
    const bl = blinkers[a.kind], blinkOn = a.ind && (now % 0.8) < 0.45;
    if (bl) { bl[0].setMatrixAt(a.slot, blinkOn && a.ind > 0 ? m4 : hide); bl[1].setMatrixAt(a.slot, blinkOn && a.ind < 0 ? m4 : hide); }
    if (lm[2]) { // light pool: ahead of the vehicle along its heading, stretched along the road
      const [len, wid] = LAMPS[a.kind].pool;
      pm.compose(pp.set(a.x + e.dx * (len * 0.5 + 1), 0.16, a.z + e.dz * (len * 0.5 + 1)), q, ps.set(wid, 1, len));
      lm[2].setMatrixAt(a.slot, pm);
    }
  }

  return {
    count: agents.length,
    stats,
    set onHonk(fn) { onHonk = fn; },
    setObstacles(list) { obstacles = list; },
    near(px, pz, r = 60) { // how busy is it around here (for the soundscape)
      let vehicles = 0, people = 0;
      for (const a of agents) if (a.alive && a.on && Math.abs(a.x - px) < r && Math.abs(a.z - pz) < r) a.ped ? people++ : vehicles++;
      return { vehicles, people };
    },
    // Player collision: would moving from (x0,z0) to (x1,z1) with radius r push into someone? Moving away is always
    // allowed, so the player can never get trapped. Cars/autos are two circles along their heading, others one.
    hits(x0, z0, x1, z1, r) {
      for (const a of agents) {
        if (!a.alive || !a.on) continue;
        const long = a.kind === 'car' ? 0.95 : a.kind === 'auto' ? 0.6 : 0, cr = a.ped ? 0.35 : long ? 0.85 : 0.55;
        for (const k of long ? [-1, 1] : [0]) {
          const cx = a.x + Math.sin(a.yaw) * long * k, cz = a.z + Math.cos(a.yaw) * long * k;
          const d1 = Math.hypot(x1 - cx, z1 - cz);
          if (d1 < r + cr && d1 < Math.hypot(x0 - cx, z0 - cz)) return true;
        }
      }
      return false;
    },
    setHour(h) { // fewer people out late at night
      hour = h;
      const share = h >= 22 || h < 5 ? 0.3 : h < 7 || h >= 20 ? 0.65 : 1;
      for (const a of agents) a.on = a.night < (a.ped ? share : Math.min(1, share + 0.15));
    },
    update(dt, px, pz, drawing) {
      now += dt; plansLeft = 4;
      nearObs = obstacles.filter(o => Math.abs(o.x - px) < 300 && Math.abs(o.z - pz) < 300);
      for (const a of agents) {
        if (!a.on) { if (a.alive) { a.alive = false; hideAgent(a); } continue; }
        if (!a.alive || Math.hypot(a.x - px, a.z - pz) > 260) {
          leaveJunction(a);
          a.alive = spawn(a, px, pz, a.edge ? 90 : 8);
          if (!a.alive) { hideAgent(a); continue; }
        }
        if (a.pause > 0) { a.pause -= dt; a.v = 0; } else steer(a, px, pz, dt);
        if (!a.alive) { hideAgent(a); continue; }
        a.s += a.v * dt;
        for (let k = 0; k < 6 && a.s >= a.edge.len; k++) { a.s -= a.edge.len; arrive(a); }
        if (a.jn !== null && a.edge.from === a.jn && a.s > 6) { leaveJunction(a); a.ind = 0; } // cleared the junction
        place(a, dt); draw(a, drawing, dt);
      }
      if (opts.stats) { // test hook: count overlapping pairs (bodies closer than they physically could be)
        stats.frames++;
        const live = agents.filter(a => a.alive && a.on);
        for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
          const a = live[i], b = live[j], d = Math.hypot(a.x - b.x, a.z - b.z);
          const kind = a.ped && b.ped ? 'pp' : a.ped || b.ped ? 'pv' : 'vv';
          if (d < { pp: 0.3, pv: 0.6, vv: 1.0 }[kind]) { stats.overlaps++; stats[kind]++; }
        }
      }
      for (const ms of [...Object.values(meshes), ...Object.values(lights), ...Object.values(blinkers)]) for (const m of ms) m.instanceMatrix.needsUpdate = true;
      // lamps come on with the town's night value: dull by day, bright after dusk
      const k = night.value;
      headMat.color.setRGB(0.33 + 0.67 * k, 0.33 + 0.62 * k, 0.33 + 0.45 * k);
      tailMat.color.setRGB(0.33 + 0.67 * k, 0.07 + 0.1 * k, 0.07 + 0.08 * k);
      if (poolMat) poolMat.opacity = 0.5 * k;
      for (const ls of Object.values(lights)) if (ls[2]) ls[2].visible = k > 0.02;
    },
  };
}
