import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [out, filter = ''] = process.argv.slice(2);
if (!out) throw new Error('Provide a screenshot output folder');
fs.mkdirSync(out, { recursive: true });

const sides = ['north', 'south', 'east', 'west'];
const shots = [
  ...sides.flatMap((side) => [10, 30, 100].map((distance) => [side + '-' + distance, 'day', 'near'])),
  ['above', 'day', 'near'], ['above-ne', 'day', 'near'],
  ...sides.map((side) => [side + '-30', 'night', 'near']),
  ...sides.map((side) => [side + '-100', 'day', 'far']),
  ['bridge', 'day', 'near'], ['approach', 'day', 'near'], ['approach', 'night', 'near'],
];

const browser = await chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://127.0.0.1:4197/experiments/v04-iz/viewer/index.html?test&bare');
  await page.waitForFunction(() => window.__v04gen?.ready, null, { timeout: 60000 });
  for (const [view, time, lod] of shots) {
    const name = [view, ...(time === 'night' ? [time] : []), ...(lod === 'far' ? [lod] : [])].join('-');
    if (!name.includes(filter)) continue;
    const context = view.endsWith('-100') || view === 'south-30' ? 'off' : 'on';
    await page.evaluate(async (state) => {
      const v = window.__v04gen;
      v.apply(state);
      await v.world.ensureLoaded(v.controls.target.x, v.controls.target.z);
      v.render();
    }, { view, time, lod, trees: 'off', context });
    await page.screenshot({ path: path.join(out, name + '.jpg'), type: 'jpeg', quality: 91 });
    console.log(name);
  }
  if (errors.length) throw new Error(errors.join('\n'));
} finally {
  await browser.close();
}
