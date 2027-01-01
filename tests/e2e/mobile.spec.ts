/** Emulated phone in landscape (touch, DPR 3). Nothing here has run on a real device. */
import { expect, type Page } from '@playwright/test';
import { CAMPUS_ZONES } from '../../src/explore/districts.ts';
import { centre, guard, hook, open, settle, shot, state, stats, test, touchSession, wrap } from './helpers.ts';

const PORTRAIT = { width: 390, height: 844 };
const LANDSCAPE = { width: 844, height: 390 };

test.use({ viewport: LANDSCAPE, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

const control = (page: Page, name: string) => page.locator(`.touch-btn[data-control="${name}"]`);
const speed = async (page: Page) => Math.abs((await state(page)).speedKmh);

interface SafeInsets {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

/** Every control at least 44 px, inside safe-area insets, and clear of HUD/overlays. */
async function expectLayout(
  page: Page,
  viewport: { width: number; height: number },
  insets: SafeInsets = {},
  extraSelectors: string[] = [],
) {
  const safe = { top: insets.top ?? 0, right: insets.right ?? 0, bottom: insets.bottom ?? 0, left: insets.left ?? 0 };
  await expect(page.locator('.touch-btn')).toHaveCount(9);
  const boxes = await page.locator('.touch-btn').evaluateAll((nodes) =>
    nodes.map((n) => {
      const r = n.getBoundingClientRect();
      return { name: (n as HTMLElement).dataset.control!, x: r.x, y: r.y, w: r.width, h: r.height };
    }),
  );
  for (const b of boxes) expect(Math.min(b.w, b.h), b.name).toBeGreaterThanOrEqual(44);
  const all = [...boxes];
  for (const name of ['.credits-bar', '.nav-card', '.speed-card', '#hud-minimap', ...extraSelectors]) {
    const element = page.locator(name);
    await expect(element, name).toBeVisible();
    const { x, y, width, height } = (await element.boundingBox())!;
    all.push({ name, x, y, w: width, h: height });
  }
  for (const b of all) {
    expect(b.x, `${b.name} left >= safe.left`).toBeGreaterThanOrEqual(safe.left - 0.5);
    expect(b.y, `${b.name} top >= safe.top`).toBeGreaterThanOrEqual(safe.top - 0.5);
    expect(b.x + b.w, `${b.name} right <= width - safe.right`).toBeLessThanOrEqual(viewport.width - safe.right + 0.5);
    expect(b.y + b.h, `${b.name} bottom <= height - safe.bottom`).toBeLessThanOrEqual(viewport.height - safe.bottom + 0.5);
  }
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i];
      const b = all[j];
      const overlap = a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
      expect(overlap, `${a.name} overlaps ${b.name}`).toBe(false);
    }
  }
  expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual([0, 0]);
  // ResizeObserver and the renderer can lag a viewport mutation under software GL.
  // Wait for the exact existing assertion, not an arbitrary sleep or tolerance.
  await expect.poll(async()=>{
    const canvas=await page.locator('#canvas-host canvas').boundingBox();
    return canvas&&[canvas.width,canvas.height];
  },{message:'Canvas matches the resized viewport'}).toEqual([viewport.width,viewport.height]);
}

test('M1 the touch UI fits a landscape phone with clear word labels', async ({ page }) => {
  await open(page);
  await expect(page.locator('#rotate-overlay')).toBeHidden();
  await expect(control(page, 'switch')).toHaveText('CAR');
  await expect(control(page, 'reset')).toHaveText('RESET');
  await expect(page.locator('#hud-interact-prompt')).toHaveText('[CAR] 노을 쿠페 탑승');
  await expectLayout(page, LANDSCAPE);
  await page.waitForTimeout(900);
  await shot(page, 'mobile-m1-landscape');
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
  await touch.start({ x: 260, y: 195, id: 4 });
  for (let i = 1; i <= 8; i++) await touch.move({ x: 260 + i * 24, y: 195, id: 4 });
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
  await control(page, 'camera').focus();
  await page.keyboard.press('Enter');
  expect(await hook(page, (g) => g.getCameraMode())).toBe('hood');
  await page.keyboard.press('Enter');
  expect(await hook(page, (g) => g.getCameraMode())).toBe('chase');

  await tap('pause');
  expect(await hook(page, (g) => g.getPaused())).toBe(true);
  await shot(page, 'mobile-m3-paused');
  await page.locator('#btn-resume').tap();
  expect(await hook(page, (g) => g.getPaused())).toBe(false);

  const beforeTravel = await state(page);
  await tap('travel');
  await expect(page.locator('.fast-travel-overlay')).toBeVisible();
  // The opening MAP pointer can emit another click on a newly visible destination.
  await page.evaluate(() => document.querySelector('.fast-travel-item[data-id="informatik"]')!.dispatchEvent(
    new PointerEvent('click', { bubbles: true, detail: 0, pointerType: 'touch', pointerId: 5 }),
  ));
  await page.waitForTimeout(200);
  await expect(page.locator('.fast-travel-overlay')).toBeVisible();
  const afterOpen = await state(page);
  expect([afterOpen.x, afterOpen.z]).toEqual([beforeTravel.x, beforeTravel.z]);
  await shot(page, 'mobile-m3-fast-travel');
  await page.locator('.fast-travel-item[data-id="informatik"]').tap();
  await expect(page.locator('.fast-travel-overlay')).toBeHidden();
  await expect.poll(() => hook(page, (g) => g.getDistrict())).toBe('informatik');
  await page.waitForTimeout(900);
  await shot(page, 'mobile-m3-arrived');
});

test('M4 rotation: portrait at start, rotation while driving, returning shows pause; narrow desktop unaffected', async ({ page, browser }) => {
  // 1. Portrait at start: shows rotate notice, pauses sim, turning to landscape starts without pause card.
  await page.setViewportSize(PORTRAIT);
  await open(page);
  await expect(page.locator('#rotate-overlay')).toBeVisible();
  await expect(page.locator('#rotate-title')).toHaveText('Turn your phone sideways');
  expect(await hook(page, (g) => g.getPaused())).toBe(true);
  await shot(page, 'mobile-m4-portrait-start');

  await page.setViewportSize(LANDSCAPE);
  await page.waitForTimeout(250);
  await expect(page.locator('#rotate-overlay')).toBeHidden();
  await expect(page.locator('#pause-overlay')).toBeHidden();
  expect(await hook(page, (g) => g.getPaused())).toBe(false);

  // 2. Driving with a held button -> rotate to portrait -> paused & input released -> return -> pause card with Resume.
  const touch = await touchSession(page);
  await touch.start(await centre(control(page, 'throttle'), 1));
  await page.waitForTimeout(900);
  expect(await speed(page)).toBeGreaterThan(8);

  await page.setViewportSize(PORTRAIT);
  await page.waitForTimeout(250);
  await expect(page.locator('#rotate-overlay')).toBeVisible();
  expect(await hook(page, (g) => g.getPaused())).toBe(true);
  expect(await hook(page, (g) => g.getControls().throttle)).toBe(false);
  const frozen = await state(page);
  await touch.end();
  await page.waitForTimeout(450);
  const stillFrozen = await state(page);
  expect([stillFrozen.x, stillFrozen.z]).toEqual([frozen.x, frozen.z]);

  await page.setViewportSize(LANDSCAPE);
  await page.waitForTimeout(250);
  await expect(page.locator('#rotate-overlay')).toBeHidden();
  await expect(page.locator('#pause-overlay')).toBeVisible();
  await expect(page.locator('#btn-resume')).toBeVisible();
  expect(await hook(page, (g) => g.getPaused())).toBe(true);
  await shot(page, 'mobile-m4-returned-paused');

  await page.locator('#btn-resume').tap();
  await expect(page.locator('#pause-overlay')).toBeHidden();
  expect(await hook(page, (g) => g.getPaused())).toBe(false);
  expect(await hook(page, (g) => g.getControls().throttle)).toBe(false);

  // 3. Narrow desktop window (mouse, non-touch) must NOT be blocked by rotate overlay.
  const desktopCtx = await browser.newContext({ viewport: PORTRAIT, isMobile: false, hasTouch: false });
  const desktopPage = await desktopCtx.newPage();
  const problems = await guard(desktopPage);
  await open(desktopPage);
  await expect(desktopPage.locator('#rotate-overlay')).toBeHidden();
  expect(await hook(desktopPage, (g) => g.getPaused())).toBe(false);
  expect(problems).toEqual([]);
  await desktopCtx.close();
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

test('M6 14-item fast travel menu shows more places in landscape and reaches new spots', async ({ page }) => {
  const urls: string[] = [];
  page.on('request', (r) => urls.push(r.url()));
  await open(page);

  const checkMenu = async (
    viewport: { width: number; height: number },
    minVisibleWithoutScroll: number,
    targetId: string,
    expectedDistrict: string,
    tag: string,
  ) => {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(250);
    await control(page, 'travel').tap();
    await expect(page.locator('.fast-travel-overlay')).toBeVisible();
    await expect(page.locator('.fast-travel-item')).toHaveCount(14);

    const metrics = await page.evaluate(() => {
      const scroller = document.querySelector('.fast-travel-groups')!.getBoundingClientRect();
      const items = [...document.querySelectorAll('.fast-travel-item')].map((n) => {
        const r = n.getBoundingClientRect();
        return {
          id: (n as HTMLElement).dataset.id!,
          w: r.width,
          h: r.height,
          visibleNow: r.top >= scroller.top - 1 && r.bottom <= scroller.bottom + 1,
        };
      });
      return { items, visibleCount: items.filter((i) => i.visibleNow).length };
    });
    for (const s of metrics.items) expect(Math.min(s.w, s.h), `${tag}:${s.id}`).toBeGreaterThanOrEqual(44);
    expect(metrics.visibleCount, `${tag} visible items without scroll`).toBeGreaterThanOrEqual(minVisibleWithoutScroll);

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

  await checkMenu({ width: 667, height: 375 }, 9, 'fraunhofer', 'fraunhofer', '667x375');
  await checkMenu(LANDSCAPE, 11, 'pfaffenwald', 'campuswald', '844x390');
  expect(urls.filter((u) => u.includes('ortho_1250'))).toEqual([]);
});

test('M7 R3 pause/credits visibility and R9 zero overlaps across landscape sizes with safe-area insets', async ({ page }) => {
  await open(page);
  // Let the real spawn announcement finish before taking control of its DOM
  // for the layout matrix. Otherwise its hide timer can dismiss the fixture.
  const districtBanner = page.locator('.district-banner');
  await expect(districtBanner).toHaveClass(/is-visible/);
  await expect(districtBanner).not.toHaveClass(/is-visible/);
  const insets: SafeInsets = { left: 47, right: 47, bottom: 21, top: 0 };

  // Inject safe-area insets on both sides + bottom so layout math is verified under real notch geometry.
  await page.evaluate((s) => {
    const r = document.documentElement.style;
    r.setProperty('--safe-inset-top', `${s.top}px`);
    r.setProperty('--safe-inset-right', `${s.right}px`);
    r.setProperty('--safe-inset-bottom', `${s.bottom}px`);
    r.setProperty('--safe-inset-left', `${s.left}px`);
  }, insets);

  const sizes = [
    { width: 667, height: 375 },
    { width: 844, height: 340 },
    { width: 844, height: 390 },
    { width: 932, height: 430 },
  ];

  for (const vp of sizes) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(180);

    // Show banner, edge notice, and car interact prompt simultaneously to verify zero overlaps (R9),
    // and check that neither the nearest-place distance nor any of the 18 zone titles clip.
    await page.evaluate(() => {
      const banner = document.querySelector('.district-banner')!;
      banner.querySelector('.district-banner-title')!.textContent = 'Fraunhofer-Institutszentrum';
      banner.querySelector('.district-banner-subtitle')!.textContent = 'Nobelstraße';
      banner.classList.add('is-visible');
      document.querySelector('.edge-notice')!.classList.add('is-visible');
      const prompt = document.getElementById('hud-interact-prompt')!;
      if (prompt.classList.contains('hidden')) {
        prompt.textContent = '[CAR] 노을 쿠페 탑승';
        prompt.classList.remove('hidden');
      }
    });
    // Wait for the 350 ms banner/notice enter transition to settle before measuring rects.
    await page.waitForTimeout(420);

    // Distance in the nearest-place line must stay visible and unclipped.
    const distCheck = await page.evaluate(() => {
      const nav = document.querySelector('.nav-card')!.getBoundingClientRect();
      const dist = document.getElementById('hud-landmark-dist')!;
      const r = dist.getBoundingClientRect();
      return {
        text: dist.textContent ?? '',
        clipped: dist.scrollWidth > dist.clientWidth + 0.5,
        insideNav: r.right <= nav.right + 0.5 && r.width > 0,
      };
    });
    expect(distCheck.text, `distance text at ${vp.width}x${vp.height}`).toMatch(/· \d+ m$/);
    expect(distCheck.clipped, `distance clipped at ${vp.width}x${vp.height}`).toBe(false);
    expect(distCheck.insideNav, `distance inside nav-card at ${vp.width}x${vp.height}`).toBe(true);

    // Every one of the 18 zone titles must fit unclipped without overlapping nav-card, speed-card, or edge-notice.
    const zoneTitles = CAMPUS_ZONES.map((z) => z.title);
    const zoneIssues = await page.evaluate((titles) => {
      const banner = document.querySelector('.district-banner') as HTMLElement;
      const titleEl = banner.querySelector('.district-banner-title') as HTMLElement;
      const nav = document.querySelector('.nav-card')!.getBoundingClientRect();
      const speedCard = document.querySelector('.speed-card')!.getBoundingClientRect();
      const notice = document.querySelector('.edge-notice')!.getBoundingClientRect();
      const hit = (a: DOMRect, b: DOMRect) =>
        a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      const issues: string[] = [];
      for (const title of titles) {
        titleEl.textContent = title;
        const br = banner.getBoundingClientRect();
        if (titleEl.scrollWidth > titleEl.clientWidth + 0.5) issues.push(`clipped-x:${title}`);
        // Both properties round fractional line heights to integer CSS pixels differently.
        const tolerance = getComputedStyle(titleEl).overflowY === 'visible'
          && !Number.isInteger(titleEl.getBoundingClientRect().height) ? 1 : 0;
        if (titleEl.scrollHeight > titleEl.clientHeight + tolerance) issues.push(`clipped-y:${title}`);
        if (hit(br, nav)) issues.push(`overlaps-nav:${title}`);
        if (hit(br, speedCard)) issues.push(`overlaps-speed:${title}`);
        if (hit(br, notice)) issues.push(`overlaps-notice:${title}`);
      }
      titleEl.textContent = 'Fraunhofer-Institutszentrum';
      return issues;
    }, zoneTitles);
    expect(zoneIssues, `zone banner issues at ${vp.width}x${vp.height}`).toEqual([]);

    await expectLayout(page, vp, insets, ['.district-banner', '.edge-notice', '#hud-interact-prompt']);
    await shot(page, `mobile-m7-hud-${vp.width}x${vp.height}`);

    // R3: Pause screen controls >= 44px high, fully visible without scrolling, no keyboard list on touch.
    await control(page, 'pause').tap();
    await expect(page.locator('#pause-overlay')).toBeVisible();
    await expect(page.locator('#pause-overlay .modal-grid')).toBeHidden();
    const pauseCheck = await page.evaluate(() => {
      const card = document.querySelector('#pause-overlay .modal-card')!.getBoundingClientRect();
      const credits = document.querySelector('.credits-bar')!.getBoundingClientRect();
      const btns = ['#btn-resume', '#btn-reset-spawn'].map((sel) => {
        const r = document.querySelector(sel)!.getBoundingClientRect();
        return { sel, h: r.height, insideCard: r.top >= card.top - 0.5 && r.bottom <= card.bottom + 0.5 };
      });
      return { cardBottom: card.bottom, creditsTop: credits.top, btns };
    });
    expect(pauseCheck.cardBottom, `pause card above credits at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(pauseCheck.creditsTop + 1);
    for (const b of pauseCheck.btns) {
      expect(b.h, `${b.sel} height >= 44 at ${vp.width}x${vp.height}`).toBeGreaterThanOrEqual(44);
      expect(b.insideCard, `${b.sel} visible at ${vp.width}x${vp.height}`).toBe(true);
    }
    if(vp.height===340){
      const time=page.locator('#pause-overlay select[data-environment="time"]');
      const weather=page.locator('#pause-overlay select[data-environment="weather"]');
      await time.scrollIntoViewIfNeeded();
      await weather.scrollIntoViewIfNeeded();
      for(const field of [time,weather]){
        const visible=await field.evaluate(el=>{
          const r=el.getBoundingClientRect(),body=el.closest('.modal-body')!.getBoundingClientRect();
          return r.height>=44&&r.top>=body.top-.5&&r.bottom<=body.bottom+.5;
        });
        expect(visible).toBe(true);
      }
      await time.selectOption('night');await weather.selectOption('fog');
      await expect(time).toHaveValue('night');await expect(weather).toHaveValue('fog');
      await time.selectOption('day');await weather.selectOption('clear');
    }
    await shot(page, `mobile-m7-pause-${vp.width}x${vp.height}`);
    await page.locator('#btn-resume').tap();
    await expect(page.locator('#pause-overlay')).toBeHidden();

    // R3: Credits Close button >= 44px high and fully visible without scrolling.
    await page.locator('#btn-credits').click();
    await expect(page.locator('#credits-overlay')).toBeVisible();
    const creditsCheck = await page.evaluate(() => {
      const card = document.querySelector('#credits-overlay .modal-card')!.getBoundingClientRect();
      const btn = document.getElementById('btn-close-credits')!.getBoundingClientRect();
      return { h: btn.height, insideCard: btn.top >= card.top - 0.5 && btn.bottom <= card.bottom + 0.5 };
    });
    expect(creditsCheck.h, `credits close >= 44 at ${vp.width}x${vp.height}`).toBeGreaterThanOrEqual(44);
    expect(creditsCheck.insideCard, `credits close visible at ${vp.width}x${vp.height}`).toBe(true);
    await page.locator('#btn-close-credits').tap();
    await expect(page.locator('#credits-overlay')).toBeHidden();
  }

  // 568x320 (small landscape phone, zero notch insets): nothing essential covered.
  await page.evaluate(() => {
    const r = document.documentElement.style;
    r.setProperty('--safe-inset-left', '0px');
    r.setProperty('--safe-inset-right', '0px');
    r.setProperty('--safe-inset-bottom', '0px');
  });
  const small = { width: 568, height: 320 };
  await page.setViewportSize(small);
  await page.waitForTimeout(180);
  await expectLayout(page, small, {}, ['.district-banner', '.edge-notice', '#hud-interact-prompt']);
  await shot(page, 'mobile-m7-hud-568x320');
});

// Both notices may be animating simultaneously. Measure the highest edge-notice
// position against a steady multiline district banner; detached copies avoid
// the game's hide timer changing the state during the geometry assertion.
test('touch multiline district banner clears edge notice throughout its enter transition', async ({ page }) => {
  await open(page);
  await page.setViewportSize({ width: 667, height: 375 });
  const result = await page.evaluate(() => {
    const s = document.documentElement.style;
    s.setProperty('--safe-inset-left', '47px'); s.setProperty('--safe-inset-right', '47px');
    s.setProperty('--safe-inset-top', '0px'); s.setProperty('--safe-inset-bottom', '21px');
    const original = document.querySelector('.district-banner')!;
    const banner = original.cloneNode(true) as HTMLElement;
    const notice = document.querySelector('.edge-notice')!.cloneNode(true) as HTMLElement;
    banner.classList.add('is-visible'); notice.classList.add('is-visible');
    banner.style.transition = 'none'; notice.style.transition = 'none';
    notice.style.transform = 'translateX(-50%) translateY(-8px)';
    banner.querySelector('.district-banner-title')!.textContent = 'Allmandring IV & Sportzentrum';
    banner.querySelector('.district-banner-subtitle')!.textContent = 'Allmandring 28–30';
    notice.textContent = 'Campus boundary';
    const prompt = document.getElementById('hud-interact-prompt')!.cloneNode(true) as HTMLElement;
    prompt.removeAttribute('id'); prompt.classList.remove('hidden'); prompt.textContent = '[CAR] 노을 쿠페 탑승';
    const promptParent = document.getElementById('hud-interact-prompt')!.parentElement!;
    original.parentElement!.append(banner, notice); promptParent.append(prompt);
    try {
      const a = banner.getBoundingClientRect(), b = notice.getBoundingClientRect();
      notice.style.transform = 'translateX(-50%)';
      const c = notice.getBoundingClientRect(), d = prompt.getBoundingClientRect();
      banner.classList.remove('is-visible');
      const minBannerTop = banner.getBoundingClientRect().top;
      return { bottom: a.bottom, top: b.top, noticeBottom: c.bottom, promptTop: d.top, minBannerTop };
    } finally { banner.remove(); notice.remove(); prompt.remove(); }
  });
  expect(result.bottom).toBeLessThanOrEqual(result.top + 0.5);
  expect(result.noticeBottom).toBeLessThanOrEqual(result.promptTop + 0.5);
  expect(result.minBannerTop).toBeGreaterThanOrEqual(-0.5);
});
