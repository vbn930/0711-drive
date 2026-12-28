/** docs/v0.2-plan.md §5.3: measured at four spots, desktop and emulated mobile. */
import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { OUT_DIR, follow, hook, open, settle, state, stats, teleport, test } from './helpers.ts';

const SPOTS = {
  spawn: null,
  nwz: { x: -296, z: -116, heading: -1.45 },
  underpass: { x: -454.4, z: -231.5, heading: 3.08 },
  forestEdge: { x: -238, z: -470, heading: 0 },
} as const;

const LIMITS = {
  desktop: { drawCalls: 200, triangles: 500_000, textureMiB: 150, playableMiB: 6, tourMiB: 7, playableS: 3 },
  mobile: { drawCalls: 120, triangles: 250_000, textureMiB: 96, playableMiB: 5, tourMiB: 6.5, playableS: 5 },
} as const;

const manifest = JSON.parse(fs.readFileSync(path.resolve('experiments/campus/fixtures/pilot/manifest.json'), 'utf8')) as {
  chunks: { id: string; worldPosition: [number, number, number] }[];
};
const MiB = 1024 * 1024;

async function measure(page: Page, profile: 'desktop' | 'mobile') {
  const limit = LIMITS[profile];
  const transferred = async () => (await stats(page)).transferBytes / MiB;
  await open(page);
  const playableS = (await page.evaluate(() => performance.now())) / 1000;
  const playableMiB = await transferred();

  const spots: Record<string, { drawCalls: number; triangles: number; textureMiB: number }> = {};
  for (const [name, pose] of Object.entries(SPOTS)) {
    if (pose) await teleport(page, pose.x, pose.z, pose.heading);
    const s = await settle(page);
    expect(s.profile).toBe(profile);
    expect(s.drawCalls).toBeGreaterThan(0);
    expect(s.triangles).toBeGreaterThan(0);
    expect(s.worldTextureBytes / MiB).toBeLessThanOrEqual(limit.textureMiB);
    spots[name] = { drawCalls: s.drawCalls, triangles: s.triangles, textureMiB: +(s.worldTextureBytes / MiB).toFixed(1) };
  }

  for (const chunk of manifest.chunks) {
    await teleport(page, chunk.worldPosition[0] + 125, chunk.worldPosition[2] + 125, 0);
    expect((await settle(page)).chunkIds).toContain(chunk.id);
  }
  const tourMiB = await transferred();
  expect((await stats(page)).chunksFailed).toBe(0);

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
  expect.soft(tourMiB, 'transfer after touring all chunks (MiB)').toBeLessThanOrEqual(limit.tourMiB);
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
  test('budgets at four spots and over a full tour', async ({ page }) => {
    await measure(page, 'desktop');
  });

  test('frame time over a 60 s drive', async ({ page, browser }) => {
    const r = await drive60s(page);
    console.log(`FRAMES desktop chrome ${browser.version()} ${JSON.stringify(r)}`);
    fs.writeFileSync(path.join(OUT_DIR, 'frames-desktop.json'), JSON.stringify(r, null, 2));
    expect(r.metres).toBeGreaterThan(450);
    expect(r.medianMs).toBeLessThanOrEqual(22);
    expect(r.p95Ms).toBeLessThanOrEqual(34);
  });
});

test.describe('mobile emulation', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

  test('budgets at four spots and over a full tour', async ({ page }) => {
    await measure(page, 'mobile');
  });

  // Report only: a desktop GPU says nothing about a phone's frame rate.
  test('frame time over a 60 s drive (report only)', async ({ page }) => {
    const r = await drive60s(page);
    console.log(`FRAMES mobile-emulation ${JSON.stringify(r)}`);
    fs.writeFileSync(path.join(OUT_DIR, 'frames-mobile.json'), JSON.stringify(r, null, 2));
    expect(r.metres).toBeGreaterThan(450);
    expect(r.count).toBeGreaterThan(100);
  });
});
