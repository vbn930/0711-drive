/** docs/v0.3-plan.md §3.4 & §6.2: B-SPOT (spots + full campus tour) and B-PEAK (mobile fast-travel transition). */
import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page, type Request } from '@playwright/test';
import { SESSION_ASSET_CACHE_BYTES } from '../../src/world3d/sessionAssetCache.ts';
import { repeatedWorldAssetTransfers, type AssetTransfer } from './assetTransfers.ts';
import { test } from './displayGuard.ts';
import { ORIGIN, OUT_DIR, follow, hook, open, settle, state, stats, teleport } from './helpers.ts';

const SPOT_IDS = ['spawn', 'nwz', 'underpass', 'allmandring_west', 'fraunhofer', 'pfaffenwald'] as const;
/** New eastern column: the lane in front of the Greenteam/Racing Teams hall at Pfaffenwaldring 10/2. */
const EXTRA_BUDGET_SPOTS = [{ name: 'greenteam_hall', x: 291, z: -651, heading: 0 }] as const;

/** Places a hand-made building adds in buildings.json; it must really be drawn near there. */
const BUILDING_SPOTS = (JSON.parse(fs.readFileSync(path.resolve('assets/world/buildings/buildings.json'), 'utf8')) as {
  buildings: { id: string; budgetSpots?: { name: string; x: number; z: number; heading: number }[] }[];
}).buildings.flatMap((b) => (b.budgetSpots ?? []).map((spot) => ({ ...spot, building: b.id })));

const LIMITS = {
  desktop: { drawCalls: 200, triangles: 500_000, textureMiB: 150, playableMiB: 6.0, tourMiB: 15.0, playableS: 3.0 },
  mobile: { drawCalls: 120, triangles: 250_000, textureMiB: 96, playableMiB: 5.0, tourMiB: 14.0, playableS: 5.0 },
} as const;

const manifest = JSON.parse(fs.readFileSync(path.resolve('assets/world/campus/manifest.json'), 'utf8')) as {
  chunks: { id: string; worldPosition: [number, number, number] }[];
};
const MiB = 1024 * 1024;

async function measure(page: Page, profile: 'desktop' | 'mobile') {
  const limit = LIMITS[profile];
  const transferred = async () => (await stats(page)).transferBytes / MiB;
  if (process.env.PLAYWRIGHT_DISABLE_HTTP_CACHE === '1') {
    // Playwright disables the browser HTTP cache while request routing is active.
    await page.route('**/*', (route) => route.continue());
  }
  const transfers: AssetTransfer[] = [];
  const pendingSizes: Promise<void>[] = [];
  const onRequestFinished = (request: Request) => {
    pendingSizes.push((async () => {
      try {
        const sizes = await request.sizes();
        const response = await request.response();
        transfers.push({
          url: request.url(),
          completed: true,
          status: response?.status() ?? 0,
          bodyBytes: sizes.responseBodySize,
        });
      } catch {
        // The page closed while reading sizes; no completed transfer to count.
      }
    })());
  };
  const onRequestFailed = (request: Request) => {
    transfers.push({ url: request.url(), completed: false, status: 0, bodyBytes: 0 });
  };
  page.on('requestfinished', onRequestFinished);
  page.on('requestfailed', onRequestFailed);
  await open(page);
  const playableS = (await page.evaluate(() => performance.now())) / 1000;
  const playableMiB = await transferred();

  const points: Array<{ id: string; seed: { x: number; z: number; heading: number } }> = await hook(
    page,
    (g) => g.getFastTravelPoints(),
  );
  const seedById = new Map(points.map((p) => [p.id, p.seed]));

  const spots: Record<string, { drawCalls: number; triangles: number; textureMiB: number }> = {};
  for (const name of SPOT_IDS) {
    if (name !== 'spawn') {
      const pose = seedById.get(name);
      expect(pose, `fastTravel seed for ${name}`).toBeDefined();
      await teleport(page, pose!.x, pose!.z, pose!.heading);
    }
    const s = await settle(page);
    expect(s.profile).toBe(profile);
    expect(s.drawCalls).toBeGreaterThan(0);
    expect(s.triangles).toBeGreaterThan(0);
    expect(s.worldTextureBytes / MiB).toBeLessThanOrEqual(limit.textureMiB);
    spots[name] = { drawCalls: s.drawCalls, triangles: s.triangles, textureMiB: +(s.worldTextureBytes / MiB).toFixed(1) };
  }

  for (const { name, x, z, heading } of EXTRA_BUDGET_SPOTS) {
    await teleport(page, x, z, heading);
    const s = await settle(page);
    expect(s.profile).toBe(profile);
    expect(s.drawCalls).toBeGreaterThan(0);
    expect(s.triangles).toBeGreaterThan(0);
    expect(s.worldTextureBytes / MiB).toBeLessThanOrEqual(limit.textureMiB);
    spots[name] = { drawCalls: s.drawCalls, triangles: s.triangles, textureMiB: +(s.worldTextureBytes / MiB).toFixed(1) };
  }

  for (const { name, x, z, heading, building } of BUILDING_SPOTS) {
    expect(Object.hasOwn(spots, name), `duplicate budget spot ${name}`).toBe(false);
    await teleport(page, x, z, heading);
    const s = await settle(page);
    expect((await hook(page, (g) => g.getBuildingLevels()))[building], name).toBe('near');
    expect(s.profile, name).toBe(profile);
    expect(s.drawCalls, name).toBeGreaterThan(0);
    expect(s.triangles, name).toBeGreaterThan(0);
    expect(s.worldTextureBytes / MiB).toBeLessThanOrEqual(limit.textureMiB);
    spots[name] = { drawCalls: s.drawCalls, triangles: s.triangles, textureMiB: +(s.worldTextureBytes / MiB).toFixed(1) };
  }

  for (const chunk of manifest.chunks) {
    await teleport(page, chunk.worldPosition[0] + 125, chunk.worldPosition[2] + 125, 0);
    expect((await settle(page)).chunkIds).toContain(chunk.id);
  }
  const tourMiB = await transferred();
  expect((await stats(page)).chunksFailed).toBe(0);
  page.off('requestfinished', onRequestFinished);
  page.off('requestfailed', onRequestFailed);
  await Promise.all(pendingSizes);
  const repeated = repeatedWorldAssetTransfers(transfers, ORIGIN);
  expect(
    repeated,
    `world assets whose full body crossed the network more than once in a tour: ${repeated.join(', ')}`,
  ).toEqual([]);

  const cacheStats = (await hook(page, (g) => g.getAssetCacheStats())) as {
    distinctBytes: number;
    assets: { url: string; bytes: number }[];
  };
  const cacheLimitBytes = SESSION_ASSET_CACHE_BYTES - 4 * MiB;
  const largest = [...cacheStats.assets]
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 5)
    .map(({ url, bytes }) => `${url} ${(bytes / MiB).toFixed(2)} MiB`)
    .join(', ');
  expect(
    cacheStats.distinctBytes,
    `session cache distinct tour assets ${(cacheStats.distinctBytes / MiB).toFixed(2)} MiB exceed ` +
      `${(cacheLimitBytes / MiB).toFixed(2)} MiB of the ${(SESSION_ASSET_CACHE_BYTES / MiB).toFixed(0)} MiB cap; ` +
      `largest: ${largest}`,
  ).toBeLessThanOrEqual(cacheLimitBytes);

  const result = {
    profile,
    playableS: +playableS.toFixed(2),
    playableMiB: +playableMiB.toFixed(2),
    tourMiB: +tourMiB.toFixed(2),
    spots,
  };
  console.log(`BUDGETS ${JSON.stringify(result)}`);
  fs.writeFileSync(path.join(OUT_DIR, `budgets-${profile}.json`), JSON.stringify(result, null, 2));

  for (const [name, s] of Object.entries(spots)) {
    expect.soft(s.drawCalls, `${name} draw calls`).toBeLessThanOrEqual(limit.drawCalls);
    expect.soft(s.triangles, `${name} triangles`).toBeLessThanOrEqual(limit.triangles);
  }
  expect.soft(playableS, 'time to playable (s)').toBeLessThanOrEqual(limit.playableS);
  expect.soft(playableMiB, 'transfer to playable (MiB)').toBeLessThanOrEqual(limit.playableMiB);
  expect.soft(tourMiB, `transfer after touring all ${manifest.chunks.length} chunks (MiB)`).toBeLessThanOrEqual(limit.tourMiB);
}

/** 60 s of real keyboard driving round the loop. */
async function drive60s(page: Page) {
  await open(page);
  const loop: [number, number][] = await hook(page, (g) => g.getRoadLoop());
  await page.waitForTimeout(500);
  await hook(page, (g) => g.resetFrameStats());
  let last = await state(page);
  let metres = 0;
  const end = Date.now() + 60_000;
  await follow(page, loop, {
    speed: 10,
    timeoutMs: 90_000,
    done: () => Date.now() >= end,
    onState: (s) => {
      metres += Math.hypot(s.x - last.x, s.z - last.z);
      last = s;
    },
  });
  const frames = await hook(page, (g) => g.getFrameStats());
  return { metres: Math.round(metres), ...frames };
}

test.describe('desktop', () => {
  test('B-SPOT: budgets at the spots and over a full campus tour', async ({ page }) => {
    await measure(page, 'desktop');
  });

  test('frame time over a 60 s drive (p50, p95, p99, max)', async ({ page, browser, displayGuard: _ }) => {
    const r = await drive60s(page);
    console.log(`FRAMES desktop chrome ${browser.version()} ${JSON.stringify(r)}`);
    fs.writeFileSync(path.join(OUT_DIR, 'frames-desktop.json'), JSON.stringify(r, null, 2));
    expect(r.metres).toBeGreaterThan(450);
    expect(r.count, '60 s desktop frame samples').toBeGreaterThan(100);
    expect(r.medianMs).toBeLessThanOrEqual(22);
    expect(r.p95Ms).toBeLessThanOrEqual(34);
    expect(r.p99Ms).toBeLessThanOrEqual(45);
    expect(r.maxMs).toBeLessThanOrEqual(120);
  });

  test('R1a/R10: first-visit travel & drive has zero late shader links and smooth frames; quality switch causes zero recompiles', async ({ page, displayGuard: _ }) => {
    await page.addInitScript(() => {
      (window as any).__GL_PHASE__ = 'boot';
      (window as any).__GL_LATE_LINKS__ = [] as Array<{ phase: string; t: number }>;
      const origLink = WebGL2RenderingContext.prototype.linkProgram;
      WebGL2RenderingContext.prototype.linkProgram = function (program: WebGLProgram) {
        const phase = (window as any).__GL_PHASE__;
        if (phase !== 'boot') {
          (window as any).__GL_LATE_LINKS__.push({ phase, t: +performance.now().toFixed(1) });
        }
        return origLink.call(this, program);
      };
    });

    await open(page);
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      (window as any).__GL_PHASE__ = 'first-visit';
    });
    await hook(page, (g) => g.resetFrameStats());

    // Visit never-seen destinations spanning all facade materials, gravel tracks, and road-end edge barriers.
    for (const id of ['sbahn', 'fraunhofer', 'allmandring_west', 'hlrs', 'pfaffenwald']) {
      expect(await hook(page, (g, dest) => g.fastTravel(dest), id), id).toBe(true);
      await settle(page);
      const snap = await hook(page, (g) => {
        const s = g.getState();
        const ground = g.sampleHeight(s.x, s.z);
        const st = g.getRenderStats();
        return { chunkId: ground?.chunkId ?? null, loaded: st.chunkIds.includes(ground?.chunkId ?? '') };
      });
      expect(snap.loaded, `${id} ground loaded`).toBe(true);
    }

    // Drive ~120 m along the campus loop from S-Bahn on a first visit.
    expect(await hook(page, (g) => g.fastTravel('sbahn'))).toBe(true);
    const loop: [number, number][] = await hook(page, (g) => g.getRoadLoop());
    let last = await state(page);
    let metres = 0;
    await follow(page, loop, {
      speed: 14,
      timeoutMs: 25_000,
      done: () => metres >= 120,
      onState: (s) => {
        metres += Math.hypot(s.x - last.x, s.z - last.z);
        last = s;
      },
    });

    const firstVisitFrames = await hook(page, (g) => g.getFrameStats());
    const lateDuringVisit: Array<{ phase: string; t: number }> = await page.evaluate(
      () => (window as any).__GL_LATE_LINKS__,
    );
    console.log(`FIRST-VISIT desktop ${JSON.stringify({ metres: Math.round(metres), ...firstVisitFrames, lateLinks: lateDuringVisit.length })}`);
    expect(lateDuringVisit, 'late WebGL shader program links after boot').toEqual([]);
    expect(firstVisitFrames.count, 'first-visit frame samples').toBeGreaterThan(0);
    expect(firstVisitFrames.p99Ms).toBeLessThanOrEqual(50);
    expect(firstVisitFrames.maxMs).toBeLessThanOrEqual(140);

    // Quality mode switch during active play must not trigger shader recompiles and must skip shadows in low mode.
    await page.evaluate(() => {
      (window as any).__GL_PHASE__ = 'quality-switch';
    });
    await hook(page, (g) => g.setQualityMode('high'));
    await page.waitForTimeout(120);
    const highStats = await stats(page);
    expect(highStats.shadows).toBe(true);

    await hook(page, (g) => g.setQualityMode('medium'));
    await page.waitForTimeout(120);
    await hook(page, (g) => g.setQualityMode('low'));
    await page.waitForTimeout(120);
    const lowStats = await stats(page);
    expect(lowStats.shadows).toBe(false);
    expect(lowStats.pixelRatio).toBeLessThan(highStats.pixelRatio);
    expect(lowStats.drawCalls).toBeLessThan(highStats.drawCalls);

    await hook(page, (g) => g.setQualityMode('high'));
    await page.waitForTimeout(120);
    await hook(page, (g) => g.setQualityMode('auto'));
    await page.evaluate(() => localStorage.removeItem('0711-drive:quality'));

    const allLateLinks: Array<{ phase: string; t: number }> = await page.evaluate(
      () => (window as any).__GL_LATE_LINKS__,
    );
    expect(allLateLinks, 'late WebGL shader program links including quality switches').toEqual([]);
  });

  test('R10: saved Low startup then High causes zero additional shader links', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('0711-drive:quality', 'low');
      (window as any).__GL_LINKS__ = 0;
      const origLink = WebGL2RenderingContext.prototype.linkProgram;
      WebGL2RenderingContext.prototype.linkProgram = function (program: WebGLProgram) {
        (window as any).__GL_LINKS__++;
        return origLink.call(this, program);
      };
    });
    const rendered = () => page.evaluate(() => new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const links = () => page.evaluate(() => (window as any).__GL_LINKS__ as number);
    await open(page);
    await rendered();
    expect(await hook(page, (g) => g.getQualityMode())).toBe('low');
    expect((await stats(page)).shadows).toBe(false);
    expect((await stats(page)).drawCalls).toBeGreaterThan(0);
    const bootLinks = await links();
    expect(bootLinks, 'WebGL interception observed boot links').toBeGreaterThan(0);
    await hook(page, (g) => g.setQualityMode('high'));
    await rendered();
    expect(await hook(page, (g) => g.getQualityMode())).toBe('high');
    expect((await stats(page)).shadows).toBe(true);
    expect((await stats(page)).drawCalls).toBeGreaterThan(0);
    // Observe real shadow/render passes, not only the synchronous mode update.
    await page.waitForTimeout(500);
    await rendered();
    const highLinks = await links();
    console.log(`R10 saved Low → High links ${bootLinks} → ${highLinks}, delta ${highLinks - bootLinks}`);
    expect(highLinks, 'Low startup → High additional shader links').toBe(bootLinks);
  });
});

test.describe('mobile emulation (landscape 844x390)', () => {
  test.use({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

  test('B-SPOT: budgets at the spots and over a full campus tour', async ({ page }) => {
    await measure(page, 'mobile');
  });

  test('B-PEAK: mobile fast-travel transition stays within 120 draws, 250k tris, and 96 MiB textures', async ({ page }) => {
    await open(page);
    let delayMs = 0;
    await page.route('**/world/campus/chunks/**', async (route) => {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      await route.continue();
    });

    const pairs: Array<[string, string]> = [
      ['fraunhofer', 'pfaffenwald'],
      ['allmandring_west', 'guesthouse'],
    ];
    const results: Record<string, { peakDraws: number; peakTris: number; peakTexMiB: number; samples: number }> = {};

    for (const [fromId, toId] of pairs) {
      delayMs = 0;
      expect(await hook(page, (g, id) => g.fastTravel(id), fromId)).toBe(true);
      await settle(page);

      delayMs = 1_200;
      let peakDraws = 0;
      let peakTris = 0;
      let peakTexMiB = 0;
      let samples = 0;
      let done = false;

      const travelPromise = hook(page, (g, id) => g.fastTravel(id), toId).finally(() => {
        done = true;
      });

      while (!done) {
        const snap = await hook(page, (g) => {
          const st = g.getState();
          return {
            stats: g.getRenderStats(),
            ground: g.sampleHeight(st.x, st.z),
          };
        });
        expect(snap.ground, `${fromId}->${toId} ground under car`).not.toBeNull();
        expect(snap.stats.chunksLoaded, `${fromId}->${toId} resident chunks`).toBeGreaterThan(0);
        peakDraws = Math.max(peakDraws, snap.stats.drawCalls);
        peakTris = Math.max(peakTris, snap.stats.triangles);
        peakTexMiB = Math.max(peakTexMiB, snap.stats.worldTextureBytes / MiB);
        samples++;
        await page.waitForTimeout(100);
      }
      expect(await travelPromise).toBe(true);
      await settle(page);

      const key = `${fromId}_to_${toId}`;
      results[key] = { peakDraws, peakTris, peakTexMiB: +peakTexMiB.toFixed(1), samples };
      expect(samples, `${key} transition samples`).toBeGreaterThan(0);
      expect(peakDraws, `${key} observed rendered draws`).toBeGreaterThan(0);
      expect(peakTris, `${key} observed rendered triangles`).toBeGreaterThan(0);
      expect(peakDraws, `${key} peak draws`).toBeLessThanOrEqual(LIMITS.mobile.drawCalls);
      expect(peakTris, `${key} peak triangles`).toBeLessThanOrEqual(LIMITS.mobile.triangles);
      expect(peakTexMiB, `${key} peak texture MiB`).toBeLessThanOrEqual(LIMITS.mobile.textureMiB);
    }

    await page.unroute('**/world/campus/chunks/**');
    console.log(`B-PEAK mobile ${JSON.stringify(results)}`);
    fs.writeFileSync(path.join(OUT_DIR, 'budgets-mobile-peak.json'), JSON.stringify(results, null, 2));
  });

  // Report only: a desktop GPU says nothing about a phone's frame rate.
  test('frame time over a 60 s drive (report only)', async ({ page, displayGuard: _ }) => {
    const r = await drive60s(page);
    console.log(`FRAMES mobile-emulation ${JSON.stringify(r)}`);
    fs.writeFileSync(path.join(OUT_DIR, 'frames-mobile.json'), JSON.stringify(r, null, 2));
    expect(r.metres).toBeGreaterThan(450);
    expect(r.count).toBeGreaterThan(100);
  });
});
