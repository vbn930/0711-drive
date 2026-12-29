// Shows one configured building (?b=<id>) on the real campus among its LoD2 neighbours.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createWorldRuntimeWithExtras } from '../../../src/world3d/index.ts';
import { createRoadLayer, createVegetation, loadCampusRoads } from '../../../src/layers/index.ts';
import { QUALITY } from '../../../src/contracts/app.ts';
import { createSharedMaterials } from '../../../experiments/v04-buildings/viewer/shared-materials.js';
import { standardViews, turn } from '../lib/views.js';

const params = new URLSearchParams(location.search), test = params.has('test'), RAD = Math.PI / 180;
const V = (...a) => new THREE.Vector3(...a), status = document.getElementById('status');
addEventListener('error', (e) => { status.textContent = e.message; });
addEventListener('unhandledrejection', (e) => { status.textContent = e.reason?.message ?? String(e.reason); });

const configs = await (await fetch('/kit/buildings.json')).json();
const id = params.get('b') ?? Object.keys(configs)[0], config = configs[id];
if (!config) throw new Error(`No building "${id}"`);
document.title = `${config.name}, building kit`;

// Light of the shared material page (experiments/v04-buildings). One set for every building, so pictures can be compared.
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
scene.add(hemi, sun, sun.target);

const shared = await createSharedMaterials(renderer, { anisotropy }), loader = new GLTFLoader(), ownMaterial = new WeakMap();
const clay = new THREE.MeshStandardMaterial({ color: 0xc6c8cb, roughness: 0.88 });
async function building(c) {
  const node = new THREE.Group();
  node.name = c.id;
  await Promise.all(['near', 'far'].map(async (lod) => {
    const model = shared.apply((await loader.loadAsync(`/kit/model/${c.id}/${lod}.glb`)).scene);
    let drawable = false;
    model.traverseVisible((o) => { if (o.isMesh) { ownMaterial.set(o, o.material); if ((o.geometry?.attributes.position?.count ?? 0) >= 3 && (o.geometry.index?.count ?? o.geometry.attributes.position.count) >= 3 && (Array.isArray(o.material) ? o.material.some(mat => mat.visible) : o.material?.visible)) drawable = true; } });
    if (!drawable) throw new Error(`${c.id} ${lod}: no visible drawable mesh`);
    node.userData[lod] = model;
  }));
  node.add(node.userData.near, node.userData.far);
  node.position.fromArray(c.position);
  node.rotation.y = c.rotationDeg * RAD;
  node.updateMatrixWorld(true);
  return node;
}
const missingNeighbours = config.with.filter((name) => !configs[name]);
if (missingNeighbours.length) throw new Error(`Missing companion models: ${missingNeighbours.join(', ')}`);
const shown = [config, ...config.with.map((name) => configs[name])];
const [node, ...others] = await Promise.all(shown.map(building));

const assetBase = new URL('/world/', location.href).href;
const fetchImpl = async (url, init) => {
  const response = await fetch(url, init);
  if (!String(url).endsWith('campus/manifest.json')) return response;
  const manifest = await response.json();
  manifest.replacements = shown.map((c) => ({ id: c.id, hideLod2Ids: c.lod2, worldPosition: c.position, rotationYRad: c.rotationDeg * RAD, detailedGlb: '', distantGlb: '', switchDistanceM: 150 }));
  return new Response(JSON.stringify(manifest), { headers: { 'content-type': 'application/json' } });
};
const world = await createWorldRuntimeWithExtras({ assetBase, manifestRel: 'campus/manifest.json', profile: 'desktop', maxAnisotropy: anisotropy }, { fetchImpl });
world.addLayer(createRoadLayer(await loadCampusRoads(assetBase), world.heights));
if (!test) world.addLayer((await createVegetation(assetBase, world.heights, 'desktop')).layer);
scene.add(world.root, node, ...others);

/** Building axes to the game world. */
const place = (p) => { const [x, y, z] = turn(p, config.axesDeg); return V(x + config.position[0], y, z + config.position[2]); };
const VIEWS = standardViews(config.box, config.axesDeg, config.views);
const centre = place(config.box.min.map((v, i) => (v + config.box.max[i]) / 2));
const reach = Math.max(90, Math.hypot(config.box.max[0] - config.box.min[0], config.box.max[2] - config.box.min[2]) / 2 + 25);
Object.assign(sun.shadow.camera, { near: 10, far: 700, left: -reach, right: reach, top: reach, bottom: -reach });
sun.shadow.normalBias = 0.04 * Math.max(1, reach / 90);

// Lights and glow that a building brings along. They exist only here until the game has them too.
const lamps = (config.lamps ?? []).map((l) => { const lamp = new THREE.PointLight(l.color, l.intensity, l.distance); lamp.position.copy(place(l.at)); scene.add(lamp); return lamp; });
if (config.glow) {
  const m = shared.materials.get(config.glow.material);
  m.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance *= vColor.rgb;'); };
  m.customProgramCacheKey = () => 'kit-glow';
  m.emissive.set(config.glow.color);
}

const state = { time: 'day', view: Object.keys(VIEWS)[1], lod: 'near', clay: 'off', trees: 'off', neighbours: 'auto' };
const bar = document.getElementById('bar'), hud = document.getElementById('hud');
let fitted = false, hideNeighbours = false;
const isNeighbour = (o) => o.isMesh && /^c_\d+_\d+_(roofs|walls_.*)$/.test(o.name);

/** True when neighbours cover more than a third of the building box, or the camera stands inside one. */
function covered() {
  const { min, max } = config.box, eye = camera.position, ray = new THREE.Raycaster(), meshes = [...others], own = new THREE.Box3();
  for (const p of [min, max, [min[0], min[1], max[2]], [max[0], max[1], min[2]]]) own.expandByPoint(place(p));
  world.root.traverse((o) => { if (isNeighbour(o)) meshes.push(o); });
  let hidden = 0, count = 0;
  for (const u of [0.1, 0.5, 0.9]) for (const w of [0.1, 0.5, 0.9]) for (const h of [0.35, 0.65, 0.95]) {
    const to = place([min[0] + u * (max[0] - min[0]), min[1] + h * (max[1] - min[1]), min[2] + w * (max[2] - min[2])]), way = to.clone().sub(eye), length = way.length();
    ray.set(eye, way.normalize());
    const enter = own.containsPoint(eye) ? 0 : ray.ray.intersectBox(own, V())?.distanceTo(eye) ?? length;
    ray.far = Math.max(0, enter - 0.5); count++;
    if (ray.far > 0 && ray.intersectObjects(meshes, true).length) hidden++;
  }
  return hidden > count / 3;
}

function resize() {
  if (fitted) return;
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
function light(direction) {
  sun.target.position.set(centre.x, 5, centre.z);
  sun.position.copy(sun.target.position).add(V(...direction).multiplyScalar(2.6));
  sun.target.updateMatrixWorld();
}
function aim() {
  const { eye, look, fov, ground, roll = 0, fog, sun: direction } = VIEWS[state.view], p = place(eye);
  if (ground) p.y += world.heights.heightAt(p.x, p.z) ?? 0;
  camera.rotation.order = 'XYZ';
  camera.position.copy(p);
  controls.target.copy(place(look));
  camera.fov = fov;
  controls.update();
  if (roll) camera.rotateZ(roll);
  [scene.fog.near, scene.fog.far] = fog ?? [QUALITY.desktop.fogNearM, QUALITY.desktop.fogFarM];
  light(state.time === 'day' && direction ? direction : TIMES[state.time].sun[2]);
}

function apply(change = {}) {
  Object.assign(state, change);
  const t = TIMES[state.time];
  scene.background.set(t.background); scene.fog.color.set(t.fog);
  hemi.color.set(t.hemi[0]); hemi.groundColor.set(t.hemi[1]); hemi.intensity = t.hemi[2];
  sun.color.set(t.sun[0]); sun.intensity = t.sun[1];
  if (apply.time !== state.time) {
    shared.setTime(t); apply.time = state.time;
    for (const m of world.sharedMaterials()) { m.userData.day ??= m.emissiveIntensity; m.emissiveIntensity = m.userData.day * t.facades; }
    if (config.glow) shared.materials.get(config.glow.material).emissiveIntensity = config.glow[state.time] ?? 0;
  }
  for (const lamp of lamps) lamp.visible = state.time === 'night' && state.clay === 'off';
  for (const n of [node, ...others]) for (const lod of ['near', 'far']) {
    n.userData[lod].visible = state.lod === lod;
    n.userData[lod].traverse((o) => { if (o.isMesh) o.material = state.clay === 'on' && n === node ? clay : ownMaterial.get(o); });
  }
  if (change.view || change.time || !apply.done) { aim(); apply.done = true; }
  buildBar();
  resize();
}
function buildBar() {
  const groups = [['Building', 'b', Object.fromEntries(Object.values(configs).map((c) => [c.id, c.name]))], ['Time', 'time', { day: 'Day', sunset: 'Sunset', night: 'Night' }], ['Model', 'lod', { near: 'Near', far: 'Far' }],
    ['Shading', 'clay', { off: 'Materials', on: 'Plain grey' }], ['Trees', 'trees', { on: 'On', off: 'Off' }], ['Neighbours', 'neighbours', { auto: 'Hide when in the way', on: 'On', off: 'Off' }],
    ['View', 'view', Object.fromEntries(Object.keys(VIEWS).map((k) => [k, k]))]];
  bar.replaceChildren(...groups.map(([title, key, options]) => {
    const g = document.createElement('div'), s = document.createElement('span');
    g.className = 'group'; s.textContent = title; g.append(s);
    for (const [value, label] of Object.entries(options)) {
      const b = document.createElement('button');
      b.textContent = label; b.setAttribute('aria-pressed', String((key === 'b' ? id : state[key]) === value));
      b.onclick = () => (key === 'b' ? location.assign(`?b=${value}`) : show({ [key]: value }));
      g.append(b);
    }
    return g;
  }));
}
function render() {
  world.update(controls.target.x, controls.target.z);
  world.root.traverse((o) => { if (o.isInstancedMesh) o.visible = state.trees === 'on'; else if (isNeighbour(o)) o.visible = !hideNeighbours; });
  for (const n of others) n.visible = !hideNeighbours;
  renderer.info.reset();
  renderer.render(scene, camera);
  hud.textContent = `${state.view} | ${state.time} | ${state.lod}${hideNeighbours ? ' | neighbours hidden' : ''}\nwhole scene: ${renderer.info.render.triangles.toLocaleString('en')} triangles, ${renderer.info.render.calls} calls\nthis camera: ${cameraText()}`;
}
/** Sets a state, waits for the ground and decides about the neighbours. */
/** The camera as it stands now, to copy into "views" of the config. */
function cameraText() {
  const inAxes = (p) => turn([p.x - config.position[0], p.y, p.z - config.position[2]], -config.axesDeg).map((v) => +v.toFixed(2));
  return `{ "eye": ${JSON.stringify(inAxes(camera.position))}, "look": ${JSON.stringify(inAxes(controls.target))}, "fov": ${+camera.fov.toFixed(1)} }`;
}
async function show(change = {}) {
  apply(change);
  await world.ensureLoaded(controls.target.x, controls.target.z);
  if (change.view || !apply.placed) { aim(); apply.placed = true; }
  const wish = VIEWS[state.view].neighbours;
  hideNeighbours = state.neighbours === 'off' || (state.neighbours === 'auto' && (wish === undefined ? covered() : !wish));
  render(); render();
  const ground = world.heights.heightAt(camera.position.x, camera.position.z);
  return { neighbours: !hideNeighbours, cameraAboveGround: ground == null ? null : +(camera.position.y - ground).toFixed(2), triangles: renderer.info.render.triangles, drawCalls: renderer.info.render.calls };
}
/** Near model on the left and far model on the right, both at full size. */
function pairPicture(quality) {
  const c = document.createElement('canvas'), g = c.getContext('2d'), { width, height } = renderer.domElement;
  c.width = width * 2; c.height = height;
  for (const [i, lod] of ['near', 'far'].entries()) { apply({ lod }); render(); g.drawImage(renderer.domElement, i * width, 0); }
  apply({ lod: 'near' });
  return c.toDataURL('image/jpeg', quality).split(',')[1];
}

/** What the renderer really draws for one model, alone and without shadows. */
function measure(lod) {
  const alone = new THREE.Scene(), copy = node.userData[lod].clone(), used = new Set(), box = new THREE.Box3().setFromObject(copy), mid = box.getCenter(V()), cam = new THREE.PerspectiveCamera(50, 1, 0.1, 3000);
  copy.visible = true;
  let geometryBytes = 0;
  copy.traverse((o) => {
    o.frustumCulled = false;
    if (!o.isMesh) return;
    for (const t of [o.material.map, o.material.emissiveMap]) if (t) used.add(t);
    for (const a of [...Object.values(o.geometry.attributes), o.geometry.index]) geometryBytes += a.array.byteLength;
  });
  alone.add(copy);
  cam.position.set(mid.x, mid.y + 100, mid.z + 300); cam.lookAt(mid);
  renderer.shadowMap.enabled = false; renderer.info.reset(); renderer.render(alone, cam); renderer.shadowMap.enabled = true;
  const ownTextures = [...used].filter((t) => !shared.textures.includes(t)).length;
  return { triangles: renderer.info.render.triangles, drawCalls: renderer.info.render.calls, geometryBytes, textures: used.size, ownTextures, textureBytes: Math.round([...used].reduce((s, t) => s + (t.image.width * t.image.height * 16) / 3, 0)) };
}

/** Camera of a photo: eye as offset from the building position in world axes, angles in radians. */
async function setFittedCamera(cam, width, height, grey = false) {
  fitted = true;
  apply({ time: 'day', lod: 'near', clay: grey ? 'on' : 'off', trees: 'off' });
  hideNeighbours = cam.neighbours === false;
  renderer.setSize(width, height);
  camera.aspect = width / height;
  camera.fov = cam.fov;
  camera.position.set(cam.eye[0] + config.position[0], cam.eye[1], cam.eye[2] + config.position[2]);
  if (cam.look) { camera.up.set(0, 1, 0); camera.lookAt(cam.look[0] + config.position[0], cam.look[1], cam.look[2] + config.position[2]); camera.rotateZ(cam.roll ?? 0); }
  else { camera.rotation.order = 'YXZ'; camera.rotation.set(cam.pitch, cam.yaw, cam.roll); }
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  controls.target.copy(centre);
  [scene.fog.near, scene.fog.far] = cam.fog ?? [QUALITY.desktop.fogNearM, QUALITY.desktop.fogFarM];
  light(cam.sunDirection ?? TIMES.day.sun[2]);
  await world.ensureLoaded(centre.x, centre.z);
  render(); render();
  const ground = world.heights.heightAt(camera.position.x, camera.position.z);
  return { clearance: ground == null ? null : camera.position.y - ground };
}
/** The frame as PNG, and where the marked points really land in it: they are drawn with the same camera and read back. */
function captureFittedFrame(points) {
  const canvas = renderer.domElement, { width, height } = canvas;
  if (!fitted || points.length > 255) throw new Error('Invalid fitted frame');
  render();
  const image = canvas.toDataURL('image/png').split(',')[1];
  const geometry = new THREE.BufferGeometry().setFromPoints(points.map((p) => V(p[0] + config.position[0], p[1], p[2] + config.position[2])));
  geometry.setAttribute('marker', new THREE.Float32BufferAttribute(points.map((_, i) => (i + 1) / 255), 1));
  const material = new THREE.ShaderMaterial({
    vertexShader: 'attribute float marker; varying float id; void main() { id = marker; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = 5.0; }',
    fragmentShader: 'varying float id; void main() { gl_FragColor = vec4(id, 1.0, 0.0, 1.0); }',
  });
  const markers = new THREE.Scene(), readback = Object.assign(document.createElement('canvas'), { width, height }), ctx = readback.getContext('2d');
  markers.background = new THREE.Color(0);
  markers.add(new THREE.Points(geometry, material));
  renderer.render(markers, camera);
  ctx.drawImage(canvas, 0, 0);
  const { data } = ctx.getImageData(0, 0, width, height), boxes = points.map(() => [Infinity, Infinity, -Infinity, -Infinity]);
  for (let i = 0; i < width * height; i++) {
    const b = boxes[data[i * 4] - 1];
    if (!b || data[i * 4 + 1] !== 255) continue;
    const x = (i % width) + 0.5, y = Math.floor(i / width) + 0.5;
    b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
  }
  geometry.dispose(); material.dispose();
  return { image, width, height, pixels: boxes.map(([x0, y0, x1, y1]) => (Number.isFinite(x0) ? [(x0 + x1) / 2, (y0 + y1) / 2] : null)) };
}
function clearFittedCamera() { fitted = false; resize(); }

if (params.has('bare')) document.body.classList.add('bare');
await show(Object.fromEntries([...params].filter(([k, v]) => k in state && (k !== 'view' || VIEWS[v]))));
status.remove();
if (!test) renderer.setAnimationLoop(() => { controls.update(); render(); });
const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
window.__kit = { views: VIEWS, show, measure, pairPicture, setFittedCamera, captureFittedFrame, clearFittedCamera, gpu: gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER), ready: true };
