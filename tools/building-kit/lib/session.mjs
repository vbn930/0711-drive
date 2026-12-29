// The page server and one browser page, started and stopped by the commands.
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { worldAssetsPlugin } from '../../../scripts/vite-world-assets.mjs';
import { listIds, loadConfig, REPO } from './config.mjs';
import { bounds } from './geometry.mjs';
import { lod2Surfaces } from './lod2.mjs';
import { waitForQuiet } from './quiet.mjs';
import { turn } from './views.js';

const PAGE = '/tools/building-kit/viewer/index.html';
/** Box of the LoD2 body in building axes. */
export const lod2Box = (c) => bounds(lod2Surfaces(c.lod2).flatMap((s) => s.rings.map((v) => ({ v }))), (p) => turn([p[0] - c.position[0], p[1], p[2] - c.position[2]], -c.axesDeg));

function kitPlugin() {
  return {
    name: 'building-kit',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url.split('?')[0], model = /^\/kit\/model\/([a-z0-9-]+)\/(near|far)\.glb$/.exec(url);
        try {
          if (model) { res.setHeader('Content-Type', 'model/gltf-binary'); res.end(fs.readFileSync(loadConfig(model[1]).files[model[2]])); return; }
          if (url === '/kit/buildings.json') {
            const all = listIds().map(loadConfig).filter((c) => fs.existsSync(c.files.near) && fs.existsSync(c.files.far));
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(Object.fromEntries(all.map(({ root, files, ...c }) => [c.id, { ...c, box: lod2Box(c) }]))));
            return;
          }
        } catch (error) { res.statusCode = 500; res.end(error.message); return; }
        next();
      });
    },
  };
}

export async function startServer(port = Number(process.env.BUILDING_KIT_PORT ?? 4230)) {
  await waitForQuiet();
  const server = await createServer({
    configFile: false, root: REPO, plugins: [worldAssetsPlugin(), kitPlugin()], logLevel: 'error', cacheDir: path.join(REPO, 'node_modules/.vite-building-kit'),
    // Another run may hold the port: take the next free one.
    server: { host: '127.0.0.1', port, strictPort: false, open: false, hmr: false, watch: null }, optimizeDeps: { entries: [PAGE.slice(1)] },
  });
  await server.listen();
  return { url: (id) => `http://127.0.0.1:${server.httpServer.address().port}${PAGE}?b=${id}`, close: () => server.close() };
}

export async function startSession() {
  const server = await startServer();
  let browser;
  try {
    await waitForQuiet();
    const executablePath = process.env.BUILDING_KIT_CHROMIUM;
    const args = ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'];
    if (process.env.BUILDING_KIT_SOFTWARE_GL === '1') args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
    browser = await chromium.launch({ ...(executablePath ? { executablePath } : { channel: 'chrome' }), args });
    let problems = [];
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
    page.on('pageerror', (e) => problems.push(e.message));
    return {
      page,
      /** Opens a building and forgets the console messages of the one before. */
      async open(id) {
        problems = [];
        await waitForQuiet();
        await page.setViewportSize({ width: 1600, height: 900 });
        await page.goto(`${server.url(id)}&test&bare`);
        await page.waitForFunction(() => window.__kit?.ready || document.getElementById('status')?.textContent !== 'Loading…', null, { timeout: 60000 });
        if (!(await page.evaluate(() => window.__kit?.ready === true))) throw new Error(`The viewer did not start for ${id}: ${[await page.textContent('#status'), ...problems].join('; ')}`);
      },
      problems: () => [...new Set(problems)],
      async close() { try { await browser.close(); } finally { await server.close(); } },
    };
  } catch (error) { try { await browser?.close(); } finally { await server.close(); } throw error; }
}
