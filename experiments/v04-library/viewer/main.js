// Universitätsbibliothek standalone comparison page (v0.4 trial).
//   Row      Library side by side with Informatik and NWZ II on a flat street (10/30/100 m, day/sunset/night)
//   Campus   Real campus world with DEBW_5221000Qyf4 replaced by the library model, plus reference-photo views
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createWorldRuntimeWithExtras } from '../../../src/world3d/index.ts';
import { createRoadLayer, createVegetation, loadCampusRoads } from '../../../src/layers/index.ts';
import { QUALITY } from '../../../src/contracts/app.ts';
import { createSharedMaterials } from '../../v04-buildings/viewer/shared-materials.js';

const params = new URLSearchParams(location.search), test = params.has('test');
const RAD = Math.PI / 180, V = (...a) => new THREE.Vector3(...a);

const PLACE = {
  library: { position: [-303.204, 0, -135.419], rotation: -3.9027 * RAD, hide: ['DEBW_5221000Qyf4'] },
  informatik: { position: [-250 + 53.83, 0, -250 + 154.59], rotation: -3.9 * RAD, hide: ['DEBW_5221000QfxH'] },
  nwz2: { position: [-403.33, 0, -102.67], rotation: -3.868249938728538 * RAD, hide: ['DEBW_5221000Qfvo'] },
};

const TIMES = {
  day: { background: 0xbcd8ee, fog: 0xcce0ef, hemi: [0xe4f0ff, 0x9aa69a, 1.38], sun: [0xfff4dc, 1.65, [55, 92, 38]], windows: 0, reflections: 1, facades: 1, sky: { zenith: '#7fb0e0', horizon: '#dbe9f4', trees: '#4c5a47', ground: '#8b8a82' } },
  sunset: { background: 0xf0cbaa, fog: 0xe9cbb2, hemi: [0xddd0d6, 0x8a8480, 1.1], sun: [0xffb57c, 1.75, [-88, 34, 52]], windows: 0.08, reflections: 0.95, facades: 0.6, sky: { zenith: '#8098c0', horizon: '#f7cda4', trees: '#3a3630', ground: '#6b5f58' } },
  night: { background: 0x0c1424, fog: 0x101a2c, hemi: [0x5a72a4, 0x2a2e38, 1.05], sun: [0x9fb6e8, 0.4, [55, 92, 38]], windows: 0.78, reflections: 0.45, facades: 0.12, sky: { zenith: '#0a1222', horizon: '#26344f', trees: '#070a0c', ground: '#15171b' } },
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

const camera = new THREE.PerspectiveCamera(58, 1, 0.25, 750);
const controls = new OrbitControls(camera, renderer.domElement);

function makeScene() {
  const scene = new THREE.Scene(), hemi = new THREE.HemisphereLight(), sun = new THREE.DirectionalLight();
  scene.background = new THREE.Color(); scene.fog = new THREE.Fog(0, QUALITY.desktop.fogNearM, QUALITY.desktop.fogFarM);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.04;
  Object.assign(sun.shadow.camera, { near: 10, far: 700, left: -150, right: 150, top: 150, bottom: -150 });
  scene.add(hemi, sun, sun.target); scene.userData = { hemi, sun };
  return scene;
}
const scenes = { row: makeScene(), campus: makeScene() };

const shared = await createSharedMaterials(renderer, { anisotropy });
const loader = new GLTFLoader(), models = {};
const modelDefs = [
  ['library', '../glb/'], ['library-far', '../glb/'],
  ['informatik', '../../v04-buildings/glb/'], ['informatik-far', '../../v04-buildings/glb/'],
  ['nwz2', '../../nwz-sculta/glb/'], ['nwz2-far', '../../nwz-sculta/glb/'],
];
for (const [name, dir] of modelDefs) {
  const url = new URL(`${dir}${name}.glb`, import.meta.url).href;
  models[name] = shared.apply((await loader.loadAsync(url)).scene);
}

function building(name) {
  const node = new THREE.Group(), near = models[name].clone(), far = models[`${name}-far`].clone();
  node.name = name; node.add(near, far); node.userData = { near, far }; return node;
}

// ---------- campus ----------
const assetBase = new URL('/world/', location.href).href;
const fetchImpl = async (url, init) => {
  const response = await fetch(url, init);
  if (!String(url).endsWith('campus/manifest.json')) return response;
  const manifest = await response.json();
  manifest.replacements = Object.entries(PLACE).map(([id, p]) => ({
    id, hideLod2Ids: p.hide, worldPosition: p.position, rotationYRad: p.rotation, detailedGlb: '', distantGlb: '', switchDistanceM: 150,
  }));
  return new Response(JSON.stringify(manifest), { headers: { 'content-type': 'application/json' } });
};
const world = await createWorldRuntimeWithExtras({ assetBase, manifestRel: 'campus/manifest.json', profile: 'desktop', maxAnisotropy: anisotropy }, { fetchImpl });
const vegetation = await createVegetation(assetBase, world.heights, 'desktop');
world.addLayer(createRoadLayer(await loadCampusRoads(assetBase), world.heights));
world.addLayer(vegetation.layer);
scenes.campus.add(world.root);

const campus = {};
for (const [name, p] of Object.entries(PLACE)) {
  const b = campus[name] = building(name);
  b.position.fromArray(p.position); b.rotation.y = p.rotation; b.updateMatrixWorld(true); scenes.campus.add(b);
}
const centre = V(-280, 5, -160);
await world.ensureLoaded(centre.x, centre.z);

// ---------- row: Library next to Informatik and NWZ II ----------
const row = { library: building('library'), informatik: building('informatik'), nwz2: building('nwz2') };
// Turn library 180 deg so its iconic NORTH facade faces +Z (toward the viewer on the street at z = 0)
row.library.rotation.y = Math.PI;
row.library.position.set(20, -5.08, -47.16);
row.informatik.position.set(32, -4.25, 0);
row.nwz2.rotation.y = -90 * RAD; row.nwz2.position.set(-112, 0, -24.7);
const street = (name, x0, x1, z0, z1, y) => {
  const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2).translate((x0 + x1) / 2, y, (z0 + z1) / 2), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) g.attributes.uv.setXY(i, p.getX(i) / 4, p.getZ(i) / 4);
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(p.count * 3).fill(1), 3));
  const m = new THREE.Mesh(g, shared.materials.get(name)); m.receiveShadow = true; return m;
};
scenes.row.add(row.library, row.informatik, row.nwz2, street('grass', -500, 500, -400, 400, -0.06), street('paving', -200, 210, -70, 12, -0.02), street('asphalt', -400, 400, 15, 22, 0));

// ---------- views ----------
// Local frame helper for library: e = metres east of origin, n = metres north, h = metres above plaza (5.08)
const at = (e, n, h) => {
  const p = V(e, 0, -n).applyAxisAngle(V(0, 1, 0), PLACE.library.rotation).add(V(...PLACE.library.position));
  p.y = 5.08 + h;
  return p;
};
const VIEWS = {
  row: {
    'row-10': ['10 m: Library + Informatik', [24, 2.0, 12], [24, 6, -6], 74],
    'row-30': ['30 m: Library + Informatik', [24, 2.4, 32], [24, 8, -8], 72],
    'row-100': ['100 m: NWZ II, Library, Informatik', [-8, 5, 118], [-8, 12, -16], 70],
  },
  campus: {
    'photo-commons': ['Ref: Commons front', [18, 63, 1.8], [6, 46, 7.5], 50],
    'photo-overview': ['Ref: Uni overview (NW)', [1.8, 57.5, 3.6], [13, 45, 5.2], 74],
    'photo-entrance': ['Ref: Revolving doors', [12.3, 47.2, 1.65], [12.3, 42.6, 1.8], 66],
    'doors-3m': ['Doors & glass 3 m', [12.8, 46.55, 1.60], [12.25, 43.35, 1.75], 64],
    'doors-5m': ['Doors & top edge 5 m', [13.2, 47.9, 1.65], [12.25, 43.35, 1.75], 60],
    'doors-10m': ['Doors & lettering 10 m', [11.5, 53.35, 1.8], [11.0, 46.0, 3.6], 56],
    'photo-unibib2': ['Ref: unibib-2 (NE)', [42, 62, 1.9], [24, 47, 7.2], 62],
    'photo-p00': ['Ref: Panoramax p00 (NE)', [38, 69, 2.2], [12, 46, 5.5], 68],
    'north-10': ['North 10 m', [14, 57.5, 1.7], [14, 46, 5.2], 66],
    'north-30': ['North 30 m', [16, 77, 2.0], [16, 46, 5.8], 58],
    'north-100': ['North-east 100 m (clear)', [86, 118, 8.0], [16, 46, 7.0], 40],
    east: ['East alley', [48, 58, 2.0], [42, 30, 6.0], 62],
    south: ['South (V55)', [22, -26, 2.0], [22, 5, 8.0], 62],
    west: ['West (NWZ I join)', [-10, 62, 2.2], [0, 42, 6.5], 62],
    above: ['Above', [18, 92, 58], [20, 28, 8], 50],
  },
};

const state = { mode: 'campus', time: 'day', view: 'photo-commons', lod: 'near', trees: 'off' };
const bar = document.getElementById('bar');

function apply(change = {}) {
  const old = state.mode; Object.assign(state, change);
  if (state.mode !== old && !change.view) state.view = Object.keys(VIEWS[state.mode])[0];
  const scene = scenes[state.mode], t = TIMES[state.time], { hemi, sun } = scene.userData;
  scene.background.set(t.background); scene.fog.color.set(t.fog);
  hemi.color.set(t.hemi[0]); hemi.groundColor.set(t.hemi[1]); hemi.intensity = t.hemi[2];
  sun.color.set(t.sun[0]); sun.intensity = t.sun[1];
  const focus = state.mode === 'row' ? V(20, 0, -8) : centre;
  sun.target.position.copy(focus); sun.position.copy(focus).add(V(...t.sun[2]).multiplyScalar(2.6)); sun.target.updateMatrixWorld();
  if (apply.time !== state.time) {
    shared.setTime(t); apply.time = state.time;
    // Faint night illumination on painted mural & lettering (tinted by vertex colour, much weaker than windows at 0.78).
    const paintedMat = shared.materials.get('render');
    if (paintedMat) {
      if (!paintedMat.userData.vcolorEmissive) {
        paintedMat.onBeforeCompile = s => { s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance *= vColor.rgb;'); };
        paintedMat.customProgramCacheKey = () => 'shared-render-vcolor-emissive';
        paintedMat.userData.vcolorEmissive = true;
        paintedMat.needsUpdate = true;
      }
      paintedMat.emissive.set(0xfff4e0);
      paintedMat.emissiveIntensity = state.time === 'night' ? 0.22 : state.time === 'sunset' ? 0.03 : 0;
    }
    for (const m of world.sharedMaterials()) { m.userData.day ??= m.emissiveIntensity; m.emissiveIntensity = m.userData.day * t.facades; }
  }
  for (const b of [...Object.values(row), ...Object.values(campus)]) {
    b.userData.near.visible = state.lod === 'near';
    b.userData.far.visible = state.lod === 'far';
  }
  if (change.view || state.mode !== old || !apply.done) {
    const [, eye, look, fov] = VIEWS[state.mode][state.view];
    if (state.mode === 'row') { camera.position.set(...eye); controls.target.set(...look); }
    else { camera.position.copy(at(...eye)); controls.target.copy(at(...look)); }
    camera.fov = fov;
    if (state.mode === 'campus') world.update(controls.target.x, controls.target.z);
    controls.update(); apply.done = true;
  }
  build(); resize();
}
function build() {
  const groups = [
    ['Scene', 'mode', { campus: 'On campus', row: 'Side by side' }],
    ['Time', 'time', { day: 'Day', sunset: 'Sunset', night: 'Night' }],
    ['View', 'view', Object.fromEntries(Object.entries(VIEWS[state.mode]).map(([k, v]) => [k, v[0]]))],
    ['Models', 'lod', { near: 'Near', far: 'Far' }],
  ];
  if (state.mode === 'campus') groups.push(['Trees', 'trees', { on: 'On', off: 'Off' }]);
  bar.replaceChildren(...groups.map(([title, key, options]) => {
    const g = document.createElement('div'), s = document.createElement('span'); g.className = 'group'; s.textContent = title; g.append(s);
    for (const [value, label] of Object.entries(options)) {
      const b = document.createElement('button'); b.textContent = label; b.setAttribute('aria-pressed', String(state[key] === value));
      b.onclick = () => apply({ [key]: value }); g.append(b);
    }
    return g;
  }));
}
function resize() { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); }
addEventListener('resize', resize);
function render() {
  if (state.mode === 'campus') {
    world.update(controls.target.x, controls.target.z);
    world.root.traverse(o => { if (o.isInstancedMesh) o.visible = state.trees === 'on'; });
  }
  renderer.info.reset(); renderer.render(scenes[state.mode], camera);
}
apply(Object.fromEntries([...params].filter(([k]) => k in state)));
if (params.has('bare')) document.body.classList.add('bare');
document.getElementById('status').remove();
if (!test) renderer.setAnimationLoop(() => { controls.update(); render(); });
else render();
window.__v04lib = { THREE, renderer, camera, controls, scenes, models, shared, world, campus, row, state, apply, render, at, VIEWS, ready: true };
