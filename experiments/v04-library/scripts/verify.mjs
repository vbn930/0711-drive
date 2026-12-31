// Measures library.glb and library-far.glb in the real renderer and writes verify.json.
// Needs the page server: npx vite --config experiments/v04-library/vite.config.mjs
// Usage: node experiments/v04-library/scripts/verify.mjs
import fs from 'node:fs';
import { chromium } from '@playwright/test';
import { parseChunkBuildings } from '../../../src/world3d/chunkBuildingsCodec.ts';

const here = new URL('../', import.meta.url), problems = [];
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', m => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
page.on('pageerror', e => problems.push(e.message));
await page.goto('http://127.0.0.1:4192/experiments/v04-library/viewer/index.html?test&bare');
await page.waitForFunction(() => window.__v04lib?.ready, null, { timeout: 40000 });

const lod2 = parseChunkBuildings(fs.readFileSync(new URL('../../assets/world/campus/chunks/c_2030_21596/buildings.json', here)))
  .buildings.find(b => b.id === 'DEBW_5221000Qyf4');

const report = await page.evaluate(lod2 => {
  const { THREE: T, renderer, models, shared, scenes, world, campus } = window.__v04lib, gl = renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const out = { gpu: gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER), models: {} };
  const cam = (eye, look, near, fov = 58) => {
    const c = new T.PerspectiveCamera(fov, 1280 / 720, near, 2000);
    c.position.set(...eye); c.lookAt(...look); c.updateMatrixWorld(); return c;
  };
  for (const name of ['library', 'library-far']) {
    const model = models[name];
    const scene = new T.Scene(), copy = model.clone(); scene.add(copy);
    copy.traverse(o => { o.frustumCulled = false; });
    const box = new T.Box3().setFromObject(copy), mid = box.getCenter(new T.Vector3());
    renderer.shadowMap.enabled = false; renderer.info.reset();
    renderer.render(scene, cam([mid.x, 45, mid.z + 140], mid.toArray(), 1));
    const used = new Set(); let geometry = 0;
    copy.traverse(o => {
      if (!o.isMesh) return;
      for (const t of [o.material.map, o.material.emissiveMap]) if (t) used.add(t);
      for (const a of [...Object.values(o.geometry.attributes), o.geometry.index]) geometry += a.array.byteLength;
    });
    out.models[name] = {
      triangles: renderer.info.render.triangles,
      drawCalls: renderer.info.render.calls,
      geometryBytes: geometry,
      sharedTextures: used.size,
      sharedTextureBytes: Math.round([...used].reduce((s, t) => s + t.image.width * t.image.height * 16 / 3, 0)),
      ownTextureBytes: 0,
      east: [box.min.x, box.max.x],
      north: [-box.max.z, -box.min.z],
      height: [box.min.y, box.max.y],
    };
    renderer.shadowMap.enabled = true;
  }
  const toModel = campus.library.matrixWorld.clone().invert(), b = new T.Box3(), v = new T.Vector3();
  for (const s of lod2.surfaces) for (const ring of s.rings) for (let i = 0; i < ring.length; i += 3) {
    b.expandByPoint(v.set(ring[i] - 500, ring[i + 1], ring[i + 2] - 250).applyMatrix4(toModel));
  }
  out.libraryLod2 = { east: [b.min.x, b.max.x], north: [-b.max.z, -b.min.z], height: [b.min.y, b.max.y] };
  out.scene = {};
  for (const lod of ['near', 'far']) {
    window.__v04lib.apply({ mode: 'campus', time: 'day', view: 'north-30', lod, trees: 'on' });
    window.__v04lib.render();
    out.scene[`north-30 ${lod}, with shadow pass`] = { drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
  }
  return out;
}, lod2);

await browser.close();
for (const [name, r] of Object.entries(report.models)) {
  r.fileBytes = fs.statSync(new URL(`glb/${name}.glb`, here)).size;
  const far = name.endsWith('-far'), limit = far ? [1500, 2, Infinity] : [30000, 8, 2e6];
  r.withinBudget = r.triangles <= limit[0] && r.drawCalls <= limit[1] && r.fileBytes <= limit[2];
}
report.consoleProblems = problems;
const text = JSON.stringify(report, (k, v) => typeof v === 'number' && !Number.isInteger(v) ? +v.toFixed(3) : v, 1);
fs.writeFileSync(new URL('verify.json', here), text + '\n');
console.log(text);
