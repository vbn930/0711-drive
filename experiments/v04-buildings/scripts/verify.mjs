// Measures all four models in the real renderer and writes verify.json. Needs the page server:
//   npx vite --config experiments/v04-buildings/vite.config.mjs
// Usage: node experiments/v04-buildings/scripts/verify.mjs
import fs from 'node:fs';
import { chromium } from '@playwright/test';
import { parseChunkBuildings } from '../../../src/world3d/chunkBuildingsCodec.ts';

const here = new URL('../', import.meta.url), problems = [];
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', m => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
page.on('pageerror', e => problems.push(e.message));
await page.goto('http://127.0.0.1:4191/experiments/v04-buildings/viewer/index.html?test&bare');
await page.waitForFunction(() => window.__v04?.ready, null, { timeout: 40000 });
const lod2 = parseChunkBuildings(fs.readFileSync(new URL('../../assets/world/campus/chunks/c_2031_21596/buildings.json', here))).buildings.find(b => b.id === 'DEBW_5221000QfxH');
const report = await page.evaluate(lod2 => {
  const { THREE: T, renderer, models, shared, scenes, world, campus } = window.__v04, gl = renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info'), out = { gpu: gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER), models: {} };
  const cam = (eye, look, near, fov = 58) => { const c = new T.PerspectiveCamera(fov, 1280 / 720, near, 2000); c.position.set(...eye); c.lookAt(...look); c.updateMatrixWorld(); return c; };
  const pixels = (scene, camera) => { renderer.render(scene, camera); const p = new Uint8Array(1280 * 720 * 4); gl.readPixels(0, 0, 1280, 720, gl.RGBA, gl.UNSIGNED_BYTE, p); return p; };
  for (const [name, model] of Object.entries(models)) {
    const scene = new T.Scene(), copy = model.clone(); scene.add(copy);
    copy.traverse(o => { o.frustumCulled = false; });
    const box = new T.Box3().setFromObject(copy), size = box.getSize(new T.Vector3()), mid = box.getCenter(new T.Vector3());
    renderer.shadowMap.enabled = false; renderer.info.reset(); renderer.render(scene, cam([mid.x, 60, mid.z + 200], mid.toArray(), 1));
    const used = new Set(); let geometry = 0;
    copy.traverse(o => { if (!o.isMesh) return; for (const t of [o.material.map, o.material.emissiveMap]) if (t) used.add(t); for (const a of [...Object.values(o.geometry.attributes), o.geometry.index]) geometry += a.array.byteLength; });
    const r = out.models[name] = {
      triangles: renderer.info.render.triangles, drawCalls: renderer.info.render.calls, geometryBytes: geometry,
      sharedTextures: used.size, sharedTextureBytes: Math.round([...used].reduce((s, t) => s + t.image.width * t.image.height * 16 / 3, 0)), ownTextureBytes: 0,
      east: [box.min.x, box.max.x], north: [-box.max.z, -box.min.z], height: [box.min.y, box.max.y], zFighting: {},
    };
    // Flat colour per triangle group: near = 0.25 m (as in the game) and near = 5 m must give the same picture.
    let k = 0; const ids = new T.Scene(), flat = model.clone(); ids.background = new T.Color(0, 1, 0); ids.add(flat);
    flat.traverse(o => { if (o.isMesh) o.material = new T.ShaderMaterial({ uniforms: { c: { value: (k++ + 1) / 9 } }, vertexColors: true, vertexShader: 'varying float v;void main(){v=color.r;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}', fragmentShader: 'uniform float c;varying float v;void main(){gl_FragColor=vec4(1.,c,v,1.);}' }); });
    for (const d of [30, 100, 150, 200, 300, 400]) {
      const views = [[mid.x + d * 0.3, 8 + d / 8, box.max.z + d], [box.min.x - d, 8 + d / 8, mid.z + d * 0.3], [mid.x, 8 + d / 8, box.min.z - d]]; let bad = 0, all = 0;
      for (const eye of views) {
        const p = pixels(ids, cam(eye, mid.toArray(), 0.25, Math.max(20, 58 - d / 8))), q = pixels(ids, cam(eye, mid.toArray(), 5, Math.max(20, 58 - d / 8)));
        for (let i = 0; i < p.length; i += 4) if (q[i] > 250) { all++; if (p[i] > 250 && Math.abs(p[i + 1] - q[i + 1]) > 20) bad++; }
      }
      r.zFighting[`${d} m`] = +(100 * bad / all).toFixed(3);
    }
    renderer.shadowMap.enabled = true; void size;
  }
  // Informatik against its LoD2 body, in the model frame.
  const toModel = campus.informatik.matrixWorld.clone().invert(), b = new T.Box3(), v = new T.Vector3();
  for (const s of lod2.surfaces) for (const ring of s.rings) for (let i = 0; i < ring.length; i += 3) b.expandByPoint(v.set(ring[i] - 250, ring[i + 1], ring[i + 2] - 250).applyMatrix4(toModel));
  out.informatikLod2 = { east: [b.min.x, b.max.x], north: [-b.max.z, -b.min.z], height: [b.min.y, b.max.y] };
  // The hidden LoD2 bodies: a ray down through each building must meet the model, and no LoD2 roof.
  scenes.campus.updateMatrixWorld(true);
  const hit = (x, z) => new T.Raycaster(new T.Vector3(x, 200, z), new T.Vector3(0, -1, 0)).intersectObject(world.root, true).filter(h => !h.object.isInstancedMesh).map(h => +h.point.y.toFixed(1));
  out.lod2BodiesUnderModels = { informatik: hit(-160, -133), nwz2: hit(-393, -130) };
  out.shared = { textures: shared.textures.length, textureBytes: shared.library.totalGpuBytes, reflectionSkyBytes: shared.environmentBytes(), downloadBytes: shared.library.totalBytes };
  out.scene = {};
  for (const lod of ['near', 'far']) { window.__v04.apply({ mode: 'campus', time: 'day', view: 'north-30', lod, trees: 'on', ground: 'aerial', roof: 'made' }); window.__v04.render(); out.scene[`north-30 ${lod}, with shadow pass`] = { drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles }; }
  return out;
}, lod2);
await browser.close();
for (const [name, r] of Object.entries(report.models)) {
  r.fileBytes = fs.statSync(new URL(`${name.startsWith('nwz2') ? '../nwz-sculta' : '.'}/glb/${name}.glb`, here)).size;
  const far = name.endsWith('-far'), limit = far ? [1500, 2, Infinity] : [30000, 8, 2e6];
  r.withinBudget = r.triangles <= limit[0] && r.drawCalls <= limit[1] && r.fileBytes <= limit[2];
}
report.consoleProblems = problems;
const text = JSON.stringify(report, (k, v) => typeof v === 'number' && !Number.isInteger(v) ? +v.toFixed(3) : v, 1);
fs.writeFileSync(new URL('verify.json', here), text + '\n');
console.log(text);
