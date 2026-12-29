// Runs browser shipping benchmarks (GLB vs Web Worker) and captures comparison & plain-grey shape screenshots.
// Usage: node experiments/v04-generator/scripts/verify-and-shots.mjs <screenshot-dir>
// Requires Vite server running: npx.cmd vite --config experiments/v04-generator/vite.config.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const [outDir] = process.argv.slice(2);
if (!outDir) throw new Error('Usage: node verify-and-shots.mjs <screenshot-dir>');
fs.mkdirSync(outDir, { recursive: true });

const here = fileURLToPath(new URL('..', import.meta.url));
const problems = [];
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
page.on('console', (m) => {
  if (['error', 'warning'].includes(m.type())) problems.push(`${m.type()}: ${m.text()}`);
});
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));

await page.goto('http://127.0.0.1:4192/experiments/v04-generator/viewer/index.html?test&bare');
await page.waitForFunction(() => window.__v04gen?.ready, null, { timeout: 45000 });

// 1. Run shipping benchmark (5 iterations per building for GLB vs Worker)
const benchmark = await page.evaluate(async () => {
  const gl = window.__v04gen.renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  const shipping = await window.__v04gen.benchmarkShipping(5);
  return { gpu, shipping };
});

// 2. Capture required comparison shots + plain grey shape views
const shots = [
  // Informatik: Hand-made vs Generated side-by-side & 10 m entrance comparison
  ['informatik-compare-30m-day', { mode: 'compare', time: 'day', view: 'both-30', lod: 'near', clay: 'off' }],
  ['informatik-compare-30m-sunset', { mode: 'compare', time: 'sunset', view: 'both-30', lod: 'near', clay: 'off' }],
  ['informatik-compare-30m-night', { mode: 'compare', time: 'night', view: 'both-30', lod: 'near', clay: 'off' }],
  ['informatik-compare-100m-near-day', { mode: 'compare', time: 'day', view: 'both-100', lod: 'near', clay: 'off' }],
  ['informatik-compare-100m-far-day', { mode: 'compare', time: 'day', view: 'both-100', lod: 'far', clay: 'off' }],
  ['informatik-compare-above-day', { mode: 'compare', time: 'day', view: 'above', lod: 'near', clay: 'off' }],
  ['informatik-handmade-10m-day', { mode: 'compare', time: 'day', view: 'hand-10', lod: 'near', clay: 'off' }],
  ['informatik-generated-10m-day', { mode: 'compare', time: 'day', view: 'gen-10', lod: 'near', clay: 'off' }],
  // Campus Informatik: Generated vs Hand-made from 2006 photo angle & 30 m
  ['campus-informatik-gen-photo2006', { mode: 'campus', time: 'day', view: 'info-photo-2006', lod: 'near', infoSource: 'generated', trees: 'off', clay: 'off' }],
  ['campus-informatik-hand-photo2006', { mode: 'campus', time: 'day', view: 'info-photo-2006', lod: 'near', infoSource: 'handmade', trees: 'off', clay: 'off' }],
  ['campus-informatik-gen-30m-day', { mode: 'campus', time: 'day', view: 'info-n30', lod: 'near', infoSource: 'generated', trees: 'off', clay: 'off' }],
  ['campus-informatik-hand-30m-day', { mode: 'campus', time: 'day', view: 'info-n30', lod: 'near', infoSource: 'handmade', trees: 'off', clay: 'off' }],
  ['campus-informatik-gen-corner-day', { mode: 'campus', time: 'day', view: 'info-corner', lod: 'near', infoSource: 'generated', trees: 'off', clay: 'off' }],
  ['campus-informatik-gen-30m-night', { mode: 'campus', time: 'night', view: 'info-n30', lod: 'near', infoSource: 'generated', trees: 'off', clay: 'off' }],
  // ETI II on campus (10 m entrance, 30 m SE IKR framing, sunset, night, far, above, plain grey shape!)
  ['campus-eti2-10m-day', { mode: 'campus', time: 'day', view: 'eti-10', lod: 'near', trees: 'off', clay: 'off' }],
  ['campus-eti2-30m-day', { mode: 'campus', time: 'day', view: 'eti-30', lod: 'near', trees: 'off', clay: 'off' }],
  ['campus-eti2-30m-grey-shape', { mode: 'campus', time: 'day', view: 'eti-30', lod: 'near', trees: 'off', clay: 'on' }],
  ['campus-eti2-30m-sunset', { mode: 'campus', time: 'sunset', view: 'eti-30', lod: 'near', trees: 'off', clay: 'off' }],
  ['campus-eti2-30m-night', { mode: 'campus', time: 'night', view: 'eti-30', lod: 'near', trees: 'off', clay: 'off' }],
  ['campus-eti2-100m-far-day', { mode: 'campus', time: 'day', view: 'eti-100', lod: 'far', trees: 'off', clay: 'off' }],
  ['campus-eti2-above-day', { mode: 'campus', time: 'day', view: 'eti-above', lod: 'near', trees: 'off', clay: 'off' }],
  ['campus-eti2-above-grey-shape', { mode: 'campus', time: 'day', view: 'eti-above', lod: 'near', trees: 'off', clay: 'on' }],
  // Allmandring 26E on campus (10 m, 30 m VSSW framing, grey shape, sunset, night, slope, far, above)
  ['campus-a26e-10m-day', { mode: 'campus', time: 'day', view: 'a26-10', lod: 'near', trees: 'off', clay: 'off' }],
  ['campus-a26e-30m-day', { mode: 'campus', time: 'day', view: 'a26-30', lod: 'near', trees: 'off', clay: 'off' }],
  ['campus-a26e-30m-grey-shape', { mode: 'campus', time: 'day', view: 'a26-30', lod: 'near', trees: 'off', clay: 'on' }],
  ['campus-a26e-30m-sunset', { mode: 'campus', time: 'sunset', view: 'a26-30', lod: 'near', trees: 'off', clay: 'off' }],
  ['campus-a26e-30m-night', { mode: 'campus', time: 'night', view: 'a26-30', lod: 'near', trees: 'off', clay: 'off' }],
  ['campus-a26e-slope-day', { mode: 'campus', time: 'day', view: 'a26-slope', lod: 'near', trees: 'off', clay: 'off' }],
  ['campus-a26e-100m-far-day', { mode: 'campus', time: 'day', view: 'a26-100', lod: 'far', trees: 'off', clay: 'off' }],
  ['campus-a26e-above-day', { mode: 'campus', time: 'day', view: 'a26-above', lod: 'near', trees: 'off', clay: 'off' }],
  // Big Shape Overhang-on-columns test building (materials + plain grey shape + far silhouette)
  ['overhang-test-10m-day', { mode: 'row', time: 'day', view: 'row-10-overhang', lod: 'near', clay: 'off' }],
  ['overhang-test-30m-grey-shape', { mode: 'row', time: 'day', view: 'row-30-overhang', lod: 'near', clay: 'on' }],
  ['overhang-test-30m-far', { mode: 'row', time: 'day', view: 'row-30-overhang', lod: 'far', clay: 'off' }],
  // Row overview of all 4 generated buildings
  ['row-all4-100m-day', { mode: 'row', time: 'day', view: 'row-100-all', lod: 'near', clay: 'off' }],
];

for (const [name, s] of shots) {
  await page.evaluate(async (st) => {
    const v = window.__v04gen;
    v.apply(st);
    if (st.mode === 'campus') {
      await v.world.ensureLoaded(v.controls.target.x, v.controls.target.z);
    }
    v.render();
    v.render();
  }, s);
  await page.screenshot({ path: path.join(outDir, `${name}.jpg`), type: 'jpeg', quality: 88 });
}

await browser.close();

const report = {
  status: 'measured',
  ...benchmark,
  shotsCount: shots.length,
  consoleProblems: [...new Set(problems)],
};
fs.writeFileSync(path.join(here, 'verify.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
if (problems.length > 0) process.exit(1);
