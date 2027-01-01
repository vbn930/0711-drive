import { expect, type Page } from '@playwright/test';
import { CAMPUS_ZONES } from '../../src/explore/districts.ts';
import { CAMPUS_WORLD_BOUNDS as B } from '../../src/world/worldBounds.ts';
import { follow, guard, hook, open, settle, shot, state, stats, teleport, test } from './helpers.ts';
import { EXPECTED_MAP_EAST_TILE_IDS } from '../helpers/expectedMapEast.ts';

/** Start poses found on the committed terrain and colliders (world frame). */
const GRASS = { x: -364.1, z: 86.7, heading: -3.642 }; // on the road, open slope ahead
const WALL = { x: -450.9, z: -6.6, heading: -1.304 }; // 22 m short of a building
const UNDERPASS: [number, number][] = [[-454.45, -230.37], [-448.02, -321.14]];

const speed = (s: any) => Math.abs(s.speedKmh);

async function hold(page: Page, code: string, ms: number) {
  await page.keyboard.down(code);
  await page.waitForTimeout(ms);
  await page.keyboard.up(code);
}

test('E1 cold start: playable, named 0711 Drive, attributed, at rest @smoke', async ({ page }, info) => {
  await open(page);
  await expect(page).toHaveTitle(/0711 Drive/);
  await expect(page.locator('#hud .game-label')).toHaveText('0711 Drive');
  await expect(page.locator('#canvas-host')).toHaveAttribute('aria-label', /0711 Drive/);
  const credits = page.locator('.credits-bar');
  await expect(credits).toBeVisible();
  for (const text of ['LGL', 'dl-de/by-2-0', 'OpenStreetMap', 'CC0']) await expect(credits).toContainText(text);
  await expect(page.locator('#hud-speed')).toHaveText('0');
  await expect(page.locator('#hud-road-name')).toHaveText('Universitätsstraße');
  await expect(page.locator('#loading-overlay')).toBeHidden();
  await page.waitForTimeout(800);
  await shot(page, `${info.project.name}-e1-spawn`);
  await page.keyboard.press('Escape');
  await expect(page.locator('#pause-title')).toHaveText('0711 Drive — Paused');
  await page.keyboard.press('Escape');
  await expect(page.locator('#pause-overlay')).toBeHidden();
  expect((await stats(page)).chunksFailed).toBe(0);
});

test('E2 keyboard: off the road onto grass, following the terrain @smoke', async ({ page }, info) => {
  await open(page);
  await teleport(page, GRASS.x, GRASS.z, GRASS.heading);
  expect(await hook(page, (g) => g.sampleHeight(g.getState().x, g.getState().z).kind)).toBe('road');
  await page.keyboard.down('KeyW');
  let sawTerrain = false;
  let peakPitch = 0;
  let peakGap = 0;
  let peakSpeed = 0;
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(100);
    const sample = await hook(page, (g) => {
      const s = g.getState();
      return { s, ground: g.sampleHeight(s.x, s.z) };
    });
    peakPitch = Math.max(peakPitch, Math.abs(sample.s.groundPitch));
    peakGap = Math.max(peakGap, Math.abs(sample.s.y - sample.ground.driveY));
    peakSpeed = Math.max(peakSpeed, speed(sample.s));
    sawTerrain ||= sample.ground.kind === 'terrain';
    expect(sample.s.colliding).toBe(false);
    if (i === 30) await shot(page, `${info.project.name}-e2-grass-slope`);
  }
  await page.keyboard.up('KeyW');
  console.log(`E2 peak |pitch| ${peakPitch.toFixed(3)} rad, peak |y - ground| ${peakGap.toFixed(3)} m`);
  expect(sawTerrain).toBe(true);
  expect(peakSpeed).toBeGreaterThan(25);
  expect(peakGap).toBeLessThan(0.15);
  expect(peakPitch).toBeGreaterThan(0.05);
  expect((await state(page)).colliding).toBe(false);
});

test('E3 a building stops the car; reverse out and R recovers', async ({ page }, info) => {
  await open(page);
  await teleport(page, WALL.x, WALL.z, WALL.heading);
  await page.keyboard.down('KeyW');
  await page.waitForFunction(
    () => {
      const s = (window as any).__VAIHINGEN_TEST__.getState();
      return String(s.lastBarrierId).startsWith('building:') && Math.abs(s.speedKmh) < 6;
    },
    undefined,
    { timeout: 12_000 },
  );
  await shot(page, `${info.project.name}-e3-wall`);
  await page.keyboard.up('KeyW');
  const hit = await state(page);
  await hold(page, 'KeyS', 1800);
  const backed = await state(page);
  expect(backed.gear).toBe('R');
  expect(Math.hypot(backed.x - hit.x, backed.z - hit.z)).toBeGreaterThan(2.5);

  await page.keyboard.down('KeyW');
  await page.keyboard.down('KeyA');
  await page.keyboard.press('KeyR');
  await page.waitForTimeout(200);
  const after = await state(page);
  expect(speed(after)).toBeLessThan(0.2);
  expect(after.slipAngleDeg).toBeLessThan(0.5);
  expect(await hook(page, (g) => g.isCarClear())).toBe(true);
  await page.keyboard.up('KeyW');
  await page.keyboard.up('KeyA');
});

test('E4b reset and car switch on a loaded place never show loading; an unloaded teleport waits', async ({ page }) => {
  await page.addInitScript(() => {
    const toggle = DOMTokenList.prototype.toggle;
    DOMTokenList.prototype.toggle = function (token: string, force?: boolean) {
      if (token === 'hidden' && force === false && this === document.getElementById('loading-overlay')?.classList) {
        (window as any).__loadingShows = ((window as any).__loadingShows ?? 0) + 1;
      }
      return toggle.call(this, token, force as any);
    };
  });
  await open(page);
  await settle(page);
  await page.evaluate(() => { (window as any).__loadingShows = 0; });
  const shows = () => page.evaluate(() => (window as any).__loadingShows ?? 0);
  const overlayHidden = () => page.locator('#loading-overlay').evaluate((el) => el.classList.contains('hidden'));

  await page.keyboard.press('KeyR');
  await page.waitForTimeout(200);
  expect(await shows(), 'reset on a loaded place').toBe(0);
  expect(await overlayHidden()).toBe(true);
  expect(await hook(page, (g) => g.getPaused())).toBe(false);

  await page.keyboard.press('KeyE');
  await page.waitForTimeout(200);
  expect((await hook(page, (g) => g.getFleet())).activeId).toBe('ember');
  expect(await shows(), 'car switch on a loaded place').toBe(0);
  expect(await overlayHidden()).toBe(true);
  expect(await hook(page, (g) => g.getPaused())).toBe(false);

  await teleport(page, -1475, -1225, 0);
  expect(await shows(), 'teleport to an unloaded place').toBeGreaterThan(0);
  expect(await overlayHidden()).toBe(true);
});

test('E4c a load error or a second trip during the first does not leave loading hanging', async ({ page, problems }) => {
  await open(page);
  await page.route('**/world/campus/chunks/**', async (route) => {
    await new Promise((r) => setTimeout(r, 200));
    await route.continue();
  });
  const first = hook(page, (g) => g.teleport(-1475, -1225, 0));
  await page.waitForTimeout(20);
  const second = hook(page, (g) => g.teleport(-1200, -900, 0));
  await Promise.all([first, second]);
  expect(await page.locator('#loading-overlay').evaluate((el) => el.classList.contains('hidden'))).toBe(true);
  expect(await hook(page, (g) => g.getPaused())).toBe(false);
  const st = await state(page);
  expect(Math.hypot(st.x + 1200, st.z + 900)).toBeLessThan(25);
  await page.unroute('**/world/campus/chunks/**');
  await teleport(page, -145, -66, 0);
  await settle(page);

  await page.route('**/chunks/*/buildings.json', (route) => route.fulfill({ status: 404, body: 'missing' }));
  await hook(page, (g) => g.teleport(100, 700, 0));
  await expect(page.locator('#error-overlay')).toBeVisible();
  await expect(page.locator('#loading-overlay')).toBeHidden();
  expect(problems.length).toBeGreaterThan(0);
  expect(problems.every((p) => p.startsWith('404 ') || p.startsWith('console: Failed to load resource: the server responded with a status of 404'))).toBe(true);
  problems.length = 0;
});

test('E4 E switches and returns; C and mouse drag move the camera', async ({ page }, info) => {
  await open(page);
  const fleet = () => hook(page, (g) => g.getFleet());
  const prompt = page.locator('#hud-interact-prompt');
  expect((await fleet()).activeId).toBe('cobalt');
  await expect(prompt).toHaveText('[E] 노을 쿠페 탑승');

  // Paused: no prompt, E ignored.
  await page.keyboard.press('Escape');
  await expect(prompt).toBeHidden();
  await page.keyboard.press('KeyE');
  expect((await fleet()).activeId).toBe('cobalt');
  await page.keyboard.press('Escape');
  await expect(prompt).toBeVisible();

  // Holding E switches once.
  await hold(page, 'KeyE', 450);
  await page.waitForTimeout(150);
  expect((await fleet()).activeId).toBe('ember');
  await expect(prompt).toHaveText('[E] 코발트 해치백 탑승');
  await shot(page, `${info.project.name}-e4-switched`);
  await page.keyboard.press('KeyE');
  await page.waitForTimeout(150);
  expect((await fleet()).activeId).toBe('cobalt');
  await page.keyboard.press('KeyE');
  await page.waitForTimeout(150);

  // Drive off in the coupe; R keeps its identity and does not land on the parked hatch.
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(1400);
  await expect(prompt).toBeHidden();
  await page.keyboard.up('KeyW');
  await hold(page, 'KeyS', 1200);
  await page.keyboard.press('KeyR');
  await page.waitForTimeout(200);
  const parked = await fleet();
  const car = await state(page);
  expect(parked.activeId).toBe('ember');
  expect(speed(car)).toBeLessThan(0.2);
  const cobalt = parked.parked.find((p: any) => p.id === 'cobalt');
  expect(Math.hypot(car.x - cobalt.x, car.z - cobalt.z)).toBeGreaterThan(2);

  // Camera modes.
  await open(page);
  expect(await hook(page, (g) => g.getCameraMode())).toBe('chase');
  await page.keyboard.press('KeyC');
  await page.waitForTimeout(300);
  expect(await hook(page, (g) => g.getCameraMode())).toBe('hood');
  await shot(page, `${info.project.name}-e4-hood`);
  await page.keyboard.press('KeyC');
  await page.waitForTimeout(300);
  expect(await hook(page, (g) => g.getCameraMode())).toBe('chase');

  const before = await hook(page, (g) => g.getCamera());
  await page.mouse.move(640, 330);
  await page.mouse.down();
  await page.mouse.move(900, 330, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  const dragged = await hook(page, (g) => g.getCamera());
  expect(Math.abs(dragged.yaw)).toBeGreaterThan(0.6);
  expect(Math.hypot(dragged.x - before.x, dragged.z - before.z)).toBeGreaterThan(2);
  await shot(page, `${info.project.name}-e4-look-side`);
  // Left alone while driving, the view swings back behind the car.
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(5000);
  await page.keyboard.up('KeyW');
  expect(Math.abs((await hook(page, (g) => g.getCamera())).yaw)).toBeLessThan(0.05);
});

test('E5 explicit same-zone arrival refreshes its toast after the loading fade', async ({page})=>{
  await open(page);
  // Start close to the station and let the first district announcement expire.
  await teleport(page,-185,-45,0);
  await expect.poll(()=>hook(page,g=>g.getDistrict()),{timeout:60_000}).toBe('sbahn');
  await expect(page.locator('.district-banner.is-visible')).toBeHidden({timeout:60_000});
  // Observe the actual menu arrival in the same promise continuation, not a
  // later software-rendered frame after the 3s toast might expire again.
  const result=await hook(page,async g=>{
    const arrived=await g.fastTravel('sbahn');
    return {arrived,district:g.getDistrict(),label:document.querySelector('.district-banner.is-visible .district-banner-title')?.textContent,
      faded:document.querySelector<HTMLElement>('.fast-travel-overlay')?.hidden};
  });
  expect(result).toEqual({arrived:true,district:'sbahn',label:'S-Bahn Universität',faded:true});
});

test('E5 fast travel reaches the eight core points via 1-8 shortcuts', async ({ page }, info) => {
  await open(page);
  const points: any[] = await hook(page, (g) => g.getFastTravelPoints());
  expect(points).toHaveLength(14);
  const core = points.slice(0, 8);
  expect(core.map((p) => p.id)).toEqual(
    ['sbahn', 'nwz', 'informatik', 'mensa', 'bibliothek', 'allmandring', 'guesthouse', 'underpass'],
  );
  for (const [index, point] of core.entries()) {
    // Underpass shares the Mensa district, whose banner is still cooling down.
    if (point.id === 'underpass') await open(page);
    await page.keyboard.press('KeyT');
    await expect(page.locator('.fast-travel-overlay')).toBeVisible();
    if (index === 0) await shot(page, `${info.project.name}-e5-menu`);
    await page.keyboard.press(`Digit${index + 1}`);
    await expect(page.locator('.fast-travel-overlay')).toBeHidden();
    const s = await state(page);
    expect(speed(s), point.id).toBeLessThan(0.5);
    expect(Math.hypot(s.x - point.seed.x, s.z - point.seed.z), point.id).toBeLessThanOrEqual(25);
    expect(await hook(page, (g) => g.getPaused())).toBe(false);
    await expect.poll(() => hook(page, (g) => g.getDistrict()), { message: point.id }).toBe(point.district);
    const zone = CAMPUS_ZONES.find((z) => z.id === point.district)!;
    await expect(page.locator('.district-banner.is-visible .district-banner-title'), point.id).toHaveText(zone.title);
    await page.waitForTimeout(900);
    await shot(page, `${info.project.name}-e5-${point.id}`);
    const render = await stats(page);
    expect(render.chunksFailed).toBe(0);
    expect(render.chunkIds).toContain(await hook(page, (g) => g.sampleHeight(g.getState().x, g.getState().z).chunkId));
    expect(await hook(page, (g) => g.isCarClear())).toBe(true);
  }
});

test('E6-v03 a full campus tour loads and unloads chunks without leaking', async ({ page }) => {
  const manifest = JSON.parse(
    (await import('node:fs')).readFileSync((await import('node:path')).resolve('assets/world/campus/manifest.json'), 'utf8'),
  ) as { chunks: { id: string; worldPosition: [number, number, number] }[] };
  const expectedChunks = manifest.chunks.length;
  expect(expectedChunks).toBe(64);
  expect(manifest.chunks.map((chunk) => chunk.id).sort()).toEqual([...EXPECTED_MAP_EAST_TILE_IDS]);

  await open(page);
  const start = await state(page);
  const cold = await settle(page);
  let most = cold.chunksLoaded;
  let far = cold;
  const returnHome = async () => {
    await teleport(page, -1475, -1225, 0);
    far = await settle(page);
    await teleport(page, start.x, start.z, start.heading);
    return settle(page);
  };
  const before = await returnHome();

  const runTour = async () => {
    for (const chunk of manifest.chunks) {
      await teleport(page, chunk.worldPosition[0] + 125, chunk.worldPosition[2] + 125, 0);
      const s = await settle(page);
      expect(s.chunkIds).toContain(chunk.id);
      most = Math.max(most, s.chunksLoaded);
    }
    for (const id of ['allmandring_west', 'fraunhofer', 'hlrs', 'dlr_mpa', 'iswa', 'pfaffenwald']) {
      expect(await hook(page, (g, i) => g.fastTravel(i), id), id).toBe(true);
      await hold(page, 'KeyW', 600);
      const s = await settle(page);
      most = Math.max(most, s.chunksLoaded);
      expect(s.chunksFailed).toBe(0);
    }
    return returnHome();
  };

  // Pass 1 visits every chunk + new destinations (also warms frustum-culled shared boot geometries/textures).
  const afterFirst = await runTour();
  // Pass 2 repeats the full campus tour and must leak neither geometries nor textures.
  const after = await runTour();
  console.log(
    `E6-v03 chunks: cold ${cold.chunksLoaded}, spawn ${before.chunksLoaded} -> ${afterFirst.chunksLoaded} -> ${after.chunksLoaded}, ` +
      `far corner ${far.chunksLoaded}, max ${most} of ${expectedChunks}; geometries cold ${cold.geometries}, ${before.geometries} -> ${afterFirst.geometries} -> ` +
      `${after.geometries}; textures cold ${cold.textures}, ${before.textures} -> ${afterFirst.textures} -> ${after.textures}`,
  );
  expect(after.chunkIds).toEqual(before.chunkIds);
  expect(most).toBeLessThan(expectedChunks);
  expect(far.chunksLoaded).toBeLessThan(most);
  expect(far.geometries).toBeLessThan(after.geometries);
  expect(after.chunksFailed).toBe(0);
  // Bounded one-time upload of shared boot-time assets across all chunks on pass 1:
  expect(afterFirst.geometries - before.geometries).toBeLessThanOrEqual(12);
  expect(afterFirst.textures - before.textures).toBeLessThanOrEqual(4);
  // Steady-state full campus tour (pass 2 vs pass 1) must stay within 5% (typically 0 delta):
  expect(Math.abs(after.geometries - afterFirst.geometries)).toBeLessThanOrEqual(afterFirst.geometries * 0.05);
  expect(Math.abs(after.textures - afterFirst.textures)).toBeLessThanOrEqual(afterFirst.textures * 0.05);
});

test('E7 drives through the Pfaffenwaldring 45 underpass', async ({ page }, info) => {
  await open(page);
  await teleport(page, UNDERPASS[0][0], UNDERPASS[0][1], 3.078);
  await settle(page);
  let contact: string | null = null;
  let shotTaken = 0;
  await follow(page, UNDERPASS, {
    speed: 8,
    done: (s) => s.z < -312,
    onState: async (s) => {
      if (s.colliding) contact = s.lastBarrierId;
      if (s.z < -243 && shotTaken === 0) (shotTaken = 1), await shot(page, `${info.project.name}-e7-underpass-entry`);
      if (s.z < -262 && shotTaken === 1) (shotTaken = 2), await shot(page, `${info.project.name}-e7-underpass-inside`);
    },
  });
  expect(contact).toBeNull();
});

test('E7 the Allmandring gate blocks and can be driven around', async ({ page }, info) => {
  await open(page);
  const gate = await hook(page, (g) => g.getGatePosition());
  const [nx, nz] = [0.9883, -0.1525];
  const at = (along: number, across: number): [number, number] =>
    [gate[0] + nx * along - nz * across, gate[1] + nz * along + nx * across];
  const ahead = (s: any) => (s.x - gate[0]) * nx + (s.z - gate[1]) * nz;
  await teleport(page, ...at(20, 0), Math.atan2(-nx, -nz));
  await settle(page);
  await page.keyboard.down('KeyW');
  await page.waitForFunction(
    () => {
      const s = (window as any).__VAIHINGEN_TEST__.getState();
      return s.lastBarrierId === 'prop:gate:allmandring_gate' && Math.abs(s.speedKmh) < 3;
    },
    undefined,
    { timeout: 10_000 },
  );
  await page.keyboard.up('KeyW');
  expect(ahead(await state(page))).toBeGreaterThan(1);
  await shot(page, `${info.project.name}-e7-gate-blocked`);

  await hold(page, 'KeyS', 2200);
  await follow(page, [at(5, 8), at(-5, 8), at(-14, 0)], { speed: 3.5, done: (s) => ahead(s) < -9 }, 'waypoints');
  await shot(page, `${info.project.name}-e7-gate-passed`);
});

test('E8 without WebGL2 the error screen offers a retry', async ({ page, context }, info) => {
  const other = await context.newPage();
  const problems = await guard(other);
  await other.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return type.startsWith('webgl') ? null : (original as any).call(this, type, ...rest);
    } as typeof original;
  });
  await other.goto('/');
  await expect(other.locator('#error-overlay')).toBeVisible();
  await expect(other.locator('#error-title')).toContainText('WebGL2');
  await expect(other.locator('#btn-retry')).toBeVisible();
  await shot(other, `${info.project.name}-e8-no-webgl2`);
  expect(problems).toEqual([]);
  await other.close();
  await open(page);
});

test('E8 focus loss pauses and releases input; credits never resume a paused game', async ({ page }) => {
  await open(page);
  const paused = () => hook(page, (g) => g.getPaused());
  const position = async () => {
    const s = await state(page);
    return [s.x, s.z];
  };
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(400);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.waitForTimeout(120);
  expect(await paused()).toBe(true);
  const frozen = await position();
  await page.keyboard.up('KeyW');
  await page.waitForTimeout(600);
  expect(await position()).toEqual(frozen);
  await page.click('#btn-resume');
  await page.waitForTimeout(350);
  expect(await paused()).toBe(false);
  expect(await hook(page, (g) => g.getControls().throttle)).toBe(false);

  await page.click('#btn-credits');
  expect(await paused()).toBe(true);
  await page.keyboard.press('KeyT');
  await page.keyboard.press('KeyC');
  await expect(page.locator('.fast-travel-overlay')).toBeHidden();
  expect(await hook(page, (g) => g.getCameraMode())).toBe('chase');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.click('#btn-close-credits');
  await expect(page.locator('#pause-overlay')).toBeVisible();
  expect(await paused()).toBe(true);
  const held = await position();
  await hold(page, 'KeyW', 400);
  expect(await position()).toEqual(held);
  await page.click('#btn-resume');
  expect(await paused()).toBe(false);
});

test('E8 pause quality control switches Low, High and Auto and survives reload', async ({ page }) => {
  await open(page);
  await page.evaluate(() => localStorage.removeItem('0711-drive:quality'));
  await open(page);

  await page.keyboard.press('Escape');
  await expect(page.locator('#pause-overlay')).toBeVisible();
  const btn = (mode: 'auto' | 'low' | 'medium' | 'high') =>
    page.locator(`#pause-quality-slot .quality-btn[data-quality="${mode}"]`);
  await expect(btn('auto')).toHaveAttribute('aria-checked', 'true');

  // Choose Low -> level 0, shadows off, survives reload.
  await btn('low').click();
  await expect(btn('low')).toHaveAttribute('aria-checked', 'true');
  expect(await hook(page, (g) => g.getQualityMode())).toBe('low');
  expect(await hook(page, (g) => g.getQualityLevel().level)).toBe(0);
  expect((await stats(page)).shadows).toBe(false);

  await open(page);
  expect(await hook(page, (g) => g.getQualityMode())).toBe('low');
  expect(await hook(page, (g) => g.getQualityLevel().level)).toBe(0);
  await page.keyboard.press('Escape');
  await expect(btn('low')).toHaveAttribute('aria-checked', 'true');

  // Choose High -> level 3, shadows on, survives reload.
  await btn('high').click();
  await expect(btn('high')).toHaveAttribute('aria-checked', 'true');
  expect(await hook(page, (g) => g.getQualityMode())).toBe('high');
  expect(await hook(page, (g) => g.getQualityLevel().level)).toBe(3);

  await open(page);
  expect(await hook(page, (g) => g.getQualityMode())).toBe('high');
  expect(await hook(page, (g) => g.getQualityLevel().level)).toBe(3);
  await page.keyboard.press('Escape');
  await expect(btn('high')).toHaveAttribute('aria-checked', 'true');

  // Choose Auto -> survives reload.
  await btn('auto').click();
  await expect(btn('auto')).toHaveAttribute('aria-checked', 'true');
  await open(page);
  expect(await hook(page, (g) => g.getQualityMode())).toBe('auto');
  await page.keyboard.press('Escape');
  await expect(btn('auto')).toHaveAttribute('aria-checked', 'true');
  await page.evaluate(() => localStorage.removeItem('0711-drive:quality'));
});

test('E9 boundary driving stops cleanly at all four edges and shows the edge notice', async ({ page }, info) => {
  await open(page);
  const edges = [
    { name: 'west', x: B.minX + 18, z: -400, heading: -Math.PI / 2 },
    { name: 'north', x: -360, z: B.minZ + 18, heading: Math.PI },
    { name: 'east-se', x: B.maxX - 3.5, z: 390, heading: Math.PI / 2 },
    { name: 'south', x: -1380, z: B.maxZ - 18, heading: 0 },
  ];
  for (const edge of edges) {
    await teleport(page, edge.x, edge.z, edge.heading);
    await settle(page);
    await page.keyboard.down('KeyW');
    await page.waitForFunction(
      () => {
        const s = (window as any).__VAIHINGEN_TEST__.getState();
        return s.colliding && s.lastBarrierId === 'perimeter';
      },
      undefined,
      { timeout: 10_000 },
    );
    await page.keyboard.up('KeyW');
    const s = await state(page);
    expect(s.lastBarrierId, edge.name).toBe('perimeter');
    expect(s.x, edge.name).toBeGreaterThanOrEqual(B.minX + 1);
    expect(s.x, edge.name).toBeLessThanOrEqual(B.maxX - 1);
    expect(s.z, edge.name).toBeGreaterThanOrEqual(B.minZ + 1);
    expect(s.z, edge.name).toBeLessThanOrEqual(B.maxZ - 1);
    if (edge.name === 'west') {
      await expect(page.locator('.edge-notice.is-visible')).toHaveText('Campus boundary');
      await shot(page, `${info.project.name}-e9-west-edge`);
    }
  }
});

test('E10 fast travel reaches all six new v0.3 destinations and announces their districts', async ({ page }, info) => {
  await open(page);
  const points: any[] = await hook(page, (g) => g.getFastTravelPoints());
  const added = points.filter((p) =>
    ['allmandring_west', 'fraunhofer', 'hlrs', 'dlr_mpa', 'iswa', 'pfaffenwald'].includes(p.id),
  );
  expect(added).toHaveLength(6);

  for (const point of added) {
    await page.keyboard.press('KeyT');
    await expect(page.locator('.fast-travel-overlay')).toBeVisible();
    const item = page.locator(`.fast-travel-item[data-id="${point.id}"]`);
    await item.scrollIntoViewIfNeeded();
    await item.click();
    await expect(page.locator('.fast-travel-overlay')).toBeHidden();
    const s = await state(page);
    expect(speed(s), point.id).toBeLessThan(0.5);
    expect(Math.hypot(s.x - point.seed.x, s.z - point.seed.z), point.id).toBeLessThanOrEqual(25);
    await expect.poll(() => hook(page, (g) => g.getDistrict()), { message: point.id }).toBe(point.district);
    const zone = CAMPUS_ZONES.find((z) => z.id === point.district)!;
    await expect(page.locator('.district-banner.is-visible .district-banner-title'), point.id).toHaveText(zone.title);
    await page.waitForTimeout(400);
    await shot(page, `${info.project.name}-e10-${point.id}`);
    const render = await stats(page);
    expect(render.chunksFailed).toBe(0);
    expect(render.chunkIds).toContain(await hook(page, (g) => g.sampleHeight(g.getState().x, g.getState().z).chunkId));
    expect(await hook(page, (g) => g.isCarClear())).toBe(true);
  }
});

test('E11 forest gravel track drives cleanly at gravel speeds with zero contact', async ({ page }, info) => {
  await open(page);
  const track: [number, number][] = await hook(page, (g) => {
    const polyLen = (pts: [number, number][]) =>
      pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0);
    const roads = g.getCampusRoads() as { name: string; surface?: string; points: [number, number][] }[];
    return roads
      .filter((r) => r.surface === 'gravel' && r.name === 'Pfaffenrainweg')
      .sort((a, b) => polyLen(b.points) - polyLen(a.points))[0].points;
  });
  const h0 = Math.atan2(track[1][0] - track[0][0], track[1][1] - track[0][1]);
  await teleport(page, track[0][0], track[0][1], h0);
  await settle(page);

  let last = await state(page);
  let travelled = 0;
  let sawGravel = false;
  let peakSpeed = 0;
  let peakGap = 0;
  let contact: string | null = null;
  let shotTaken = false;

  await follow(page, track, {
    speed: 14,
    timeoutMs: 35_000,
    done: () => travelled >= 165,
    onState: async (s) => {
      travelled += Math.hypot(s.x - last.x, s.z - last.z);
      last = s;
      const g = await hook(page, (app, position) => app.sampleHeight(position.x, position.z), { x: s.x, z: s.z });
      expect(g, 'ground at the sampled car position').toBeTruthy();
      if (g.kind === 'gravel') sawGravel = true;
      peakGap = Math.max(peakGap, Math.abs(s.y - g.driveY));
      peakSpeed = Math.max(peakSpeed, speed(s));
      if (s.colliding) contact = s.lastBarrierId;
      if (!shotTaken && travelled >= 80) {
        shotTaken = true;
        await shot(page, `${info.project.name}-e11-forest-track`);
      }
    },
  });

  console.log(`E11 gravel track: ${travelled.toFixed(1)} m, peakSpeed ${peakSpeed.toFixed(1)} km/h, peakGap ${peakGap.toFixed(3)} m`);
  expect(contact).toBeNull();
  expect(sawGravel).toBe(true);
  expect(peakSpeed).toBeGreaterThan(20);
  expect(peakSpeed).toBeLessThanOrEqual(50);
  expect(peakGap).toBeLessThan(0.15);
});
