// Takes the station pictures. Needs the page server:
//   npx vite --config experiments/v04-buildings/vite.config.mjs
// Usage: node experiments/v04-station/scripts/screenshots.mjs <output folder> [key=value ...] [views=a,b]
//   Without key=value pairs: all views by day; those at 10 m and 30 m also at sunset and night. Example: time=night trees=off
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [out, ...rest] = process.argv.slice(2);
if (!out) throw new Error('output folder missing');
fs.mkdirSync(out, { recursive: true });
const { views, suffix = '', ...fixed } = Object.fromEntries(rest.map(a => a.split('=')));
const problems = [], browser = await chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
page.on('console', m => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
page.on('pageerror', e => problems.push(e.message));
await page.goto('http://127.0.0.1:4191/experiments/v04-buildings/viewer/index.html?test&bare');
await page.waitForFunction(() => window.__v04?.ready, null, { timeout: 40000 }).catch(e => { console.log(problems, e.message); process.exit(1); });
const all = await page.evaluate(() => Object.keys(window.__v04.VIEWS.station));
for (const view of views ? views.split(',') : all) for (const time of fixed.time ? [fixed.time] : /-(10|30)$|loop/.test(view) && !views ? ['day', 'sunset', 'night'] : ['day']) {
  await page.evaluate(async s => { const v = window.__v04; v.apply(s); await v.world.ensureLoaded(v.controls.target.x, v.controls.target.z); v.render(); v.render(); }, { mode: 'station', lod: 'near', ground: 'aerial', trees: 'off', openings: 'on', colliders: 'off', houses: 'lighter', ...fixed, view, time });
  await page.screenshot({ path: path.join(out, `${view}-${time}${suffix}.jpg`), type: 'jpeg', quality: 88 });
}
console.log(JSON.stringify(await page.evaluate(() => window.__v04.station.report)));
await browser.close();
console.log(problems.length ? `console problems: ${JSON.stringify([...new Set(problems)], null, 1)}` : 'no console errors or warnings');
