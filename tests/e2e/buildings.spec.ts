/** Informatik, NWZ II and the Mensa: models and made ground in the real game, and LoD2 when a file is missing. */
import { expect, type Page } from '@playwright/test';
import { follow, hook, open, settle, shot, state, stats, teleport, test } from './helpers.ts';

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
  // The old (100, 700) endpoint now legitimately streams B001's eastern chunk.
  // The NW forest tile c_2026_21600 has no buildings; every registered model
  // chunk is > 1 km away from (-1400, -1100), outside the 450 m unload radius.
  await teleport(page, -1400, -1100, 0);
  await settle(page);
  expect(await levels(page)).toEqual({});
});

test('east B001 late fetch, near/far and unmount', async ({ page }) => {
  await open(page);
  const requested = () => page.evaluate(() => performance.getEntriesByType('resource').map(e => e.name).filter(n => n.includes('/models/east-b001')));
  expect(await requested()).toEqual([]);
  await teleport(page, 200, 690, Math.PI / 2);
  await settle(page);
  expect((await levels(page))['east-b001']).toBe('far');
  expect((await requested()).some(n => n.endsWith('/east-b001-far.glb.gz'))).toBe(true);
  await shot(page, 'east-b001-runtime-far');
  await teleport(page, 330, 700, Math.PI / 2);
  await settle(page);
  expect((await levels(page))['east-b001']).toBe('near');
  expect((await requested()).some(n => n.endsWith('/east-b001.glb.gz'))).toBe(true);
  await shot(page, 'east-b001-runtime-near');
  await teleport(page, 200, 690, Math.PI / 2);
  await settle(page);
  expect((await levels(page))['east-b001']).toBe('far');
  await teleport(page, -1400, -1100, 0);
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

/** North of the Mensa on Pfaffenwaldring, looking south at the bridge over the road; `d` metres from the building. */
const northOfMensa = (page: Page, d: number) => teleport(page, -447.6, -318 - d, 0);

test('the Mensa switches between far and near and gives LoD2 back when its chunk goes', async ({ page }) => {
  await open(page);
  // Nothing of the Mensa is part of the first download.
  const requested = () => page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('/mensa')));
  expect(await requested()).toEqual([]);
  await northOfMensa(page, 190);
  await settle(page);
  expect((await levels(page)).mensa).toBe('far');
  await shot(page, 'mensa-far');
  await northOfMensa(page, 30);
  await settle(page);
  expect((await levels(page)).mensa).toBe('near');
  await shot(page, 'mensa-near');
  await teleport(page, 100, 700, 0);
  await settle(page);
  expect(await levels(page)).not.toHaveProperty('mensa');
});

test('a car drives through under the Mensa in both directions without contact', async ({ page }) => {
  await open(page);
  const ends: [number, number][] = [[-454.45, -230.37], [-448.02, -321.14]];
  for (const [from, to, name] of [[ends[0], ends[1], 'north'], [ends[1], ends[0], 'south']] as const) {
    await teleport(page, from[0], from[1], Math.atan2(to[0] - from[0], to[1] - from[1]));
    await settle(page);
    expect((await levels(page)).mensa).toBe('near');
    const contacts: string[] = [];
    let half = false;
    const start = await state(page);
    await follow(page, [from, to], {
      speed: 8,
      done: (s) => Math.hypot(s.x - from[0], s.z - from[1]) > 82,
      onState: async (s) => {
        if (s.colliding) contacts.push(s.lastBarrierId);
        if (!half && Math.abs(s.z - start.z) > 40) (half = true), await shot(page, `mensa-under-to-${name}`);
      },
    });
    expect(contacts, name).toEqual([]);
  }
});

test('keeps the LoD2 Mensa, with its walls, when only its model files are missing', async ({ page, problems }) => {
  await page.route('**/derived/buildings/models/mensa*', (route) => route.fulfill({ status: 404 }));
  await open(page);
  await northOfMensa(page, 30);
  await page.waitForTimeout(1500);
  expect((await levels(page)).mensa).toBeNull();
  await shot(page, 'mensa-lod2');
  // A verified, clear start on the southern approach, 8 m beside the road.
  // Deterministic physics hits the LoD2 wall after 8.29 m (1.80 s simulated).
  const start = [-445.84120045281907, -240.77081024548067, 3.069259496567433] as const;
  await teleport(page, ...start);
  await settle(page);
  const pose = await state(page);
  expect(Math.hypot(pose.x-start[0],pose.z-start[1])).toBeLessThan(0.1);
  expect(await hook(page, g => g.isCarClear())).toBe(true);
  await page.keyboard.down('KeyW');
  try {
    await expect.poll(async () => (await state(page)).lastBarrierId, { timeout: 10_000 }).toBe('building:DEBW_5221000Qycz');
  } finally { await page.keyboard.up('KeyW'); }
  expect(problems.length).toBeGreaterThan(0);
  expect(problems.every((p) => p.includes('404'))).toBe(true);
  problems.length = 0;
});

test('uses coherent LoD2 walls when the Mensa far model lacks near collision geometry', async ({ page, problems }) => {
  await page.route('**/derived/buildings/models/mensa.glb.gz', route => route.fulfill({ status:404 }));
  await open(page);
  await northOfMensa(page,190);
  await settle(page);
  expect((await levels(page)).mensa).toBe('far');
  await northOfMensa(page,30);
  await settle(page);
  expect((await levels(page)).mensa).toBeNull();
  // Verified clear starting pose close to the visible LoD2 wall.
  const start=[-439.6,-295,0] as const;
  await teleport(page,...start);
  await settle(page);
  expect(await hook(page,g=>g.isCarClear())).toBe(true);
  await page.keyboard.down('KeyW');
  try {
    await expect.poll(async()=> (await state(page)).lastBarrierId,{timeout:10_000}).toBe('building:DEBW_5221000Qycz');
  } finally { await page.keyboard.up('KeyW'); }
  await northOfMensa(page,190);
  await settle(page);
  expect((await levels(page)).mensa).toBe('far');
  expect(problems.length).toBeGreaterThan(0);
  expect(problems.every(p=>p.includes('404'))).toBe(true);
  problems.length=0;
});
