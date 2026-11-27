// Living world: trees, cows, dogs, cats, birds. Clay pieces, instanced (one draw call per species).
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { blocked, onRoad, inBuilding, landClass } from './city.js';

// Clay pieces merged into one geometry: [w, h, d, x, y, z, color, shape?]. Shapes (style-clay3d):
// 'b' rounded slab (default), 's' ball/egg, 'w' wheel (axis x), 'd' flat disc pressed on, facing +z.
const PIECE = {
  b: () => new RoundedBoxGeometry(1, 1, 1, 2, 0.3),
  s: () => new THREE.SphereGeometry(0.5, 14, 10),
  w: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 14).rotateZ(Math.PI / 2),
  d: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 14).rotateX(Math.PI / 2),
};
export function boxModel(parts) {
  return mergeGeometries(parts.map(([w, h, d, x, y, z, col, sh = 'b']) => {
    let g = PIECE[sh]();
    g.deleteAttribute('uv'); g.deleteAttribute('normal');
    g = mergeVertices(g); // weld: all pieces indexed alike, and smooth clay normals
    g.scale(w, h, d);
    lumps(g, Math.min(w, h, d) * (sh === 'd' ? 0.02 : 0.07)); // hand-made: dents and bulges
    g.translate(x, y, z);
    g.computeVertexNormals();
    return colored(g, col);
  }));
}
// Position-based wobble: welded vertices move together, so no cracks. ponytail: sin noise, not fbm.
export function lumps(g, amp) {
  const a = g.attributes.position;
  for (let i = 0; i < a.count; i++) {
    const x = a.getX(i) * 9, y = a.getY(i) * 9, z = a.getZ(i) * 9;
    a.setXYZ(i, a.getX(i) + amp * Math.sin(y * 1.3 + z * 0.7), a.getY(i) + amp * Math.sin(z * 1.1 + x * 0.9),
      a.getZ(i) + amp * Math.sin(x * 1.2 + y * 0.8));
  }
  return g;
}
function colored(geo, hex) {
  const c = new THREE.Color(hex), n = geo.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
// Matte plasticine with fingerprints (style-clay3d). `print` = ridges per metre, `depth` = bump strength.
// The prints shift with the stop-motion drawing (clayBoil = drawing % 3), like real reshot clay.
export const clayBoil = { value: 0 };
export function clayMat({ print = 40, depth = 0.004, ...o } = {}) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0, ...o });
  if (!depth) return mat;
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, { uPrint: { value: print }, uDepth: { value: depth }, uBoil: clayBoil });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vClayP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvClayP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>',
      '#include <common>\nvarying vec3 vClayP;\nuniform float uPrint, uDepth, uBoil;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      {
        vec3 cp = vClayP * uPrint + uBoil * 0.37;
        // whorls (rings around a wobbling centre) + soft dents
        float h = sin(length(cp.xy + vec2(sin(cp.z * 0.7), cos(cp.z * 0.9)) * 2.0) * 6.2832) * 0.6
          + 0.4 * sin(cp.x * 0.9 + sin(cp.y * 1.3) + cp.z * 1.1);
        h *= uDepth * (1.0 - smoothstep(0.25, 0.7, fwidth(cp.x + cp.y + cp.z))); // fade before it aliases
        vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
        vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
        float det = dot(sx, r1) * faceDirection;
        normal = normalize(abs(det) * normal - sign(det) * (dFdx(h) * r1 + dFdy(h) * r2));
      }`);
  };
  return mat;
}
const vcMat = clayMat({ vertexColors: true });

const legs = (w, h, x, z, col) => [-1, 1].flatMap(sx => [-1, 1].map(sz => [w, h, w, sx * x, h / 2, sz * z, col]));
const SPECIES = {
  cow: { // Kutch zebu: hump + horns
    geo: () => boxModel([[1, 0.9, 1.9, 0, 1.2, 0, 0xffffff], [0.6, 0.6, 0.7, 0, 1.55, 1.2, 0xffffff, 's'], [0.14, 0.14, 0.04, -0.18, 1.65, 1.53, 0x111111, 'd'], [0.14, 0.14, 0.04, 0.18, 1.65, 1.53, 0x111111, 'd'],
      [0.5, 0.35, 0.5, 0, 1.75, 0.55, 0xffffff, 's'], [0.1, 0.4, 0.1, -0.22, 2, 1.1, 0xe9d8a6],
      [0.1, 0.4, 0.1, 0.22, 2, 1.1, 0xe9d8a6], ...legs(0.22, 0.8, 0.35, 0.7, 0x777777)]),
    tints: [0xffffff, 0xf0e6d8, 0xc8a27a, 0x9c6b3c, 0xdddddd], count: 70, speed: 0.6, range: 12, verb: 'Fed the cow 🐄',
  },
  dog: {
    geo: () => boxModel([[0.4, 0.4, 0.9, 0, 0.55, 0, 0xffffff], [0.35, 0.35, 0.4, 0, 0.8, 0.55, 0xffffff, 's'], [0.08, 0.08, 0.03, -0.08, 0.86, 0.75, 0x111111, 'd'], [0.08, 0.08, 0.03, 0.08, 0.86, 0.75, 0x111111, 'd'], [0.1, 0.08, 0.08, 0, 0.8, 0.77, 0x222222, 's'],
      [0.1, 0.15, 0.08, -0.12, 1.02, 0.5, 0xffffff], [0.1, 0.15, 0.08, 0.12, 1.02, 0.5, 0xffffff],
      [0.08, 0.08, 0.4, 0, 0.75, -0.6, 0xffffff], ...legs(0.12, 0.38, 0.14, 0.3, 0xdddddd)]),
    tints: [0xc69c6d, 0x8b5a2b, 0xf2e2c4, 0x3b3b3b, 0xd2a679], count: 90, speed: 1.6, range: 18, verb: 'Petted the dog 🐕',
  },
  cat: {
    geo: () => boxModel([[0.25, 0.25, 0.55, 0, 0.3, 0, 0xffffff], [0.25, 0.22, 0.22, 0, 0.45, 0.33, 0xffffff, 's'], [0.06, 0.06, 0.02, -0.05, 0.48, 0.44, 0x2b9348, 'd'], [0.06, 0.06, 0.02, 0.05, 0.48, 0.44, 0x2b9348, 'd'],
      [0.06, 0.1, 0.05, -0.08, 0.6, 0.33, 0xffffff], [0.06, 0.1, 0.05, 0.08, 0.6, 0.33, 0xffffff],
      [0.06, 0.4, 0.06, 0, 0.5, -0.3, 0xffffff], ...legs(0.07, 0.2, 0.08, 0.18, 0xffffff)]),
    tints: [0xf4a261, 0x555555, 0xffffff, 0xb0b0b0, 0xe9c46a], count: 60, speed: 1, range: 8, verb: 'Petted the cat 🐈',
  },
};

// One named node of the Blender town kit as a BufferGeometry (position/normal/color only), or null.
export function kitGeo(gltf, name) {
  const node = gltf?.scene.getObjectByName(name);
  if (!node?.isMesh) return null;
  gltf.scene.updateMatrixWorld(true);
  const g = node.geometry.clone().applyMatrix4(node.matrixWorld);
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'color'].includes(k)) g.deleteAttribute(k);
  return g;
}

// One BufferGeometry from a Blender .glb (tools/models/build.py): all meshes merged, baked in place.
export function glbGeometry(gltf) {
  if (!gltf) return null;
  const parts = [];
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse(o => {
    if (!o.isMesh) return;
    const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'color'].includes(k)) g.deleteAttribute(k);
    parts.push(g);
  });
  return parts.length ? mergeGeometries(parts) : null;
}

export function buildLife(scene, w, rand, models = {}) {
  const pick = a => a[(rand() * a.length) | 0];
  const ext = w.ext, m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  const v = new THREE.Vector3(), sc = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), col = new THREE.Color();

  // ---------- trees ----------
  const kinds = {
    round: { trunk: new THREE.CylinderGeometry(0.25, 0.35, 2.4, 8).translate(0, 1.2, 0),
      top: lumps(new THREE.SphereGeometry(1.8, 14, 10), 0.25).translate(0, 3.4, 0), greens: [0x6a994e, 0x7cb518, 0x55a630, 0x8ab17d], list: [] },
    babool: { trunk: new THREE.CylinderGeometry(0.2, 0.3, 3, 8).translate(0, 1.5, 0),
      top: lumps(new THREE.SphereGeometry(1, 14, 8).scale(2.6, 0.7, 2.4), 0.2).translate(0, 3.5, 0), greens: [0x90a955, 0x9bbb59, 0x7a9a40], list: [] },
    palm: { trunk: new THREE.CylinderGeometry(0.18, 0.28, 6, 8).translate(0, 3, 0),
      top: lumps(new THREE.SphereGeometry(1, 12, 6).scale(2.6, 0.6, 2.6), 0.25).translate(0, 6, 0), greens: [0x2d6a4f, 0x40916c], list: [] },
  };
  for (let n = 0, placed = 0, max = models.trees ?? 3500; n < max * 9 && placed < max; n++) {
    const x = ext.x1 + rand() * (ext.x2 - ext.x1), z = ext.z1 + rand() * (ext.z2 - ext.z1);
    if (blocked(w, x, z) || onRoad(w, x, z) || [[2, 0], [-2, 0], [0, 2], [0, -2]].some(([dx, dz]) => inBuilding(w, x + dx, z + dz))) continue;
    const lc = landClass(w, x, z);
    const k = lc === 'beach' || lc === 'sand' ? 'palm' : rand() < 0.65 ? 'round' : 'babool';
    kinds[k].list.push([x, z, 0.7 + rand() * 0.7, rand() * 6.28]);
    placed++;
  }
  for (const k of Object.values(kinds)) k.top.computeVertexNormals();
  // Blender clay trees (kit.glb): white canopies with baked AO, tinted per instance; trunks carry their own colour.
  const kitTree = { round: 'neem', babool: 'babool', palm: 'palm' }, useKit = !!kitGeo(models.kit, 'neem_top');
  if (useKit) for (const [k, n] of Object.entries(kitTree)) { kinds[k].trunk = kitGeo(models.kit, `${n}_trunk`); kinds[k].top = kitGeo(models.kit, `${n}_top`); }
  const treeMat = useKit ? clayMat({ vertexColors: true, print: 4, depth: 0.05 }) : clayMat({ print: 4, depth: 0.08 });
  const barkMat = useKit ? clayMat({ vertexColors: true, print: 12, depth: 0.02 }) : clayMat({ color: 0x9c6644, print: 12, depth: 0.02 });
  for (const k of Object.values(kinds)) {
    if (!k.list.length) continue;
    const trunk = new THREE.InstancedMesh(k.trunk, barkMat, k.list.length);
    const top = new THREE.InstancedMesh(k.top, treeMat, k.list.length);
    k.list.forEach(([x, z, s, r], i) => {
      m.compose(v.set(x, 0, z), q.setFromAxisAngle(up, r), sc.set(s, s, s));
      trunk.setMatrixAt(i, m); top.setMatrixAt(i, m);
      top.setColorAt(i, col.setHex(pick(k.greens)));
    });
    scene.add(trunk, top);
  }

  // ---------- animals ----------
  const animals = [], meshes = {};
  const roadPt = () => { const r = pick(w.roads); const i = ((rand() * (r.p.length / 2)) | 0) * 2; return [r.p[i] + (rand() - 0.5) * 6, r.p[i + 1] + (rand() - 0.5) * 6]; };
  const housePt = () => { const b = pick(w.buildings); const i = 1 + ((rand() * ((b.length - 1) / 2)) | 0) * 2; return [b[i] + (rand() - 0.5) * 5, b[i + 1] + (rand() - 0.5) * 5]; };
  for (const [kind, s] of Object.entries(SPECIES)) {
    const mesh = new THREE.InstancedMesh(models[kind] ?? s.geo(), vcMat, s.count); // Blender model if loaded
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    let i = 0;
    for (let tries = 0; i < s.count && tries < s.count * 40; tries++) {
      const [x, z] = kind === 'cat' ? housePt() : roadPt();
      if (blocked(w, x, z)) continue;
      mesh.setColorAt(i, col.setHex(pick(s.tints)));
      const a = { kind, i, x, z, hx: x, hz: z, tx: x, tz: z, rot: rand() * 6.28, pause: rand() * 4, s, mesh, petAt: -1e9 };
      mesh.setMatrixAt(i, m.compose(v.set(x, 0, z), q.setFromAxisAngle(up, a.rot), one));
      animals.push(a);
      i++;
    }
    mesh.count = i;
    meshes[kind] = mesh;
    scene.add(mesh);
  }

  // ---------- birds ----------
  const birdGeo = colored(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(
    [0, 0, 0.3, 0, 0, -0.3, -0.9, 0.15, 0, 0, 0, 0.3, 0.9, 0.15, 0, 0, 0, -0.3], 3)), 0xffffff);
  const flocks = [], FLOCKS = 9, PER = 12;
  const birds = new THREE.InstancedMesh(birdGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), FLOCKS * PER);
  birds.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  birds.frustumCulled = false; // instances move far from the base geometry's bounds
  for (let f = 0; f < FLOCKS; f++) {
    const [x, z] = f < 3 ? [ext.x1 + rand() * (ext.x2 - ext.x1), ext.z2 - 300 - rand() * 300] : roadPt(); // first 3 = seagulls by the sea
    const tint = f < 3 ? 0xffffff : pick([0x222222, 0x8d99ae, 0x5c5c5c]);
    const fl = { x, z, hx: x, hz: z, a: rand() * 6.28, list: [] };
    for (let b = 0; b < PER; b++) {
      fl.list.push({ r: 8 + rand() * 18, h: 20 + rand() * 18, w: (0.4 + rand() * 0.4) * (rand() < 0.5 ? 1 : -1), a: rand() * 6.28, ph: rand() * 6.28 });
      birds.setColorAt(f * PER + b, col.setHex(tint));
    }
    flocks.push(fl);
  }
  scene.add(birds);
  for (const k in meshes) meshes[k].frustumCulled = false;

  let acc = 0;
  return {
    update(dt, t, px, pz) {
      acc += dt; if (acc < 1 / 12) return; // stop motion on twos (style-clay3d)
      dt = acc; acc = 0;
      for (const a of animals) {
        if (Math.abs(a.x - px) > 500 || Math.abs(a.z - pz) > 500) continue; // only animate nearby animals
        let bob = 0;
        if (a.pause > 0) a.pause -= dt;
        else {
          const dx = a.tx - a.x, dz = a.tz - a.z, d = Math.hypot(dx, dz);
          if (d < 0.3) { a.pause = 1 + rand() * 5; a.tx = a.hx + (rand() - 0.5) * 2 * a.s.range; a.tz = a.hz + (rand() - 0.5) * 2 * a.s.range; }
          else {
            const nx = a.x + (dx / d) * a.s.speed * dt, nz = a.z + (dz / d) * a.s.speed * dt;
            if (blocked(w, nx, nz)) { a.tx = a.hx; a.tz = a.hz; a.pause = 0.5; }
            else { a.x = nx; a.z = nz; a.rot = Math.atan2(dx, dz); bob = Math.abs(Math.sin(t * a.s.speed * 9)) * 0.06; }
          }
        }
        a.mesh.setMatrixAt(a.i, m.compose(v.set(a.x, bob, a.z), q.setFromAxisAngle(up, a.rot), one));
      }
      for (const k in meshes) meshes[k].instanceMatrix.needsUpdate = true;

      flocks.forEach((fl, f) => {
        fl.a += dt * 0.05;
        fl.x = fl.hx + Math.cos(fl.a) * 120; fl.z = fl.hz + Math.sin(fl.a * 1.3) * 120;
        fl.list.forEach((b, i) => {
          b.a += dt * b.w;
          const x = fl.x + Math.cos(b.a) * b.r, z = fl.z + Math.sin(b.a) * b.r;
          m.compose(v.set(x, b.h + Math.sin(t + b.ph), z), q.setFromAxisAngle(up, -b.a + (b.w > 0 ? 0 : Math.PI)),
            sc.set(1.4, Math.sin(t * 12 + b.ph) * 2.2, 1.4)); // flap = squash wing tips up/down
          birds.setMatrixAt(f * PER + i, m);
        });
      });
      birds.instanceMatrix.needsUpdate = true;
    },
    nearestAnimal(px, pz, r) {
      let best = null, bd = r;
      for (const a of animals) { const d = Math.hypot(a.x - px, a.z - pz); if (d < bd) { bd = d; best = a; } }
      return best;
    },
    cows: animals.filter(a => a.kind === 'cow'), // wandering cows: obstacles for town traffic (x, z live)
    counts: Object.fromEntries(Object.keys(SPECIES).map(k => [k, animals.filter(a => a.kind === k).length])),
    trees: Object.values(kinds).reduce((s, k) => s + k.list.length, 0),
  };
}
