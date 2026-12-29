import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { fitCameraFromCorrespondences } from '../src/camera-fit.js';
import { captureBuildingShots, measureFittedFrame } from '../scripts/compare-photo.mjs';

test('fitted capture uses photo pixels after a standard view at a different aspect', { timeout: 45000 }, async (t) => {
  const server = await createServer({
    configFile: fileURLToPath(new URL('../vite.config.mjs', import.meta.url)),
    server: { port: 0 },
  });
  t.after(() => server.close());
  await server.listen();
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const origin = server.resolvedUrls.local[0];
  await page.goto(new URL('/experiments/v04-generator/viewer/index.html?test&bare', origin).href);
  await page.waitForFunction(() => window.__v04gen?.ready);

  const { photoFit: pf } = JSON.parse(fs.readFileSync(new URL('../cards/informatik.json', import.meta.url)));
  const fit = fitCameraFromCorrespondences({ ...pf, initial: pf });
  await page.setViewportSize({ width: pf.width, height: pf.height });
  const frame = await page.evaluate(({ fit, width, height, points }) => {
    const viewer = window.__v04gen;
    const canvas = viewer.renderer.domElement;
    // Re-create the stale DOM size when fitted mode wins the viewport resize event.
    canvas.style.width = '1600px';
    canvas.style.height = '900px';
    viewer.setFittedCamera('informatik', fit, width, height);
    const { width: cssWidth, height: cssHeight } = canvas.getBoundingClientRect();
    return { ...viewer.captureFittedFrame('informatik', points), cssWidth, cssHeight };
  }, { fit, width: pf.width, height: pf.height, points: pf.correspondences.map(({ world }) => world) });

  assert.deepEqual([frame.cssWidth, frame.cssHeight], [pf.width, pf.height]);
  const png = Buffer.from(frame.image, 'base64');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [pf.width, pf.height]);
  assert.doesNotThrow(() => measureFittedFrame(frame, fit, pf.correspondences, pf.width, pf.height));

  const legacyFrame = {
    ...frame,
    pixels: frame.pixels.map(([x, y]) => [x * 1600 / pf.width, y * 900 / pf.height]),
  };
  assert.throws(() => measureFittedFrame(legacyFrame, fit, pf.correspondences, pf.width, pf.height),
    /Camera and framebuffer disagree/);

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-frame-'));
  t.after(() => fs.rmSync(outDir, { recursive: true, force: true }));
  const badMarks = pf.correspondences.map(({ world, image: [x, y] }, i) => ({
    world, image: [x + (i % 2 ? 80 : -30), y],
  }));
  const outPath = path.join(outDir, 'informatik-photo-compare.jpg');
  fs.writeFileSync(outPath, 'stale comparison');
  await assert.rejects(() => captureBuildingShots({
    id: 'informatik',
    card: { photoFit: { ...pf, correspondences: badMarks } },
    outDir,
    comparePhoto: path.join(outDir, 'unused-reference.jpg'),
    viewerUrl: new URL('/experiments/v04-generator/viewer/index.html?test&bare', origin).href,
    skipStandardViews: true,
  }), /Comparison refused for informatik/);
  assert.equal(fs.existsSync(outPath), false);
});
