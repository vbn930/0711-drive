/** Informatik and NWZ II: models and made ground in the real game, and LoD2 when a file is missing. */
import { expect, type Page } from '@playwright/test';
import { hook, open, settle, shot, stats, teleport, test } from './helpers.ts';

const levels = (page: Page): Promise<Record<string, 'near' | 'far' | null>> => hook(page, (g) => g.getBuildingLevels());
/** East of Informatik, looking along Universitätsstraße; the camera is `d` metres from the building. */
const east = (page: Page, d: number) => teleport(page, 7.4 + d - 140, -113.1, -1.656);

test('shows the models, switches near and far with a gap between, and unloads them', async ({ page }) => {
  await open(page);
  await teleport(page, 300, -600, 0);
  await settle(page);
  await east(page, 150);
  await settle(page);
  expect((await levels(page)).informatik).toBe('far');
  await east(page, 130);
  await settle(page);
  expect((await levels(page)).informatik).toBe('near');
  await east(page, 150);
  await settle(page);
  expect((await levels(page)).informatik, 'still near inside the hysteresis').toBe('near');
  await east(page, 175);
  await settle(page);
  expect((await levels(page)).informatik).toBe('far');
  await teleport(page, -427.8, -40.4, 2.28);
  await settle(page);
  expect((await levels(page)).nwz2).toBe('near');
  await shot(page, 'buildings-nwz2');
  await teleport(page, 100, 700, 0);
  await settle(page);
  expect(await levels(page)).toEqual({});
});

test('drives around Informatik over the car park without leaving the ground or getting stuck', async ({ page }) => {
  await open(page);
  await teleport(page, -117, -112, Math.PI);
  await settle(page);
  await page.keyboard.down('KeyW');
  const heights: number[] = [];
  let last: any;
  for (let i = 0; i < 150 && !(last?.z < -150); i++) {
    await page.waitForTimeout(50);
    last = await hook(page, (g) => {
      const s = g.getState();
      return { ...s, ground: g.sampleHeight(s.x, s.z) };
    });
    heights.push(Math.abs(last.y - last.ground.driveY));
  }
  await page.keyboard.up('KeyW');
  expect(last.z).toBeLessThan(-150);
  expect(Math.max(...heights)).toBeLessThan(0.15);
});

test('keeps the LoD2 buildings and the game when the model files are missing', async ({ page, problems }) => {
  await page.route('**/derived/buildings/models/**', (route) => route.fulfill({ status: 404 }));
  await open(page);
  await teleport(page, -140.9, -198.8, -0.171);
  await page.waitForTimeout(1500);
  expect(await levels(page)).toMatchObject({ informatik: null });
  expect((await stats(page)).triangles).toBeGreaterThan(50_000);
  expect(problems.length).toBeGreaterThan(0);
  expect(problems.every((p) => p.includes('404'))).toBe(true);
  problems.length = 0;
});

test('starts without the buildings file', async ({ page, problems }) => {
  await page.route('**/derived/buildings/buildings.json', (route) => route.fulfill({ status: 404 }));
  await open(page);
  await teleport(page, -140.9, -198.8, -0.171);
  await settle(page);
  expect(await levels(page)).toEqual({});
  expect(problems.every((p) => p.includes('404'))).toBe(true);
  problems.length = 0;
});

test('starts without the campus signs and keeps world layers usable', async ({ page, problems }) => {
  await page.route('**/derived/signs/signs.json', (route) => route.fulfill({ status: 404 }));
  await open(page);
  expect(await hook(page, (g) => g.fastTravel('nwz'))).toBe(true);
  const loaded = await settle(page);
  expect(loaded.triangles).toBeGreaterThan(50_000);
  expect((await levels(page)).nwz2).toMatch(/near|far/);
  expect(problems.length).toBeGreaterThan(0);
  expect(problems.every((p) => p.includes('404') && !p.includes('pageerror:'))).toBe(true);
  problems.length = 0;
});

test('settling ignores a short idle gap before a queued chunk starts', async ({ page }) => {
  await page.evaluate(() => {
    let sample = 0;
    (window as any).__VAIHINGEN_TEST__ = {
      getRenderStats() {
        sample++;
        return {
          chunksFailed: 0,
          pending: sample === 4 || sample === 5 ? 1 : 0,
          chunkIds: sample > 5 ? ['initial', 'queued'] : ['initial'],
        };
      },
    };
  });
  expect((await settle(page)).chunkIds).toEqual(['initial', 'queued']);
});

test('settling waits for resident chunk IDs to stop changing even with no pending requests', async ({ page }) => {
  await page.evaluate(() => {
    let sample = 0;
    (window as any).__VAIHINGEN_TEST__ = {
      getRenderStats() {
        sample++;
        return { chunksFailed: 0, pending: 0, chunkIds: sample <= 6 ? ['chunk-'+sample] : ['final'], sample };
      },
    };
  });
  const result = await settle(page);
  expect(result.chunkIds).toEqual(['final']);
  expect(result.sample).toBeGreaterThanOrEqual(11);
});
