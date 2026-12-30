/** Repeated nearby real fast travels; sample the rendered budget (not CPU timings). */
import { expect } from '@playwright/test';
import { test, hook, open, settle, stats } from './helpers.ts';

test.use({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

test('mobile repeated short fast travel respects the 250k rendered triangle limit', async ({ page }) => {
  // Lock the full mobile radius; a slow software renderer must not pass by
  // automatically downgrading the view distance. High remains the mobile profile.
  await page.addInitScript(() => localStorage.setItem('0711-drive:quality', 'high'));
  await open(page);
  await hook(page, g => {
    g.setQualityMode('high');
    g.setTimeOfDay('day');
    g.setWeatherMode('clear');
  });
  expect(await hook(page, g => g.getQualityMode())).toBe('high');
  expect((await stats(page)).profile).toBe('mobile');
  expect(await hook(page, (g, id) => g.fastTravel(id), 'sbahn')).toBe(true);
  await settle(page);

  // Every hop is shorter than 500 m: arrival and departure load/unload bands
  // overlap, and revisits exercise cached geometry, disposal and LOD promotion.
  const route = ['guesthouse', 'bibliothek', 'dlr_mpa', 'mensa', 'sbahn',
    'guesthouse', 'bibliothek', 'dlr_mpa', 'mensa', 'sbahn'];
  const result = await hook(page, async (g, hops: string[]) => {
    const peaks: { from: string; to: string; samples: number; triangles: number; draws: number; textureBytes: number; distance: number }[] = [];
    let from = 'sbahn';
    for (const to of hops) {
      let triangles = 0, draws = 0, textureBytes = 0, samples = 0;
      let active = true;
      const before = g.getState();
      function capture() {
        const s = g.getRenderStats();
        if (s.profile !== 'mobile' || g.getQualityMode() !== 'high') throw Error('Not full mobile quality');
        if (s.chunksFailed !== 0 || !s.chunksLoaded || !s.triangles || !s.drawCalls) throw Error('Missing world or frame');
        const car = g.getState();
        if (g.sampleHeight(car.x, car.z) === null) throw Error('Missing ground under car');
        triangles = Math.max(triangles, s.triangles);
        draws = Math.max(draws, s.drawCalls);
        textureBytes = Math.max(textureBytes, s.worldTextureBytes);
        samples++;
      }
      let frame = 0;
      let error: unknown;
      const sampleFrame = () => {
        if (!active) return;
        try {
          capture();
          frame = requestAnimationFrame(sampleFrame);
        } catch (e) {
          error = e;
        }
      };
      capture();
      frame = requestAnimationFrame(sampleFrame);
      try {
        if (!await g.fastTravel(to)) throw Error('Travel failed: ' + to);
        // travel() renders the arrival synchronously; sample that frame before
        // the next animation frame can change resident chunks or LOD.
        capture();
        const after = g.getState();
        for (let i = 0; i < 3; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        capture();
        if (error) throw error;
        peaks.push({ from, to, triangles, draws, textureBytes, samples, distance: Math.hypot(after.x - before.x, after.z - before.z) });
        from = to;
      } finally {
        active = false;
        cancelAnimationFrame(frame);
      }
    }
    return peaks;
  }, route);
  const final = await settle(page);
  console.log('SHORT_HOP_MOBILE', JSON.stringify({ hops: result, final: { triangles: final.triangles, draws: final.drawCalls, textureBytes: final.worldTextureBytes } }));
  expect(result).toHaveLength(route.length);
  for (const hop of result) {
    const key = hop.from + '->' + hop.to;
    expect(hop.distance, key).toBeGreaterThan(10);
    expect(hop.distance, key).toBeLessThan(500);
    expect(hop.samples, key).toBeGreaterThanOrEqual(5);
    expect.soft(hop.triangles, key + ' peak triangles').toBeLessThanOrEqual(250_000);
    expect.soft(hop.draws, key + ' peak draw calls').toBeLessThanOrEqual(120);
    expect.soft(hop.textureBytes, key + ' peak texture bytes').toBeLessThanOrEqual(96 * 1024 * 1024);
  }
  expect(final.triangles).toBeGreaterThan(0);
  expect(final.triangles).toBeLessThanOrEqual(250_000);
  expect(final.drawCalls).toBeLessThanOrEqual(120);
  expect(final.worldTextureBytes).toBeLessThanOrEqual(96 * 1024 * 1024);
});
