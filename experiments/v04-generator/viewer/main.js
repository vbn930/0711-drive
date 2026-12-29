import { createCardLoader } from '../src/card-loader.js';
// Comparison page for v0.4 building generator trial.
//   compare  Hand-made Informatik (left) and Generated Informatik (right) side-by-side from identical cameras
//   row      Generated Informatik, ETI II, and Allmandring 26H side-by-side on a flat street
//   campus   Real LGL campus terrain, roads, trees, and LoD2 with Informatik, ETI II, and Allmandring 26H replaced
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createWorldRuntimeWithExtras } from '../../../src/world3d/index.ts';
import { createRoadLayer, createVegetation, loadCampusRoads } from '../../../src/layers/index.ts';
import { QUALITY } from '../../../src/contracts/app.ts';
import { createSharedMaterials } from '../../v04-buildings/viewer/shared-materials.js';

const params = new URLSearchParams(location.search);
const test = params.has('test');
const RAD = Math.PI / 180;
const V = (...a) => new THREE.Vector3(...a);

// Lighting presets identical to v04-buildings
const TIMES = {
  day: { background: 0xbcd8ee, fog: 0xcce0ef, hemi: [0xe4f0ff, 0x9aa69a, 1.38], sun: [0xfff4dc, 1.65, [55, 92, 38]], windows: 0, reflections: 1, facades: 1, sky: { zenith: '#7fb0e0', horizon: '#dbe9f4', trees: '#4c5a47', ground: '#8b8a82' } },
  sunset: { background: 0xf0cbaa, fog: 0xe9cbb2, hemi: [0xddd0d6, 0x8a8480, 1.1], sun: [0xffb57c, 1.75, [-88, 34, 52]], windows: 0.06, reflections: 0.95, facades: 0.6, sky: { zenith: '#8098c0', horizon: '#f7cda4', trees: '#3a3630', ground: '#6b5f58' } },
  night: { background: 0x0c1424, fog: 0x101a2c, hemi: [0x5a72a4, 0x2a2e38, 1.05], sun: [0x9fb6e8, 0.4, [55, 92, 38]], windows: 0.75, reflections: 0.45, facades: 0.12, sky: { zenith: '#0a1222', horizon: '#26344f', trees: '#070a0c', ground: '#15171b' } },
};

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: test });
renderer.setPixelRatio(test ? 1 : Math.min(devicePixelRatio || 1, QUALITY.desktop.dprCap));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.info.autoReset = false;
document.body.prepend(renderer.domElement);
const anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());

const camera = new THREE.PerspectiveCamera(58, 1, 0.25, 900);
const controls = new OrbitControls(camera, renderer.domElement);

function makeScene() {
  const scene = new THREE.Scene();
  const hemi = new THREE.HemisphereLight();
  const sun = new THREE.DirectionalLight();
  scene.background = new THREE.Color();
  scene.fog = new THREE.Fog(0, QUALITY.desktop.fogNearM, QUALITY.desktop.fogFarM);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.04;
  Object.assign(sun.shadow.camera, { near: 10, far: 700, left: -160, right: 160, top: 160, bottom: -160 });
  scene.add(hemi, sun, sun.target);
  scene.userData = { hemi, sun };
  return scene;
}

const scenes = { compare: makeScene(), row: makeScene(), campus: makeScene() };
const shared = await createSharedMaterials(renderer, { anisotropy });
const gltfLoader = new GLTFLoader();

// Convert Worker parts ({ material, position, normal, uv, color, index }) into a Three.js Group
function partsToGroup(parts, name) {
  const group = new THREE.Group();
  group.name = name;
  for (const p of parts) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(p.position, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(p.normal, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(p.uv, 2));
    geom.setAttribute('color', new THREE.BufferAttribute(p.color, 4));
    geom.setIndex(new THREE.BufferAttribute(p.index, 1));
    geom.computeBoundingSphere();
    const mat = shared.materials.get(p.material);
    if (!mat) throw new Error(`Missing shared material ${p.material}`);
    const mesh = new THREE.Mesh(geom, mat);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

// Worker client for shipping mode (b)
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let nextReqId = 1;
const pending = new Map();
worker.onmessage = (ev) => {
  const fn = pending.get(ev.data.reqId);
  if (fn) {
    pending.delete(ev.data.reqId);
    fn(ev.data);
  }
};
function buildInWorker(card, lod2) {
  const reqId = nextReqId++;
  return new Promise((resolve, reject) => {
    pending.set(reqId, (msg) => (msg.ok ? resolve(msg) : reject(new Error(msg.error))));
    worker.postMessage({ reqId, card, lod2 });
  });
}

// Load cards + LoD2 inputs
const BUILDING_IDS = ['informatik', 'eti2', 'allmandring-26e', 'hdm-wuerfel', 'overhang-test'];
const CAMPUS_IDS = ['informatik', 'eti2', 'allmandring-26e', 'hdm-wuerfel'];
const clayMaterial = new THREE.MeshStandardMaterial({ color: 0xc6c8cb, roughness: 0.88, metalness: 0.0 });
const cards = {};
const cardUrls = import.meta.glob('../cards/**/*.json', { eager: true, query: '?url', import: 'default' });
const loadCard = createCardLoader(async (key) => {
  const url = cardUrls['../cards/' + key];
  if (!url) throw new Error('Missing local card: ' + key);
  const response = await fetch(url);
  if (!response.ok) throw new Error('Failed to load card ' + key + ': HTTP ' + response.status);
  return response.json();
});
for (const id of BUILDING_IDS) cards[id] = await loadCard(id + '.json');
const lod2Inputs = await (await fetch(new URL('../glb/lod2-inputs.json', import.meta.url))).json();

// Load hand-made Informatik (read-only from v04-buildings)
const handmadeNear = shared.apply((await gltfLoader.loadAsync(new URL('../../v04-buildings/glb/informatik.glb', import.meta.url).href)).scene);
const handmadeFar = shared.apply((await gltfLoader.loadAsync(new URL('../../v04-buildings/glb/informatik-far.glb', import.meta.url).href)).scene);

// Load generated models in BOTH modes (GLB and Worker) so we can toggle and benchmark both!
const glbModels = {};
const workerModels = {};
const timingStats = { glb: {}, worker: {} };

async function loadGlbPair(id) {
  const t0 = performance.now();
  const nearUrl = new URL(`../glb/${id}.glb`, import.meta.url).href;
  const farUrl = new URL(`../glb/${id}-far.glb`, import.meta.url).href;
  const [nRes, fRes] = await Promise.all([fetch(nearUrl), fetch(farUrl)]);
  const [nBuf, fBuf] = await Promise.all([nRes.arrayBuffer(), fRes.arrayBuffer()]);
  const tParse0 = performance.now();
  const nearGltf = await gltfLoader.parseAsync(nBuf, '');
  const farGltf = await gltfLoader.parseAsync(fBuf, '');
  const near = shared.apply(nearGltf.scene);
  const far = shared.apply(farGltf.scene);
  const parseApplyElapsedMs = performance.now() - tParse0;
  const totalMs = performance.now() - t0;
  return { near, far, timing: { totalMs: +totalMs.toFixed(2), parseApplyElapsedMs: +parseApplyElapsedMs.toFixed(2), bytes: nBuf.byteLength + fBuf.byteLength } };
}

async function loadWorkerPair(id) {
  const t0 = performance.now();
  const msg = await buildInWorker(cards[id], lod2Inputs[id]);
  const tMain0 = performance.now();
  const near = partsToGroup(msg.near.parts, `${id}-near`);
  const far = partsToGroup(msg.far.parts, `${id}-far`);
  const groupBuildMs = performance.now() - tMain0;
  const totalMs = performance.now() - t0;
  return { near, far, stats: msg.stats, timing: { totalMs: +totalMs.toFixed(2), workerMs: +msg.workerMs.toFixed(2), groupBuildMs: +groupBuildMs.toFixed(2) } };
}

for (const id of BUILDING_IDS) {
  const g = await loadGlbPair(id);
  glbModels[id] = g;
  timingStats.glb[id] = g.timing;
  const w = await loadWorkerPair(id);
  workerModels[id] = w;
  timingStats.worker[id] = w.timing;
}

function makeBuildingNode(id, source = 'glb') {
  const node = new THREE.Group();
  node.name = id;
  let near, far;
  if (id === 'handmade-informatik') {
    near = handmadeNear.clone();
    far = handmadeFar.clone();
  } else {
    const src = source === 'worker' ? workerModels[id] : glbModels[id];
    near = src.near.clone();
    far = src.far.clone();
  }
  node.add(near, far);
  node.userData = { near, far, id, source };
  return node;
}

function makeFlatGround(name, x0, x1, z0, z1, y) {
  const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2).translate((x0 + x1) / 2, y, (z0 + z1) / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) g.attributes.uv.setXY(i, p.getX(i) / 4, p.getZ(i) / 4);
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(p.count * 3).fill(1), 3));
  const m = new THREE.Mesh(g, shared.materials.get(name));
  m.receiveShadow = true;
  return m;
}

// ---------- SCENE 1: COMPARE (Hand-made Informatik left, Generated Informatik right) ----------
// Hand-made Informatik origin is SW corner with W=67.93, L=79.89 (so center is at x=+33.965, z=-39.945, base ground ~4.5m).
// Generated Informatik is centered at (0, y, 0) in world orientation (rotated -3.9 deg).
// Place both facing south (+Z) with their south faces aligned at z = 0 and ground at y = 0!
const compareNodes = {
  handmade: makeBuildingNode('handmade-informatik'),
  generated: makeBuildingNode('informatik', 'glb'),
};
compareNodes.handmade.position.set(-76, -4.4, 0);
compareNodes.generated.rotation.y = 3.9 * RAD; // align south face flush with +Z just like hand-made
compareNodes.generated.position.set(42, -4.4, -39.95);
scenes.compare.add(
  compareNodes.handmade,
  compareNodes.generated,
  makeFlatGround('grass', -300, 300, -250, 250, -0.06),
  makeFlatGround('paving', -150, 150, -95, 12, -0.02),
  makeFlatGround('asphalt', -300, 300, 15, 23, 0),
);

// ---------- SCENE 2: ROW (Generated Informatik, ETI II, Allmandring 26E, Overhang Test) ----------
const rowNodes = {
  informatik: makeBuildingNode('informatik', 'glb'),
  eti2: makeBuildingNode('eti2', 'glb'),
  'allmandring-26e': makeBuildingNode('allmandring-26e', 'glb'),
  'hdm-wuerfel': makeBuildingNode('hdm-wuerfel', 'glb'),
  'overhang-test': makeBuildingNode('overhang-test', 'glb'),
};
rowNodes.informatik.position.set(-115, -4.4, -40);
rowNodes.eti2.position.set(15, -3.5, -55);
rowNodes['allmandring-26e'].position.set(112, -1.5, -20);
rowNodes['hdm-wuerfel'].position.set(152, -5.8, -22);
rowNodes['overhang-test'].position.set(194, 0, -18);
scenes.row.add(
  rowNodes.informatik,
  rowNodes.eti2,
  rowNodes['allmandring-26e'],
  rowNodes['hdm-wuerfel'],
  rowNodes['overhang-test'],
  makeFlatGround('grass', -400, 400, -300, 300, -0.06),
  makeFlatGround('paving', -220, 220, -130, 15, -0.02),
  makeFlatGround('asphalt', -400, 400, 18, 26, 0),
);

// ---------- SCENE 3: CAMPUS (real LGL world with all 3 LoD2 bodies hidden) ----------
const HIDE_IDS = CAMPUS_IDS.map((id) => cards[id].lod2Ids.value[0]);
const assetBase = new URL('/world/', location.href).href;
const fetchImpl = async (url, init) => {
  const response = await fetch(url, init);
  if (!String(url).endsWith('campus/manifest.json')) return response;
  const manifest = await response.json();
  manifest.replacements = HIDE_IDS.map((lod2Id) => ({
    id: lod2Id,
    hideLod2Ids: [lod2Id],
    worldPosition: [0, 0, 0],
    rotationYRad: 0,
    detailedGlb: '',
    distantGlb: '',
    switchDistanceM: 150,
  }));
  return new Response(JSON.stringify(manifest), { headers: { 'content-type': 'application/json' } });
};

const world = await createWorldRuntimeWithExtras(
  { assetBase, manifestRel: 'campus/manifest.json', profile: 'desktop', maxAnisotropy: anisotropy },
  { fetchImpl },
);
const vegetation = await createVegetation(assetBase, world.heights, 'desktop');
world.addLayer(createRoadLayer(await loadCampusRoads(assetBase), world.heights));
world.addLayer(vegetation.layer);
scenes.campus.add(world.root);

const campusNodes = {};
for (const id of CAMPUS_IDS) {
  const n = makeBuildingNode(id, 'glb');
  n.position.fromArray(lod2Inputs[id].worldPosition);
  n.updateMatrixWorld(true);
  campusNodes[id] = n;
  scenes.campus.add(n);
}
// Also place hand-made Informatik at its exact campus spot so we can flip between Hand-made & Generated on campus!
const campusHandmadeInfo = makeBuildingNode('handmade-informatik');
campusHandmadeInfo.position.set(-250 + 53.83, 0, -250 + 154.59);
campusHandmadeInfo.rotation.y = -3.9 * RAD;
campusHandmadeInfo.visible = false;
scenes.campus.add(campusHandmadeInfo);

// Helper to compute campus camera relative to a building's worldPosition
const infoPos = lod2Inputs.informatik.worldPosition;
const etiPos = lod2Inputs.eti2.worldPosition;
const a26Pos = lod2Inputs['allmandring-26e'].worldPosition;
const hdmPos = lod2Inputs['hdm-wuerfel'].worldPosition;

function campusCam(basePos, dx, dz, hAboveGround, lookDx, lookDz, lookH) {
  const ex = basePos[0] + dx, ez = basePos[2] + dz;
  const ey = (world.heights.heightAt(ex, ez) ?? 0) + hAboveGround;
  const lx = basePos[0] + lookDx, lz = basePos[2] + lookDz;
  const ly = (world.heights.heightAt(lx, lz) ?? 0) + lookH;
  return { eye: [ex, ey, ez], look: [lx, ly, lz] };
}

const VIEWS = {
  compare: {
    'both-30': ['30 m: Hand-made (L) vs Gen (R)', [0, 3.0, 44], [0, 6.5, -10], 72],
    'both-100': ['100 m: Hand-made vs Gen', [0, 8, 108], [0, 8, -15], 62],
    'hand-10': ['10 m: Hand-made entrance', [-42, 2.0, 11], [-42, 3.8, -1], 60],
    'gen-10': ['10 m: Generated entrance', [42, 2.0, 11], [42, 3.8, -1], 60],
    'hand-30': ['30 m: Hand-made face', [-42, 2.5, 34], [-42, 6, -6], 62],
    'gen-30': ['30 m: Generated face', [42, 2.5, 34], [42, 6, -6], 62],
    'above': ['Above: Hand-made (L) vs Gen (R)', [0, 85, 95], [0, 8, -40], 56],
  },
  row: {
    'row-30-info': ['30 m: Informatik', [-115, 2.5, 34], [-115, 6.5, -10], 68],
    'row-30-eti': ['30 m: ETI II', [15, 3.0, 38], [15, 8.0, -25], 70],
    'row-30-a26': ['30 m: Allmandring 26E', [112, 2.5, 22], [112, 5.0, -18], 60],
    'row-10-overhang': ['10 m: Overhang test (columns)', [180, 2.0, 14], [194, 4.5, -16], 62],
    'row-30-overhang': ['30 m: Overhang test (3/4)', [168, 4.5, 22], [194, 6.5, -18], 56],
    'row-100-all': ['100 m: All 5 buildings', [40, 14, 140], [40, 10, -35], 72],
  },
  campus: {
    'info-n10': ['Informatik N 10 m', () => campusCam(infoPos, 4, -52, 1.8, 0, -40, 4.5), 68],
    'info-photo-2006': ['Informatik 2006 photo angle', () => campusCam(infoPos, -24, -54, 1.7, 3, -39, 4.6), 60],
    'info-n30': ['Informatik N 30 m', () => campusCam(infoPos, 16, -72, 2.0, -2, -40, 5.5), 62],
    'info-n100': ['Informatik N 100 m', () => campusCam(infoPos, 32, -140, 5.0, 0, -40, 6.0), 42],
    'info-corner': ['Informatik NW corner', () => campusCam(infoPos, -52, -52, 2.0, -15, -28, 5.5), 62],
    'info-above': ['Informatik above', () => campusCam(infoPos, -70, -95, 58, 0, 0, 8), 52],
    // Unobstructed ETI II views from east (entrance at local [46, -34]) and south-east (IKR photo angle!)
    'eti-10': ['ETI II E entrance 10 m', () => campusCam(etiPos, 63, -34, 2.2, 46, -34, 4.5), 66],
    'eti-30': ['ETI II SE corner 30 m (IKR)', () => campusCam(etiPos, 64, 15, 2.5, 34, -22, 7.5), 64],
    'eti-100': ['ETI II 100 m', () => campusCam(etiPos, 128, -92, 14.0, 10, -20, 8.0), 48],
    'eti-above': ['ETI II above', () => campusCam(etiPos, 90, -110, 75, 0, 0, 10), 54],
    // Unobstructed Allmandring 26E views from south-west / south-east street (matching VSSW photos!)
    'a26-10': ['Allmandring 26E 10 m', () => campusCam(a26Pos, 4, 21, 1.8, 0, 4, 4.5), 66],
    'a26-30': ['Allmandring 26E 30 m (VSSW)', () => campusCam(a26Pos, -24, 26, 2.4, 0, 0, 5.2), 58],
    'a26-100': ['Allmandring 26E 100 m', () => campusCam(a26Pos, -55, 82, 8.0, 0, 0, 5.0), 44],
    'a26-slope': ['Allmandring 26E slope', () => campusCam(a26Pos, -26, 22, 2.0, 0, 0, 4.5), 62],
    'a26-above': ['Allmandring 26E above', () => campusCam(a26Pos, 28, 38, 34, 0, 0, 4), 52],
    // HdM Würfel (Nobelstraße 10A) — SW street view matching Mapillary 195923095709182!
    'hdm-10': ['HdM Würfel 10 m', () => campusCam(hdmPos, -18, 16, 1.8, 0, 0, 6.0), 66],
    'hdm-30': ['HdM Würfel 30 m (photo)', () => campusCam(hdmPos, -30, 28, 2.2, 0, 0, 7.2), 56],
    'hdm-100': ['HdM Würfel 100 m', () => campusCam(hdmPos, -75, 68, 8.0, 0, 0, 7.0), 42],
    'hdm-above': ['HdM Würfel above', () => campusCam(hdmPos, -35, 42, 42, 0, 0, 6.0), 52],
  },
};

const state = {
  mode: 'compare',
  time: 'day',
  view: 'both-30',
  lod: 'near',
  ship: 'glb',
  clay: 'off',
  infoSource: 'generated',
  trees: 'on',
};

const bar = document.getElementById('bar');
const hud = document.getElementById('hud');

function swapShippingMode(shipMode) {
  const swap = (parent, map, key) => {
    const old = map[key];
    const next = makeBuildingNode(key, shipMode);
    next.position.copy(old.position);
    next.rotation.copy(old.rotation);
    next.visible = old.visible;
    parent.remove(old);
    parent.add(next);
    map[key] = next;
  };
  swap(scenes.compare, compareNodes, 'generated');
  for (const id of BUILDING_IDS) {
    swap(scenes.row, rowNodes, id);
    if (campusNodes[id]) swap(scenes.campus, campusNodes, id);
  }
}

function updateHud() {
  const s = timingStats[state.ship];
  const lines = [
    `mode: ${state.mode} | ${state.time} | ${state.lod} | ship: ${state.ship}`,
    `tris: ${renderer.info.render.triangles.toLocaleString()} | drawCalls: ${renderer.info.render.calls}`,
  ];
  for (const id of BUILDING_IDS) {
    const t = s[id];
    const st = workerModels[id].stats;
    lines.push(`${id}: ${st.nearTriangles}/${st.farTriangles}t ${st.nearDrawCalls}dc | ${t.totalMs}ms (${state.ship==='glb' ? 'parse/apply '+t.parseApplyElapsedMs : 'group build '+t.groupBuildMs}ms)`);
  }
  hud.textContent = lines.join('\n');
}

function apply(change = {}) {
  const oldMode = state.mode;
  const oldShip = state.ship;
  Object.assign(state, change);
  if (state.mode !== oldMode && !change.view) state.view = Object.keys(VIEWS[state.mode])[0];
  if (state.ship !== oldShip) swapShippingMode(state.ship);

  const scene = scenes[state.mode];
  const t = TIMES[state.time];
  const { hemi, sun } = scene.userData;
  scene.background.set(t.background);
  scene.fog.color.set(t.fog);
  hemi.color.set(t.hemi[0]);
  hemi.groundColor.set(t.hemi[1]);
  hemi.intensity = t.hemi[2];
  sun.color.set(t.sun[0]);
  sun.intensity = t.sun[1];

  if (apply.time !== state.time) {
    shared.setTime(t);
    apply.time = state.time;
    for (const m of world.sharedMaterials()) {
      m.userData.day ??= m.emissiveIntensity;
      m.emissiveIntensity = m.userData.day * t.facades;
    }
  }

  const allNodes = [
    compareNodes.handmade,
    compareNodes.generated,
    ...Object.values(rowNodes),
    ...Object.values(campusNodes),
    campusHandmadeInfo,
  ];
  for (const b of allNodes) {
    b.userData.near.visible = state.lod === 'near';
    b.userData.far.visible = state.lod === 'far';
    b.traverse((o) => {
      if (!o.isMesh) return;
      if (!o.userData.origMaterial) o.userData.origMaterial = o.material;
      o.material = state.clay === 'on' ? clayMaterial : o.userData.origMaterial;
    });
  }
  campusNodes.informatik.visible = state.infoSource === 'generated';
  campusHandmadeInfo.visible = state.infoSource === 'handmade';

  if (change.view || state.mode !== oldMode || !apply.done) {
    const entry = VIEWS[state.mode][state.view];
    if (state.mode === 'campus') {
      const [, fn, fov] = entry;
      const { eye, look } = fn();
      camera.position.set(...eye);
      controls.target.set(...look);
      camera.fov = fov;
      world.update(controls.target.x, controls.target.z);
    } else {
      const [, eye, look, fov] = entry;
      camera.position.set(...eye);
      controls.target.set(...look);
      camera.fov = fov;
    }
    const focus = controls.target.clone();
    sun.target.position.copy(focus);
    sun.position.copy(focus).add(V(...t.sun[2]).multiplyScalar(2.6));
    sun.target.updateMatrixWorld();
    controls.update();
    apply.done = true;
  }

  buildBar();
  resize();
}

function buildBar() {
  const groups = [
    ['Scene', 'mode', { compare: 'Informatik: Hand vs Gen', row: 'All 3 Row', campus: 'On Campus' }],
    ['Time', 'time', { day: 'Day', sunset: 'Sunset', night: 'Night' }],
    ['LOD', 'lod', { near: 'Near', far: 'Far' }],
    ['Shading', 'clay', { off: 'Materials', on: 'Plain Grey Shape' }],
    ['Ship', 'ship', { glb: 'A: Prebuilt GLB', worker: 'B: Card + Worker' }],
    ['View', 'view', Object.fromEntries(Object.entries(VIEWS[state.mode]).map(([k, v]) => [k, v[0]]))],
  ];
  if (state.mode === 'campus') {
    groups.push(
      ['Informatik', 'infoSource', { generated: 'Generated', handmade: 'Hand-made' }],
      ['Trees', 'trees', { on: 'On', off: 'Off' }],
    );
  }
  bar.replaceChildren(
    ...groups.map(([title, key, options]) => {
      const g = document.createElement('div');
      const s = document.createElement('span');
      g.className = 'group';
      s.textContent = title;
      g.append(s);
      for (const [value, label] of Object.entries(options)) {
        const b = document.createElement('button');
        b.textContent = label;
        b.setAttribute('aria-pressed', String(state[key] === value));
        b.onclick = () => apply({ [key]: value });
        g.append(b);
      }
      return g;
    }),
  );
}

let customCameraActive = false;

function resize() {
  if (customCameraActive) return;
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);

/** Set camera to an exact fitted photo pose in building-local coordinates (for photo-compare & likeness). */
function setFittedCamera(buildingId, cam, width, height) {
  const origin = lod2Inputs[buildingId]?.worldPosition || [0, 0, 0];
  customCameraActive = true;
  state.mode = 'campus';
  state.time = 'day';
  state.lod = 'near';
  state.clay = 'off';
  state.trees = 'off';
  if (buildingId === 'informatik') state.infoSource = 'generated';
  apply({ mode: 'campus', time: 'day', lod: 'near', clay: 'off', trees: 'off' });
  renderer.setSize(width, height);
  camera.aspect = width / height;
  camera.fov = cam.fov;
  camera.position.set(origin[0] + cam.eye[0], origin[1] + cam.eye[1], origin[2] + cam.eye[2]);
  camera.rotation.order = 'YXZ';
  camera.rotation.set(cam.pitch, cam.yaw, cam.roll);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  // Point sun & streamer at this building
  const { sun } = scenes.campus.userData;
  const focus = V(origin[0], origin[1] + 8, origin[2]);
  sun.target.position.copy(focus);
  sun.position.copy(focus).add(V(...(cam.sunDirection ?? TIMES.day.sun[2])).multiplyScalar(2.6));
  sun.target.updateMatrixWorld();
  world.update(origin[0], origin[2]);
  controls.target.copy(focus);
}

// Read the actual framebuffer used by the comparison, then render indexed markers
// with the same camera and viewport. The marker image never leaves the browser.
function captureFittedFrame(buildingId, points) {
  const node = campusNodes[buildingId];
  const canvas = renderer.domElement;
  const { width, height } = canvas;
  if (!customCameraActive || !node || points.length > 255) throw new Error('Invalid fitted frame');
  render();
  const image = canvas.toDataURL('image/png').split(',')[1];
  const geometry = new THREE.BufferGeometry().setFromPoints(
    points.map((point) => node.localToWorld(V(...point))),
  );
  geometry.setAttribute('marker', new THREE.Float32BufferAttribute(points.map((_, i) => (i + 1) / 255), 1));
  const material = new THREE.ShaderMaterial({
    vertexShader: `
      attribute float marker;
      varying float id;
      void main() {
        id = marker;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = 5.0;
      }`,
    fragmentShader: `
      varying float id;
      void main() { gl_FragColor = vec4(id, 1.0, 0.0, 1.0); }`,
  });
  const markers = new THREE.Scene();
  markers.background = new THREE.Color(0);
  markers.add(new THREE.Points(geometry, material));
  renderer.render(markers, camera);
  const readback = document.createElement('canvas');
  readback.width = width;
  readback.height = height;
  const ctx = readback.getContext('2d');
  ctx.drawImage(canvas, 0, 0);
  const { data } = ctx.getImageData(0, 0, width, height);
  const bounds = Array.from(points, () => [Infinity, Infinity, -Infinity, -Infinity]);
  for (let i = 0; i < width * height; i++) {
    const box = bounds[data[i * 4] - 1];
    if (box && data[i * 4 + 1] === 255) {
      const x = i % width + 0.5, y = Math.floor(i / width) + 0.5;
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    }
  }
  const pixels = bounds.map(([x0, y0, x1, y1]) =>
    Number.isFinite(x0) ? [(x0 + x1) / 2, (y0 + y1) / 2] : null);
  geometry.dispose();
  material.dispose();
  return { image, pixels, width, height };
}

function clearFittedCamera() {
  customCameraActive = false;
  camera.rotation.order = 'XYZ';
  resize();
}

function render() {
  if (state.mode === 'campus') {
    world.update(controls.target.x, controls.target.z);
    world.root.traverse((o) => { if (o.isInstancedMesh) o.visible = state.trees === 'on'; });
  }
  renderer.info.reset();
  renderer.render(scenes[state.mode], camera);
  updateHud();
}

// Benchmark helper callable by Playwright to measure repeated fresh loads + longest main-thread block
async function benchmarkShipping(iterations = 3) {
  const out = { glb: {}, worker: {}, scope: 'Repeated pair loads; default browser cache; excludes initial card/LoD2 fetch and GPU upload', iterations };
  for (const id of BUILDING_IDS) {
    const glbRuns = [], wrkRuns = [];
    for (let i = 0; i < iterations; i++) {
      const g = await loadGlbPair(id);
      glbRuns.push(g.timing);
      const w = await loadWorkerPair(id);
      wrkRuns.push(w.timing);
    }
    const med = (arr, k) => {
      const s = arr.map((x) => x[k]).sort((a, b) => a - b);
      return s[Math.floor(s.length / 2)];
    };
    const maxOf = (arr, k) => Math.max(...arr.map((x) => x[k]));
    out.glb[id] = {
      medianTotalMs: med(glbRuns, 'totalMs'),
      medianParseApplyElapsedMs: med(glbRuns, 'parseApplyElapsedMs'),
      maxParseApplyElapsedMs: maxOf(glbRuns, 'parseApplyElapsedMs'),
      sampledPairBytes: glbRuns[0].bytes,
    };
    out.worker[id] = {
      medianTotalMs: med(wrkRuns, 'totalMs'),
      medianWorkerMs: med(wrkRuns, 'workerMs'),
      medianGroupBuildMs: med(wrkRuns, 'groupBuildMs'),
      maxGroupBuildMs: maxOf(wrkRuns, 'groupBuildMs'),
    };
  }
  return out;
}

await world.ensureLoaded(infoPos[0], infoPos[2]);
apply(Object.fromEntries([...params].filter(([k]) => k in state)));
if (params.has('bare')) document.body.classList.add('bare');
document.getElementById('status').remove();
if (!test) renderer.setAnimationLoop(() => { controls.update(); render(); });
else render();

function getStandardViewsFor(id) {
  const map = {
    informatik: [
      ['informatik-10m-day', { mode: 'compare', time: 'day', view: 'gen-10', lod: 'near', clay: 'off' }],
      ['informatik-30m-day', { mode: 'campus', time: 'day', view: 'info-n30', lod: 'near', infoSource: 'generated', trees: 'off', clay: 'off' }],
      ['informatik-100m-far', { mode: 'campus', time: 'day', view: 'info-n100', lod: 'far', infoSource: 'generated', trees: 'off', clay: 'off' }],
      ['informatik-above', { mode: 'campus', time: 'day', view: 'info-above', lod: 'near', infoSource: 'generated', trees: 'off', clay: 'off' }],
      ['informatik-grey', { mode: 'campus', time: 'day', view: 'info-n30', lod: 'near', infoSource: 'generated', trees: 'off', clay: 'on' }],
      ['informatik-night', { mode: 'campus', time: 'night', view: 'info-n30', lod: 'near', infoSource: 'generated', trees: 'off', clay: 'off' }],
    ],
    eti2: [
      ['eti2-10m-day', { mode: 'campus', time: 'day', view: 'eti-10', lod: 'near', trees: 'off', clay: 'off' }],
      ['eti2-30m-day', { mode: 'campus', time: 'day', view: 'eti-30', lod: 'near', trees: 'off', clay: 'off' }],
      ['eti2-100m-far', { mode: 'campus', time: 'day', view: 'eti-100', lod: 'far', trees: 'off', clay: 'off' }],
      ['eti2-above', { mode: 'campus', time: 'day', view: 'eti-above', lod: 'near', trees: 'off', clay: 'off' }],
      ['eti2-grey', { mode: 'campus', time: 'day', view: 'eti-30', lod: 'near', trees: 'off', clay: 'on' }],
      ['eti2-night', { mode: 'campus', time: 'night', view: 'eti-30', lod: 'near', trees: 'off', clay: 'off' }],
    ],
    'allmandring-26e': [
      ['a26e-10m-day', { mode: 'campus', time: 'day', view: 'a26-10', lod: 'near', trees: 'off', clay: 'off' }],
      ['a26e-30m-day', { mode: 'campus', time: 'day', view: 'a26-30', lod: 'near', trees: 'off', clay: 'off' }],
      ['a26e-100m-far', { mode: 'campus', time: 'day', view: 'a26-100', lod: 'far', trees: 'off', clay: 'off' }],
      ['a26e-above', { mode: 'campus', time: 'day', view: 'a26-above', lod: 'near', trees: 'off', clay: 'off' }],
      ['a26e-grey', { mode: 'campus', time: 'day', view: 'a26-30', lod: 'near', trees: 'off', clay: 'on' }],
      ['a26e-night', { mode: 'campus', time: 'night', view: 'a26-30', lod: 'near', trees: 'off', clay: 'off' }],
    ],
    'hdm-wuerfel': [
      ['hdm-wuerfel-10m-day', { mode: 'campus', time: 'day', view: 'hdm-10', lod: 'near', trees: 'off', clay: 'off' }],
      ['hdm-wuerfel-30m-day', { mode: 'campus', time: 'day', view: 'hdm-30', lod: 'near', trees: 'off', clay: 'off' }],
      ['hdm-wuerfel-100m-far', { mode: 'campus', time: 'day', view: 'hdm-100', lod: 'far', trees: 'off', clay: 'off' }],
      ['hdm-wuerfel-above', { mode: 'campus', time: 'day', view: 'hdm-above', lod: 'near', trees: 'off', clay: 'off' }],
      ['hdm-wuerfel-grey', { mode: 'campus', time: 'day', view: 'hdm-30', lod: 'near', trees: 'off', clay: 'on' }],
      ['hdm-wuerfel-night', { mode: 'campus', time: 'night', view: 'hdm-30', lod: 'near', trees: 'off', clay: 'off' }],
    ],
  };
  return map[id] || [];
}

window.__v04gen = {
  THREE,
  renderer,
  camera,
  controls,
  scenes,
  world,
  state,
  apply,
  render,
  VIEWS,
  timingStats,
  benchmarkShipping,
  getStandardViewsFor,
  setFittedCamera,
  captureFittedFrame,
  clearFittedCamera,
  workerModels,
  ready: true,
};
