// The Blender clay models (npm run build:models) load in three.js with what the game needs.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const load = n => {
  const b = readFileSync(new URL(`../web/public/models/${n}.glb`, import.meta.url));
  return new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), '');
};
const meshes = g => { const m = []; g.scene.traverse(o => o.isMesh && m.push(o)); return m; };
const size = g => new THREE.Box3().setFromObject(g.scene).getSize(new THREE.Vector3());

const player = await load('player');
assert.equal(meshes(player).length, 5, 'torso, 2 legs, 2 arms');
assert(meshes(player).every(m => m.geometry.attributes.color), 'clay colours are vertex colours');
let s = size(player);
assert(s.y > 2.4 && s.y < 2.9, `player height ${s.y}`); // matches the camera rig (target at y + 1.8)
const walk = player.animations[0];
assert(walk && walk.tracks.length >= 4 && Math.abs(walk.duration - 1) < 0.05, 'one 1 s walk clip');
// stop motion on twos: each drawing is held for 2 frames (24 fps), so frame 2k+1 repeats frame 2k
const leg = walk.tracks.find(t => t.name === 'leg_l.quaternion'), q = i => [...leg.values.slice(i * 4, i * 4 + 4)].join();
for (let f = 0; f + 1 < leg.times.length - 1; f += 2) assert.equal(q(f), q(f + 1), `drawing held at frame ${f}`);
assert.notEqual(q(0), q(2), 'legs actually swing');

const cow = await load('cow');
s = size(cow);
assert(s.z > s.x * 2 && s.y > 1.8, `cow faces +Z and stands up ${s.toArray()}`);
assert(meshes(cow).every(m => m.geometry.attributes.color));
console.log('models ok');

// Rides: a 'seat' node the rider's hips rest on, and a looping stop-motion clip.
for (const [n, seatY, nodes] of [['camel', [2.6, 3.0], ['neck', 'leg_fl', 'leg_br']], ['chhakdo', [1.0, 1.2], ['wheel_f', 'wheel_rl']]]) {
  const g = await load(n);
  const seat = g.scene.getObjectByName('seat');
  assert(seat && seat.position.y > seatY[0] && seat.position.y < seatY[1], `${n} seat at ${seat?.position.y}`);
  for (const k of nodes) assert(g.scene.getObjectByName(k), `${n} has ${k}`);
  assert(g.animations[0]?.tracks.length >= nodes.length, `${n} animates`);
  assert(meshes(g).every(m => m.geometry.attributes.color));
}

// The town kit placed over the real Mandvi map: rooftop tanks/stair-rooms, street lamps, dhows in the water.
{
  const { makeWorld } = await import('../web/src/city.js');
  const { buildWorld } = await import('../web/src/world.js');
  const L = f => JSON.parse(readFileSync(new URL(`../cities/mandvi/${f}.json`, import.meta.url)));
  const w = makeWorld({ meta: L('meta'), buildings: L('buildings'), ground: L('ground'), roads: L('roads') });
  const kit = await load('kit');
  for (const n of ['tank', 'mumty', 'lamp', 'lamp_glow', 'dhow', 'neem_top', 'palm_top', 'babool_trunk'])
    assert(kit.scene.getObjectByName(n)?.isMesh, `kit has ${n}`);
  const { props } = buildWorld(new THREE.Scene(), w, [], kit);
  console.log('town props', props);
  assert(props.tanks > 3000 && props.rooms > 500, 'rooftops get tanks and stair-rooms');
  assert(props.lamps > 100, 'main roads get lamps');
  assert(props.dhows >= 3, 'dhows moored off the shore');
}

// Traffic on the real roads: 60 s of simulation, agents move, stay on/beside roads, no NaN.
{
  const { makeWorld, rng, onRoad } = await import('../web/src/city.js');
  const { buildTraffic } = await import('../web/src/traffic.js');
  const L = f => JSON.parse(readFileSync(new URL(`../cities/mandvi/${f}.json`, import.meta.url)));
  const w = makeWorld({ meta: L('meta'), buildings: L('buildings'), ground: L('ground'), roads: L('roads') });
  const scene = new THREE.Scene();
  const tr = buildTraffic(scene, w, await load('traffic'), rng(7), { car: 10, auto: 5, scooter: 5, bike: 5, man: 10, woman: 10 });
  assert.equal(tr.count, 45);
  tr.update(0.05, 0, 0, 0);
  const bodies = scene.children.filter(m => !m.userData.flat); // skip lamp bulbs / light pools
  const start = bodies.flatMap(m => [...Array(m.count)].map((_, i) => { const p = new THREE.Vector3(); const q = new THREE.Matrix4(); m.getMatrixAt(i, q); return p.setFromMatrixPosition(q); }));
  for (let f = 1; f <= 1200; f++) tr.update(0.05, 0, 0, f >> 1);
  let moved = 0, off = 0, n = 0;
  bodies.forEach(m => { for (let i = 0; i < m.count; i++) {
    const q = new THREE.Matrix4(); m.getMatrixAt(i, q); const p = new THREE.Vector3().setFromMatrixPosition(q), s = new THREE.Vector3().setFromMatrixScale(q);
    if (s.x === 0) continue; // the hidden stride pose
    assert(Number.isFinite(p.x) && Number.isFinite(p.z), 'no NaN positions');
    n++; if (!onRoad(w, p.x, p.z) && ![[2, 0], [-2, 0], [0, 2], [0, -2]].some(([a, b]) => onRoad(w, p.x + a, p.z + b))) off++;
    if (p.distanceTo(start[n - 1] ?? p) > 1) moved++;
  } });
  console.log('traffic', { visible: n, offRoad: off, moved });
  assert(n === 45, `every agent shown once (${n})`);
  assert(off <= 3, `agents stay on/beside roads (${off} off)`);
  assert(moved > 30, `agents move (${moved})`);
}

// Traffic AI: 10 simulated minutes around a standing player — nobody stays stuck, bodies rarely overlap.
{
  const { makeWorld, rng } = await import('../web/src/city.js');
  const { buildTraffic } = await import('../web/src/traffic.js');
  const L = f => JSON.parse(readFileSync(new URL(`../cities/mandvi/${f}.json`, import.meta.url)));
  const w = makeWorld({ meta: L('meta'), buildings: L('buildings'), ground: L('ground'), roads: L('roads') });
  const tr = buildTraffic(new THREE.Scene(), w, await load('traffic'), rng(11),
    { car: 16, auto: 10, scooter: 14, bike: 10, man: 24, woman: 24 }, { stats: true });
  const t0 = Date.now();
  for (let f = 0; f < 12000; f++) tr.update(0.05, 0, 0, f >> 1); // 10 min at 20 fps
  const s = tr.stats, rate = s.overlaps / s.frames;
  console.log('traffic AI', { ...s, overlapsPerFrame: +rate.toFixed(3), msPerFrame: +((Date.now() - t0) / 12000).toFixed(2) });
  assert(s.maxStuck <= 5.1, `nobody stuck > 5 s (${s.maxStuck.toFixed(1)})`);
  assert(rate < 0.02, `overlapping pairs per frame ${rate.toFixed(3)}`); // was ~0.2 before physics braking + hard gap
  assert(s.vv / s.frames < 0.002, `vehicle-vehicle overlaps ${s.vv}`); // junction rules + look-around-the-corner: ~0
}

// Player collision + indicators + junction rules on the real map.
{
  const { makeWorld, rng } = await import('../web/src/city.js');
  const { buildTraffic } = await import('../web/src/traffic.js');
  const L = f => JSON.parse(readFileSync(new URL(`../cities/mandvi/${f}.json`, import.meta.url)));
  const w = makeWorld({ meta: L('meta'), buildings: L('buildings'), ground: L('ground'), roads: L('roads') });
  const scene = new THREE.Scene();
  const tr = buildTraffic(scene, w, await load('traffic'), rng(5), { car: 12, auto: 6, scooter: 8, bike: 6, man: 0, woman: 0 }, { stats: true });
  let blinkFrames = 0;
  const amberMeshes = scene.children.filter(m => m.material?.color?.getHex() === 0xffa21f);
  for (let f = 0; f < 4000; f++) {
    tr.update(0.05, 0, 0, f >> 1);
    if (amberMeshes.some(m => [...Array(m.count)].some((_, i) => { const q = new THREE.Matrix4(); m.getMatrixAt(i, q); return q.elements[0] !== 0; }))) blinkFrames++;
  }
  assert(amberMeshes.length >= 8, 'every vehicle kind has left + right indicators');
  assert(blinkFrames > 200, `vehicles indicate before turns (${blinkFrames} frames)`);
  console.log('junctions', { forcedAfter4s: tr.stats.forced, uturns: tr.stats.uturns, overlapsPerFrame: +(tr.stats.overlaps / tr.stats.frames).toFixed(3) });
  // a car sits somewhere: walking into it is blocked, walking away from it is not
  const car = scene.children.find(m => m.count === 12 && !m.userData.flat), q = new THREE.Matrix4(), p = new THREE.Vector3();
  car.getMatrixAt(0, q); p.setFromMatrixPosition(q);
  assert(tr.hits(p.x + 2, p.z, p.x + 0.5, p.z, 0.45), 'walking into a car is blocked');
  assert(!tr.hits(p.x + 0.5, p.z, p.x + 2, p.z, 0.45), 'walking away from a car is allowed');
}

// Town life at the REAL scraped shops: stalls at the kerb (never on the road, never inside a house),
// cows resting on roads, and traffic weaving round them without driving into them.
// The scrape is kept out of git (scraped business data), so this block only runs where the file exists.
if (!existsSync(new URL('../scrape/mandvi_places.geojson', import.meta.url))) console.log('town: skipped (no scrape/mandvi_places.geojson)');
else {
  const { makeWorld, rng, toLocal, onRoad, inBuilding } = await import('../web/src/city.js');
  const { buildTown, shopKind } = await import('../web/src/town.js');
  const { buildTraffic } = await import('../web/src/traffic.js');
  const L = f => JSON.parse(readFileSync(new URL(`../cities/mandvi/${f}.json`, import.meta.url)));
  const meta = L('meta'), w = makeWorld({ meta, buildings: L('buildings'), ground: L('ground'), roads: L('roads') });
  const geo = JSON.parse(readFileSync(new URL('../scrape/mandvi_places.geojson', import.meta.url)));
  const places = geo.features.map(f => { const [lon, lat] = f.geometry.coordinates, [x, z] = toLocal(lat, lon, meta); return { n: f.properties.title, c: f.properties.category, x, z }; });
  assert.equal(shopKind('Fruit and vegetable store'), 'fruit'); assert.equal(shopKind('Tea store'), 'food'); assert.equal(shopKind('Hindu temple'), null);
  const scene = new THREE.Scene(), market = await load('market'), people = await load('traffic');
  const town = buildTown(scene, w, places, market, people, rng(3));
  console.log('town', town.counts);
  assert(town.counts.stalls > 300, `stalls at real shops (${town.counts.stalls})`);
  assert(town.stalls.every(s => !onRoad(w, s.x, s.z) && !inBuilding(w, s.x, s.z)), 'stalls sit at the kerb');
  const cows = town.obstacles.filter(o => o.r > 1);
  assert(cows.length > 10 && cows.every(c => onRoad(w, c.x, c.z)), 'cows rest on roads');
  // drive around a resting cow for 3 minutes: nobody ends up inside it
  const c0 = cows[0], tr = buildTraffic(new THREE.Scene(), w, people, rng(9), { car: 10, auto: 6, scooter: 8, bike: 6, man: 10, woman: 10 });
  tr.setObstacles(town.obstacles);
  let inside = 0;
  for (let f = 0; f < 3600; f++) {
    tr.update(0.05, c0.x, c0.z + 30, f >> 1);
    if (f % 20 === 0) inside += +tr.hits(c0.x + 50, c0.z, c0.x, c0.z, 0.01); // anything sitting on the cow's spot?
  }
  assert(inside < 3, `traffic keeps off the resting cow (${inside} samples)`);
}
