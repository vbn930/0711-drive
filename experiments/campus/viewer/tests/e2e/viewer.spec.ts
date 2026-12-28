import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPORTS_DIR = path.resolve(__dirname, '..', '..', '..', 'reports');
const METRICS_FILE = path.join(REPORTS_DIR, 'viewer_metrics.json');

function recordMetric(section: string, data: unknown): void {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(METRICS_FILE)) {
    try {
      existing = JSON.parse(fs.readFileSync(METRICS_FILE, 'utf8')) as Record<
        string,
        unknown
      >;
    } catch {
      existing = {};
    }
  }
  existing[section] = data;
  existing.measuredAtUtc = new Date().toISOString();
  fs.writeFileSync(
    METRICS_FILE,
    JSON.stringify(existing, null, 2) + '\n',
    'utf8',
  );
}

async function waitFrames(page: import('@playwright/test').Page, count = 20) {
  await page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        let i = 0;
        const step = () => {
          i++;
          if (i >= n) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    count,
  );
}

test.describe('Campus Vaihingen Standalone 3D Viewer', () => {
  test('Desktop verification: streaming, landmarks, underpass, comparison, budgets, context recovery', async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'desktop-chrome',
      'Desktop-only verification test',
    );

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const externalRequests: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(String(err));
    });
    page.on('request', (req) => {
      const url = req.url();
      if (
        !url.startsWith('http://127.0.0.1:4180/') &&
        !url.startsWith('data:') &&
        !url.startsWith('blob:')
      ) {
        externalRequests.push(url);
      }
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__campus));
    await page.evaluate(async () => {
      await window.__campus!.ready;
      await window.__campus!.waitForIdle(15_000);
    });
    await waitFrames(page, 40);

    const spawnStats = await page.evaluate(() => window.__campus!.stats());
    expect(spawnStats.profile).toBe('desktop');
    expect(spawnStats.chunksLoaded).toBeGreaterThanOrEqual(4);
    expect(spawnStats.chunksFailed).toBe(0);
    expect(spawnStats.drawCalls).toBeLessThanOrEqual(200);
    expect(spawnStats.triangles).toBeLessThanOrEqual(500_000);
    expect(spawnStats.transferBytes).toBeLessThanOrEqual(6 * 1024 * 1024);

    // S2: NWZ aerial overview (56.5 / 56.9 m twin towers + roof drape)
    await page.evaluate(async () => {
      window.__campus!.setView('nwz');
      await window.__campus!.waitForIdle(15_000);
    });
    await waitFrames(page, 25);
    const nwzStats = await page.evaluate(() => window.__campus!.stats());
    await page.screenshot({
      path: path.join(REPORTS_DIR, 'viewer_desktop_nwz.png'),
    });

    // Desktop Street-level (1.8 m eye height) near NWZ
    await page.evaluate(async () => {
      window.__campus!.setCameraMode('street');
      await window.__campus!.waitForIdle(15_000);
    });
    await waitFrames(page, 20);
    const streetStats = await page.evaluate(() => window.__campus!.stats());
    expect(streetStats.cameraMode).toBe('street');
    await page.screenshot({
      path: path.join(REPORTS_DIR, 'viewer_desktop_street_nwz.png'),
    });

    // Return to orbit mode and capture U38 Informatik
    await page.evaluate(async () => {
      window.__campus!.setCameraMode('orbit');
      window.__campus!.setView('u38');
      await window.__campus!.waitForIdle(15_000);
    });
    await waitFrames(page, 18);
    await page.screenshot({
      path: path.join(REPORTS_DIR, 'viewer_desktop_u38.png'),
    });

    // S4: Pfaffenwaldring 45 underpass (opened roadway below 4.5 m clearance)
    await page.evaluate(async () => {
      window.__campus!.setView('underpass');
      await window.__campus!.waitForIdle(15_000);
    });
    await waitFrames(page, 18);
    await page.screenshot({
      path: path.join(REPORTS_DIR, 'viewer_desktop_underpass.png'),
    });

    // S1: Top-down orthographic overview matching overlay_loop.jpg (North up)
    await page.evaluate(async () => {
      window.__campus!.setView('top');
      await window.__campus!.waitForIdle(15_000);
    });
    await waitFrames(page, 20);
    const topStats = await page.evaluate(() => window.__campus!.stats());
    expect(topStats.chunksLoaded).toBe(19);
    expect(topStats.drawCalls).toBeLessThanOrEqual(200);
    await page.screenshot({
      path: path.join(REPORTS_DIR, 'viewer_desktop_top.png'),
    });

    // S5: Comparison Mode framed from elevated compare view so BOTH misplaced
    // Game "Informatik" (Ammonitenweg 11) and real U38 + 224.6 m arc are in frame (M5)
    await page.evaluate(async () => {
      window.__campus!.setView('compare');
      window.__campus!.setComparison(true);
      await new Promise((r) => setTimeout(r, 400));
      await window.__campus!.waitForIdle(15_000);
    });
    await waitFrames(page, 20);

    const compareCheck = await page.evaluate(() => {
      const pins = Array.from(
        document.querySelectorAll<HTMLButtonElement>('.landmark-pin'),
      );
      const findPin = (substr: string) => {
        const el = pins.find((p) => (p.textContent ?? '').includes(substr));
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          visible: getComputedStyle(el).display !== 'none',
          left: Math.round(r.left),
          top: Math.round(r.top),
          right: Math.round(r.right),
          bottom: Math.round(r.bottom),
        };
      };
      return {
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
        gameInformatik: findPin('Ammonitenweg 11'),
        realInformatik: findPin('Informatik12.5m') ?? findPin('12.5m'),
        northBuildingBaseYBeforeTop:
          window.__campus!.getComparisonBaseY('106957055'),
      };
    });
    expect(compareCheck.gameInformatik?.visible).toBe(true);
    expect(compareCheck.gameInformatik!.left).toBeGreaterThanOrEqual(0);
    expect(compareCheck.gameInformatik!.right).toBeLessThanOrEqual(
      compareCheck.viewportW,
    );
    expect(compareCheck.gameInformatik!.top).toBeGreaterThanOrEqual(0);
    expect(compareCheck.gameInformatik!.bottom).toBeLessThanOrEqual(
      compareCheck.viewportH,
    );
    expect(compareCheck.realInformatik?.visible).toBe(true);

    await page.screenshot({
      path: path.join(REPORTS_DIR, 'viewer_desktop_compare.png'),
    });

    // M2: Moving to top view loads northern chunk c_2029_21599 and refreshes comparison baseY
    await page.evaluate(async () => {
      window.__campus!.setView('top');
      await window.__campus!.waitForIdle(15_000);
      await new Promise((r) => setTimeout(r, 100));
    });
    const northBaseYAfterTop = await page.evaluate(() =>
      window.__campus!.getComparisonBaseY('106957055'),
    );
    expect(northBaseYAfterTop).not.toBeNull();
    expect(northBaseYAfterTop!).toBeGreaterThan(15.0);
    await page.evaluate(() => window.__campus!.setComparison(false));

    // E6: Dynamic chunk load/unload around the 2.5 km campus loop + memory leak bound
    const loopSnapshots: Array<{
      progress: number;
      chunksLoaded: number;
      geometries: number;
      textures: number;
      drawCalls: number;
      triangles: number;
    }> = [];
    for (const progress of [0.0, 0.2, 0.4, 0.6, 0.8, 1.0]) {
      await page.evaluate(async (p) => {
        window.__campus!.setTour(true, p);
        await new Promise((r) => setTimeout(r, 260));
        await window.__campus!.waitForIdle(15_000);
      }, progress);
      await waitFrames(page, 8);
      const st = await page.evaluate(() => window.__campus!.stats());
      loopSnapshots.push({
        progress,
        chunksLoaded: st.chunksLoaded,
        geometries: st.geometries,
        textures: st.textures,
        drawCalls: st.drawCalls,
        triangles: st.triangles,
      });
    }

    // M4: Stopping Tour at north loop must keep camera in place without snapping back
    await page.evaluate(async () => {
      window.__campus!.setTour(true, 0.45);
      await new Promise((r) => setTimeout(r, 150));
    });
    const camBeforeStop = await page.evaluate(
      () => window.__campus!.stats().cameraWorld,
    );
    await page.evaluate(() => window.__campus!.setTour(false));
    await waitFrames(page, 12);
    const camAfterStop = await page.evaluate(
      () => window.__campus!.stats().cameraWorld,
    );
    const tourStopDriftM = Math.hypot(
      camAfterStop[0] - camBeforeStop[0],
      camAfterStop[1] - camBeforeStop[1],
      camAfterStop[2] - camBeforeStop[2],
    );
    expect(tourStopDriftM).toBeLessThan(5.0);

    const maxLoopGeos = Math.max(...loopSnapshots.map((s) => s.geometries));
    const maxLoopTexs = Math.max(...loopSnapshots.map((s) => s.textures));
    const maxLoopChunks = Math.max(...loopSnapshots.map((s) => s.chunksLoaded));
    const minLoopChunks = Math.min(...loopSnapshots.map((s) => s.chunksLoaded));
    // Verify streaming actually unloads chunks (never stuck at all 19 during perspective tour)
    expect(minLoopChunks).toBeLessThan(19);
    expect(maxLoopChunks).toBeLessThanOrEqual(19);
    // Verify geometries & textures stay well bounded (no disposal leak)
    expect(maxLoopGeos).toBeLessThan(180);
    expect(maxLoopTexs).toBeLessThan(60);

    // E7: Forced WebGL context loss & restoration
    const ctxResult = await page.evaluate(async () => {
      const canvas = document.getElementById(
        'viewer-canvas',
      ) as HTMLCanvasElement;
      const gl = canvas.getContext('webgl2');
      const ext = gl?.getExtension('WEBGL_lose_context');
      if (!ext) return { supported: false, lostCount: 0, bannerVisibleDuringLoss: false, bannerHiddenAfterRestore: true };
      ext.loseContext();
      await new Promise((r) => setTimeout(r, 120));
      const banner = document.getElementById('context-lost-banner');
      const duringLoss = banner?.classList.contains('is-visible') ?? false;
      const lostCount = window.__campus!.stats().contextLost;
      ext.restoreContext();
      await new Promise((r) => setTimeout(r, 250));
      const afterRestore = !(banner?.classList.contains('is-visible') ?? true);
      return {
        supported: true,
        lostCount,
        bannerVisibleDuringLoss: duringLoss,
        bannerHiddenAfterRestore: afterRestore,
      };
    });
    if (ctxResult.supported) {
      expect(ctxResult.lostCount).toBeGreaterThanOrEqual(1);
      expect(ctxResult.bannerVisibleDuringLoss).toBe(true);
      expect(ctxResult.bannerHiddenAfterRestore).toBe(true);
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);

    recordMetric('desktopChrome1920x1080', {
      viewport: '1920x1080',
      spawnStats,
      nwzStats,
      topStats,
      compareCheck: {
        ...compareCheck,
        northBuildingBaseYAfterTop: northBaseYAfterTop,
      },
      tourStopDriftM: Number(tourStopDriftM.toFixed(3)),
      loopStreaming: loopSnapshots,
      contextRecovery: ctxResult,
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
      externalRequests: externalRequests.length,
    });
  });

  test('Mobile emulated verification: touch controls, no ortho_1250, responsive HUD, attribution S6, budgets', async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'mobile-emulated',
      'Mobile-only verification test',
    );

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const externalRequests: string[] = [];
    const requestedUrls: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(String(err));
    });
    page.on('request', (req) => {
      const url = req.url();
      requestedUrls.push(url);
      if (
        !url.startsWith('http://127.0.0.1:4180/') &&
        !url.startsWith('data:') &&
        !url.startsWith('blob:')
      ) {
        externalRequests.push(url);
      }
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__campus));
    await page.evaluate(async () => {
      await window.__campus!.ready;
      await window.__campus!.waitForIdle(15_000);
    });
    await waitFrames(page, 35);

    // Jump to NWZ and verify mobile profile NEVER loads ortho_1250.jpg (CONTRACT section 7)
    await page.evaluate(async () => {
      window.__campus!.setView('nwz');
      await window.__campus!.waitForIdle(15_000);
    });
    await waitFrames(page, 30);

    const mobileNwzStats = await page.evaluate(() => window.__campus!.stats());
    expect(mobileNwzStats.profile).toBe('mobile');
    expect(mobileNwzStats.chunksLoaded).toBeGreaterThanOrEqual(4);
    expect(mobileNwzStats.drawCalls).toBeLessThanOrEqual(120);
    expect(mobileNwzStats.triangles).toBeLessThanOrEqual(250_000);
    expect(mobileNwzStats.transferBytes).toBeLessThanOrEqual(6 * 1024 * 1024);
    expect(mobileNwzStats.gpuTextureEstimateBytes).toBeLessThanOrEqual(
      96 * 1024 * 1024,
    );

    const ortho1250Requests = requestedUrls.filter((u) =>
      u.includes('ortho_1250'),
    );
    expect(ortho1250Requests).toEqual([]);

    await page.screenshot({
      path: path.join(REPORTS_DIR, 'viewer_mobile_nwz.png'),
    });

    // E3: Touch drag moves camera without scrolling page
    const beforeCam = await page.evaluate(
      () => window.__campus!.stats().cameraWorld,
    );
    const client = await page.context().newCDPSession(page);
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 195, y: 420, id: 0 }],
    });
    for (let step = 1; step <= 8; step++) {
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: 195 + step * 14, y: 420 - step * 6, id: 0 }],
      });
      await page.waitForTimeout(20);
    }
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await client.detach();
    await page.waitForTimeout(120);
    await waitFrames(page, 12);

    const afterTouch = await page.evaluate(() => ({
      cam: window.__campus!.stats().cameraWorld,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
    }));
    const camMovedDist = Math.hypot(
      afterTouch.cam[0] - beforeCam[0],
      afterTouch.cam[1] - beforeCam[1],
      afterTouch.cam[2] - beforeCam[2],
    );
    expect(camMovedDist).toBeGreaterThan(1.0);
    expect(afterTouch.scrollX).toBe(0);
    expect(afterTouch.scrollY).toBe(0);

    // Tap Credits button -> verify attribution modal opens cleanly
    await page.locator('#btn-open-credits').tap();
    await expect(page.locator('#credits-backdrop')).toHaveClass(/is-open/);
    await expect(page.locator('#credits-backdrop')).toContainText(
      'Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0',
    );
    await expect(page.locator('#credits-backdrop')).toContainText(
      'OpenStreetMap contributors',
    );
    await expect(page.locator('#credits-backdrop')).toContainText('CC0 1.0');
    await expect(page.locator('#credits-backdrop')).toContainText('CC BY 4.0');
    await page.locator('#btn-close-credits').tap();

    // E4 + S6: Verify canvas sizing and unclipped attribution bar on 844x390 landscape and 360x640 portrait
    const checkViewportAndAttribution = async (w: number, h: number) => {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(150);
      await waitFrames(page, 10);
      return page.evaluate(() => {
        const canvas = document.getElementById(
          'viewer-canvas',
        ) as HTMLCanvasElement;
        const bar = document.getElementById('attribution-bar')!;
        const cRect = canvas.getBoundingClientRect();
        const bRect = bar.getBoundingClientRect();
        return {
          innerW: window.innerWidth,
          innerH: window.innerHeight,
          canvasW: Math.round(cRect.width),
          canvasH: Math.round(cRect.height),
          barLeft: bRect.left,
          barRight: bRect.right,
          barTop: bRect.top,
          barBottom: bRect.bottom,
          barText: bar.textContent?.trim() ?? '',
        };
      });
    };

    const landscape = await checkViewportAndAttribution(844, 390);
    expect(landscape.canvasW).toBe(844);
    expect(landscape.canvasH).toBe(390);
    expect(landscape.barLeft).toBeGreaterThanOrEqual(0);
    expect(landscape.barRight).toBeLessThanOrEqual(844.5);
    expect(landscape.barBottom).toBeLessThanOrEqual(390.5);
    expect(landscape.barText).toContain('Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0');
    await page.screenshot({
      path: path.join(REPORTS_DIR, 'viewer_mobile_landscape.png'),
    });

    const smallPortrait = await checkViewportAndAttribution(360, 640);
    expect(smallPortrait.canvasW).toBe(360);
    expect(smallPortrait.canvasH).toBe(640);
    expect(smallPortrait.barLeft).toBeGreaterThanOrEqual(0);
    expect(smallPortrait.barRight).toBeLessThanOrEqual(360.5);
    expect(smallPortrait.barBottom).toBeLessThanOrEqual(640.5);
    expect(smallPortrait.barText).toContain('Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);

    recordMetric('mobileEmulated390x844', {
      emulatedOnly: true,
      viewport: '390x844',
      nwzStats: mobileNwzStats,
      touchDragCameraDeltaM: Number(camMovedDist.toFixed(2)),
      ortho1250Requests: ortho1250Requests.length,
      landscape844x390: landscape,
      portrait360x640: smallPortrait,
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
      externalRequests: externalRequests.length,
    });
  });
});
