import * as THREE from 'three';
import './style.css';
import { toLocal, makeWorld, blocked, onRoad, findNear, rng, levelOf, xpForLevel, nextStreak, weatherText, sunPos, sunTimes, nearest } from './city.js';
import { buildWorld, placeEmoji, waterTime } from './world.js';
import { buildTraffic } from './traffic.js';
import { buildTown } from './town.js';
import { createAudio } from './audio.js';
import { night } from './world.js';
import { buildLife, boxModel, clayMat, clayBoil, glbGeometry } from './life.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { api } from './api.js';
import { $, esc, toast, levelUp, loading, bump, saveStatus, anyPanelOpen, closePanels, togglePanel } from './ui.js';

const params = new URLSearchParams(location.search);
const cityId = (params.get('city') || 'mandvi').replace(/[^a-z0-9-]/g, '');
const getJSON = u => fetch(u).then(r => { if (!r.ok) throw new Error(`${u}: ${r.status}`); return r.json(); });
const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));
const isTouch = matchMedia('(pointer: coarse)').matches || params.has('touch');
if (isTouch) document.body.classList.add('touch');

loading(0.05, 'Loading…');
const city = await getJSON(`/cities/${cityId}.json`);
// Clay models from Blender (npm run build:models). Missing/broken → the code-built models below are used.
const modelsP = Promise.all(['player', 'cow', 'camel', 'chhakdo', 'kit', 'traffic', 'market'].map(n => new GLTFLoader().loadAsync(`/models/${n}.glb`).catch(() => null)));
document.title = `People of ${city.name}`;
$('tagline').textContent = city.tagline;
$('cityName').textContent = city.name.toUpperCase();
$('sub').textContent = city.sub;

// Check the player session while the map downloads. 'offline' = we have a token but the server is unreachable.
const lastPlayer = (() => { try { return JSON.parse(api.local.get('pom:player')); } catch { return null; } })();
const sessionP = api.hasToken()
  ? api.me().catch(e => (e.status === 401 ? (api.forget(), null) : 'offline'))
  : Promise.resolve(null);

// ---------- map data ----------
loading(0.15, `Downloading the real map of ${city.name}…`);
const [meta, buildings, ground, roads] = await Promise.all(
  ['meta', 'buildings', 'ground', 'roads'].map(f => getJSON(`/cities/${cityId}/${f}.json`)));
const places = (await api.places(cityId).catch(() => []))
  .map(p => { const [x, z] = toLocal(p.lat, p.lon, meta); return { ...p, c: p.c || 'place', x, z }; })
  .filter(p => p.n && Math.abs(p.x) < 1e5);
$('credit').textContent = $('menuCredit').textContent = `${meta.attribution} · Weather & AQI by Open-Meteo · Not affiliated with any government body or business shown.`;

// ---------- scene ----------
// Quality: phones / low-core devices get a lighter setup automatically. Override with ?q=low or ?q=high.
const Q = (() => {
  const q = new URLSearchParams(location.search).get('q');
  const low = q ? q === 'low' : matchMedia('(pointer: coarse)').matches
    || (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4;
  return low ? { low, dpr: 1, shadow: 1024, box: 60, far: 900, post: false, trees: 1500 }
    : { low, dpr: 2, shadow: 4096, box: 110, far: 2500, post: true, trees: 3500 };
})();
const TRAFFIC = Q.low ? { car: 8, auto: 6, scooter: 8, bike: 6, man: 12, woman: 12 } // pool simulated around the player
  : { car: 16, auto: 10, scooter: 14, bike: 10, man: 24, woman: 24 };
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.domElement.id = 'gl';
renderer.setPixelRatio(Math.min(devicePixelRatio, Q.dpr));
renderer.setSize(innerWidth, innerHeight);
document.body.prepend(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.5, Q.far); // far chunks of props/houses get culled
// Soft studio shadows, only in a 220 m box that follows the player. ponytail: one map; cascades if far shadows matter.
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

// Clay camera (style-clay3d): shallow focus band (miniature / tilt-shift, not depth-based), light vignette,
// film grain that changes once per stop-motion drawing.
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const clayPost = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uRes: { value: new THREE.Vector2() }, uSeed: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform vec2 uRes; uniform float uSeed; varying vec2 vUv;
    void main() {
      float b = smoothstep(0.1, 0.5, abs(vUv.y - 0.47)) * 2.2; // blur radius in px, sharp band at the player
      vec4 c = vec4(0.0);
      for (int i = -2; i <= 2; i++) for (int j = -2; j <= 2; j++) c += texture2D(tDiffuse, vUv + vec2(i, j) * b / uRes);
      c /= 25.0;
      c.rgb *= mix(1.0, 0.8, smoothstep(0.45, 1.0, length((vUv - 0.5) * vec2(1.2, 1.0)) * 1.4)); // vignette
      c.rgb *= 1.0 + (fract(sin(dot(vUv * uRes + uSeed, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.06; // grain, scaled by brightness (linear space)
      gl_FragColor = c;
    }`,
});
composer.addPass(clayPost);
composer.addPass(new OutputPass());
const resize = () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight);
  renderer.getDrawingBufferSize(clayPost.uniforms.uRes.value);
};
composer.setPixelRatio(renderer.getPixelRatio());
resize(); addEventListener('resize', resize);
let drawing = -1;
function renderClay(t) {
  const d = Math.floor(t * 12); // stop motion on twos at 24 fps = 12 drawings/s
  if (d !== drawing) { drawing = d; clayBoil.value = d % 3; clayPost.uniforms.uSeed.value = d % 97; waterTime.value = d / 12; }
  if (Q.post) composer.render(); else renderer.render(scene, camera); // phones: skip the blur/grain pass
}
const hemi = new THREE.HemisphereLight(0xfff6ec, 0xe8cfc0, 1.6); // strong soft fill (clay studio)
const sun = new THREE.DirectionalLight(0xffe8cc, 1.6);
const SUN = new THREE.Vector3(-300, 500, 200).setLength(300); // light offset from the player; set by applyTime
sun.position.copy(SUN);
sun.castShadow = true;
sun.shadow.mapSize.set(Q.shadow, Q.shadow); // desktop ~5 cm texels over the box
Object.assign(sun.shadow.camera, { left: -Q.box, right: Q.box, top: Q.box, bottom: -Q.box, near: 10, far: 900 });
sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.1; sun.shadow.radius = 3; // normalBias kills acne stripes on walls
scene.add(hemi, sun, sun.target);

loading(0.45, `Building ${buildings.length.toLocaleString('en-IN')} houses…`); await nextFrame();
const w = makeWorld({ meta, buildings, ground, roads });
const [playerGlb, cowGlb, camelGlb, chhakdoGlb, kitGlb, trafficGlb, marketGlb] = await modelsP;
const world = buildWorld(scene, w, places, kitGlb);
loading(0.7, 'Planting trees, waking up the cows…'); await nextFrame();
const life = buildLife(scene, w, rng(city.seed), { cow: glbGeometry(cowGlb), kit: kitGlb, trees: Q.trees });
const traffic = buildTraffic(scene, w, trafficGlb, rng(city.seed + 2), TRAFFIC); // cars, autos, scooters, bikes, people
// Stalls + shopkeepers at the real shops (scraped lat/lon), handcarts, chatting groups, cows resting in the road.
const town = buildTown(scene, w, places, marketGlb, trafficGlb, rng(city.seed + 3));
traffic?.setObstacles([...town.obstacles, ...life.cows]);
// Sound: sea, traffic, crowd, birds/crickets, temple bells. Browsers only allow audio after a click or key.
const audio = createAudio(w, places);
const wakeAudio = () => { audio.start(); removeEventListener('pointerdown', wakeAudio); removeEventListener('keydown', wakeAudio); };
addEventListener('pointerdown', wakeAudio); addEventListener('keydown', wakeAudio);
const soundLabel = () => { $('soundBtn').textContent = audio.muted ? '🔇 Sound off' : '🔊 Sound on'; };
$('soundBtn').onclick = () => { audio.toggle(); soundLabel(); };
soundLabel();
// Blocking a driver for a couple of seconds gets you honked at: a horn and a toast.
if (traffic) traffic.onHonk = a => {
  toast(`${{ car: '🚗', auto: '🛺', scooter: '🛵', bike: '🏍️' }[a.kind] ?? '📢'} Peep peep! Let them pass`);
  audio.horn(a.kind);
};
loading(0.85, 'Hiding kites around town…'); await nextFrame();
const vcMat = clayMat({ vertexColors: true });
// A Blender .glb as a clay object: our material, its stop-motion clip (snapped to STEP: drawings on twos),
// and the height of its 'seat' node if it has one.
function clayModel(glb) {
  glb.scene.traverse(o => { if (o.isMesh) o.material = vcMat; });
  const clip = glb.animations[0];
  let anim = null;
  if (clip) {
    clip.tracks.forEach(t => t.setInterpolation(THREE.InterpolateDiscrete));
    const mixer = new THREE.AnimationMixer(glb.scene);
    anim = { mixer, act: mixer.clipAction(clip).play() };
  }
  return { obj: glb.scene, anim, seat: glb.scene.getObjectByName('seat')?.position.y };
}

// ---------- player + rides ----------
const SKIN = 0xc68642, HAIR = 0x2b1d14;
const player = new THREE.Group();
let walk = null; // stop-motion walk cycle from Blender (STEP keys, on twos)
const limbs = {};
if (playerGlb) {
  const m = clayModel(playerGlb);
  player.add(m.obj); walk = m.anim;
  for (const n of ['leg_l', 'leg_r', 'arm_l', 'arm_r']) limbs[n] = m.obj.getObjectByName(n);
} else player.add(new THREE.Mesh(boxModel([
  [0.75, 0.85, 0.45, 0, 1.35, 0, 0xff6b6b], // kurta slab
  [0.3, 0.12, 0.47, 0, 1.75, 0, 0xffd166], // collar strip pressed on
  [0.07, 0.07, 0.03, 0, 1.4, 0.24, 0xffd166, 'd'], [0.07, 0.07, 0.03, 0, 1.6, 0.24, 0xffd166, 'd'], // buttons
  [0.26, 0.85, 0.3, -0.17, 0.42, 0, 0x264653], [0.26, 0.85, 0.3, 0.17, 0.42, 0, 0x264653], // legs
  [0.28, 0.16, 0.42, -0.17, 0.06, 0.06, 0x3d2c23, 's'], [0.28, 0.16, 0.42, 0.17, 0.06, 0.06, 0x3d2c23, 's'], // shoes
  [0.2, 0.7, 0.2, -0.5, 1.38, 0, 0xff6b6b, 's'], [0.2, 0.7, 0.2, 0.5, 1.38, 0, 0xff6b6b, 's'], // sausage sleeves
  [0.18, 0.2, 0.18, -0.52, 0.98, 0, SKIN, 's'], [0.18, 0.2, 0.18, 0.52, 0.98, 0, SKIN, 's'], // hands
  [0.6, 0.7, 0.58, 0, 2.2, 0, SKIN, 's'], // big egg head
  [0.17, 0.17, 0.03, -0.12, 2.27, 0.29, 0xffffff, 'd'], [0.17, 0.17, 0.03, 0.12, 2.27, 0.29, 0xffffff, 'd'], // disc eyes
  [0.07, 0.07, 0.03, -0.11, 2.27, 0.31, 0x111111, 'd'], [0.07, 0.07, 0.03, 0.11, 2.27, 0.31, 0x111111, 'd'], // pupils
  [0.11, 0.1, 0.11, 0, 2.15, 0.31, 0xb5733a, 's'], // ball nose
  [0.2, 0.05, 0.05, 0, 2.02, 0.28, 0x8b2e2e, 's'], // sausage smile, sits on the surface
  [0.1, 0.07, 0.02, -0.2, 2.08, 0.25, 0xf28482, 'd'], [0.1, 0.07, 0.02, 0.2, 2.08, 0.25, 0xf28482, 'd'], // cheek dabs
  ...[[-0.2, 2.5, 0.05], [0, 2.56, 0.08], [0.2, 2.5, 0.05], [-0.25, 2.4, -0.15], [0.25, 2.4, -0.15], [0, 2.5, -0.2]]
    .map(([x, y, z]) => [0.28, 0.24, 0.28, x, y, z, HAIR, 's']), // hair in clumps
]), vcMat)); // fallback: code-built puppet
player.visible = false;
scene.add(player);

const legs4 = (lw, h, x, z, y0, c) => [-1, 1].flatMap(a => [-1, 1].map(b => [lw, h, lw, a * x, y0 + h / 2, b * z, c]));
// seat: height the rider stands on, or (sit: true) the top of the saddle/seat their hips rest on.
const RIDES = {
  walk: { name: 'On foot', icon: '🚶', speed: 5, run: 9, lvl: 1, cost: 0, seat: 0, perk: 'Hold Shift (or 🏃) to run' },
  scooter: { name: 'Scooter', icon: '🛵', speed: 18, lvl: 2, cost: 100, seat: 0.93, sit: true, perk: 'Fastest on land',
    model: [[0.5, 0.5, 1.6, 0, 0.5, 0, 0x2a9d8f], [0.3, 0.9, 0.2, 0, 1.1, 0.65, 0x2a9d8f], [0.8, 0.08, 0.08, 0, 1.55, 0.65, 0x333333],
      [0.18, 0.5, 0.5, 0, 0.25, 0.75, 0x333333, 'w'], [0.18, 0.5, 0.5, 0, 0.25, -0.65, 0x333333, 'w'], [0.22, 0.22, 0.06, 0, 1.0, 0.78, 0xfff3b0, 'd'], [0.45, 0.15, 0.7, 0, 0.85, -0.2, 0x6b3e26]] },
  camel: { name: 'Camel', icon: '🐪', speed: 9, lvl: 3, cost: 150, seat: 2.9, sit: true, radar: 2, perk: 'Radar range ×2',
    model: [[0.9, 0.9, 2, 0, 2, 0, 0xc19a6b], [0.7, 0.6, 0.8, 0, 2.6, 0.1, 0xb08a5b, 's'], [0.35, 1.1, 0.35, 0, 2.6, 1.1, 0xc19a6b],
      [0.4, 0.4, 0.75, 0, 3.1, 1.4, 0xc19a6b, 's'], [0.09, 0.09, 0.03, -0.17, 3.2, 1.6, 0x111111, 'd'], [0.09, 0.09, 0.03, 0.17, 3.2, 1.6, 0x111111, 'd'], [1, 0.15, 0.8, 0, 2.5, -0.5, 0xe63946], ...legs4(0.2, 1.6, 0.3, 0.7, 0, 0xb08a5b)] },
  chhakdo: { name: 'Chhakdo', icon: '🛺', speed: 14, lvl: 4, cost: 250, seat: 1.0, sit: true, magnet: 12, perk: 'Magnet: grabs collectibles within 12 m',
    model: [[1.4, 0.6, 2.4, 0, 0.7, 0, 0xf4d35e], [1.5, 0.12, 2.2, 0, 2.6, -0.1, 0x2b9348], [0.4, 0.8, 0.5, 0, 1.1, 1.3, 0xf4d35e],
      ...legs4(0.08, 1.6, 0.65, 0.9, 1, 0x333333), [0.18, 0.6, 0.6, -0.75, 0.3, -0.6, 0x333333, 'w'], [0.18, 0.6, 0.6, 0.75, 0.3, -0.6, 0x333333, 'w'],
      [0.18, 0.6, 0.6, 0, 0.3, 1.3, 0x333333, 'w'], [0.25, 0.25, 0.06, 0, 1.3, 1.56, 0xfff3b0, 'd']] },
  boat: { name: 'Boat', icon: '⛵', speed: 12, lvl: 5, cost: 300, seat: 0.5, water: true, perk: 'Sail the Rukmavati and the Gulf of Kutch',
    model: [[1.6, 0.8, 4, 0, 0.2, 0, 0x8b5a2b], [1, 0.8, 1, 0, 0.3, 2.3, 0x8b5a2b], [0.12, 4, 0.12, 0, 2.4, 0.3, 0x5c3d1e],
      [2.2, 2.6, 0.06, 0, 3, 0.1, 0xfefae0], [2.4, 0.1, 0.1, 0, 4.3, 0.1, 0x5c3d1e]] },
};
const rideGlb = { camel: camelGlb, chhakdo: chhakdoGlb }; // Blender clay rides; others (and fallbacks) are code-built
for (const [id, r] of Object.entries(RIDES)) {
  if (rideGlb[id]) { const m = clayModel(rideGlb[id]); r.mesh = m.obj; r.anim = m.anim; r.seat = m.seat ?? r.seat; }
  else if (r.model) r.mesh = new THREE.Mesh(boxModel(r.model), vcMat);
  if (r.mesh) { r.mesh.visible = false; scene.add(r.mesh); }
}
scene.traverse(o => { if (o.isMesh) { o.receiveShadow = true; o.castShadow = !o.userData.flat; } });

// ---------- collectibles (same seeded layout for every player; ids are stable) ----------
const crand = rng(city.seed + 1);
const pickR = a => a[(crand() * a.length) | 0];
const roadSpot = minDist => {
  for (let t = 0; t < 500; t++) {
    const r = pickR(w.roads), i = ((crand() * (r.p.length / 2)) | 0) * 2, x = r.p[i], z = r.p[i + 1];
    if (Math.hypot(x, z) >= minDist && !blocked(w, x, z)) return [x, z];
  }
  return [0, 0];
};
const houseSpot = () => {
  for (let t = 0; t < 500; t++) {
    const b = pickR(w.buildings), i = 1 + ((crand() * ((b.length - 1) / 2)) | 0) * 2;
    const p = findNear(b[i], b[i + 1], (x, z) => !blocked(w, x, z), 6, 1);
    if (p) return p;
  }
  return [0, 0];
};
const ITEMS = {
  kite: { name: 'Kite', icon: '🪁', n: 60, xp: 10, coins: 5, show: 250, y: 2.2, spot: () => roadSpot(0),
    geo: new THREE.OctahedronGeometry(0.9, 0).scale(1, 1.4, 0.15), colors: [0xe63946, 0xffb703, 0x8338ec, 0x06d6a0, 0x3a86ff, 0xff006e] },
  bandhani: { name: 'Bandhani', icon: '🧣', n: 30, xp: 20, coins: 10, show: 150, y: 1.2, spot: houseSpot,
    geo: new THREE.BoxGeometry(1.2, 0.08, 1.2), colors: [0xd00000, 0xff4d6d, 0xffba08, 0x9d0208] },
  dabeli: { name: 'Golden dabeli', icon: '🍔', n: 6, xp: 100, coins: 50, show: 40, y: 1.2, spot: () => roadSpot(1500),
    geo: new THREE.SphereGeometry(0.7, 8, 5).scale(1, 0.6, 1), colors: [0xffd700] },
};
const items = [];
for (const [type, def] of Object.entries(ITEMS)) {
  const mat = clayMat({ emissive: type === 'dabeli' ? 0x664400 : 0x000000 });
  def.mesh = new THREE.InstancedMesh(def.geo, mat, def.n);
  def.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  def.mesh.frustumCulled = false;
  for (let i = 0; i < def.n; i++) {
    const [x, z] = def.spot();
    def.mesh.setColorAt(i, new THREE.Color(pickR(def.colors)));
    items.push({ id: `${type}${i}`, type, def, i, x, z });
  }
  scene.add(def.mesh);
}

// ---------- save: server first, this device as fallback ----------
const blank = () => ({ xp: 0, coins: 0, got: [], owned: ['walk'], ride: 'walk', disc: [], pets: 0, streak: null, pos: null });
let save = blank(), got = new Set(), disc = new Set(), ride = 'walk';
let localKey = `${cityId}:save:v3:guest`, online = false, dirty = false, player_ = null;
const writeLocal = () => api.local.set(localKey, JSON.stringify(save));
const readLocal = () => { try { return JSON.parse(api.local.get(localKey)); } catch { return null; } };
function applySave(s) {
  save = { ...blank(), ...s };
  got = new Set(save.got); disc = new Set(save.disc);
  ride = RIDES[save.ride] && save.owned.includes(save.ride) ? save.ride : 'walk';
}
function markDirty() { dirty = true; writeLocal(); }
async function sync(keepalive = false) {
  if (!dirty) return;
  if (!online) return saveStatus('offline');
  dirty = false;
  saveStatus('saving');
  try {
    const { xp, coins, ...data } = save;
    await api.putProgress(cityId, { xp, coins, data }, { keepalive });
    saveStatus('saved');
  } catch (e) {
    dirty = true;
    if (e.status === 401) online = false;
    saveStatus('offline');
  }
}
setInterval(sync, 8000);
addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') sync(true); });
async function loadProgress() {
  const local = readLocal();
  if (!player_) { online = false; applySave(local || blank()); saveStatus('offline'); return; } // guest: device only
  try {
    const p = await api.getProgress(cityId);
    online = true;
    const server = { xp: p.xp, coins: p.coins, ...p.data };
    const useLocal = local && local.xp > server.xp; // offline play on this device got further
    applySave(useLocal ? local : server);
    if (useLocal) dirty = true;
    saveStatus('saved');
  } catch {
    online = false;
    applySave(local || blank());
    saveStatus('offline');
  }
}

// ---------- HUD ----------
function renderStats() {
  const L = levelOf(save.xp), lo = xpForLevel(L), hi = xpForLevel(L + 1), pct = ((save.xp - lo) / (hi - lo)) * 100;
  $('lvlNum').textContent = L;
  $('lvlNum').parentElement.style.setProperty('--p', `${pct}%`);
  $('xpbar').style.width = `${pct}%`;
  $('xptext').textContent = `${save.xp - lo} / ${hi - lo} XP · ${RIDES[ride].icon} ${RIDES[ride].name}`;
  $('coins').textContent = `🪙 ${save.coins}`;
}
function reward(xp, coins, msg) {
  const before = levelOf(save.xp);
  save.xp += xp; save.coins += coins;
  const after = levelOf(save.xp);
  toast(`${msg} <b>+${xp} XP</b>${coins ? ` <b>+₹${coins}</b>` : ''}`);
  if (coins) bump('coins');
  if (after > before) levelUp(after, Object.values(RIDES).filter(r => r.lvl === after).map(r => `${r.icon} ${r.name}`));
  renderStats(); markDirty();
}

// ---------- panels ----------
function renderGarage() {
  const L = levelOf(save.xp);
  $('garageList').innerHTML = Object.entries(RIDES).map(([id, r]) => {
    const owned = save.owned.includes(id);
    const btn = id === ride ? '<button disabled>Riding</button>'
      : owned ? `<button class="primary" data-ride="${id}">${id === 'walk' ? 'Walk' : 'Ride'}</button>`
        : L < r.lvl ? `<button disabled>🔒 Level ${r.lvl}</button>`
          : `<button class="primary" data-buy="${id}" ${save.coins < r.cost ? 'disabled' : ''}>Buy ₹${r.cost}</button>`;
    return `<div class="item ${id === ride ? 'current' : ''}"><span class="ico">${r.icon}</span><span class="grow"><b>${r.name}</b><small>${r.perk} · ${r.speed} m/s</small></span>${btn}</div>`;
  }).join('');
}
function renderBag() {
  const count = t => items.filter(it => it.type === t && got.has(it.id)).length;
  const s = save.streak?.count ?? 0, L = levelOf(save.xp);
  const row = (ico, name, have, total) => `<div class="item"><span class="ico">${ico}</span><span class="grow"><b>${name}</b>`
    + (total ? `<div class="meter"><i style="width:${(have / total) * 100}%"></i></div>` : '') + `</span><b>${total ? `${have} / ${total}` : have}</b></div>`;
  $('bagList').innerHTML = [
    ...Object.entries(ITEMS).map(([t, d]) => row(d.icon, d.name, count(t), d.n)),
    row('📍', 'Places discovered', disc.size, places.length || 0),
    row('🐾', 'Animals petted & fed', save.pets),
    row('🔥', 'Daily streak', `${s} day${s === 1 ? '' : 's'}`),
    row('⭐', `Level ${L}`, `${save.xp} XP · ₹${save.coins}`),
  ].join('');
}
function setRide(id) {
  const r = RIDES[id], terrain = r.water ? 'water' : 'land';
  const spot = findNear(pos.x, pos.z, (x, z) => !blocked(w, x, z, terrain), 15, 1.5);
  if (!spot) return toast(r.water ? '⛵ Go to the river bank or the beach to launch the boat' : '🏝️ Get closer to the shore to land');
  pos.x = spot[0]; pos.z = spot[1];
  ride = id; save.ride = id; markDirty(); renderStats(); closePanels();
  toast(`${r.icon} ${r.name} · ${r.perk}`);
}
$('garageList').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.buy) {
    const r = RIDES[b.dataset.buy];
    if (save.coins < r.cost || levelOf(save.xp) < r.lvl) return;
    save.coins -= r.cost; save.owned.push(b.dataset.buy); markDirty(); renderStats(); bump('coins');
    toast(`${r.icon} You bought the <b>${r.name}</b>!`);
    renderGarage();
  } else if (b.dataset.ride) setRide(b.dataset.ride);
});
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', closePanels));
$('menuBtn').onclick = () => openMenu();
function openMenu() {
  togglePanel('menu', () => {
    $('menuWho').innerHTML = player_ ? `Playing as <b>${esc(player_.name)}</b>${online ? '' : ' (offline)'}` : 'Playing as a guest on this device';
    $('renameForm').hidden = !player_;
    $('rname').value = player_?.name || '';
    $('rerr').textContent = '';
  });
}
$('renameForm').onsubmit = async e => {
  e.preventDefault();
  try {
    player_ = { ...player_, ...(await api.rename($('rname').value)) };
    api.local.set('pom:player', JSON.stringify({ id: player_.id, name: player_.name }));
    $('menuWho').innerHTML = `Playing as <b>${esc(player_.name)}</b>`;
    $('rerr').textContent = '';
    toast(`👋 Hello, <b>${esc(player_.name)}</b>`);
  } catch (err) { $('rerr').textContent = err.status ? err.message : 'Offline: try again when connected'; }
};
$('switchBtn').onclick = async () => { await sync(); api.forget(); api.local.set('pom:player', null); location.reload(); };

// ---------- weather / time ----------
const clockFmt = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: city.tz });
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: city.tz }); // YYYY-MM-DD
let wx = '', nearPlace = null;
async function loadWeather() {
  try {
    const q = `latitude=${city.lat}&longitude=${city.lon}&timezone=auto`;
    const [a, b] = await Promise.all([
      getJSON(`https://api.open-meteo.com/v1/forecast?${q}&current=temperature_2m,weather_code`),
      getJSON(`https://air-quality-api.open-meteo.com/v1/air-quality?${q}&current=us_aqi`),
    ]);
    wx = `${Math.round(a.current.temperature_2m)}°C ${weatherText(a.current.weather_code)} · AQI ${b.current.us_aqi}`;
  } catch { wx = ''; }
}
// ---------- sun & sky: real sun position for this town, right now ----------
// Keyframes by sun elevation (°): sky/fog, key light colour + strength, fill strength.
const SKY = [
  [-14, 0x141a3c, 0x9fb4ff, 0.6, 0.35], // night (moonlight)
  [-5, 0x4a3f78, 0x9fb4ff, 0.3, 0.6], // blue hour
  [0, 0xf29e7c, 0xff7a3d, 1.0, 0.8], // sun on the horizon
  [8, 0xffcf9e, 0xffa45c, 2.0, 0.95], // golden hour
  [25, 0xbfe3f5, 0xffe8cc, 2.6, 1.05], // day
].map(([el, sky, key, ki, fi]) => ({ el, sky: new THREE.Color(sky), key: new THREE.Color(key), ki, fi }));
const VIEWS = { // menu button: Live → Sunrise → Day → Sunset → Night
  live: { label: '🕒 Live sky' }, sunrise: { label: '🌅 Sunrise', el: 3, az: 75 }, day: { label: '☀️ Day', el: 50, az: 115 },
  sunset: { label: '🌇 Sunset', el: 3, az: 285 }, night: { label: '🌙 Night', el: -25, az: 330 },
};
let view = 'live', sunEvents = {};
// Clay sun and moon balls in the sky (no fog, so they show through it).
const sky = (r, c) => { const b = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), new THREE.MeshBasicMaterial({ color: c, fog: false })); scene.add(b); return b; };
const SKY_D = Math.min(1800, Q.far * 0.8), sunBall = sky(40 * SKY_D / 1800, 0xffd166), moonBall = sky(22 * SKY_D / 1800, 0xf1f1e6); // same apparent size
const dirOf = (el, az, v) => v.set(Math.cos(el * RAD) * Math.sin(az * RAD), Math.sin(el * RAD), -Math.cos(el * RAD) * Math.cos(az * RAD)); // +x east, −z north
const RAD = Math.PI / 180, sunDir = new THREE.Vector3(), moonDir = new THREE.Vector3(), skyCol = new THREE.Color();
function applyTime() {
  const live = sunPos(Date.now(), city.lat, city.lon), v = VIEWS[view];
  const { el, az } = view === 'live' ? live : v;
  let i = 0; while (i < SKY.length - 2 && el > SKY[i + 1].el) i++;
  const a = SKY[i], b = SKY[i + 1], k = THREE.MathUtils.clamp((el - a.el) / (b.el - a.el), 0, 1);
  skyCol.copy(a.sky).lerp(b.sky, k);
  scene.background = skyCol.clone();
  scene.fog = new THREE.Fog(scene.background, el > 0 ? 250 : 180, Math.min(el > 0 ? 1100 : 800, Q.far - 60)); // fog hides the cull edge
  sun.color.copy(a.key).lerp(b.key, k); sun.intensity = a.ki + (b.ki - a.ki) * k;
  hemi.intensity = a.fi + (b.fi - a.fi) * k;
  hemi.color.copy(skyCol).lerp(new THREE.Color(0xffffff), 0.6);
  dirOf(el, az, sunDir);
  dirOf(35, (az + 180) % 360, moonDir); // ponytail: moon opposite the sun, no lunar phases
  // Key light follows the sun until it sets, then the moon. Kept ≥ 15° up: lower, a 5 m house throws a 30 m+
  // shadow and whole streets go muddy. ponytail: cheat on purpose, shading colour still says "sunset".
  const lit = el > -2 ? dirOf(Math.max(el, 15), az, new THREE.Vector3()) : moonDir;
  SUN.copy(lit).setLength(450);
  sunBall.visible = el > -3; moonBall.visible = el < 4;
  world.setNight(THREE.MathUtils.smoothstep(-el, -3, 6)); // windows + street lamps come on through dusk
  traffic?.setHour(view === 'live' ? +new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: city.tz }).format(new Date()) : { sunrise: 7, day: 12, sunset: 18, night: 23 }[view]);
  $('dayBtn').textContent = v.label;
}
function placeSky(cx, cz) { // sky balls ride with the camera so they sit "at infinity"
  sunBall.position.set(cx, 0, cz).addScaledVector(sunDir, SKY_D);
  moonBall.position.set(cx, 0, cz).addScaledVector(moonDir, SKY_D);
}
const keys5 = Object.keys(VIEWS);
const cycleView = () => { view = keys5[(keys5.indexOf(view) + 1) % keys5.length]; applyTime(); };
$('dayBtn').onclick = cycleView;
const refreshSun = () => { sunEvents = sunTimes(new Date(), city.lat, city.lon); };
function renderInfo() {
  $('info').innerHTML = `<b>${esc(city.name)}</b> ${esc(city.nameLocal)} · ${clockFmt.format(new Date())}`
    + (wx ? `<br>${wx}` : '')
    + (sunEvents.rise ? `<br>🌅 ${clockFmt.format(sunEvents.rise)} · 🌇 ${clockFmt.format(sunEvents.set)}` : '')
    + (nearPlace ? `<br>${placeEmoji(nearPlace.c)} ${esc(nearPlace.n)}` : '');
}
refreshSun(); applyTime(); loadWeather().then(renderInfo); setInterval(() => { refreshSun(); applyTime(); }, 60e3); setInterval(loadWeather, 15 * 60e3);

// ---------- minimap: pre-rendered once, cropped around the player ----------
const MW = 1400, mscale = MW / (w.ext.x2 - w.ext.x1), MH = Math.ceil((w.ext.z2 - w.ext.z1) * mscale);
const base = Object.assign(document.createElement('canvas'), { width: MW, height: MH });
{
  const g = base.getContext('2d');
  const path = p => { g.beginPath(); for (let i = 0; i < p.length; i += 2) g.lineTo((p[i] - w.ext.x1) * mscale, (p[i + 1] - w.ext.z1) * mscale); };
  g.fillStyle = '#3aa6d8'; g.fillRect(0, 0, MW, MH);
  g.fillStyle = '#e9d39c'; for (const l of w.land) { path(l.p); g.fill(); }
  g.fillStyle = '#3aa6d8'; for (const l of w.water) { path(l.p); g.fill(); }
  g.strokeStyle = '#ffffffcc'; g.lineWidth = 1.2; for (const r of roads) { path(r.p); g.stroke(); }
  g.fillStyle = '#e76f51'; for (const b of buildings) { path(b.slice(1)); g.fill(); }
}
const mctx = $('map').getContext('2d');
let yaw = 0, pitch = 0.5, dist = 16;
// Momentum per ride: [accel, brake, turn rate rad/s]. On foot is snappy, a camel is slow to get going, boats glide.
const FEEL = { walk: [14, 18, 10], scooter: [6, 8, 3.5], camel: [2.5, 4, 2.2], chhakdo: [4.5, 6, 2.8], boat: [1.8, 1.2, 1.4] };
const vel = new THREE.Vector2(), camTarget = new THREE.Vector3();
let camReady = false;
function drawMap(radarItems) {
  const S = 180, zoom = 0.3 / mscale; // 0.3 px per metre => ~600 m across
  mctx.save(); mctx.clearRect(0, 0, S, S);
  mctx.beginPath(); mctx.arc(S / 2, S / 2, S / 2, 0, Math.PI * 2); mctx.clip();
  mctx.drawImage(base, (pos.x - w.ext.x1) * mscale - S / 2 / zoom, (pos.z - w.ext.z1) * mscale - S / 2 / zoom, S / zoom, S / zoom, 0, 0, S, S);
  for (const it of radarItems) {
    mctx.fillStyle = it.type === 'kite' ? '#ffb703' : '#d00000';
    mctx.beginPath(); mctx.arc(S / 2 + (it.x - pos.x) * 0.3, S / 2 + (it.z - pos.z) * 0.3, 3.5, 0, 7); mctx.fill();
  }
  mctx.translate(S / 2, S / 2); mctx.rotate(-yaw); // arrow points where the camera looks
  mctx.fillStyle = '#fff'; mctx.strokeStyle = '#000';
  mctx.beginPath(); mctx.moveTo(0, -9); mctx.lineTo(6, 7); mctx.lineTo(-6, 7); mctx.closePath(); mctx.fill(); mctx.stroke();
  mctx.restore();
}

// ---------- input ----------
const pos = player.position;
let mode = 'intro'; // 'intro' (flyover behind the start screen) | 'play'
const keys = new Set();
let nearAnimal = null, runOn = false, now = 0;
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  keys.add(k); act(k);
});
addEventListener('keyup', e => keys.delete(e.key.toLowerCase()));
addEventListener('blur', () => keys.clear());
function act(k) { // shared by keyboard and touch buttons
  if (mode !== 'play') return;
  if (k === 'escape') return anyPanelOpen() ? closePanels() : openMenu();
  if (k === 'g') togglePanel('garage', renderGarage);
  if (k === 'c') togglePanel('bag', renderBag);
  if (k === 't') cycleView();
  if (k === 'e' && nearAnimal && now - nearAnimal.petAt > 60) {
    nearAnimal.petAt = now; save.pets++;
    reward(5, 2, nearAnimal.s.verb);
  }
}
const capture = (el, id) => { try { el.setPointerCapture(id); } catch {} };
const zoom = k => (dist = Math.min(90, Math.max(6, dist * k)));
const ptrs = new Map();
let pinch = 0;
const cv = renderer.domElement;
cv.addEventListener('pointerdown', e => { ptrs.set(e.pointerId, [e.clientX, e.clientY]); capture(cv, e.pointerId); });
cv.addEventListener('pointermove', e => {
  const prev = ptrs.get(e.pointerId);
  if (!prev) return;
  ptrs.set(e.pointerId, [e.clientX, e.clientY]);
  if (ptrs.size === 1) {
    yaw -= (e.clientX - prev[0]) * 0.006;
    pitch = Math.min(1.35, Math.max(0.12, pitch + (e.clientY - prev[1]) * 0.004));
  } else if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (pinch) zoom(pinch / d);
    pinch = d;
  }
});
const ptrEnd = e => { ptrs.delete(e.pointerId); pinch = 0; };
cv.addEventListener('pointerup', ptrEnd);
cv.addEventListener('pointercancel', ptrEnd);
cv.addEventListener('wheel', e => zoom(e.deltaY > 0 ? 1.1 : 0.9), { passive: true });
const joy = { x: 0, y: 0, id: null }, joyEl = $('joy'), knob = joyEl.firstElementChild;
function joyMove(e) {
  const r = joyEl.getBoundingClientRect(), R = r.width / 2 - 15;
  let dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
  const l = Math.hypot(dx, dy);
  if (l > R) { dx *= R / l; dy *= R / l; }
  joy.x = dx / R; joy.y = dy / R;
  knob.style.transform = `translate(${dx}px,${dy}px)`;
}
const joyEnd = e => { if (e.pointerId === joy.id) { joy.id = null; joy.x = joy.y = 0; knob.style.transform = ''; } };
joyEl.addEventListener('pointerdown', e => { joy.id = e.pointerId; capture(joyEl, e.pointerId); joyMove(e); });
joyEl.addEventListener('pointermove', e => { if (e.pointerId === joy.id) joyMove(e); });
joyEl.addEventListener('pointerup', joyEnd);
joyEl.addEventListener('pointercancel', joyEnd);
$('btns').addEventListener('pointerdown', e => {
  const b = e.target.closest('button');
  if (!b) return;
  e.preventDefault();
  if (b.dataset.key) act(b.dataset.key);
  if ('run' in b.dataset) { runOn = !runOn; b.classList.toggle('hot', runOn); }
});

// QA hook, only with ?debug=1.
if (params.has('debug')) window.__game = { pos, items, get got() { return got; }, get save() { return save; }, life, RIDES, tp: (x, z) => pos.set(x, pos.y, z), sync };

// ---------- loop ----------
const target = new THREE.Vector3(), m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), v3 = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0), ONE = new THREE.Vector3(1, 1, 1), ZERO = new THREE.Vector3(0, 0, 0);
let hudT = 0, saveT = 0, last = performance.now();
renderer.setAnimationLoop(() => {
  const tnow = performance.now(), dt = Math.min((tnow - last) / 1000, 0.1);
  last = tnow; now += dt;
  const t = now, r = RIDES[ride];

  if (mode === 'intro') { // slow flyover of the real town behind the start screen
    const a = t * 0.035;
    camera.position.set(Math.cos(a) * 520, 230, Math.sin(a) * 520);
    camera.lookAt(0, 0, 0);
    sun.target.position.set(0, 0, 0); sun.position.copy(SUN);
    placeSky(camera.position.x, camera.position.z);
    life.update(dt, t, 0, 0);
    traffic?.update(dt, 0, 0, drawing);
    renderClay(t);
    return;
  }

  let moving = 0; // speed factor for the walk cycle (0 = standing)
  const [acc, brk, turn] = FEEL[ride] ?? FEEL.walk;
  let wantX = 0, wantZ = 0, running = false;
  if (!anyPanelOpen()) {
    const f = (keys.has('w') || keys.has('arrowup')) - (keys.has('s') || keys.has('arrowdown')) - joy.y;
    const s = (keys.has('d') || keys.has('arrowright')) - (keys.has('a') || keys.has('arrowleft')) + joy.x;
    if (Math.hypot(f, s) > 0.15) { // joystick dead zone
      const mx = -Math.sin(yaw) * f + Math.cos(yaw) * s, mz = -Math.cos(yaw) * f - Math.sin(yaw) * s, l = Math.hypot(mx, mz);
      running = ride === 'walk' && (keys.has('shift') || runOn);
      const top = (running ? r.run : r.speed) * Math.min(1, l) / l; // analog: half stick = half speed
      wantX = mx * top; wantZ = mz * top;
    }
  }
  // ease the velocity towards what the stick asks for (speeding up and braking at the ride's own rate)
  const dvx = wantX - vel.x, dvz = wantZ - vel.y, dv = Math.hypot(dvx, dvz), rate = (wantX || wantZ ? acc : brk) * dt;
  if (dv <= rate) vel.set(wantX, wantZ); else vel.set(vel.x + dvx / dv * rate, vel.y + dvz / dv * rate);
  const speed = vel.length();
  if (speed > 0.05) {
    const terrain = r.water ? 'water' : 'land';
    // town traffic and people are solid too (moving away from them is always allowed, so you can't get trapped)
    const body = { walk: 0.45, scooter: 0.6, camel: 1.0, chhakdo: 1.1 }[ride] ?? 0;
    const intoTraffic = (nx, nz) => body && traffic?.hits(pos.x, pos.z, nx, nz, body);
    const sx = vel.x * dt, sz = vel.y * dt;
    if (!blocked(w, pos.x + sx, pos.z, terrain) && !intoTraffic(pos.x + sx, pos.z)) pos.x += sx; else vel.x = 0;
    if (!blocked(w, pos.x, pos.z + sz, terrain) && !intoTraffic(pos.x, pos.z + sz)) pos.z += sz; else vel.y = 0;
    // turn towards the way we're going at the ride's turn rate; two-wheelers lean into the turn
    let dy = Math.atan2(vel.x, vel.y) - player.rotation.y; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    const step = THREE.MathUtils.clamp(dy, -turn * dt, turn * dt);
    player.rotation.y += step;
    const lean = ride === 'scooter' ? THREE.MathUtils.clamp(-(step / dt) * 0.09 * Math.min(1, speed / 8), -0.3, 0.3) : 0;
    player.rotation.z += (lean - player.rotation.z) * Math.min(1, dt * 6);
    moving = speed > 0.3 ? speed / r.speed : 0; // walk cycle runs at the real pace (running ≈ 1.8×)
  } else player.rotation.z *= 0.9;
  for (const [id, rr] of Object.entries(RIDES)) if (rr.mesh) rr.mesh.visible = id === ride;
  if (r.mesh) { r.mesh.position.set(pos.x, r.water ? Math.sin(t * 2) * 0.1 : 0, pos.z); r.mesh.rotation.y = player.rotation.y; r.mesh.rotation.z = player.rotation.z; }
  if (walk) { // legs swing only when walking on foot; otherwise rest on the first drawing
    if (moving && ride === 'walk') walk.mixer.update(dt * moving); else { walk.act.time = 0; walk.mixer.update(0); }
    if (r.sit) { // riding: thighs forward, hands out on the reins / handlebar
      limbs.leg_l.rotation.x = limbs.leg_r.rotation.x = -1.45;
      limbs.arm_l.rotation.x = limbs.arm_r.rotation.x = -1.0;
    }
  }
  if (r.anim && moving) r.anim.mixer.update(dt); // camel paces / wheels roll while moving, freeze on a drawing when stopped
  // sitting: hips (0.92 m up the model) rest on the seat, less the thigh's thickness
  pos.y = (r.sit ? r.seat - 0.8 : r.seat) + (moving && ride === 'walk' && !walk ? Math.abs(Math.sin(t * 10)) * 0.12 : 0);

  // collectibles: spin + float when near, pick up on touch
  const radarR = 200 * (r.radar || 1), radar = [];
  for (const it of items) {
    const d = Math.hypot(it.x - pos.x, it.z - pos.z), taken = got.has(it.id);
    m4.compose(v3.set(it.x, it.def.y + Math.sin(t * 2 + it.i) * 0.3, it.z), q4.setFromAxisAngle(UP, t * 1.5 + it.i), !taken && d < it.def.show ? ONE : ZERO);
    it.def.mesh.setMatrixAt(it.i, m4);
    if (taken) continue;
    if (d < Math.max(2.5, r.magnet || 0)) {
      got.add(it.id); save.got = [...got];
      const have = items.filter(o => o.type === it.type && got.has(o.id)).length;
      reward(it.def.xp, it.def.coins, `${it.def.icon} ${it.def.name}! <small>(${have}/${it.def.n})</small>`);
    } else if (d < radarR && it.type !== 'dabeli') radar.push(it);
  }
  for (const d of Object.values(ITEMS)) d.mesh.instanceMatrix.needsUpdate = true;

  life.update(dt, t, pos.x, pos.z);
  traffic?.update(dt, pos.x, pos.z, drawing);
  audio.update(t, pos.x, pos.z, night.value, (x, z) => { const n = traffic?.near(x, z) ?? { vehicles: 0, people: 0 }; n.people += town.stalls?.filter(st => Math.abs(st.x - x) < 40 && Math.abs(st.z - z) < 40).length ?? 0; return n; });
  nearAnimal = ride === 'walk' ? life.nearestAnimal(pos.x, pos.z, 3) : null;
  $('prompt').hidden = !nearAnimal;
  if (nearAnimal) $('prompt').textContent = `${isTouch ? '✋' : 'E ·'} ${nearAnimal.kind === 'cow' ? 'Feed' : 'Pet'} the ${nearAnimal.kind}`;

  hudT -= dt;
  if (hudT <= 0) { // throttled HUD work
    hudT = 0.2;
    world.update(pos.x, pos.z);
    const p = nearest(pos.x, pos.z, places, 25);
    if (p && !disc.has(p.n)) { disc.add(p.n); save.disc = [...disc]; reward(25, 10, `${placeEmoji(p.c)} Discovered <b>${esc(p.n)}</b>`); }
    nearPlace = nearest(pos.x, pos.z, places, 60);
    renderInfo();
    drawMap(radar);
    const nr = nearest(pos.x, pos.z, radar, radarR);
    if (nr) {
      const ang = Math.atan2(nr.x - pos.x, nr.z - pos.z) - yaw + Math.PI; // relative to camera forward
      $('radar').innerHTML = `${nr.def.icon} ${nr.def.name} · ${Math.round(Math.hypot(nr.x - pos.x, nr.z - pos.z))} m <b style="transform:rotate(${-ang}rad)">⬆</b>`;
    } else $('radar').textContent = `📡 Nothing within ${radarR} m, explore!`;
  }
  saveT -= dt;
  if (saveT <= 0) { saveT = 5; save.pos = [+pos.x.toFixed(1), +pos.z.toFixed(1)]; markDirty(); }

  // camera follows with a little lag (snaps on the first frame and after teleports)
  if (!camReady || camTarget.distanceTo(pos) > 30) { camTarget.set(pos.x, pos.y, pos.z); camReady = true; }
  camTarget.lerp(pos, 1 - Math.exp(-8 * dt));
  target.set(camTarget.x, camTarget.y + 1.8, camTarget.z);
  camera.position.set(target.x + Math.sin(yaw) * Math.cos(pitch) * dist, target.y + Math.sin(pitch) * dist,
    target.z + Math.cos(yaw) * Math.cos(pitch) * dist);
  camera.lookAt(target);
  sun.target.position.set(target.x, 0, target.z); sun.position.copy(sun.target.position).add(SUN);
  placeSky(camera.position.x, camera.position.z);
  renderClay(t);
});

// ---------- start screen ----------
loading(1, 'Ready');
const session = await sessionP;
$('start').classList.add('ready');
function showNewPlayer() { $('returning').hidden = true; $('newPlayer').hidden = false; $('pname').focus(); }
if (session && session !== 'offline') {
  player_ = session;
  api.local.set('pom:player', JSON.stringify(session));
  $('continue').textContent = `Continue as ${session.name}`;
  $('returning').hidden = false;
} else if (session === 'offline' && lastPlayer) {
  player_ = lastPlayer;
  $('continue').textContent = `Continue as ${lastPlayer.name} (offline)`;
  $('returning').hidden = false;
} else showNewPlayer();

$('notme').onclick = () => { api.forget(); api.local.set('pom:player', null); player_ = null; showNewPlayer(); };
$('continue').onclick = begin;
$('newPlayer').onsubmit = async e => {
  e.preventDefault();
  $('perr').textContent = '';
  $('go').disabled = true;
  try {
    player_ = await api.createPlayer($('pname').value);
    api.local.set('pom:player', JSON.stringify({ id: player_.id, name: player_.name }));
    await begin();
  } catch (err) {
    if (err.status) $('perr').textContent = err.message;
    else { player_ = null; await begin(); } // server unreachable: play as a guest on this device
  } finally { $('go').disabled = false; }
};

async function begin() {
  localKey = `${cityId}:save:v3:${player_?.id ?? 'guest'}`;
  await loadProgress();
  const terrain = RIDES[ride].water ? 'water' : 'land';
  const spawn = (save.pos && !blocked(w, save.pos[0], save.pos[1], terrain) && save.pos)
    || findNear(0, 0, (x, z) => !blocked(w, x, z) && onRoad(w, x, z), 400, 3) || [0, 0];
  if (!save.pos) ride = 'walk';
  pos.set(spawn[0], 0, spawn[1]);
  player.visible = true;
  mode = 'play';
  $('hud').hidden = false;
  $('start').classList.add('gone');
  setTimeout(() => ($('start').hidden = true), 700);

  const s = nextStreak(save.streak, dayFmt.format(new Date()));
  save.streak = { day: s.day, count: s.count };
  renderStats();
  const hi = player_ ? `, ${esc(player_.name)}` : '';
  if (s.bonus) reward(5, s.bonus, `🔥 Day ${s.count} streak${hi}!`);
  else toast(`Welcome back${hi}! Follow the radar to find 🪁 kites.`);
  if (!online) toast('📱 Offline: progress is kept on this device', 4500);
  markDirty();
}
