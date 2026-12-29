// Viewer for the hand-made IZ on the real campus terrain.
// window.__v04gen offers the interface of the generator's viewer, so its fitted photo comparison works here unchanged.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createWorldRuntimeWithExtras } from '../../../src/world3d/index.ts';
import { createRoadLayer, createVegetation, loadCampusRoads } from '../../../src/layers/index.ts';
import { QUALITY } from '../../../src/contracts/app.ts';
import { createSharedMaterials } from '../../v04-buildings/viewer/shared-materials.js';

const params = new URLSearchParams(location.search), test = params.has('test');
const V = (...a) => new THREE.Vector3(...a);
const json = async (path) => (await fetch(new URL(path, import.meta.url))).json();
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
const camera = new THREE.PerspectiveCamera(58, 1, 0.25, 900), controls = new OrbitControls(camera, renderer.domElement);

const scene = new THREE.Scene(), hemi = new THREE.HemisphereLight(), sun = new THREE.DirectionalLight();
scene.background = new THREE.Color();
scene.fog = new THREE.Fog(0, QUALITY.desktop.fogNearM, QUALITY.desktop.fogFarM);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.04;
Object.assign(sun.shadow.camera, { near: 10, far: 700, left: -90, right: 90, top: 90, bottom: -90 });
scene.add(hemi, sun, sun.target);

const shared = await createSharedMaterials(renderer, { anisotropy }), loader = new GLTFLoader();
const card = await json('../data/iz.json');
const node = new THREE.Group(), clay = new THREE.MeshStandardMaterial({ color: 0xc6c8cb, roughness: 0.88 });
node.name = 'iz';
for (const lod of ['near', 'far']) {
  const file = new URL(`../glb/iz${lod === 'far' ? '-far' : ''}.glb`, import.meta.url).href;
  const model = shared.apply((await loader.loadAsync(file)).scene);
  model.traverse((o) => { if (o.isMesh) o.userData.own = o.material; });
  node.userData[lod] = model;
  node.add(model);
}
node.position.fromArray(card.worldPosition);
node.updateMatrixWorld(true);

const assetBase = new URL('/world/', location.href).href;
const fetchImpl = async (url, init) => {
  const response = await fetch(url, init);
  if (!String(url).endsWith('campus/manifest.json')) return response;
  const manifest = await response.json();
  manifest.replacements = [{ id: card.lod2Id, hideLod2Ids: [card.lod2Id], worldPosition: [0, 0, 0], rotationYRad: 0, detailedGlb: '', distantGlb: '', switchDistanceM: 150 }];
  return new Response(JSON.stringify(manifest), { headers: { 'content-type': 'application/json' } });
};
const world = await createWorldRuntimeWithExtras({ assetBase, manifestRel: 'campus/manifest.json', profile: 'desktop', maxAnisotropy: anisotropy }, { fetchImpl });
const vegetation = test ? null : await createVegetation(assetBase, world.heights, 'desktop');
world.addLayer(createRoadLayer(await loadCampusRoads(assetBase), world.heights));
if (vegetation) world.addLayer(vegetation.layer);
scene.add(world.root, node);

// Views in the building frame: u runs south along the building, v runs west. Eye height is above the ground unless the entry says 'abs'.
const A = (card.values.angleDeg.value * Math.PI) / 180;
const toWorld = (u, v) => [node.position.x + u * Math.cos(A) - v * Math.sin(A), node.position.z + u * Math.sin(A) + v * Math.cos(A)];
const lamps = [
  new THREE.PointLight(0xffcc98, 42, 15),
  new THREE.PointLight(0xffd9a8, 24, 11),
];
for (const [index, [u, d, y]] of [[-0.8, 9.5, 6.4], [-13, -2.2, 5.3]].entries()) {
  const [x, z] = toWorld(u, d);
  lamps[index].position.set(x, y, z);
  scene.add(lamps[index]);
}

const VIEWS = {};
for (const distance of [10, 30, 100]) {
  const close = distance < 30;
  const mid = distance === 30;
  const dy = close ? 1.8 : mid ? 3 : 7;
  const fov = close ? 86 : mid ? 68 : 40;
  const look = [26, 11, 7.7];
  const positions = {
    north: [[-4.71 - distance, 10, dy], close ? [2,10,8.5] : look],
    south: [[58.22 + distance, 10, dy], close ? [56,10,8] : look],
    east: [[26, -distance, dy], look],
    west: [[26, 27.59 + distance, dy], look],
  };
  for (const [side, [eye, target]] of Object.entries(positions)) {
    VIEWS[`${side}-${distance}`] = [`${side} ${distance} m`, eye, target, fov];
  }
}
VIEWS.bridge = ['Bridge and western slope', [-40, 35, 2.2], [-15, 17, 7], 54];
VIEWS.approach = ['Stair and entrance', [-22, -18, 1.8], [7, 7, 7.5], 63];
VIEWS.above = ['Above', [1, 10, 150, 'abs'], [1, 10, 5], 53];
VIEWS['above-ne'] = ['Above from the north-east', [-34, -42, 48, 'abs'], [24, 10, 6], 54];
const state = { mode: 'campus', time: 'day', view: 'north-30', lod: 'near', clay: 'off', trees: 'on', context: 'on' };
const bar = document.getElementById('bar'), hud = document.getElementById('hud');
let customCameraActive = false;

function resize() {
  if (customCameraActive) return;
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);

function light(focus, direction) {
  sun.target.position.copy(focus);
  sun.position.copy(focus).add(V(...direction).multiplyScalar(2.6));
  sun.target.updateMatrixWorld();
}

function apply(change = {}) {
  Object.assign(state, change);
  const t = TIMES[state.time];
  scene.background.set(t.background);
  scene.fog.color.set(t.fog);
  hemi.color.set(t.hemi[0]); hemi.groundColor.set(t.hemi[1]); hemi.intensity = t.hemi[2];
  sun.color.set(t.sun[0]); sun.intensity = t.sun[1];
  if (apply.time !== state.time) {
    shared.setTime(t);
    apply.time = state.time;
    for (const m of world.sharedMaterials()) { m.userData.day ??= m.emissiveIntensity; m.emissiveIntensity = m.userData.day * t.facades; }
  }
  for (const lod of ['near', 'far']) {
    node.userData[lod].visible = state.lod === lod;
    node.userData[lod].traverse((o) => { if (o.isMesh) o.material = state.clay === 'on' ? clay : o.userData.own; });
  }
  if (change.view || !apply.done) {
    const [, [u, v, h, abs], look, fov] = VIEWS[state.view], [x, z] = toWorld(u, v), [lx, lz] = toWorld(look[0], look[1]);
    camera.position.set(x, abs ? h : (world.heights.heightAt(x, z) ?? 0) + h, z);
    controls.target.set(lx, look[2], lz);
    camera.fov = fov;
    camera.up.set(0, 1, 0);
    controls.update();
    apply.done = true;
  }
  for (const lamp of lamps) lamp.visible = state.time === 'night' && state.clay === 'off';
  light(V(node.position.x, 5, node.position.z), t.sun[2]);
  buildBar();
  resize();
}

function buildBar() {
  const groups = [['Time', 'time', { day: 'Day', sunset: 'Sunset', night: 'Night' }], ['Model', 'lod', { near: 'Near', far: 'Far' }],
    ['Shading', 'clay', { off: 'Materials', on: 'Plain grey' }], ['Trees', 'trees', { on: 'On', off: 'Off' }], ['Campus buildings', 'context', { on: 'On', off: 'Off' }],
    ['View', 'view', Object.fromEntries(Object.entries(VIEWS).map(([k, x]) => [k, x[0]]))]];
  bar.replaceChildren(...groups.map(([title, key, options]) => {
    const g = document.createElement('div'), s = document.createElement('span');
    g.className = 'group'; s.textContent = title; g.append(s);
    for (const [value, label] of Object.entries(options)) {
      const b = document.createElement('button');
      b.textContent = label; b.setAttribute('aria-pressed', String(state[key] === value)); b.onclick = () => apply({ [key]: value });
      g.append(b);
    }
    return g;
  }));
}

function render() {
  world.update(controls.target.x, controls.target.z);
  world.root.traverse((o) => {
    if (o.isInstancedMesh) o.visible = state.trees === 'on';
    if (o.isMesh && /^c_\d+_\d+_(roofs|walls_.*)$/.test(o.name)) o.visible = state.context === 'on';
  });
  renderer.info.reset();
  renderer.render(scene, camera);
  hud.textContent = `${state.view} | ${state.time} | ${state.lod}\nwhole scene: ${renderer.info.render.triangles.toLocaleString()} triangles, ${renderer.info.render.calls} calls`;
}

function setFittedCamera(id, cam, width, height) {
  customCameraActive = true;
  apply({ time: 'day', lod: 'near', clay: cam.clay ?? 'off', trees: 'off' });
  renderer.setSize(width, height);
  camera.aspect = width / height;
  camera.fov = cam.fov;
  camera.position.set(...cam.eye).add(node.position);
  camera.rotation.order = 'YXZ';
  camera.rotation.set(cam.pitch, cam.yaw, cam.roll);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  controls.target.copy(node.position);
  light(V(node.position.x, 8, node.position.z), cam.sunDirection ?? TIMES.day.sun[2]);
}
function clearFittedCamera() { customCameraActive = false; camera.rotation.order = 'XYZ'; resize(); }

const campusNodes = { iz: node }, scenes = { campus: scene };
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

await world.ensureLoaded(node.position.x, node.position.z);
apply(Object.fromEntries([...params].filter(([k]) => k in state)));
if (params.has('bare')) document.body.classList.add('bare');
document.getElementById('status').remove();
if (test) render(); else renderer.setAnimationLoop(() => { controls.update(); render(); });
window.__v04gen = { THREE, renderer, camera, controls, scenes, world, state, apply, render, VIEWS, getStandardViewsFor: () => [], setFittedCamera, captureFittedFrame, clearFittedCamera, ready: true };
