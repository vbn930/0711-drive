// Looks for places where the sky shows through the ground opening: bright background, cameras looking down from many sides.
// Needs the page server (see README). Fails when a view shows more than LIMIT such pixels of 600 x 400.
import { chromium } from '@playwright/test';
import { EXITS, PLAZA } from '../lib/layout.mjs';

const LIMIT = 10, inside = e => [e.x + e.dir[0] * 5, e.z + e.dir[1] * 5];
// name, middle, [distance, height] of the cameras; the far plaza is only shown from a distance, so its near ring is left out
const SPOTS = [['plaza', [PLAZA.x, PLAZA.z], [[34, 27], [22, 30], [45, 20], [17, 5.5]]], ['exit-a', inside(EXITS.a), [[12, 9], [7, 6]]], ['exit-b', inside(EXITS.b), [[12, 9], [7, 6]]]];
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
await page.goto('http://127.0.0.1:4191/experiments/v04-buildings/viewer/index.html?test&bare');
await page.waitForFunction(() => window.__v04?.ready, null, { timeout: 40000 });
const views = await page.evaluate(async spots => {
  const v = window.__v04, T = v.THREE, out = [], canvas = document.createElement('canvas'); canvas.width = 600; canvas.height = 400;
  const paper = canvas.getContext('2d', { willReadFrequently: true });
  v.apply({ mode: 'station', view: 'above', time: 'day', trees: 'off', openings: 'on' });
  await v.world.ensureLoaded(v.controls.target.x, v.controls.target.z); v.render();
  const scene = v.world.root.parent;
  for (const lod of ['near', 'far']) for (const [name, [x, z], rings] of spots) for (const [r, h] of rings) for (let az = 0; az < 360; az += 15) {
    if (lod === 'far' && r === 17) continue;
    v.apply({ lod }); scene.fog.near = 1e6; scene.fog.far = 2e6; scene.background = new T.Color(0xff00ff); v.renderer.toneMapping = T.NoToneMapping;
    const c = v.camera, a = az * Math.PI / 180; c.position.set(x + r * Math.sin(a), 5 + h, z - r * Math.cos(a)); c.lookAt(x, 3, z); c.fov = 38; c.aspect = 1.5; c.updateProjectionMatrix();
    v.renderer.render(scene, c); paper.drawImage(v.renderer.domElement, 0, 0, 600, 400);
    const d = paper.getImageData(0, 0, 600, 400).data; let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 60 && d[i + 2] > 200) n++;
    out.push({ lod, name, r, h, az, n });
  }
  return out;
}, SPOTS);
await browser.close();
for (const q of views.filter(q => q.n)) console.log(`${q.lod} ${q.name}, ${q.r} m away, ${q.h} m up, azimuth ${q.az}: ${q.n} pixels`);
const bad = views.filter(q => q.n > LIMIT);
console.log(`${views.length} views, ${bad.length} with more than ${LIMIT} see-through pixels, worst ${Math.max(...views.map(q => q.n))}`);
process.exitCode = bad.length ? 1 : 0;
