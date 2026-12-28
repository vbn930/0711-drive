/** Emulated phone (touch, DPR 3). Nothing here has run on a real device. */
import { expect, type Page } from '@playwright/test';
import { centre, hook, open, settle, shot, state, stats, test, touchSession, wrap } from './helpers.ts';

const PORTRAIT = { width: 390, height: 844 };
const LANDSCAPE = { width: 844, height: 390 };

test.use({ viewport: PORTRAIT, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

const control = (page: Page, name: string) => page.locator(`.touch-btn[data-control="${name}"]`);
const speed = async (page: Page) => Math.abs((await state(page)).speedKmh);

/** Every control at least 44 px, on screen, clear of each other and of the attribution. */
async function expectLayout(page: Page, viewport: { width: number; height: number }) {
  await expect(page.locator('.touch-btn')).toHaveCount(9);
  const boxes = await page.locator('.touch-btn').evaluateAll((nodes) =>
    nodes.map((n) => {
      const r = n.getBoundingClientRect();
      return { name: (n as HTMLElement).dataset.control!, x: r.x, y: r.y, w: r.width, h: r.height };
    }),
  );
  for (const b of boxes) expect(Math.min(b.w, b.h), b.name).toBeGreaterThanOrEqual(44);
  const all = [...boxes];
  for (const name of ['.credits-bar', '.nav-card', '.speed-card', '#hud-minimap']) {
    const element = page.locator(name);
    await expect(element).toBeVisible();
    const { x, y, width, height } = (await element.boundingBox())!;
    all.push({ name, x, y, w: width, h: height });
  }
  for (const b of all) {
    expect(b.x, b.name).toBeGreaterThanOrEqual(0);
    expect(b.y, b.name).toBeGreaterThanOrEqual(0);
    expect(b.x + b.w, b.name).toBeLessThanOrEqual(viewport.width + 0.5);
    expect(b.y + b.h, b.name).toBeLessThanOrEqual(viewport.height + 0.5);
  }
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i];
      const b = all[j];
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      expect(overlap, `${a.name} overlaps ${b.name}`).toBe(false);
    }
  }
  expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual([0, 0]);
  const canvas = (await page.locator('#canvas-host canvas').boundingBox())!;
  expect([canvas.width, canvas.height]).toEqual([viewport.width, viewport.height]);
}

test('M1 the touch UI fits a portrait phone', async ({ page }) => {
  await open(page);
  await expectLayout(page, PORTRAIT);
  await page.waitForTimeout(900);
  await shot(page, 'mobile-m1-portrait');
});

test('M2 two fingers drive and turn; release stops; brake then reverse', async ({ page }) => {
  await open(page);
  const touch = await touchSession(page);
  const start = await state(page);
  const left = await centre(control(page, 'steerLeft'), 1);
  const gas = await centre(control(page, 'throttle'), 2);
  await touch.start(left, gas);
  await page.waitForTimeout(1600);
  const turning = await state(page);
  expect(turning.speedKmh).toBeGreaterThan(12);
  expect(Math.abs(wrap(turning.heading - start.heading))).toBeGreaterThan(0.2);
  expect(turning.steerAngle).toBeGreaterThan(0);
  await shot(page, 'mobile-m2-driving');
  await touch.end();
  const atRelease = await speed(page);
  expect(await hook(page, (g) => g.getControls())).toMatchObject({ throttle: false, steerLeft: false });
  await page.waitForTimeout(600);
  const released = await state(page);
  expect(released.speedKmh).toBeLessThan(atRelease);
  expect(released.steerAngle).toBe(0);
  await expect(control(page, 'throttle')).not.toHaveClass(/is-pressed/);

  await touch.start(await centre(control(page, 'brake'), 3));
  await expect.poll(async () => (await state(page)).gear, { timeout: 8000 }).toBe('R');
  await touch.end();
});

test('M3 a drag looks around; every action button works', async ({ page }) => {
  await open(page);
  const touch = await touchSession(page);
  const tap = async (name: string) => {
    await touch.start(await centre(control(page, name), 5));
    await touch.end();
    await page.waitForTimeout(200);
  };

  const before = await state(page);
  await touch.start({ x: 90, y: 430, id: 4 });
  for (let i = 1; i <= 8; i++) await touch.move({ x: 90 + i * 22, y: 430, id: 4 });
  await touch.end();
  await page.waitForTimeout(200);
  expect(Math.abs((await hook(page, (g) => g.getCamera())).yaw)).toBeGreaterThan(0.6);
  const looked = await state(page);
  expect(looked.steerAngle).toBe(0);
  expect([looked.x, looked.z]).toEqual([before.x, before.z]);
  await shot(page, 'mobile-m3-look');

  await tap('switch');
  expect((await hook(page, (g) => g.getFleet())).activeId).toBe('ember');
  await tap('reset');
  expect(await speed(page)).toBeLessThan(0.5);
  await tap('camera');
  expect(await hook(page, (g) => g.getCameraMode())).toBe('hood');
  await shot(page, 'mobile-m3-hood');
  await tap('camera');
  expect(await hook(page, (g) => g.getCameraMode())).toBe('chase');

  await tap('pause');
  expect(await hook(page, (g) => g.getPaused())).toBe(true);
  await shot(page, 'mobile-m3-paused');
  await page.locator('#btn-resume').tap();
  expect(await hook(page, (g) => g.getPaused())).toBe(false);

  await tap('travel');
  await expect(page.locator('.fast-travel-overlay')).toBeVisible();
  await shot(page, 'mobile-m3-fast-travel');
  await page.locator('.fast-travel-item[data-id="informatik"]').tap();
  await expect(page.locator('.fast-travel-overlay')).toBeHidden();
  await expect.poll(() => hook(page, (g) => g.getDistrict())).toBe('informatik');
  await page.waitForTimeout(900);
  await shot(page, 'mobile-m3-arrived');
});

test('M4 rotating to landscape and back keeps the layout and sticks no input', async ({ page }) => {
  await open(page);
  const touch = await touchSession(page);
  await touch.start(await centre(control(page, 'throttle'), 1));
  await page.waitForTimeout(700);
  await page.setViewportSize(LANDSCAPE);
  await page.waitForTimeout(400);
  expect(await hook(page, (g) => g.getControls().throttle)).toBe(false);
  await touch.end();
  await page.waitForTimeout(300);
  const coasting = await speed(page);
  await page.waitForTimeout(900);
  expect(await speed(page)).toBeLessThan(coasting);
  await expectLayout(page, LANDSCAPE);
  await shot(page, 'mobile-m4-landscape');

  await touch.start(await centre(control(page, 'travel'), 2));
  await touch.end();
  await expect(page.locator('.fast-travel-overlay')).toBeVisible();
  await shot(page, 'mobile-m4-landscape-menu');
  await page.locator('.fast-travel-item[data-id="mensa"]').tap();
  await expect(page.locator('.fast-travel-overlay')).toBeHidden();
  await page.waitForTimeout(900);
  await shot(page, 'mobile-m4-landscape-mensa');

  await page.setViewportSize(PORTRAIT);
  await page.waitForTimeout(400);
  await expectLayout(page, PORTRAIT);
  expect(await speed(page)).toBeLessThan(0.5);
});

test('M5 the mobile profile skips hi-res orthophotos, shadows and high pixel ratios', async ({ page }) => {
  const urls: string[] = [];
  page.on('request', (r) => urls.push(r.url()));
  await open(page);
  expect(await hook(page, (g) => g.fastTravel('mensa'))).toBe(true);
  await settle(page);
  const s = await stats(page);
  expect(s.profile).toBe('mobile');
  expect(s.pixelRatio).toBeLessThanOrEqual(1.5);
  expect(s.shadows).toBe(false);
  expect(urls.some((u) => u.includes('ortho_512'))).toBe(true);
  expect(urls.filter((u) => u.includes('ortho_1250'))).toEqual([]);
});

test('M6 14-item fast travel menu scrolls cleanly in portrait and landscape and reaches new spots', async ({ page }) => {
  const urls: string[] = [];
  page.on('request', (r) => urls.push(r.url()));
  await open(page);

  const checkMenu = async (viewport: { width: number; height: number }, targetId: string, expectedDistrict: string, tag: string) => {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(250);
    await control(page, 'travel').tap();
    await expect(page.locator('.fast-travel-overlay')).toBeVisible();
    await expect(page.locator('.fast-travel-item')).toHaveCount(14);

    // Every button meets 44x44 px and panel stays clear of credits bar.
    const sizes = await page.locator('.fast-travel-item').evaluateAll((nodes) =>
      nodes.map((n) => {
        const r = n.getBoundingClientRect();
        return { id: (n as HTMLElement).dataset.id!, w: r.width, h: r.height };
      }),
    );
    for (const s of sizes) expect(Math.min(s.w, s.h), `${tag}:${s.id}`).toBeGreaterThanOrEqual(44);
    const panel = (await page.locator('.fast-travel-panel').boundingBox())!;
    const credits = (await page.locator('.credits-bar').boundingBox())!;
    expect(panel.y + panel.height, `${tag} panel above credits`).toBeLessThanOrEqual(credits.y + 1);
    expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual([0, 0]);

    const item = page.locator(`.fast-travel-item[data-id="${targetId}"]`);
    await item.scrollIntoViewIfNeeded();
    await shot(page, `mobile-m6-${tag}-menu`);
    await item.tap();
    await expect(page.locator('.fast-travel-overlay')).toBeHidden();
    await expect.poll(() => hook(page, (g) => g.getDistrict()), { message: tag }).toBe(expectedDistrict);
    await expect(page.locator('.district-banner.is-visible')).toBeVisible();
    await settle(page);
    await shot(page, `mobile-m6-${tag}-${targetId}`);
  };

  await checkMenu(PORTRAIT, 'fraunhofer', 'fraunhofer', 'portrait');
  await checkMenu(LANDSCAPE, 'pfaffenwald', 'campuswald', 'landscape');
  expect(urls.filter((u) => u.includes('ortho_1250'))).toEqual([]);
});
