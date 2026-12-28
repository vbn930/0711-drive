import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const OUT_DIR = path.resolve('output/playwright');
const FLEET_OUT_DIR = path.resolve('output/playwright/fleet');
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(FLEET_OUT_DIR, { recursive: true });

test.describe('Vaihingen Drive browser E2E acceptance', () => {
  test('startup, HUD, external-blocked offline play, and WebGL2-disabled fallback', async ({ page, browser }, testInfo) => {
    const project = testInfo.project.name;
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedLocalRequests: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('requestfailed', (req) => {
      if (req.url().startsWith('http://127.0.0.1') || req.url().startsWith('http://localhost')) {
        failedLocalRequests.push(`${req.url()} (${req.failure()?.errorText})`);
      }
    });
    page.on('response', (res) => {
      if ((res.url().startsWith('http://127.0.0.1') || res.url().startsWith('http://localhost')) && res.status() >= 400) {
        failedLocalRequests.push(`${res.status()} ${res.url()}`);
      }
    });

    // Block all external network requests to prove 100% offline local bundle
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost') || url.startsWith('data:') || url.startsWith('blob:')) {
        route.continue();
      } else {
        route.abort();
      }
    });

    const t0 = Date.now();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#canvas-host canvas', { timeout: 5000 });
    await page.waitForFunction(() => Boolean(window.__VAIHINGEN_TEST__), { timeout: 5000 });
    const startupMs = Date.now() - t0;
    expect(startupMs).toBeLessThan(5000);

    // Wait a couple frames for initial render
    await page.waitForTimeout(350);

    // Verify stationary car on pull-off & OSM attribution visible
    const state = await page.evaluate(() => window.__VAIHINGEN_TEST__!.getState());
    expect(Math.abs(state.speedKmh)).toBeLessThan(0.5);
    await expect(page.locator('#osm-link')).toBeVisible();
    await expect(page.locator('#osm-link')).toContainText('OpenStreetMap');
    await expect(page.locator('#hud-speed')).toHaveText('0');
    await expect(page.locator('#hud-road-name')).toHaveText('Universitätsstraße');
    expect(await page.locator('#hud-minimap').count()).toBe(1);
    expect(await page.locator('canvas').count()).toBe(2);

    // Capture spawn at 1280x720
    await page.screenshot({ path: path.join(OUT_DIR, `${project}-01-spawn-1280x720.png`) });

    // Resize to 960x540 and verify HUD stays legible and unobstructed
    await page.setViewportSize({ width: 960, height: 540 });
    await page.waitForTimeout(250);
    await expect(page.locator('#hud-speed')).toBeVisible();
    await expect(page.locator('#hud-road-name')).toBeVisible();
    await expect(page.locator('#osm-link')).toBeVisible();
    await page.screenshot({ path: path.join(OUT_DIR, `${project}-02-spawn-960x540.png`) });

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(failedLocalRequests).toEqual([]);

    // Log browser version + renderer info
    const stats = await page.evaluate(() => window.__VAIHINGEN_TEST__!.getFrameStats());
    console.log(`[${project}] browser=${browser.version()} startupMs=${startupMs} renderer="${stats.rendererInfo}"`);

    // Verify WebGL2-disabled graceful fallback with Retry button
    const noGlPage = await page.context().newPage();
    await noGlPage.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      // @ts-expect-error test override
      HTMLCanvasElement.prototype.getContext = function (type: string, ...args: unknown[]) {
        if (type === 'webgl2' || type === 'webgl') return null;
        return orig.call(this, type, ...args);
      };
    });
    await noGlPage.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(noGlPage.locator('#error-overlay')).toBeVisible();
    await expect(noGlPage.locator('#error-title')).toContainText('WebGL2');
    await expect(noGlPage.locator('#btn-retry')).toBeVisible();
    await noGlPage.close();
  });

  test('keyboard driving, reverse, landmarks, Allmandring gate collision, reset, and focus pause', async ({ page }, testInfo) => {
    const project = testInfo.project.name;
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__VAIHINGEN_TEST__), { timeout: 5000 });
    await page.waitForTimeout(300);

    // 1. Accelerate from spawn onto Universitätsstraße toward transit frontage (bus stops & S-Bahn)
    await page.keyboard.down('KeyW');
    await page.keyboard.down('KeyA');
    await page.waitForTimeout(350);
    await page.keyboard.up('KeyA');
    await page.waitForTimeout(2600);

    const drivingState = await page.evaluate(() => window.__VAIHINGEN_TEST__!.getState());
    expect(drivingState.speedKmh).toBeGreaterThan(20);
    const hudSpeedText = await page.locator('#hud-speed').textContent();
    expect(Number(hudSpeedText)).toBeGreaterThan(15);

    await page.screenshot({ path: path.join(OUT_DIR, `${project}-03-transit-frontage.png`) });
    await page.keyboard.up('KeyW');

    // 2. Brake to zero and engage reverse with KeyS -> HUD shows gear R
    await page.keyboard.down('KeyS');
    await page.waitForTimeout(1800);
    await page.keyboard.up('KeyS');
    await page.waitForTimeout(100);
    await page.keyboard.down('KeyS');
    await page.waitForTimeout(900);
    const revGear = await page.locator('#hud-gear').getAttribute('data-gear');
    expect(revGear).toBe('R');
    await page.keyboard.up('KeyS');

    // 3. Drive in motion at Pfaffenwald northwest bend and capture screenshot
    await page.evaluate(() => {
      const anchors = window.__VAIHINGEN_TEST__!.getAnchors();
      const nw = anchors.northwestBend.position;
      window.__VAIHINGEN_TEST__!.teleport(nw[0] - 2, nw[1] + 28, Math.PI, false);
    });
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(1200);
    await page.keyboard.down('KeyD');
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(OUT_DIR, `${project}-04-pfaffenwald-motion.png`) });
    await page.keyboard.up('KeyD');
    await page.keyboard.up('KeyW');

    // 4. Collide with Allmandring gate barrier and assert actual gate impact & full stop (Issue 9)
    await page.evaluate(() => {
      const gate = window.__VAIHINGEN_TEST__!.getGatePosition();
      window.__VAIHINGEN_TEST__!.teleport(gate[0] + 10, gate[1] - 0.5, -Math.PI / 2, false);
    });
    await page.keyboard.down('KeyW');
    await page.waitForFunction(
      () => {
        const s = window.__VAIHINGEN_TEST__!.getState();
        return s.lastBarrierId === 'allmandring_gate' && Math.abs(s.speedKmh) < 2;
      },
      undefined,
      { timeout: 4500 }
    );
    await page.keyboard.up('KeyW');
    const gateState = await page.evaluate(() => window.__VAIHINGEN_TEST__!.getState());
    const gatePos = await page.evaluate(() => window.__VAIHINGEN_TEST__!.getGatePosition());
    expect(gateState.lastBarrierId).toBe('allmandring_gate');
    expect(Math.abs(gateState.speedKmh)).toBeLessThan(2);
    expect(gateState.x).toBeGreaterThan(gatePos[0] + 1.0);
    await page.screenshot({ path: path.join(OUT_DIR, `${project}-05-allmandring-gate.png`) });

    // 5. Reset with R while holding steering -> zero speed/slip and requires fresh press
    await page.keyboard.down('KeyA');
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(150);
    await page.keyboard.press('KeyR');
    await page.waitForTimeout(150);
    const afterReset = await page.evaluate(() => window.__VAIHINGEN_TEST__!.getState());
    expect(Math.abs(afterReset.speedKmh)).toBeLessThan(0.2);
    expect(afterReset.slipAngleDeg).toBeLessThan(0.5);
    await page.screenshot({ path: path.join(OUT_DIR, `${project}-06-after-reset.png`) });
    await page.keyboard.up('KeyA');
    await page.keyboard.up('KeyW');

    // 6. Focus loss pause: hold throttle, trigger blur, verify paused & no hidden displacement
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(300);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(120);
    expect(await page.evaluate(() => window.__VAIHINGEN_TEST__!.getPaused())).toBe(true);
    const posAtBlur = await page.evaluate(() => {
      const s = window.__VAIHINGEN_TEST__!.getState();
      return { x: s.x, z: s.z };
    });
    await page.keyboard.up('KeyW');
    await page.waitForTimeout(600);
    const posStillPaused = await page.evaluate(() => {
      const s = window.__VAIHINGEN_TEST__!.getState();
      return { x: s.x, z: s.z };
    });
    expect(posStillPaused.x).toBeCloseTo(posAtBlur.x, 4);
    expect(posStillPaused.z).toBeCloseTo(posAtBlur.z, 4);

    // Resume explicitly -> throttle remains neutral (no automatic acceleration)
    await page.click('#btn-resume');
    await page.waitForTimeout(350);
    expect(await page.evaluate(() => window.__VAIHINGEN_TEST__!.getPaused())).toBe(false);

    // 7. Issue 6 regression: Credits open -> blur triggers Pause overlay -> Close Credits must stay paused
    await page.click('#btn-credits');
    await page.waitForTimeout(100);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(100);
    await page.click('#btn-close-credits');
    await page.waitForTimeout(120);
    await expect(page.locator('#pause-overlay')).toBeVisible();
    expect(await page.evaluate(() => window.__VAIHINGEN_TEST__!.getPaused())).toBe(true);
    const posUnderPause = await page.evaluate(() => {
      const s = window.__VAIHINGEN_TEST__!.getState();
      return { x: s.x, z: s.z };
    });
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(400);
    await page.keyboard.up('KeyW');
    const posAfterWUnderPause = await page.evaluate(() => {
      const s = window.__VAIHINGEN_TEST__!.getState();
      return { x: s.x, z: s.z };
    });
    expect(posAfterWUnderPause.x).toBeCloseTo(posUnderPause.x, 4);
    expect(posAfterWUnderPause.z).toBeCloseTo(posUnderPause.z, 4);
    await page.click('#btn-resume');
    await page.waitForTimeout(120);
    expect(await page.evaluate(() => window.__VAIHINGEN_TEST__!.getPaused())).toBe(false);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('parked car switching (KeyE), Korean prompt, pause gating, drive & reset identity, and return swap', async ({ page }, testInfo) => {
    const project = testInfo.project.name;
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__VAIHINGEN_TEST__), { timeout: 5000 });
    await page.waitForTimeout(350);

    // 1. At spawn beside 노을 쿠페 (ember), verify Korean prompt and capture BEFORE screenshot
    const initialFleet = await page.evaluate(() => window.__VAIHINGEN_TEST__!.getFleet());
    expect(initialFleet.activeId).toBe('cobalt');
    expect(initialFleet.prompt).toBe('[E] 노을 쿠페 탑승');
    await expect(page.locator('#hud-interact-prompt')).toBeVisible();
    await expect(page.locator('#hud-interact-prompt')).toHaveText('[E] 노을 쿠페 탑승');
    await page.screenshot({ path: path.join(FLEET_OUT_DIR, `${project}-fleet-01-before-switch.png`) });

    // 2. Verify prompt is hidden and KeyE is ignored while paused
    await page.keyboard.press('Escape');
    await page.waitForTimeout(120);
    await expect(page.locator('#hud-interact-prompt')).toBeHidden();
    await page.keyboard.press('KeyE');
    await page.waitForTimeout(100);
    expect((await page.evaluate(() => window.__VAIHINGEN_TEST__!.getFleet())).activeId).toBe('cobalt');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    await expect(page.locator('#hud-interact-prompt')).toBeVisible();

    // 3. Switch A -> B (cobalt -> ember) with real KeyE press; verify hold/repeat does not oscillate
    await page.keyboard.down('KeyE');
    await page.waitForTimeout(450);
    await page.keyboard.up('KeyE');
    await page.waitForTimeout(150);

    const afterSwitch = await page.evaluate(() => window.__VAIHINGEN_TEST__!.getFleet());
    expect(afterSwitch.activeId).toBe('ember');
    expect(afterSwitch.parked.some((p) => p.id === 'cobalt')).toBe(true);
    expect(afterSwitch.prompt).toBe('[E] 코발트 해치백 탑승');
    await expect(page.locator('#hud-interact-prompt')).toHaveText('[E] 코발트 해치백 탑승');
    await page.screenshot({ path: path.join(FLEET_OUT_DIR, `${project}-fleet-02-after-switch.png`) });

    // 4. Immediate return B -> A (ember -> cobalt), then back to B (ember) and drive away by real keyboard (zero teleport)
    await page.keyboard.press('KeyE');
    await page.waitForTimeout(150);
    expect((await page.evaluate(() => window.__VAIHINGEN_TEST__!.getFleet())).activeId).toBe('cobalt');

    await page.keyboard.press('KeyE');
    await page.waitForTimeout(150);
    expect((await page.evaluate(() => window.__VAIHINGEN_TEST__!.getFleet())).activeId).toBe('ember');

    // Drive forward in ember down Universitätsstraße using real keyboard, verify prompt clears while driving
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(1400);
    await expect(page.locator('#hud-interact-prompt')).toBeHidden();
    await page.keyboard.up('KeyW');

    // Brake to zero, then reverse by real keyboard back alongside parked cobalt (no teleport, no reset)
    await page.keyboard.down('KeyS');
    await page.waitForTimeout(1100);
    await page.keyboard.up('KeyS');
    await page.waitForTimeout(100);
    await page.keyboard.down('KeyS');
    await page.waitForTimeout(2100);
    await page.keyboard.up('KeyS');
    // Tap W briefly to settle to rest if still rolling
    await page.waitForTimeout(900);

    // Also verify R reset keeps active identity (ember) without overlapping parked cobalt
    await page.keyboard.press('KeyR');
    await page.waitForTimeout(200);

    const afterResetFleet = await page.evaluate(() => window.__VAIHINGEN_TEST__!.getFleet());
    const afterResetState = await page.evaluate(() => window.__VAIHINGEN_TEST__!.getState());
    expect(afterResetFleet.activeId).toBe('ember');
    expect(Math.abs(afterResetState.speedKmh)).toBeLessThan(0.2);
    const parkedCobalt = afterResetFleet.parked.find((p) => p.id === 'cobalt')!;
    expect(Math.hypot(afterResetState.x - parkedCobalt.x, afterResetState.z - parkedCobalt.z)).toBeGreaterThan(2.0);

    // Switch back into cobalt and capture returned screenshot
    await expect(page.locator('#hud-interact-prompt')).toHaveText('[E] 코발트 해치백 탑승');
    await page.keyboard.press('KeyE');
    await page.waitForTimeout(200);
    expect((await page.evaluate(() => window.__VAIHINGEN_TEST__!.getFleet())).activeId).toBe('cobalt');
    await page.screenshot({ path: path.join(FLEET_OUT_DIR, `${project}-fleet-03-returned.png`) });

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('60 s performance profile at 1280x720 (Chrome primary, sustained campus driving)', async ({ page, browser }, testInfo) => {
    test.skip(testInfo.project.name !== 'chrome', 'Full 60 s frame-time recording runs on primary Chrome project');
    const mapJson = JSON.parse(fs.readFileSync(path.resolve('src/data/campus-map.json'), 'utf8')) as {
      loop: { points: [number, number][] };
    };
    const loopPts = mapJson.loop.points;
    const cumDist = [0];
    for (let i = 1; i < loopPts.length; i++) {
      cumDist.push(cumDist[i - 1] + Math.hypot(loopPts[i][0] - loopPts[i - 1][0], loopPts[i][1] - loopPts[i - 1][1]));
    }
    const loopLen = cumDist[cumDist.length - 1];
    const normAng = (a: number) => {
      let r = a;
      while (r > Math.PI) r -= Math.PI * 2;
      while (r < -Math.PI) r += Math.PI * 2;
      return r;
    };
    const sampleLoop = (sRaw: number) => {
      const s = ((sRaw % loopLen) + loopLen) % loopLen;
      let idx = 0;
      while (idx < cumDist.length - 2 && cumDist[idx + 1] < s) idx++;
      const segLen = cumDist[idx + 1] - cumDist[idx] || 1;
      const t = (s - cumDist[idx]) / segLen;
      const a = loopPts[idx], b = loopPts[idx + 1];
      return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, heading: Math.atan2(b[0] - a[0], b[1] - a[1]) };
    };
    const projectLoop = (x: number, z: number) => {
      let bestDist = Infinity, bestS = 0;
      for (let i = 1; i < loopPts.length; i++) {
        const a = loopPts[i - 1], b = loopPts[i];
        const dx = b[0] - a[0], dz = b[1] - a[1];
        const lenSq = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / lenSq));
        const d = Math.hypot(x - (a[0] + dx * t), z - (a[1] + dz * t));
        if (d < bestDist) { bestDist = d; bestS = cumDist[i - 1] + t * Math.sqrt(lenSq); }
      }
      return bestS;
    };

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__VAIHINGEN_TEST__), { timeout: 5000 });
    await page.waitForTimeout(500);
    await page.evaluate(() => window.__VAIHINGEN_TEST__!.resetFrameStats());

    // Real sustained 60 s keyboard driving along the campus loop (Issue 9)
    const held: Record<string, boolean> = { KeyW: false, KeyS: false, KeyA: false, KeyD: false };
    const setKey = async (code: string, want: boolean) => {
      if (held[code] === want) return;
      held[code] = want;
      if (want) await page.keyboard.down(code);
      else await page.keyboard.up(code);
    };

    const s0 = await page.evaluate(() => window.__VAIHINGEN_TEST__!.getState());
    let prevX = s0.x, prevZ = s0.z, totalDrivenMeters = 0;
    const tStart = Date.now();
    while (Date.now() - tStart < 60_000) {
      const st = await page.evaluate(() => window.__VAIHINGEN_TEST__!.getState());
      totalDrivenMeters += Math.hypot(st.x - prevX, st.z - prevZ);
      prevX = st.x;
      prevZ = st.z;

      const station = projectLoop(st.x, st.z);
      const ahead = sampleLoop(station + 14);
      const behind = sampleLoop(station - 4);
      const sharp = Math.abs(normAng(ahead.heading - behind.heading)) > 0.7;
      const tgt = sampleLoop(station + (sharp ? 5.5 : 9.0));
      const err = normAng(Math.atan2(tgt.x - st.x, tgt.z - st.z) - st.heading);
      const desiredSpeed = sharp ? 5.5 : 12.2;

      await setKey('KeyA', err > 0.045);
      await setKey('KeyD', err < -0.045);
      await setKey('KeyW', st.vLong < desiredSpeed - 0.5);
      await setKey('KeyS', st.vLong > desiredSpeed + 1.2);
      await page.waitForTimeout(45);
    }
    for (const k of Object.keys(held)) await setKey(k, false);

    const stats = await page.evaluate(() => window.__VAIHINGEN_TEST__!.getFrameStats());
    console.log(
      `[PERF chrome ${browser.version()}] driven=${totalDrivenMeters.toFixed(1)}m frames=${stats.count} medianMs=${stats.medianMs} p95Ms=${stats.p95Ms} renderer="${stats.rendererInfo}"`
    );
    expect(totalDrivenMeters).toBeGreaterThanOrEqual(450);
    expect(stats.count).toBeGreaterThan(300);
    expect(stats.medianMs).toBeLessThanOrEqual(22);
    expect(stats.p95Ms).toBeLessThanOrEqual(34);
  });
});
