// Static world: land, water, roads, colourful buildings, place labels. Built once from the real map data.
import * as THREE from 'three';
import { roadWidth, pointInPoly, inBuilding, isWet, onRoad } from './city.js';
import { clayMat, kitGeo } from './life.js';

// 0 = day … 1 = night. Windows and street lamps glow with it (set from the sky code in main.js).
export const night = { value: 0 };

// A soft pool of light on the ground: a radial-gradient quad, added on top (no fog, no depth write).
// Opacity follows `night`. Null in Node tests (no canvas).
export function lightPoolMat(hex) {
  if (typeof document === 'undefined') return null;
  const cv = Object.assign(document.createElement('canvas'), { width: 64, height: 64 }), g = cv.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.5, 'rgba(255,255,255,.35)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  return new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), color: hex, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
}
export const POOL = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2); // unit quad on the ground

// Bright Kutchi house colours: whitewash, turquoise, pink, haldi yellow, mint, lavender, sky, orange.
const WALLS = [0xffffff, 0xfdf6e3, 0x48cae4, 0xff8fab, 0xffd166, 0x95d5b2, 0xb8a1ff, 0x90e0ef, 0xff9f1c, 0xf15bb5, 0xfee440, 0x00bbf9];
const ROOFS = [0xe76f51, 0xffffff, 0xd62828, 0x2a9d8f, 0xf4a261];
const LAND = { land: 0xe9d39c, beach: 0xf7e3ae, sand: 0xf7e3ae, grassland: 0xa7c957, grass: 0xa7c957,
  forest: 0x6a994e, wetland: 0x84a98c, scrub: 0xc2b280 };
export const WATER = 0x3aa6d8;
// Water animation clock, advanced once per stop-motion drawing (12/s) in main.js, so waves move on twos.
export const waterTime = { value: 0 };

// Land mask over the map extent, blurred: ~0.5 on the shoreline fading to 0 out at sea. Drives depth colour and foam.
function shoreTexture(w) {
  if (typeof document === 'undefined') return null; // Node tests: no canvas → water reads as open sea
  const { ext } = w, W = 512, sc = W / (ext.x2 - ext.x1), Hh = Math.ceil((ext.z2 - ext.z1) * sc);
  const cv = Object.assign(document.createElement('canvas'), { width: W, height: Hh }), g = cv.getContext('2d');
  const path = p => { g.beginPath(); for (let i = 0; i < p.length; i += 2) g.lineTo((p[i] - ext.x1) * sc, (p[i + 1] - ext.z1) * sc); g.fill(); };
  g.filter = 'blur(4px)'; // ponytail: Safari < 18 ignores canvas filters → a narrower foam band, still fine
  g.fillStyle = '#000'; g.fillRect(0, 0, W, Hh);
  g.fillStyle = '#fff'; for (const l of w.land) path(l.p);
  g.fillStyle = '#000'; for (const l of w.water) path(l.p);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

function waterMat(w) {
  const mat = new THREE.MeshStandardMaterial({ color: WATER, roughness: 0.55, metalness: 0, side: THREE.DoubleSide });
  const tex = shoreTexture(w), { ext } = w;
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, { uShore: { value: tex }, uTime: waterTime,
      uExt: { value: new THREE.Vector4(ext.x1, ext.z1, ext.x2 - ext.x1, ext.z2 - ext.z1) } });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWP = (modelMatrix * vec4(position, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>',
      '#include <common>\nvarying vec3 vWP;\nuniform sampler2D uShore;\nuniform float uTime;\nuniform vec4 uExt;')
      .replace('#include <color_fragment>', `#include <color_fragment>
      vec2 suv = vec2((vWP.x - uExt.x) / uExt.z, 1.0 - (vWP.z - uExt.y) / uExt.w);
      float inside = step(0.0, suv.x) * step(suv.x, 1.0) * step(0.0, suv.y) * step(suv.y, 1.0);
      float m = texture2D(uShore, suv).r * inside; // 0 open sea … ~0.5 at the shoreline
      diffuseColor.rgb = mix(vec3(0.13, 0.42, 0.62), vec3(0.33, 0.78, 0.8), smoothstep(0.0, 0.42, m)); // deep → turquoise shallows
      float wob = sin(vWP.x * 0.09 + sin(vWP.z * 0.05)) * 0.12 + sin(vWP.z * 0.11) * 0.1; // hand-drawn wobble
      float band = fract(m * 6.0 + wob - uTime * 0.3); // foam lines roll in toward the beach
      float foam = smoothstep(0.8, 0.86, band) * (1.0 - smoothstep(0.93, 0.99, band)) * smoothstep(0.08, 0.22, m) * (1.0 - smoothstep(0.38, 0.46, m));
      float rim = smoothstep(0.47, 0.53, m + wob * 0.15); // thin white lip right at the sand
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.96, 0.96, 0.92), max(foam * 0.85, rim));`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      { // clay ripples: lumpy, slow, stepping on twos with uTime
        float h = 0.12 * sin(vWP.x * 0.33 + uTime * 1.1 + sin(vWP.z * 0.19) * 2.0) * sin(vWP.z * 0.29 - uTime * 0.9);
        h *= 1.0 - smoothstep(0.4, 1.0, fwidth(vWP.x * 0.33)); // fade before it shimmers
        vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition), r1 = cross(sy, normal), r2 = cross(normal, sx);
        float det = dot(sx, r1) * faceDirection;
        normal = normalize(abs(det) * normal - sign(det) * (dFdx(h) * r1 + dFdy(h) * r2));
      }`);
  };
  return mat;
}

const soft = (hex, k = 0.22) => new THREE.Color(hex).lerp(new THREE.Color(0xfff4e6), k).getHex();
const hash = i => (Math.imul(i + 1, 2654435761) >>> 0);

function shapeMesh(p, color, y, mat) {
  const pts = [];
  for (let i = 0; i < p.length; i += 2) pts.push(new THREE.Vector2(p[i], -p[i + 1]));
  const g = new THREE.ShapeGeometry(new THREE.Shape(pts));
  g.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(g, mat ?? clayMat({ color, side: THREE.DoubleSide, depth: 0 }));
  m.position.y = y; m.userData.flat = true;
  return m;
}

// Flat ribbons along polylines, merged into one mesh. A round disc at every vertex gives smooth bends/junctions.
function ribbons(lines, widthOf, y, color, mat) {
  const pos = [], SEG = 8;
  const disc = (cx, cz, r) => {
    for (let k = 0; k < SEG; k++) {
      const a = (k / SEG) * 2 * Math.PI, b = ((k + 1) / SEG) * 2 * Math.PI;
      pos.push(cx, y, cz, cx + Math.cos(a) * r, y, cz + Math.sin(a) * r, cx + Math.cos(b) * r, y, cz + Math.sin(b) * r);
    }
  };
  for (const l of lines) {
    const hw = widthOf(l) / 2, p = l.p;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const [ax, az, bx, bz] = [p[i], p[i + 1], p[i + 2], p[i + 3]];
      const len = Math.hypot(bx - ax, bz - az) || 1;
      const nx = (-(bz - az) / len) * hw, nz = ((bx - ax) / len) * hw;
      pos.push(ax + nx, y, az + nz, bx + nx, y, bz + nz, bx - nx, y, bz - nz,
        ax + nx, y, az + nz, bx - nx, y, bz - nz, ax - nx, y, az - nz);
    }
    for (let i = 0; i < p.length; i += 2) disc(p[i], p[i + 1], hw);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat ?? clayMat({ color, side: THREE.DoubleSide, depth: 0 }));
  m.userData.flat = true;
  return m;
}

// Buildings: extruded footprints, vertex-coloured, grouped into 400 m chunks so off-screen chunks are culled.
function buildings(list, scene) {
  const CHUNK = 400, chunks = new Map(), c = new THREE.Color();
  const mat = facadeMat();
  const roofs = []; // [cx, cz, roofY, area, angle of longest edge, footprint] for rooftop props
  // depth 0: prints band into stripes at town scale. DoubleSide shadow: three only draws back faces into the
  // shadow map by default, and the open roof sheet faces the sun, so shadows came out hollow.
  list.forEach((b, idx) => {
    const h = b[0];
    let p = b.slice(1), s = 0;
    for (let i = 0; i < p.length; i += 2) {
      const j = (i + 2) % p.length;
      s += p[i] * p[j + 1] - p[j] * p[i + 1];
    }
    if (s > 0) { // make walls face outward
      const r = [];
      for (let i = p.length - 2; i >= 0; i -= 2) r.push(p[i], p[i + 1]);
      p = r;
    }
    const key = `${Math.floor(p[0] / CHUNK)},${Math.floor(p[1] / CHUNK)}`;
    const ch = chunks.get(key) || chunks.set(key, { pos: [], col: [] }).get(key);
    const wall = soft(WALLS[hash(idx) % WALLS.length]), roof = soft(ROOFS[hash(idx + 7) % ROOFS.length]);
    const push = (x, y, z, hex, k) => { c.setHex(hex).multiplyScalar(k); ch.pos.push(x, y, z); ch.col.push(c.r, c.g, c.b); };
    // clay: corners pinched by hand (a few dm wobble), roof line not level. ponytail: per-vertex hash, no real sculpting.
    const wob = k => ((hash(idx * 31 + k) % 1000) / 1000 - 0.5) * 0.5;
    p = p.map((v, k) => v + wob(k));
    const hk = i => h + wob(i + 99) * 0.8;
    for (let i = 0; i < p.length; i += 2) {
      const j = (i + 2) % p.length, [ax, az, bx, bz] = [p[i], p[i + 1], p[j], p[j + 1]];
      const ha = hk(i), hb = hk(j);
      // darker wall bottoms: cheap fake ambient occlusion
      push(ax, 0, az, wall, 0.72); push(bx, 0, bz, wall, 0.72); push(bx, hb, bz, wall, 1);
      push(ax, 0, az, wall, 0.72); push(bx, hb, bz, wall, 1); push(ax, ha, az, wall, 1);
    }
    // roof = a clay sheet pressed on top: pushed out 0.35 m from the centre, 0.35 m thick, so a lip shows.
    let cx = 0, cz = 0; const nv = p.length / 2;
    for (let i = 0; i < p.length; i += 2) { cx += p[i] / nv; cz += p[i + 1] / nv; }
    const contour = [], heights = [];
    for (let i = 0; i < p.length; i += 2) {
      const dx = p[i] - cx, dz = p[i + 1] - cz, d = Math.hypot(dx, dz) || 1;
      contour.push(new THREE.Vector2(p[i] + (dx / d) * 0.35, p[i + 1] + (dz / d) * 0.35)); heights.push(hk(i) + 0.35);
    }
    for (let n = 0; n < nv; n++) { // the sheet's edge, a bit darker underneath
      const m = (n + 1) % nv, A = contour[n], B = contour[m], ha = heights[n], hb = heights[m];
      push(A.x, ha - 0.35, A.y, roof, 0.75); push(B.x, hb - 0.35, B.y, roof, 0.75); push(B.x, hb, B.y, roof, 0.95);
      push(A.x, ha - 0.35, A.y, roof, 0.75); push(B.x, hb, B.y, roof, 0.95); push(A.x, ha, A.y, roof, 0.95);
    }
    let best = 0, ang = 0;
    for (let i = 0; i < p.length; i += 2) {
      const j = (i + 2) % p.length, L = Math.hypot(p[j] - p[i], p[j + 1] - p[i + 1]);
      if (L > best) { best = L; ang = Math.atan2(p[j + 1] - p[i + 1], p[j] - p[i]); }
    }
    roofs.push([cx, cz, heights.reduce((a, b) => a + b, 0) / nv, Math.abs(s) / 2, ang, p, h]);
    for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(contour, [])) {
      const A = contour[i], B = contour[j], C = contour[k];
      const up = (B.y - A.y) * (C.x - A.x) - (B.x - A.x) * (C.y - A.y) >= 0;
      for (const n of up ? [i, j, k] : [i, k, j]) push(contour[n].x, heights[n], contour[n].y, roof, 1);
    }
  });
  for (const { pos, col } of chunks.values()) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    scene.add(new THREE.Mesh(g, mat));
  }
  return roofs;
}

// Walls get windows, doors, floor ledges and painted shutters in the shader: floors are 3.2 m in the map data,
// so a wall's world position says which floor/bay a pixel is in. No UVs, no extra geometry for 17k houses.
function facadeMat() {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95, metalness: 0,
    shadowSide: THREE.DoubleSide }); // DoubleSide shadow: the open roof sheet faces the sun; back-faces-only = hollow shadows
  mat.onBeforeCompile = sh => {
    sh.uniforms.uNight = night;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWP = position;'); // buildings are in world space
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP;\nuniform float uNight;')
      .replace('#include <color_fragment>', `#include <color_fragment>
      vec3 fn = normalize(cross(dFdx(vWP), dFdy(vWP)));
      float isWall = 1.0 - step(0.35, abs(fn.y));
      vec2 tg = normalize(vec2(-fn.z, fn.x) + 1e-5);
      float u = dot(vWP.xz, tg), fl = floor(vWP.y / 3.2), fy = fract(vWP.y / 3.2);
      float cell = floor(u / 2.6), fx = fract(u / 2.6);
      float id = fract(sin(dot(vec3(cell, fl, floor(vWP.x * 0.07) + floor(vWP.z * 0.07) * 13.0), vec3(12.99, 78.23, 37.72))) * 43758.5);
      bool door = fl < 0.5 && id < 0.3;
      vec2 lo = door ? vec2(0.32, 0.0) : vec2(0.3, 0.34), hi = door ? vec2(0.68, 0.7) : vec2(0.7, 0.78);
      float inWin = step(lo.x, fx) * step(fx, hi.x) * step(lo.y, fy) * step(fy, hi.y);
      float frame = step(lo.x - 0.06, fx) * step(fx, hi.x + 0.06) * step(lo.y - 0.05, fy) * step(fy, hi.y + 0.05) - inWin;
      float ledge = (1.0 - step(0.05, fy)) * step(0.5, fl);
      float fade = 1.0 - smoothstep(0.35, 0.8, fwidth(u) * 2.0); // far away the pattern would shimmer: fade it
      vec3 glass = vec3(0.16, 0.2, 0.26), shutter = id > 0.8 ? vec3(0.16, 0.55, 0.52) : vec3(0.45, 0.28, 0.16);
      vec3 hole = door ? vec3(0.36, 0.22, 0.13) : (id > 0.7 ? shutter : glass);
      vec3 fac = mix(diffuseColor.rgb, vec3(0.97, 0.95, 0.9), max(frame, ledge * 0.6));
      fac = mix(fac, hole, inWin);
      diffuseColor.rgb = mix(diffuseColor.rgb, fac, isWall * fade);
      float lit = isWall * inWin * (door ? 0.0 : 1.0) * step(id, 0.55) * step(0.05, id) * max(fade, 0.5);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      totalEmissiveRadiance += vec3(1.0, 0.68, 0.32) * 1.6 * lit * uNight;`);
  };
  return mat;
}

// ---------- props from the Blender town kit (tools/models/build.py → kit.glb), instanced ----------
function instanced(geo, mat, list, place, flat = false) { // one InstancedMesh per 300 m chunk, so far chunks are culled
  if (!geo || !list.length) return null;
  const groups = new Map(), o = new THREE.Object3D(), g = new THREE.Group();
  for (const it of list) {
    const k = `${Math.floor(it[0] / 300)},${Math.floor(it[2] / 300)}`;
    (groups.get(k) || groups.set(k, []).get(k)).push(it);
  }
  for (const items of groups.values()) {
    const m = new THREE.InstancedMesh(geo, mat, items.length);
    items.forEach((it, i) => { place(o, it); o.updateMatrix(); m.setMatrixAt(i, o.matrix); });
    m.computeBoundingSphere(); m.userData.flat = flat; g.add(m);
  }
  return g;
}
const H = i => (Math.imul(i + 1, 2246822519) >>> 0) / 4294967296; // 0..1 per index

function props(scene, w, roofs, kit) {
  const mat = clayMat({ vertexColors: true, depth: 0 });
  const tanks = [], rooms = [];
  roofs.forEach(([cx, cz, y, area, a, p, h], i) => {
    const dx = Math.cos(a), dz = Math.sin(a), off = Math.min(2.5, Math.sqrt(area) * 0.22);
    if (area > 25 && H(i) < 0.4 && pointInPoly(cx + dx * off, cz + dz * off, p)) tanks.push([cx + dx * off, y, cz + dz * off, a + H(i + 5)]);
    if (h >= 6 && area > 60 && H(i + 9) < 0.35 && pointInPoly(cx - dx * off, cz - dz * off, p)) rooms.push([cx - dx * off, y, cz - dz * off, -a]);
  });
  const put = (o, [x, y, z, r]) => { o.position.set(x, y, z); o.rotation.set(0, r, 0); };
  const add = m => m && scene.add(m);
  add(instanced(kitGeo(kit, 'tank'), mat, tanks, put));
  add(instanced(kitGeo(kit, 'mumty'), mat, rooms, put));

  // street lamps along the bigger roads, every ~32 m, alternating sides, arm over the road
  const lamps = [];
  for (const r of w.roads) {
    if (!/trunk|primary|secondary|tertiary/.test(r.c)) continue;
    let acc = 16, side = 1;
    for (let i = 0; i + 3 < r.p.length; i += 2) {
      const ax = r.p[i], az = r.p[i + 1], bx = r.p[i + 2], bz = r.p[i + 3], L = Math.hypot(bx - ax, bz - az) || 1;
      const nx = -(bz - az) / L, nz = (bx - ax) / L;
      for (let t = acc; t < L; t += 32) {
        side = -side;
        const o = roadWidth(r.c) / 2 + 0.8, x = ax + (bx - ax) * t / L + nx * o * side, z = az + (bz - az) * t / L + nz * o * side;
        if (!inBuilding(w, x, z) && !isWet(w, x, z)) lamps.push([x, 0, z, Math.atan2(nz * side, -nx * side)]); // arm (+x) faces the road
      }
      acc = (acc - L) % 32; if (acc < 0) acc += 32;
    }
  }
  add(instanced(kitGeo(kit, 'lamp'), mat, lamps, put));
  const glowMat = new THREE.MeshBasicMaterial({ color: 0x777777 });
  add(instanced(kitGeo(kit, 'lamp_glow'), glowMat, lamps, put, true)); // flat: casts no shadow
  const poolMat = lightPoolMat(0xffc46b); // warm pool on the road under each lamp
  if (poolMat) add(instanced(POOL, poolMat, lamps, (o, [x, y, z, r]) => {
    o.position.set(x + Math.cos(r) * 1.6, 0.14, z - Math.sin(r) * 1.6); o.rotation.set(0, r, 0); o.scale.set(11, 1, 11);
  }, true));

  // dhows moored in sheltered water a little off the shore (Mandvi's shipyard town)
  const dhows = [], D8 = [...Array(8)].map((_, k) => [Math.cos(k * Math.PI / 4), Math.sin(k * Math.PI / 4)]);
  for (let r = 0; r < 2000 && dhows.length < 10; r += 20) { // ring scan out from the town centre: river + harbour first
    for (let a = 0; a < 2 * Math.PI && dhows.length < 10; a += 20 / Math.max(r, 20)) {
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (!isWet(w, x, z) || D8.some(([u, v]) => !isWet(w, x + u * 9, z + v * 9))) continue; // room for the hull
      const shore = D8.find(([u, v]) => !isWet(w, x + u * 30, z + v * 30));
      if (!shore || dhows.some(d => Math.hypot(d[0] - x, d[2] - z) < 60)) continue;
      dhows.push([x, -0.15, z, Math.atan2(shore[0], shore[1]) + Math.PI / 2]); // hull parallel to the shore
    }
  }
  add(instanced(kitGeo(kit, 'dhow'), mat, dhows, put));
  return { glowMat, poolMat, counts: { tanks: tanks.length, rooms: rooms.length, lamps: lamps.length, dhows: dhows.length } };
}

function label(text, emoji) {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 96;
  const g = cv.getContext('2d');
  g.fillStyle = 'rgba(20,30,60,.75)'; g.fillRect(0, 0, 512, 96);
  g.font = 'bold 38px system-ui'; g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(`${emoji} ${text}`.slice(0, 28), 256, 50);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), depthTest: false }));
  s.scale.set(14, 2.6, 1);
  return s;
}

export const placeEmoji = (c = '') => (c = c.toLowerCase()) &&
  /temple|church|mosque|religious|hindu|jain/.test(c) ? '🛕' : /beach/.test(c) ? '🏖️'
    : /restaurant|food|cafe|snack|bakery|sweet/.test(c) ? '🍛' : /hotel|resort|lodg/.test(c) ? '🏨'
      : /school|college|education/.test(c) ? '🏫' : /hospital|clinic|health|doctor/.test(c) ? '🏥'
        : /park|garden/.test(c) ? '🌳' : /port|ship|boat|marina/.test(c) ? '⛵' : '📍';

export function buildWorld(scene, w, places, kit) {
  const { ext } = w;
  const water = waterMat(w);
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(ext.x2 - ext.x1 + 4000, ext.z2 - ext.z1 + 4000), water);
  sea.rotation.x = -Math.PI / 2; sea.userData.flat = true; sea.position.set((ext.x1 + ext.x2) / 2, -0.3, (ext.z1 + ext.z2) / 2);
  scene.add(sea);
  for (const l of w.land) scene.add(shapeMesh(l.p, LAND[l.c] ?? LAND.land, l.c === 'land' ? 0 : 0.03));
  for (const l of w.water) scene.add(shapeMesh(l.p, WATER, 0.06, water));
  scene.add(ribbons(w.ground.water.filter(l => l.k === 'line'), () => 8, 0.07, WATER, water));
  scene.add(ribbons(w.roads, r => roadWidth(r.c), 0.1, 0x9a8c98)); // soft clay grey
  const roofs = buildings(w.buildings, scene);
  const pr = kit ? props(scene, w, roofs, kit) : null;

  // Place labels: created lazily the first time the player comes near, shown only nearby.
  const labels = places.map(p => ({ p, s: null }));
  const glowOff = new THREE.Color(0x777777), glowOn = new THREE.Color(0xffd27a);
  return {
    props: pr?.counts,
    setNight(k) { night.value = k; pr?.glowMat.color.copy(glowOff).lerp(glowOn, k); if (pr?.poolMat) pr.poolMat.opacity = 0.55 * k; },
    update(px, pz) {
      for (const l of labels) {
        const near = Math.abs(l.p.x - px) < 150 && Math.abs(l.p.z - pz) < 150;
        if (near && !l.s) { l.s = label(l.p.n, placeEmoji(l.p.c)); l.s.position.set(l.p.x, 14, l.p.z); scene.add(l.s); }
        if (l.s) l.s.visible = near;
      }
    },
  };
}
