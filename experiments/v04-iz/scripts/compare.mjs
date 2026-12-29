import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { fitCameraFromCorrespondences } from '../../v04-generator/src/camera-fit.js';
import { buildFittedComparison, measureFittedFrame } from '../../v04-generator/scripts/compare-photo.mjs';
import { makeFrame, toXZ } from '../../v04-mensa/src/frame.js';

const [photos, output] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const grey = process.argv.includes('--grey');
const repo = fileURLToPath(new URL('../../../', import.meta.url));
if (!photos || !output || !path.relative(repo, path.resolve(output)).startsWith('..')) {
  throw new Error('Provide a reference folder and a comparison output folder outside the repository');
}
fs.mkdirSync(output, { recursive: true });
const read = (file) => JSON.parse(fs.readFileSync(new URL('../data/' + file, import.meta.url)));
const frame = makeFrame(0, 0, read('iz.json').values.angleDeg.value * Math.PI / 180);
const local = ([u, y, d]) => {
  const [x, z] = toXZ(frame, u, d);
  return [x, y, z];
};

const browser = await chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage();
  page.on('pageerror', (error) => console.error(error));
  page.on('console', (m) => { if (m.type() === 'error') console.error(m.text()); });
  await page.goto('http://127.0.0.1:4197/experiments/v04-iz/viewer/index.html?test&bare');
  await page.waitForFunction(() => window.__v04gen?.ready, null, { timeout: 60000 });
  for (const [name, f] of Object.entries(read('photo-fits.json').fits)) {
    const { width, height } = f;
    const correspondences = f.points.map(([world, image]) =>
      ({ world: local(world), image: image.map((c) => c * width / f.annotationWidth) }));
    const target = local(f.look);
    let fit;
    for (const ud of [-10, 0, 10]) for (const dd of [-10, 0, 10]) for (const fov of [20, 45, 70]) {
      const eye = local([f.eye[0] + ud, f.eye[1], f.eye[2] + dd]);
      const [x, y, z] = eye.map((c, i) => c - target[i]);
      const initial = { eye, yaw: Math.atan2(x, z), pitch: -Math.atan2(y, Math.hypot(x, z)), roll: 0, fov };
      const next = fitCameraFromCorrespondences({ width, height, correspondences, initial, maxIter: 350 });
      if (!fit || next.rmsPx < fit.rmsPx) fit = next;
    }
    await page.setViewportSize({ width, height });
    const captured = await page.evaluate(async ({ cam, width, height, points }) => {
      const v = window.__v04gen;
      v.setFittedCamera('iz', cam, width, height);
      await v.world.ensureLoaded(v.controls.target.x, v.controls.target.z);
      return v.captureFittedFrame('iz', points);
    }, { cam: { ...fit, clay: grey ? 'on' : 'off' }, width, height, points: correspondences.map((p) => p.world) });
    const measured = measureFittedFrame(captured, fit, correspondences, width, height);
    const file = path.join(output, 'compare-' + name + (grey ? '-grey' : '') + '.jpg');
    await buildFittedComparison(page, path.join(photos, f.file), captured, file, { fit, correspondences }, measured, 'Model terrain: LGL, dl-de/by-2-0');
    console.log(name, measured, fit.eye);
  }
} finally {
  await browser.close();
}
