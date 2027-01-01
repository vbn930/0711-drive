// Informatik, NWZ II and ordinary LoD2 houses in one scene, with the game's own world, light and tone mapping.
//   Row      the buildings side by side on a flat street, for judging whether they belong together
//   Station  the S-Bahn station Universität and its bus stops in the same real place, with an opening cut into the ground
//   Campus   the real place: the game's terrain, roads, trees and houses, with LoD2 replaced by the two models
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { buildChunkBuildingGeometries } from '../../../src/world3d/buildings.ts';
import { parseChunkBuildings } from '../../../src/world3d/chunkBuildingsCodec.ts';
import { createChunkOrthoTexture, createFacadeMaterialLibrary, createWorldRuntimeWithExtras } from '../../../src/world3d/index.ts';
import { createRoadLayer, createVegetation, loadCampusRoads } from '../../../src/layers/index.ts';
import { QUALITY } from '../../../src/contracts/app.ts';
import { createSharedMaterials } from './shared-materials.js';
import { aerialRoof, madeGroundMaterial } from './ground.js';
import { createHouseTreatment } from './houses.js';
import { createStation } from '../../v04-station/viewer/station.js';
import { fixLod2 } from '../../v04-station/lib/lod2-fix.mjs';
import { STATION_VIEWS } from '../../v04-station/viewer/views.js';

const params = new URLSearchParams(location.search), test = params.has('test');
const profile = params.get('profile') === 'mobile' ? 'mobile' : 'desktop'; // the game's two quality profiles
const RAD = Math.PI / 180, V = (...a) => new THREE.Vector3(...a);
const HOME = 'c_2031_21596';
// Placement in the game world: position of the model origin and rotation about Y.
const PLACE = {
  informatik: { position: [-250 + 53.83, 0, -250 + 154.59], rotation: -3.9 * RAD, hide: ['DEBW_5221000QfxH'] },
  nwz2: { position: [-403.33, 0, -102.67], rotation: -3.868249938728538 * RAD, hide: ['DEBW_5221000Qfvo'] },
};
// Day is the light of src/main.ts. The game has no other time of day yet, so sunset and night are proposals.
const TIMES = {
  day: { background: 0xbcd8ee, fog: 0xcce0ef, hemi: [0xe4f0ff, 0x9aa69a, 1.38], sun: [0xfff4dc, 1.65, [55, 92, 38]], windows: 0, reflections: 1, facades: 1, sky: { zenith: '#7fb0e0', horizon: '#dbe9f4', trees: '#4c5a47', ground: '#8b8a82' } },
  sunset: { background: 0xf0cbaa, fog: 0xe9cbb2, hemi: [0xddd0d6, 0x8a8480, 1.1], sun: [0xffb57c, 1.75, [-88, 34, 52]], windows: 0.06, reflections: 0.95, facades: 0.6, sky: { zenith: '#8098c0', horizon: '#f7cda4', trees: '#3a3630', ground: '#6b5f58' } },
  night: { background: 0x0c1424, fog: 0x101a2c, hemi: [0x5a72a4, 0x2a2e38, 1.05], sun: [0x9fb6e8, 0.4, [55, 92, 38]], windows: 0.75, reflections: 0.45, facades: 0.12, sky: { zenith: '#0a1222', horizon: '#26344f', trees: '#070a0c', ground: '#15171b' } },
};

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: test });
renderer.setPixelRatio(test ? 1 : Math.min(devicePixelRatio || 1, QUALITY[profile].dprCap));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.shadowMap.enabled = QUALITY[profile].shadows;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.info.autoReset = false;
document.body.prepend(renderer.domElement);
const anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());

const camera = new THREE.PerspectiveCamera(58, 1, 0.25, 750); // as in the game
const controls = new OrbitControls(camera, renderer.domElement);
function makeScene() {
  const scene = new THREE.Scene(), hemi = new THREE.HemisphereLight(), sun = new THREE.DirectionalLight();
  scene.background = new THREE.Color(); scene.fog = new THREE.Fog(0, QUALITY[profile].fogNearM, QUALITY[profile].fogFarM);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.04;
  Object.assign(sun.shadow.camera, { near: 10, far: 700, left: -150, right: 150, top: 150, bottom: -150 });
  scene.add(hemi, sun, sun.target); scene.userData = { hemi, sun };
  return scene;
}
const scenes = { row: makeScene(), campus: makeScene() };
scenes.station = scenes.campus;

const shared = await createSharedMaterials(renderer, { anisotropy });
const loader = new GLTFLoader(), models = {};
for (const [name, dir] of [['informatik', '../glb/'], ['informatik-far', '../glb/'], ['nwz2', '../../nwz-sculta/glb/'], ['nwz2-far', '../../nwz-sculta/glb/']]) {
  const url = new URL(`${dir}${name}.glb`, import.meta.url).href;
  models[name] = shared.apply((await loader.loadAsync(url)).scene);
}
/** Near and far version under one node; the page switches between them. */
function building(name) {
  const node = new THREE.Group(), near = models[name].clone(), far = models[`${name}-far`].clone();
  node.name = name; node.add(near, far); node.userData = { near, far }; return node;
}

// ---------- campus: the game's own world with the LoD2 bodies of both buildings hidden ----------
const assetBase = new URL('/world/', location.href).href;
const tileOrigin = id => { const [, ix, iy] = id.split('_').map(Number); return [ix * 250 - 508000, 0, 5399000 - (iy + 1) * 250]; };
const fetchImpl = async (url, init) => {
  const response = await fetch(url, init);
  const chunk = String(url).match(/chunks\/([^/]+)\/buildings\.json/)?.[1];
  if (chunk && response.ok) return new Response(JSON.stringify(fixLod2(parseChunkBuildings(await response.text()), chunk, tileOrigin(chunk))), { headers: { 'content-type': 'application/json' } });
  if (!String(url).endsWith('campus/manifest.json')) return response;
  const manifest = await response.json();
  manifest.replacements = Object.entries(PLACE).map(([id, p]) => ({ id, hideLod2Ids: p.hide, worldPosition: p.position, rotationYRad: p.rotation, detailedGlb: '', distantGlb: '', switchDistanceM: 150 }));
  return new Response(JSON.stringify(manifest), { headers: { 'content-type': 'application/json' } });
};
const world = await createWorldRuntimeWithExtras({ assetBase, manifestRel: 'campus/manifest.json', profile, maxAnisotropy: anisotropy }, { fetchImpl });
const vegetation = await createVegetation(assetBase, world.heights, profile);
const roads = await loadCampusRoads(assetBase);
world.addLayer(createRoadLayer(roads, world.heights));
world.addLayer(vegetation.layer);
scenes.campus.add(world.root);
const campus = {};
for (const [name, p] of Object.entries(PLACE)) {
  const b = campus[name] = building(name);
  b.position.fromArray(p.position); b.rotation.y = p.rotation; b.updateMatrixWorld(true); scenes.campus.add(b);
}
const centre = V(-160, 5, -133);
await world.ensureLoaded(centre.x, centre.z);
const station = await createStation({ loader, shared, world, roads: roads.roads });
scenes.campus.add(station.root);

const json = async url => (await fetch(url)).json();
const manifest = await json('/world/campus/manifest.json'), tile = manifest.chunks.find(c => c.id === HOME);
const roofPhoto = (await createChunkOrthoTexture(`/world/campus/${tile.roofTexture.file}`, 'desktop', anisotropy)).texture;
const roofPairs = aerialRoof(campus.informatik, roofPhoto, tile.roofTexture.boundsLocal, tile.worldPosition);
let terrain = null, aerialGround, madeGround;
function ground() { // the streamer may rebuild the tile, so look it up again
  const mesh = world.root.getObjectByName(`${HOME}_terrain`);
  if (!mesh || (mesh === terrain && mesh.material === (state.ground === 'made' ? madeGround : aerialGround))) return;
  if (mesh !== terrain) { terrain = mesh; aerialGround = mesh.material; madeGround = madeGroundMaterial(aerialGround, shared); }
  mesh.material = state.ground === 'made' ? madeGround : aerialGround;
}

// ---------- row ----------
const textures = await json('/world/textures/textures.json');
const facades = await createFacadeMaterialLibrary('/world/textures/textures.json', textures, 'desktop', anisotropy);
const HOUSES = [['DEBW_5221000Qw2X', 100, -16, 8], ['DEBW_5221000Qwvb', 126, -12, 20], ['DEBW_5221000Qwqd', 148, -14, -35], ['DEBW_5221000Qwv9', 176, -16, 12]];
const list = parseChunkBuildings(await (await fetch(`/world/campus/${tile.buildings.file}`)).text()).buildings;
const roofMaterial = new THREE.MeshStandardMaterial({ map: roofPhoto, roughness: 0.9 });
const houses = new THREE.Group();
for (const [id, x, z, turn] of HOUSES) {
  const data = list.find(b => b.id === id);
  const built = buildChunkBuildingGeometries({ buildings: [data], roofBoundsLocal: tile.roofTexture.boundsLocal, texturesManifest: textures, passThroughSpecs: [], loopLocal: [], sampleTerrainLocalY: () => 0 });
  const g = new THREE.Group(), box = new THREE.Box3();
  const parts = [[built.roofGeometry, roofMaterial], ...[...built.wallGeometries].map(([k, geometry]) => [geometry, facades.materials.get(k)])];
  for (const [geometry] of parts) { geometry.computeBoundingBox(); box.union(geometry.boundingBox); }
  const c = box.getCenter(V());
  for (const [geometry, material] of parts) { geometry.translate(-c.x, -data.baseY - 0.3, -c.z); geometry.computeBoundingSphere(); const m = new THREE.Mesh(geometry, material); m.castShadow = m.receiveShadow = true; g.add(m); }
  g.position.set(x, 0, z); g.rotation.y = turn * RAD; houses.add(g);
}
const row = { informatik: building('informatik'), nwz2: building('nwz2') };
row.informatik.position.set(0, -4.25, 0);                     // south face to the viewer, as in reality
row.nwz2.rotation.y = -90 * RAD; row.nwz2.position.set(-98.7, 0, -24.7); // north end beside Informatik; this shows the east face, whose windows are assumed
const street = (name, x0, x1, z0, z1, y) => {
  const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2).translate((x0 + x1) / 2, y, (z0 + z1) / 2), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) g.attributes.uv.setXY(i, p.getX(i) / 4, p.getZ(i) / 4);
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(p.count * 3).fill(1), 3));
  const m = new THREE.Mesh(g, shared.materials.get(name)); m.receiveShadow = true; return m;
};
scenes.row.add(row.informatik, row.nwz2, houses, street('grass', -500, 500, -400, 400, -0.06), street('paving', -200, 210, -70, 9, -0.02), street('asphalt', -400, 400, 14, 21, 0));

const treatment = createHouseTreatment();
treatment.patch(facades.materials);
/** The world has its own copies of the facade materials; its wall meshes are named <tile>_walls_<facade>. */
function patchHouses() { world.root.traverse(o => { const k = /_walls_(.+)$/.exec(o.name); if (k && o.isMesh) treatment.patch([[k[1], o.material]]); }); }

// ---------- views ----------
// Campus views of Informatik are given in its own frame: metres east and north of the south-west corner, height above ground.
const at = (e, n, h) => { const p = V(e, 0, -n).applyAxisAngle(V(0, 1, 0), PLACE.informatik.rotation).add(V(...PLACE.informatik.position)); p.y = (world.heights.heightAt(p.x, p.z) ?? 4) + h; return p; };
const VIEWS = {
  row: {
    'pair-10': ['10 m: NWZ II, Informatik', [-8, 2.2, 12], [-5, 8, -12], 80], 'pair-10b': ['10 m: Informatik, houses', [77, 2.2, 10], [79, 6, -14], 80],
    'row-30': ['30 m: NWZ II, Informatik', [-12, 2.2, 32], [-10, 11, -10], 78], 'row-30b': ['30 m: Informatik, houses', [82, 2.2, 30], [80, 7, -14], 75],
    'row-100': ['100 m: all', [14, 5, 104], [14, 14, -20], 66],
  },
  campus: {
    'north-10': ['North door 10 m', [38, 90, 1.7], [31, 79, 5], 70], 'north-30': ['North side 30 m', [48, 110, 1.9], [30, 79, 6], 62], 'north-100': ['North side 100 m', [66, 178, 4], [33, 79, 7], 40],
    corner: ['North-west corner', [-17, 91, 1.7], [14, 74, 6], 62], 'photo-2006': ['Photo 2006 position', [9, 92, 1.7], [37, 78, 4.6], 60],
    west: ['West side', [-15, 71, 1.9], [0, 40, 5.5], 66], south: ['South side 25 m', [18, -24, 2], [36, 0, 6], 62], east: ['East side 30 m (estimated)', [98, 60, 2], [67, 40, 6], 62],
    above: ['Above', [-45, 145, 62], [34, 45, 5], 50], 'above-near': ['Roof', [-8, 98, 34], [32, 48, 14], 55], 'ground-low': ['Ground, driving height', [-14, 104, 1.6], [30, 84, 1], 62], 'ground-east': ['Parking', [92, 88, 7], [74, 40, 2], 62],
    nwz: ['NWZ II', null, null, 58],
  },
  station: STATION_VIEWS,
};
const state = { mode: 'row', time: 'day', view: 'row-30', lod: 'near', ground: 'aerial', roof: 'made', trees: 'on', houses: 'lighter', openings: 'on', colliders: 'off' };
const bar = document.getElementById('bar');

function apply(change = {}) {
  const old = state.mode; Object.assign(state, change);
  if (state.mode !== old && !change.view) state.view = Object.keys(VIEWS[state.mode])[2];
  const scene = scenes[state.mode], t = TIMES[state.time], { hemi, sun } = scene.userData;
  scene.background.set(t.background); scene.fog.color.set(t.fog);
  hemi.color.set(t.hemi[0]); hemi.groundColor.set(t.hemi[1]); hemi.intensity = t.hemi[2];
  sun.color.set(t.sun[0]); sun.intensity = t.sun[1];
  const focus = state.mode === 'row' ? V(10, 0, -10) : state.mode === 'station' ? V(VIEWS.station[state.view][2][0], 0, VIEWS.station[state.view][2][2]) : state.view === 'nwz' ? V(-395, 0, -130) : centre;
  sun.target.position.copy(focus); sun.position.copy(focus).add(V(...t.sun[2]).multiplyScalar(2.6)); sun.target.updateMatrixWorld();
  if (apply.time !== state.time) {
    shared.setTime(t); apply.time = state.time;
    for (const [original, copy] of roofPairs) { copy.envMap = original.envMap; copy.envMapIntensity = original.envMapIntensity; copy.emissiveIntensity = original.emissiveIntensity; copy.needsUpdate = true; }
    // The game's facade materials glow a little to stand in for bounced light; that has to fade with the daylight.
    for (const m of [...world.sharedMaterials(), ...facades.materials.values()]) { m.userData.day ??= m.emissiveIntensity; m.emissiveIntensity = m.userData.day * t.facades; }
  }
  treatment.set(state.houses === 'lighter', t.windows); station.set(state);
  for (const b of [...Object.values(row), ...Object.values(campus)]) { b.userData.near.visible = state.lod === 'near'; b.userData.far.visible = state.lod === 'far'; }
  campus.informatik.traverse(o => { if (o.isMesh) o.material = state.roof === 'aerial' ? o.userData.aerialMaterial : o.userData.madeMaterial; });
  if (change.view || state.mode !== old || !apply.done) {
    const [, eye, look, fov] = VIEWS[state.mode][state.view];
    if (state.mode === 'row') { camera.position.set(...eye); controls.target.set(...look); }
    else if (state.mode === 'station') { const [x, z, h] = eye; camera.position.set(x, world.heights.heightAt(x, z) + h, z); controls.target.set(...look); }
    else if (eye) { camera.position.copy(at(...eye)); const g = at(look[0], look[1], 0); g.y = look[2] + 4.9; controls.target.copy(g); }
    else { camera.position.set(-478, 0, -92); camera.position.y = world.heights.heightAt(-478, -92) + 2.2; controls.target.set(-396, 22, -122); }
    camera.fov = fov; world.update(controls.target.x, controls.target.z); controls.update(); apply.done = true;
  }
  build(); resize();
}
function build() {
  const groups = [['Scene', 'mode', { row: 'Side by side', campus: 'On campus', station: 'S-Bahn station' }], ['Time', 'time', { day: 'Day', sunset: 'Sunset', night: 'Night' }], ['View', 'view', Object.fromEntries(Object.entries(VIEWS[state.mode]).map(([k, v]) => [k, v[0]]))], ['Models', 'lod', { near: 'Near', far: 'Far' }]];
  groups.push(['Houses', 'houses', { lighter: 'Lighter, lit windows', now: 'As in the game' }]);
  if (state.mode === 'station') groups.push(['Opening', 'openings', { on: 'Cut', off: 'Game today' }], ['Collision lines', 'colliders', { off: 'Off', on: 'On' }]);
  if (state.mode !== 'row') groups.push(['Ground', 'ground', { aerial: 'A: aerial image', made: 'B: made materials' }], ['Roof', 'roof', { aerial: 'A: aerial image', made: 'B: made materials' }], ['Trees', 'trees', { on: 'On', off: 'Off' }]);
  bar.replaceChildren(...groups.map(([title, key, options]) => {
    const g = document.createElement('div'), s = document.createElement('span'); g.className = 'group'; s.textContent = title; g.append(s);
    for (const [value, label] of Object.entries(options)) { const b = document.createElement('button'); b.textContent = label; b.setAttribute('aria-pressed', String(state[key] === value)); b.onclick = () => apply({ [key]: value }); g.append(b); }
    return g;
  }));
}
function resize() { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); }
addEventListener('resize', resize);
function render() {
  if (state.mode !== 'row') { world.update(controls.target.x, controls.target.z); station.update(); patchHouses(); ground(); world.root.traverse(o => { if (o.isInstancedMesh) o.visible = state.trees === 'on'; }); }
  renderer.info.reset(); renderer.render(scenes[state.mode], camera);
}
apply(Object.fromEntries([...params].filter(([k]) => k in state)));
if (params.has('bare')) document.body.classList.add('bare');
document.getElementById('status').remove();
if (!test) renderer.setAnimationLoop(() => { controls.update(); render(); });
else render();
window.__v04 = { vegetation, treatment, THREE, renderer, camera, controls, scenes, models, shared, world, station, campus, row, state, apply, render, at, VIEWS, ready: true };
