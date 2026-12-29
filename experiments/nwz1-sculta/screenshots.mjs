import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [output, filter = ''] = process.argv.slice(2);
if (!output) throw new Error('Supply an output directory');
await fs.mkdir(output, { recursive: true });

const cards = [
  ['north', [11.7, 127.9], [0, 1]],
  ['east', [23.4, 64], [1, 0]],
  ['south', [11.7, 0], [0, -1]],
  ['west', [0, 64], [-1, 0]],
];
const shots = cards.flatMap(([label, [x, n], [dx, dn]]) => [30, 100].map(d => ({
  name: `${label}-${d}m`, eye: [x + d * dx, n + d * dn, d === 30 ? 8 : 10],
  look: [x, n, 25], fov: d === 30 ? 93 : 52, inspect: true,
})));
shots.push(
  { name: 'photo-2015-north', eye: [-70.034, 333.806, 56.476], look: [23, 49, 29.3], fov: 12.24, size: [1320,1120], roll: -0.0179 },
  { name: 'photo-2008-southwest', eye: [-116, -276, 27], look: [6, 43, 33], fov: 8.95, size: [1320,870] },
  { name: 'photo-p0-library', eye: [54, 150, 6.85], look: [6, 133, 25], fov: 65, size: [720,1280] },
  { name: 'library-join', eye: [54, 150, 6.85], look: [9, 123, 26], fov: 75, size: [720,1280] },
  { name: 'above', eye: [-106, 176, 157], look: [23, 68, 13], fov: 51 },
  { name: 'night', eye: [-90, 187, 41], look: [15, 75, 26], fov: 48, time: 'night' },
  { name: 'far', eye: [-70, 321, 68], look: [-12, 72, 24], fov: 41, lod: 'far' },
  { name: 'campus-context', eye: [-103, 226, 80], look: [-12, 73, 21], fov: 54 },
);
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.on('pageerror', e => console.error(e));
  await page.route('**/chunks/c_2030_21596/buildings.json', async route => {
    const response = await route.fetch();
    const tile = await response.json();
    tile.buildings = tile.buildings.filter(b => b.id !== 'DEBW_5221000QfQm');
    await route.fulfill({ response, json: tile });
  });
  const base = process.env.NWZ1_PREVIEW_URL ?? 'http://127.0.0.1:4217';
  await page.goto(`${base}/experiments/v04-library/viewer/index.html?test&bare`);
  await page.waitForFunction(() => window.__v04lib?.ready, null, { timeout: 60000 });
  await page.evaluate(async () => {
    const { addTower } = await import('/experiments/nwz1-sculta/preview.js');
    window.previewTower = await addTower(window.__v04lib);
  });
  for (const shot of shots.filter(s => s.name.includes(filter))) {
    const [width, height] = shot.size ?? [1600, 900];
    await page.setViewportSize({ width, height });
    await page.evaluate(async s => {
      const v = window.__v04lib;
      const tower = window.previewTower;
      const local = ([x, north, y]) => tower.localToWorld(new v.THREE.Vector3(x, y, -north));
      v.apply({ time: s.time ?? 'day', lod: 'near' });
      tower.children[0].visible = s.lod !== 'far';
      tower.children[1].visible = s.lod === 'far';
      v.camera.position.copy(local(s.eye));
      v.controls.target.copy(local(s.look));
      await v.world.ensureLoaded(v.controls.target.x, v.controls.target.z);
      // Cardinal inspections keep terrain and the library, clearing nearby walls from the camera.
      v.world.root.traverse(node => {
        if (/_roofs$|_walls_/.test(node.name)) node.visible = !s.inspect;
      });
      v.campus.nwz2.visible = !s.inspect;
      v.campus.informatik.visible = !s.inspect;
      v.scenes.campus.fog.near = 440;
      v.scenes.campus.fog.far = 680;
      v.camera.fov = s.fov;
      v.camera.lookAt(v.controls.target);
      v.camera.rotateZ(s.roll ?? 0);
      v.camera.updateProjectionMatrix();
      if (!['photo-p0-library', 'library-join', 'campus-context'].includes(s.name)) {
        // Light the two visible faces for comparison with the outdoor references.
        v.scenes.campus.userData.sun.position.copy(v.controls.target).add(new v.THREE.Vector3(-95, 135, s.name.includes("south") ? 85 : -80));
        v.scenes.campus.userData.sun.target.position.copy(v.controls.target);
        v.scenes.campus.userData.sun.target.updateMatrixWorld();
      }
      v.scenes.campus.userData.sun.shadow.normalBias = 0.075;
      v.render();
    }, shot);
    await page.screenshot({ path: path.join(output, `${shot.name}.jpg`), type: 'jpeg', quality: 92 });
    console.log(shot.name);
  }

  if (!filter) {
    const heights = await page.evaluate(() => {
      const { world, THREE } = window.__v04lib;
      const tower = window.previewTower;
      const points = [
        [0.28, 0.12], [23.22, 0.12], [0.28, 95], [23.414, 95], [0.28, 127.84], [23.434, 127.84],
        [14.4, -6.8], [67.6, -6.8], [82, 7.6], [82, 41.5], [67.65, 55.75], [30.1, 55.75],
      ];
      return points.map(([x, north]) => {
        const p = tower.localToWorld(new THREE.Vector3(x, 0, -north));
        return { x, north, terrainY: world.heights.heightAt(p.x, p.z) };
      });
    });
    await fs.writeFile(path.join(output, 'terrain-samples.json'), JSON.stringify(heights, null, 2) + '\n');
  }
} finally {
  await browser.close();
}
