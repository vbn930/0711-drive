// Takes the comparison pictures. Needs the page server:
//   npx vite --config experiments/v04-buildings/vite.config.mjs
// Usage: node experiments/v04-buildings/scripts/screenshots.mjs <output folder> [name filter]
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [out, filter = ''] = process.argv.slice(2);
if (!out) throw new Error('output folder missing');
fs.mkdirSync(out, { recursive: true });
const shots = [];
for (const time of ['day', 'sunset', 'night']) for (const [view, name] of [['pair-10', '10m-nwz-informatik'], ['pair-10b', '10m-informatik-houses'], ['row-30', '30m-nwz-informatik'], ['row-30b', '30m-informatik-houses'], ['row-100', '100m-all']]) shots.push([`row-${name}-${time}`, { mode: 'row', time, view, lod: 'near' }]);
for (const time of ['day', 'sunset', 'night']) shots.push([`row-100m-all-far-models-${time}`, { mode: 'row', time, view: 'row-100', lod: 'far' }]);
const campus = { mode: 'campus', time: 'day', lod: 'near', ground: 'aerial', roof: 'made', trees: 'off' };
for (const view of ['north-10', 'north-30', 'north-100', 'corner', 'photo-2006', 'west', 'south', 'east', 'nwz']) shots.push([`campus-${view}`, { ...campus, view }]);
shots.push(['campus-north-30-trees', { ...campus, view: 'north-30', trees: 'on' }], ['campus-north-30-night', { ...campus, view: 'north-30', time: 'night' }], ['campus-corner-sunset', { ...campus, view: 'corner', time: 'sunset' }]);
for (const view of ['above', 'above-near', 'ground-low', 'ground-east', 'corner']) for (const [k, kind] of [['A-aerial', 'aerial'], ['B-made', 'made']]) shots.push([`surface-${view}-${k}`, { ...campus, view, ground: kind, roof: kind }]);

const problems = [];
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
page.on('console', m => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
page.on('pageerror', e => problems.push(e.message));
await page.goto('http://127.0.0.1:4191/experiments/v04-buildings/viewer/index.html?test&bare');
await Promise.race([page.waitForFunction(() => window.__v04?.ready, null, { timeout: 40000 }), new Promise((_, no) => page.once('pageerror', no))]).catch(e => { console.log(problems, e.message); process.exit(1); });
for (const [name, state] of shots) {
  if (!name.includes(filter)) continue;
  await page.evaluate(async s => { const v = window.__v04; v.apply(s); if (s.mode === 'campus') { await v.world.ensureLoaded(v.controls.target.x, v.controls.target.z); } v.render(); v.render(); }, state);
  await page.screenshot({ path: path.join(out, `${name}.jpg`), type: 'jpeg', quality: 88 });
}
await browser.close();
console.log(problems.length ? `console problems: ${JSON.stringify([...new Set(problems)], null, 1)}` : 'no console errors or warnings');
