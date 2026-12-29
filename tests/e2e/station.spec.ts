/** S-Bahn station in the real game: open ground only with its model, fast travel, failed files, driving and budgets. */
import fs from 'node:fs';
import path from 'node:path';
import { expect, type Browser, type Page } from '@playwright/test';
import { OUT_DIR, hook, open, settle, shot, state, stats, teleport, test } from './helpers.ts';

type Levels = Record<string, 'near' | 'far' | null>;
const levels = (page: Page): Promise<Levels> => hook(page, (g) => g.getStationLevels());
const MODELS = '**/derived/station/*.glb.gz';
const PLAZA = { x: -251.85, z: -207.35, rim: 14.35 };
/** North-east of the plaza, looking at it; `d` metres from its edge. */
const plazaView = (page: Page, d: number) => {
  const r = PLAZA.rim + d;
  return teleport(page, PLAZA.x + r * Math.sin(0.9), PLAZA.z + r * Math.cos(0.9), 0.9 + Math.PI);
};

/** A place inside each opening, and open ground beside it on the same chunk. */
const PROBES: [string, number, number, number, number][] = [
  ['plaza west', -258, -207, -272, -199],
  ['plaza east', -245, -207, -231, -196],
  ['trench', -263, -192.5, -272, -186],
  ['service stair', -236.3, -194.6, -230, -188],
  ['exit a', -197.2, -53.9, -207, -58],
  ['exit b', -185.8, -22.2, -196, -10],
];

/** Checks every rendered frame for ground that is missing where the ground beside it is drawn. */
async function watchForHoles(page: Page): Promise<() => Promise<{ frames: number; open: number; holes: string[] }>> {
  await page.evaluate((probes) => {
    const game = (window as any).__VAIHINGEN_TEST__;
    const result = { frames: 0, open: 0, holes: [] as string[], stop: false };
    (window as any).__HOLES__ = result;
    const look = () => {
      if (result.stop) return;
      result.frames++;
      for (const [name, x, z, besideX, besideZ] of probes) {
        if (!game.probeGround(besideX, besideZ)) continue;
        const hit = game.probeGround(x, z);
        if (!hit) result.holes.push(`${name} at frame ${result.frames}: ${JSON.stringify(game.getStationLevels())}`);
        else if (!hit.name.endsWith('_terrain')) result.open++;
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, PROBES);
  return () => page.evaluate(() => {
    const result = (window as any).__HOLES__;
    result.stop = true;
    return result;
  });
}

test('shows the station near and far, and closes the ground where it is not drawn', async ({ page }) => {
  await open(page);
  await plazaView(page, 10);
  await settle(page);
  expect(await levels(page)).toEqual({ plaza: 'near', stops: 'near' });
  for (const [name, x, z] of PROBES) {
    const hit = await hook(page, (g, [px, pz]) => g.probeGround(px, pz), [x, z]);
    expect(hit, name).not.toBeNull();
    expect(hit.name, name).not.toContain('_terrain');
  }
  await shot(page, 'station-plaza');
  await teleport(page, -60, 40, -2.4);
  await settle(page);
  expect((await levels(page)).plaza).toBe('far');
  await teleport(page, 100, 700, 0);
  await settle(page);
  expect(await levels(page)).toEqual({ plaza: null, stops: null });
});

test('never shows a hole while models load slowly, during fast travel and repeated tile changes', async ({ page }) => {
  test.setTimeout(120_000);
  await page.route(MODELS, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.continue().catch(() => {});
  });
  await open(page);
  const holes = await watchForHoles(page);
  // Seen late: the car is already there when the models arrive.
  await plazaView(page, 12);
  await page.waitForTimeout(300);
  await settle(page);
  expect((await levels(page)).plaza).toBe('near');
  // Every chunk unloads and loads again, twice while the models are still on their way.
  const seen: number[] = [];
  for (const wait of [0, 250, 900, 0]) {
    await teleport(page, 100, 700, 0);
    await page.waitForTimeout(wait);
    await plazaView(page, 12);
    await page.waitForTimeout(wait);
    seen.push((await stats(page)).chunksFailed);
  }
  expect(Math.max(...seen)).toBe(0);
  await settle(page);
  const first = await stats(page);
  // Away and back by fast travel; on arrival the station is complete.
  for (const id of ['hlrs', 'sbahn', 'pfaffenwald', 'sbahn']) {
    expect(await hook(page, (g, dest) => g.fastTravel(dest), id), id).toBe(true);
    if (id === 'sbahn') expect((await levels(page)).stops).toBe('near');
    else expect(await levels(page)).toEqual({ plaza: null, stops: null });
    await settle(page);
  }
  await plazaView(page, 12);
  const again = await settle(page);
  expect(again.drawCalls).toBe(first.drawCalls);
  expect(again.triangles).toBe(first.triangles);
  const result = await holes();
  console.log(`HOLES frames ${result.frames}, open samples ${result.open}, holes ${result.holes.length}`);
  expect(result.holes).toEqual([]);
  expect(result.frames).toBeGreaterThan(100);
  expect(result.open).toBeGreaterThan(100);
});

test('keeps closed ground and solid walls when the models are missing, and recovers when they return', async ({ page, problems }) => {
  await page.route(MODELS, (route) => route.fulfill({ status: 404 }));
  await open(page);
  const holes = await watchForHoles(page);
  await plazaView(page, 12);
  await page.waitForTimeout(800);
  expect(await levels(page)).toEqual({ plaza: null, stops: null });
  expect((await hook(page, (g) => g.probeGround(-258, -207))).name).toContain('_terrain');
  expect(await hook(page, (g) => g.fastTravel('sbahn'))).toBe(true);
  expect(await levels(page)).toEqual({ plaza: null, stops: null });
  await page.unroute(MODELS);
  await plazaView(page, 12);
  await page.waitForFunction(() => (window as any).__VAIHINGEN_TEST__.getStationLevels().plaza === 'near', undefined, { timeout: 40_000 });
  expect((await holes()).holes).toEqual([]);
  expect(problems.length).toBeGreaterThan(0);
  expect(problems.every((p) => p.includes('404'))).toBe(true);
  problems.length = 0;
});

test('starts without the station file', async ({ page, problems }) => {
  await page.route('**/derived/station/station.json', (route) => route.fulfill({ status: 404 }));
  await open(page);
  await plazaView(page, 12);
  await settle(page);
  expect(await levels(page)).toEqual({});
  expect((await hook(page, (g) => g.probeGround(-258, -207))).name).toContain('_terrain');
  expect(problems.every((p) => p.includes('404'))).toBe(true);
  problems.length = 0;
});

test('stops the car at the edge of the plaza and lets it drive on around it', async ({ page }) => {
  await open(page);
  for (const angle of [0.4, 1.6, 5.2]) {
    const r = PLAZA.rim + 9;
    await teleport(page, PLAZA.x + r * Math.sin(angle), PLAZA.z + r * Math.cos(angle), angle + Math.PI);
    await settle(page);
    await page.keyboard.down('KeyW');
    let nearest = Infinity;
    let hit = false;
    for (let i = 0; i < 60; i++) {
      await page.waitForTimeout(50);
      const s = await state(page);
      nearest = Math.min(nearest, Math.hypot(s.x - PLAZA.x, s.z - PLAZA.z));
      hit ||= s.colliding;
    }
    await page.keyboard.up('KeyW');
    expect(hit, `contact from ${angle}`).toBe(true);
    // Half a car length outside the edge; it may slide along the wall, but not over it.
    expect(nearest, `from ${angle}`).toBeGreaterThan(PLAZA.rim + 0.8);
    // Backing off works, so the car is not stuck in the wall.
    const before = await state(page);
    await page.keyboard.down('KeyS');
    await page.waitForTimeout(1500);
    await page.keyboard.up('KeyS');
    const after = await state(page);
    expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeGreaterThan(0.5);
  }
});

test('turns the lights on at night without a new shader or texture', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__LINKS__ = 0;
    const link = WebGL2RenderingContext.prototype.linkProgram;
    WebGL2RenderingContext.prototype.linkProgram = function (program: WebGLProgram) {
      (window as any).__LINKS__++;
      return link.call(this, program);
    };
  });
  const links = () => page.evaluate(() => (window as any).__LINKS__ as number);
  await open(page);
  const atBoot = await links();
  await plazaView(page, 10);
  const day = await settle(page);
  await hook(page, (g) => g.setTimeOfDay('night'));
  await page.waitForTimeout(200);
  const night = await settle(page);
  await shot(page, 'station-night');
  expect(night.worldTextureBytes).toBe(day.worldTextureBytes);
  expect(night.drawCalls).toBe(day.drawCalls);
  // Redrawing the reflected sky uses three's own small filter programs, not a world material.
  expect(await links()).toBeLessThanOrEqual(atBoot + 2);
});

const LIMITS = {
  desktop: { drawCalls: 200, triangles: 500_000, textureMiB: 150, initialMiB: 6 },
  mobile: { drawCalls: 120, triangles: 250_000, textureMiB: 96, initialMiB: 5 },
} as const;

/** The heaviest poses found by driving every road around the station, and the plaza from all sides. */
async function measure(page: Page, browser: Browser, profile: keyof typeof LIMITS) {
  await open(page);
  const { transferBytes: initialBytes } = await stats(page);
  const cdp = await browser.newBrowserCDPSession();
  const { gpu } = await cdp.send('SystemInfo.getInfo');
  await cdp.detach();
  const renderer = String(gpu.auxAttributes?.glRenderer ?? 'unknown');
  expect(initialBytes).toBeGreaterThan(0);
  expect(initialBytes / (1024 * 1024)).toBeLessThanOrEqual(LIMITS[profile].initialMiB);
  await hook(page, (g) => g.setQualityMode('high'));
  await hook(page, (g) => g.resetFrameStats());
  // Observe every rendered frame through the pose changes, not only after loading.
  const observer = await page.evaluateHandle(() => {
    const game = (window as any).__VAIHINGEN_TEST__;
    const peak = { drawCalls: 0, triangles: 0, textureMiB: 0, samples: 0, stop: false };
    function sample() {
      if (peak.stop) return;
      const s = game.getRenderStats();
      peak.drawCalls = Math.max(peak.drawCalls, s.drawCalls);
      peak.triangles = Math.max(peak.triangles, s.triangles);
      peak.textureMiB = Math.max(peak.textureMiB, s.worldTextureBytes / 1024 / 1024);
      peak.samples++;
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
    return peak;
  });
  expect(await hook(page, (g) => g.fastTravel('sbahn'))).toBe(true);
  // Verify that the measured route actually draws both station parts.
  await plazaView(page, 10);
  await settle(page);
  expect(await levels(page)).toEqual({ plaza: 'near', stops: 'near' });
  const poses = [[-91.9, -154.2, 4.91], [-263, -277.5, -0.06], [-274.4, -168.4, 2.62], [35.2, -33.8, 5.33], [6.4, -12.4, 5.53], [-185, -45, 0]];
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4;
    poses.push([PLAZA.x + 26 * Math.sin(angle), PLAZA.z + 26 * Math.cos(angle), angle + Math.PI]);
  }
  // Along the loop in both directions: tiles stay loaded behind a car, so this is heavier than single jumps.
  const loop = (await hook(page, (g) => g.getRoadLoop())).filter(([x, z]) => x > -480 && x < 160 && z > -330 && z < 200);
  for (const line of [loop, [...loop].reverse()]) {
    let last = line[0];
    for (const p of line.slice(1)) {
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 15) continue;
      poses.push([p[0], p[1], Math.atan2(p[0] - last[0], p[1] - last[1])]);
      last = p;
    }
  }
  const peak = { drawCalls: 0, triangles: 0, textureMiB: 0 };
  let samples = 0;
  for (const [x, z, heading] of poses) {
    await teleport(page, x, z, heading);
    const s = await settle(page);
    expect(s.profile).toBe(profile);
    expect(s.drawCalls).toBeGreaterThan(0);
    expect(s.triangles).toBeGreaterThan(0);
    peak.drawCalls = Math.max(peak.drawCalls, s.drawCalls);
    peak.triangles = Math.max(peak.triangles, s.triangles);
    peak.textureMiB = Math.max(peak.textureMiB, s.worldTextureBytes / 1024 / 1024);
    const observed = await observer.evaluate((p) => p.samples);
    expect(observed, `rendered frames at ${x}, ${z}`).toBeGreaterThan(samples);
    samples = observed;
  }
  const transition = await observer.evaluate((p) => { p.stop = true; return p; });
  await observer.dispose();
  expect(transition.samples).toBeGreaterThan(poses.length);
  peak.drawCalls = Math.max(peak.drawCalls, transition.drawCalls);
  peak.triangles = Math.max(peak.triangles, transition.triangles);
  peak.textureMiB = Math.max(peak.textureMiB, transition.textureMiB);
  const frames = await hook(page, (g) => g.getFrameStats());
  const report = { ...peak, initialBytes, renderer, browser: browser.version(), samples: transition.samples, frames };
  console.log(`STATION ${profile} ${JSON.stringify(report)}`);
  fs.writeFileSync(path.join(OUT_DIR, `station-${profile}.json`), JSON.stringify(report, null, 2));
  expect(peak.drawCalls).toBeLessThanOrEqual(LIMITS[profile].drawCalls);
  expect(peak.triangles).toBeLessThanOrEqual(LIMITS[profile].triangles);
  expect(peak.textureMiB).toBeLessThanOrEqual(LIMITS[profile].textureMiB);
  await plazaView(page, 10);
  await settle(page);
  await shot(page, `station-${profile}-near`);
}

test('desktop budgets around the station', async ({ page, browser }) => measure(page, browser, 'desktop'));

test.describe('phone', () => {
  test.use({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  test('mobile budgets around the station', async ({ page, browser }) => measure(page, browser, 'mobile'));
});

test('repeated day/night reflection changes release old GPU targets', async ({ page }) => {
  await page.addInitScript(() => {
    const live = new Set<WebGLFramebuffer>();
    const create = WebGL2RenderingContext.prototype.createFramebuffer;
    const del = WebGL2RenderingContext.prototype.deleteFramebuffer;
    WebGL2RenderingContext.prototype.createFramebuffer = function () {
      const result = create.call(this);
      if (result) live.add(result);
      return result;
    };
    WebGL2RenderingContext.prototype.deleteFramebuffer = function (f) {
      if (f) live.delete(f);
      return del.call(this, f);
    };
    (window as any).__liveFramebuffers = () => live.size;
  });
  const count = () => page.evaluate(() => (window as any).__liveFramebuffers() as number);
  await open(page);
  await plazaView(page,10);
  await settle(page);
  // One complete cycle warms the already-existing paths, subsequent cycles
  // must not accumulate backing targets.
  for (const t of ['night','day']) {
    await hook(page, (g, time) => g.setTimeOfDay(time), t);
    await settle(page);
  }
  const before = await count();
  for (let i=0;i<3;i++) {
    for (const t of ['night','day']) {
      await hook(page, (g, time) => g.setTimeOfDay(time), t);
      await settle(page);
    }
  }
  const after = await count();
  console.log('PMREM framebuffers', before, after);
  expect(after).toBeLessThanOrEqual(before);
});
