// Takes the Universitätsbibliothek comparison pictures. Needs the page server:
//   npx vite --config experiments/v04-library/vite.config.mjs
// Usage: node experiments/v04-library/scripts/screenshots.mjs <output folder> [name filter]
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [out, filter = ''] = process.argv.slice(2);
if (!out) throw new Error('output folder missing');
fs.mkdirSync(out, { recursive: true });

const shots = [
  ['campus-photo-commons', { mode: 'campus', time: 'day', view: 'photo-commons', lod: 'near', trees: 'off' }],
  ['campus-photo-commons-sunset', { mode: 'campus', time: 'sunset', view: 'photo-commons', lod: 'near', trees: 'off' }],
  ['campus-photo-commons-night', { mode: 'campus', time: 'night', view: 'photo-commons', lod: 'near', trees: 'off' }],
  ['campus-photo-overview', { mode: 'campus', time: 'day', view: 'photo-overview', lod: 'near', trees: 'off' }],
  ['campus-photo-entrance', { mode: 'campus', time: 'day', view: 'photo-entrance', lod: 'near', trees: 'off' }],
  ['campus-doors-3m-day', { mode: 'campus', time: 'day', view: 'doors-3m', lod: 'near', trees: 'off' }],
  ['campus-doors-3m-sunset', { mode: 'campus', time: 'sunset', view: 'doors-3m', lod: 'near', trees: 'off' }],
  ['campus-doors-5m-day', { mode: 'campus', time: 'day', view: 'doors-5m', lod: 'near', trees: 'off' }],
  ['campus-doors-5m-sunset', { mode: 'campus', time: 'sunset', view: 'doors-5m', lod: 'near', trees: 'off' }],
  ['campus-doors-10m-day', { mode: 'campus', time: 'day', view: 'doors-10m', lod: 'near', trees: 'off' }],
  ['campus-doors-10m-sunset', { mode: 'campus', time: 'sunset', view: 'doors-10m', lod: 'near', trees: 'off' }],
  ['campus-photo-unibib2-day', { mode: 'campus', time: 'day', view: 'photo-unibib2', lod: 'near', trees: 'off' }],
  ['campus-photo-unibib2-night', { mode: 'campus', time: 'night', view: 'photo-unibib2', lod: 'near', trees: 'off' }],
  ['campus-photo-p00', { mode: 'campus', time: 'day', view: 'photo-p00', lod: 'near', trees: 'off' }],
  ['campus-north-10-day', { mode: 'campus', time: 'day', view: 'north-10', lod: 'near', trees: 'off' }],
  ['campus-north-30-day', { mode: 'campus', time: 'day', view: 'north-30', lod: 'near', trees: 'off' }],
  ['campus-north-30-sunset', { mode: 'campus', time: 'sunset', view: 'north-30', lod: 'near', trees: 'off' }],
  ['campus-north-30-night', { mode: 'campus', time: 'night', view: 'north-30', lod: 'near', trees: 'off' }],
  ['campus-north-100-day', { mode: 'campus', time: 'day', view: 'north-100', lod: 'near', trees: 'off' }],
  ['campus-north-100-night', { mode: 'campus', time: 'night', view: 'north-100', lod: 'near', trees: 'off' }],
  ['campus-north-100-far-day', { mode: 'campus', time: 'day', view: 'north-100', lod: 'far', trees: 'off' }],
  ['campus-east', { mode: 'campus', time: 'day', view: 'east', lod: 'near', trees: 'off' }],
  ['campus-south', { mode: 'campus', time: 'day', view: 'south', lod: 'near', trees: 'off' }],
  ['campus-west', { mode: 'campus', time: 'day', view: 'west', lod: 'near', trees: 'off' }],
  ['campus-above', { mode: 'campus', time: 'day', view: 'above', lod: 'near', trees: 'off' }],
];
for (const time of ['day', 'sunset', 'night']) {
  for (const [view, name] of [['row-10', '10m'], ['row-30', '30m'], ['row-100', '100m']]) {
    shots.push([`row-${name}-${time}`, { mode: 'row', time, view, lod: 'near' }]);
  }
  shots.push([`row-100m-far-${time}`, { mode: 'row', time, view: 'row-100', lod: 'far' }]);
}

const problems = [];
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
page.on('console', m => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
page.on('pageerror', e => problems.push(e.message));
await page.goto('http://127.0.0.1:4192/experiments/v04-library/viewer/index.html?test&bare');
await Promise.race([
  page.waitForFunction(() => window.__v04lib?.ready, null, { timeout: 40000 }),
  new Promise((_, no) => page.once('pageerror', no)),
]).catch(e => { console.log(problems, e.message); process.exit(1); });

for (const [name, state] of shots) {
  if (filter && !name.includes(filter)) continue;
  await page.evaluate(async s => {
    const v = window.__v04lib;
    v.apply(s);
    if (s.mode === 'campus') await v.world.ensureLoaded(v.controls.target.x, v.controls.target.z);
    v.render(); v.render();
  }, state);
  await page.screenshot({ path: path.join(out, `${name}.jpg`), type: 'jpeg', quality: 88 });
}
await browser.close();
console.log(problems.length ? `console problems: ${JSON.stringify([...new Set(problems)], null, 1)}` : 'no console errors or warnings');
