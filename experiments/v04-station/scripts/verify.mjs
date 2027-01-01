// Measures the station in the real renderer and looks for conflicts with the game's own content; writes verify.json.
// Needs the page server:  npx vite --config experiments/v04-buildings/vite.config.mjs
// Usage: node experiments/v04-station/scripts/verify.mjs
import fs from 'node:fs';
import { chromium } from '@playwright/test';
import { BARRIERS, COLLIDERS, FOOTPRINTS, OPENINGS, PLACED } from '../lib/layout.mjs';

const here = new URL('../', import.meta.url), problems = [];
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', m => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
page.on('pageerror', e => problems.push(e.message));
await page.goto('http://127.0.0.1:4191/experiments/v04-buildings/viewer/index.html?test&bare');
await page.waitForFunction(() => window.__v04?.ready, null, { timeout: 40000 });
const report = await page.evaluate(async ({ COLLIDERS, FOOTPRINTS, OPENINGS }) => {
  const v = window.__v04, { THREE: T, renderer, station, world, vegetation, shared } = v, gl = renderer.getContext(), out = { models: {} };
  const show = s => { v.apply({ mode: 'station', time: 'day', view: 'south-30', lod: 'near', ground: 'aerial', trees: 'on', openings: 'on', colliders: 'off', houses: 'lighter', ...s }); v.render(); v.render(); };
  const cam = (eye, look, near) => { const c = new T.PerspectiveCamera(50, 1280 / 720, near, 2000); c.position.set(...eye); c.lookAt(...look); c.updateMatrixWorld(); return c; };
  const pixels = (scene, camera) => { renderer.render(scene, camera); const p = new Uint8Array(1280 * 720 * 4); gl.readPixels(0, 0, 1280, 720, gl.RGBA, gl.UNSIGNED_BYTE, p); return p; };
  for (const [name, model] of Object.entries(station.models)) {
    const scene = new T.Scene(), copy = model.clone(), used = new Set(); let geometry = 0; scene.add(copy);
    copy.traverse(o => { o.frustumCulled = false; if (!o.isMesh) return; for (const t of [o.material.map, o.material.emissiveMap]) if (t) used.add(t); for (const a of [...Object.values(o.geometry.attributes), o.geometry.index]) geometry += a.array.byteLength; });
    const box = new T.Box3().setFromObject(copy), mid = box.getCenter(new T.Vector3()).toArray(), size = box.getSize(new T.Vector3()), far = size.length();
    renderer.shadowMap.enabled = false; renderer.info.reset(); renderer.render(scene, cam([mid[0], mid[1] + far, mid[2] + far], mid, 1));
    out.models[name] = { triangles: renderer.info.render.triangles, drawCalls: renderer.info.render.calls, geometryBytes: geometry, sharedTextures: used.size, sharedTextureBytes: Math.round([...used].reduce((s, t) => s + t.image.width * t.image.height * 16 / 3, 0)), ownTextureBytes: 0 };
    renderer.shadowMap.enabled = true;
  }
  // Surfaces lying on top of each other: the same picture with a near plane of 0.25 m (the game's) and 5 m must match.
  let k = 0; const ids = new T.Scene(); ids.background = new T.Color(0, 1, 0); const flat = station.models.plaza.clone(); ids.add(flat);
  flat.traverse(o => { if (o.isMesh) o.material = new T.ShaderMaterial({ side: o.material.side, uniforms: { c: { value: (k++ + 1) / 12 } }, vertexColors: true, vertexShader: 'varying float v;void main(){v=color.r;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}', fragmentShader: 'uniform float c;varying float v;void main(){gl_FragColor=vec4(1.,c,v,1.);}' }); });
  out.zFightingPercent = {};
  for (const d of [30, 60, 100, 150]) { let bad = 0, all = 0; for (const [x, z] of [[1, 0.2], [-0.2, 1], [-1, -0.3]]) { const p = pixels(ids, cam([x * d, 8 + d / 10, z * d], [0, 7, 0], 0.25)), q = pixels(ids, cam([x * d, 8 + d / 10, z * d], [0, 7, 0], 5)); for (let i = 0; i < p.length; i += 4) if (q[i] > 250) { all++; if (Math.abs(p[i + 1] - q[i + 1]) > 15) bad++; } } out.zFightingPercent[`${d} m`] = +(100 * bad / all).toFixed(3); }
  // Whole scene, with and without the station.
  out.scene = {};
  for (const [label, s, visible] of [['without station', { openings: 'off' }, false], ['near', {}, true], ['far', { lod: 'far' }, true]]) { show(s); station.root.visible = visible; v.render(); out.scene[`${label}, with shadow pass`] = { drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles }; } station.root.visible = true;
  // The opening: rays straight down through the uncut and the cut ground.
  const inside = ring => { const c = [0, 1].map(j => ring.reduce((a, p) => a + p[j], 0) / ring.length); return ring.flatMap(p => [0.2, 0.6, 0.95].map(t => c.map((q, j) => q + (p[j] - q) * t))); };
  const down = (p, pattern) => { const meshes = []; world.root.traverse(o => { if (o.isMesh && pattern.test(o.name)) meshes.push(o); }); return new T.Raycaster(new T.Vector3(p[0], 200, p[1]), new T.Vector3(0, -1, 0)).intersectObjects(meshes, false).length; };
  world.root.updateMatrixWorld(true); out.opening = {};
  for (const openings of ['off', 'on']) { show({ openings }); world.root.updateMatrixWorld(true); out.opening[openings] = Object.fromEntries(OPENINGS.map(o => { const ps = inside(o.ring); return [o.id, `${ps.filter(p => down(p, /_terrain$/)).length} of ${ps.length} rays meet ground`]; })); }
  out.cut = station.report;
  // Conflicts with what the game already has there.
  const pits = FOOTPRINTS.map(f => ({ id: f.id, r: f.rings[0] })), inPit = (r, x, z) => { let c = false; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) if (r[i + 1] > z !== r[j + 1] > z && x < r[i] + (r[j] - r[i]) * (z - r[i + 1]) / (r[j + 1] - r[i + 1])) c = !c; return c; };
  const spots = c => c.shape === 'circle' ? [[c.x, c.z]] : Array.from({ length: 9 }, (_, i) => [c.ax + (c.bx - c.ax) * i / 8, c.az + (c.bz - c.az) * i / 8]);
  const all = [...world.colliders, ...vegetation.colliders];
  out.conflicts = { treesInsideOpenings: all.filter(c => c.kind === 'tree' && pits.some(p => inPit(p.r, c.x, c.z))).map(c => [c.sourceId, +c.x.toFixed(1), +c.z.toFixed(1)]), wallsInsideOpenings: [...new Set(all.filter(c => c.kind !== 'tree' && spots(c).some(q => pits.some(p => inPit(p.r, ...q)))).map(c => c.sourceId))] };
  const dist = (c, x, z) => { if (c.shape === 'circle') return Math.hypot(x - c.x, z - c.z) - c.radius; const dx = c.bx - c.ax, dz = c.bz - c.az, t = Math.max(0, Math.min(1, ((x - c.ax) * dx + (z - c.az) * dz) / (dx * dx + dz * dz || 1))); return Math.hypot(x - c.ax - t * dx, z - c.az - t * dz); };
  out.conflicts.treesOnStationParts = all.filter(c => c.kind === 'tree').flatMap(c => { const near = COLLIDERS.filter(k => dist(k, c.x, c.z) < c.radius + 0.3); return near.length ? [[c.sourceId, near[0].sourceId]] : []; });
  out.conflicts.stationPartsOnAsphalt = [...new Set(COLLIDERS.filter(c => spots(c).some(p => down(p, /^road-asphalt/))).map(c => c.sourceId))];
  out.conflicts.stationPartsInsideGameHouses = [...new Set(COLLIDERS.filter(c => spots(c).some(([x, z]) => world.footprints.some(f => inPit(f.rings[0], x, z)))).map(c => c.sourceId))];
  out.shared = { textures: shared.textures.length, textureBytes: shared.library.totalGpuBytes, downloadBytes: shared.library.totalBytes };
  return out;
}, { COLLIDERS, FOOTPRINTS, OPENINGS });
// What the station adds in each quality profile of the game: the largest difference over the views. Mobile has no shadow pass.
report.profiles = {};
for (const profile of ['desktop', 'mobile']) {
  await page.goto(`http://127.0.0.1:4191/experiments/v04-buildings/viewer/index.html?test&bare&profile=${profile}`);
  await page.waitForFunction(() => window.__v04?.ready, null, { timeout: 40000 });
  report.profiles[profile] = await page.evaluate(async () => {
    const v = window.__v04, out = {}, count = () => { v.render(); const r = v.renderer.info.render; return [r.calls, r.triangles]; };
    for (const lod of ['near', 'far']) {
      const worst = { stationDrawCalls: 0, stationTriangles: 0, sceneDrawCalls: 0, sceneTriangles: 0 };
      for (const view of ['south-30', 'photo-n', 'photo-se', 'above', 'stop-south-10', 'stop-west-10', 'loop-2', 'exit-a-10', 'exit-b-10']) {
        v.apply({ mode: 'station', time: 'day', view, lod, trees: 'on', openings: 'on' }); await v.world.ensureLoaded(v.controls.target.x, v.controls.target.z); v.render();
        const [c, t] = count(); v.station.root.visible = false; const [c0, t0] = count(); v.station.root.visible = true;
        for (const [k, n] of Object.entries({ stationDrawCalls: c - c0, stationTriangles: t - t0, sceneDrawCalls: c, sceneTriangles: t })) worst[k] = Math.max(worst[k], n);
      }
      out[lod] = worst;
    }
    return out;
  });
}
await browser.close();
const limits = { plaza: [30000, 8, 2e6], 'plaza-far': [1500, 2, 2e6] };
for (const [name, r] of Object.entries(report.models)) { r.fileBytes = fs.statSync(new URL(`glb/${name}.glb`, here)).size; r.copies = PLACED.filter(p => p.model === name).length || 1; const l = limits[name] ?? [3000, 8, 2e6]; r.withinBudget = r.triangles <= l[0] && r.drawCalls <= l[1] && r.fileBytes <= l[2]; }
report.colliders = { segments: COLLIDERS.filter(c => c.shape === 'segment').length, circles: COLLIDERS.filter(c => c.shape === 'circle').length, groundShapes: FOOTPRINTS.length, barrierLines: BARRIERS.length };
report.consoleProblems = problems;
const text = JSON.stringify(report, null, 1);
fs.writeFileSync(new URL('verify.json', here), text + '\n'); console.log(text);
