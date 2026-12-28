import { describe, expect, it, vi } from 'vitest';
import { QUALITY } from '../../src/contracts/app.ts';
import {
  MIN_READABLE_PIXEL_RATIO,
  QUALITY_STORAGE_KEY,
  createQualityController,
  type QualityController,
  type QualityMode,
  type StorageLike,
} from '../../src/app/quality.ts';

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

/** Feed constant frame durations over `durationMs` starting at `startMs`. */
function feedFrames(
  ctrl: ReturnType<typeof createQualityController>,
  startMs: number,
  durationMs: number,
  dtMs: number,
  suspended = false,
): number {
  let now = startMs;
  const end = startMs + durationMs;
  while (now < end) {
    now += dtMs;
    ctrl.recordFrame(dtMs, now, suspended);
  }
  return now;
}

describe('Automatic quality controller (src/app/quality.ts)', () => {
  it('implements the exact QualityController API and persists mode in localStorage', () => {
    const storage = memoryStorage();
    const ctrl: QualityController = createQualityController({ profile: 'desktop', storage, nowMs: 0 });
    expect(ctrl.getMode()).toBe('auto');

    const seen: QualityMode[] = [];
    const unsub = ctrl.onChange((m) => seen.push(m));

    ctrl.setMode('low');
    expect(ctrl.getMode()).toBe('low');
    expect(storage.data[QUALITY_STORAGE_KEY]).toBe('low');

    ctrl.setMode('low'); // no-op when unchanged
    ctrl.setMode('medium');
    ctrl.setMode('high');
    unsub();
    ctrl.setMode('auto');

    expect(seen).toEqual(['low', 'medium', 'high']);
    expect(storage.data[QUALITY_STORAGE_KEY]).toBe('auto');

    // New instance restores saved mode and ignores corrupt values.
    const restored = createQualityController({
      profile: 'desktop',
      storage: memoryStorage({ [QUALITY_STORAGE_KEY]: 'medium' }),
    });
    expect(restored.getMode()).toBe('medium');

    const fallback = createQualityController({
      profile: 'desktop',
      storage: memoryStorage({ [QUALITY_STORAGE_KEY]: 'ultra-bogus' }),
    });
    expect(fallback.getMode()).toBe('auto');
  });

  it('lowers desktop quality step-by-step: resolution scale -> shadows -> view distance (fog + chunk radius)', () => {
    const ctrl = createQualityController({
      profile: 'desktop',
      storage: null,
      nowMs: 0,
      downgradeHoldMs: 3_000,
      upgradeHoldMs: 10_000,
      graceMs: 500,
    });
    expect(ctrl.targetFps).toBe(60);
    expect(ctrl.getActiveSettings()).toMatchObject({
      level: 3,
      resolutionScale: 1,
      shadows: true,
      viewDistanceScale: 1,
    });

    // Step 1 down: lower resolution scale, keep shadows and view distance.
    let now = feedFrames(ctrl, 600, 4_000, 26); // ~38 fps (< 60 fps target)
    expect(ctrl.getActiveSettings()).toMatchObject({
      level: 2,
      shadows: true,
      viewDistanceScale: 1,
    });
    expect(ctrl.getActiveSettings().resolutionScale).toBeLessThan(1);

    // Step 2 down: disable shadows, keep view distance.
    now = feedFrames(ctrl, now + 600, 4_000, 26);
    expect(ctrl.getActiveSettings()).toMatchObject({
      level: 1,
      shadows: false,
      viewDistanceScale: 1,
    });

    // Step 3 down: shorten view distance (fog and chunk radius together so no edge is visible).
    now = feedFrames(ctrl, now + 600, 4_000, 26);
    const low = ctrl.getActiveSettings();
    expect(low.level).toBe(0);
    expect(low.shadows).toBe(false);
    expect(low.viewDistanceScale).toBeLessThan(1);
    const scaledLoadRadius = Math.max(150, Math.round(QUALITY.desktop.loadRadiusM * low.viewDistanceScale));
    expect(low.fogFarM).toBeLessThanOrEqual(scaledLoadRadius);
    expect(low.fogNearM).toBeLessThan(low.fogFarM);

    // Never drops below a readable resolution even on 1x DPR.
    expect(ctrl.getPixelRatio(1)).toBeGreaterThanOrEqual(MIN_READABLE_PIXEL_RATIO);
    expect(ctrl.getPixelRatio(2)).toBeGreaterThanOrEqual(MIN_READABLE_PIXEL_RATIO);
  });

  it('recovers on a 60 Hz desktop (16.7 ms vsync frames) after a temporary slowdown', () => {
    const ctrl = createQualityController({
      profile: 'desktop',
      storage: null,
      nowMs: 0,
      downgradeHoldMs: 3_000,
      upgradeHoldMs: 10_000,
      graceMs: 500,
    });

    // Temporary slowdown drops level 3 -> 2.
    let now = feedFrames(ctrl, 600, 4_000, 26);
    expect(ctrl.getLevel()).toBe(2);

    // 6 s of steady 60 Hz vsync (16.7 ms) is shorter than the 10 s calm requirement -> stays at 2.
    now = feedFrames(ctrl, now + 600, 6_000, 16.7);
    expect(ctrl.getLevel()).toBe(2);

    // Full calm period (>= 10 s) at steady 16.7 ms vsync recovers cleanly back to 3.
    now = feedFrames(ctrl, now, 6_000, 16.7);
    expect(ctrl.getLevel()).toBe(3);
  });

  it('backs off on a 60 Hz desktop when the higher level is still too slow, preventing swinging', () => {
    const onLevel = vi.fn();
    const ctrl = createQualityController({
      profile: 'desktop',
      storage: null,
      nowMs: 0,
      downgradeHoldMs: 3_000,
      upgradeHoldMs: 10_000,
      graceMs: 500,
    });
    ctrl.onLevelChange(onLevel);

    // Higher level is too slow (26 ms) -> drops 3 -> 2.
    let now = feedFrames(ctrl, 600, 4_000, 26);
    expect(ctrl.getLevel()).toBe(2);

    // Lower level runs smoothly at 60 Hz vsync (16.7 ms) -> eventually tries raising 2 -> 3.
    now = feedFrames(ctrl, now + 600, 12_000, 16.7);
    expect(ctrl.getLevel()).toBe(3);

    // Higher level is STILL too slow (26 ms) -> drops back to 2 and doubles calm hold to 20 s.
    now = feedFrames(ctrl, now + 600, 4_000, 26);
    expect(ctrl.getLevel()).toBe(2);

    ctrl.setMode('auto'); // Re-selecting Auto must preserve level and oscillation backoff.
    expect(ctrl.getLevel()).toBe(2);

    // Another 12 s of 16.7 ms vsync is NO LONGER enough to upgrade (anti-oscillation backoff).
    now = feedFrames(ctrl, now + 600, 12_000, 16.7);
    expect(ctrl.getLevel()).toBe(2);

    // Sustained > 20 s calm at 16.7 ms eventually retries cleanly.
    now = feedFrames(ctrl, now, 11_000, 16.7);
    expect(ctrl.getLevel()).toBe(3);
  });

  it('targets 30 fps on mobile: stays high and recovers at both 60 Hz (16.7 ms) and steady 30 fps (33.3 ms)', () => {
    for (const steadyDtMs of [16.7, 33.3]) {
      const ctrl = createQualityController({
        profile: 'mobile',
        storage: null,
        nowMs: 0,
        downgradeHoldMs: 3_000,
        upgradeHoldMs: 10_000,
        graceMs: 500,
      });
      expect(ctrl.targetFps).toBe(30);

      // Steady on-target frames never downgrade.
      let now = feedFrames(ctrl, 600, 8_000, steadyDtMs);
      expect(ctrl.getLevel()).toBe(3);

      // 46 ms frames (~22 fps) miss 30 fps -> steps down 3 -> 2.
      now = feedFrames(ctrl, now, 4_500, 46);
      expect(ctrl.getLevel()).toBe(2);
      expect(ctrl.getActiveSettings().shadows).toBe(false);

      // Steady on-target frames (60 Hz or 30 fps) recover after the longer calm period.
      now = feedFrames(ctrl, now + 600, 12_000, steadyDtMs);
      expect(ctrl.getLevel()).toBe(3);
      expect(ctrl.getPixelRatio(3)).toBeGreaterThanOrEqual(MIN_READABLE_PIXEL_RATIO);
      expect(ctrl.getPixelRatio(1)).toBeGreaterThanOrEqual(MIN_READABLE_PIXEL_RATIO);
    }
  });

  it('ignores loading, paused, hidden tab, fast travel, and single hiccups', () => {
    const ctrl = createQualityController({
      profile: 'desktop',
      storage: null,
      nowMs: 0,
      downgradeHoldMs: 3_000,
      graceMs: 500,
    });

    // Suspended during loading / pause / hidden / fast travel -> never downgrades.
    ctrl.setSuspended('loading', true, 0);
    let now = feedFrames(ctrl, 0, 8_000, 50);
    expect(ctrl.getLevel()).toBe(3);
    ctrl.setSuspended('loading', false, now);

    // Single slow hiccup inside smooth 16.7 ms frames -> ignored.
    now += 600;
    for (let sec = 0; sec < 6; sec++) {
      now = feedFrames(ctrl, now, 950, 16.7);
      now += 220;
      ctrl.recordFrame(220, now); // single 220 ms hiccup
    }
    expect(ctrl.getLevel()).toBe(3);

    // Fast travel flag passed directly as suspended=true -> ignored.
    now = feedFrames(ctrl, now, 6_000, 55, true);
    expect(ctrl.getLevel()).toBe(3);
  });

  it('adapts sustained extreme frame durations down to the lowest level', () => {
    const ctrl = createQualityController({ profile: 'desktop', storage: null, nowMs: 0 });
    const seen: number[] = [];
    ctrl.onLevelChange((spec) => seen.push(spec.level));
    feedFrames(ctrl, 0, 30_000, 200); // 5 FPS, not an isolated hiccup
    expect(ctrl.getLevel()).toBe(0);
    expect(seen).toEqual([2, 1, 0]);
  });

  it('discards isolated long frames without counting them toward the slow hold', () => {
    const ctrl = createQualityController({ profile: 'desktop', storage: null, nowMs: 0, downgradeHoldMs: 2_000, graceMs: 0 });
    let now = feedFrames(ctrl, 0, 500, 25);
    ctrl.recordFrame(1_000, now += 1_000);
    now = feedFrames(ctrl, now, 1_475, 25);
    expect(ctrl.getLevel()).toBe(3);
    feedFrames(ctrl, now, 25, 25);
    expect(ctrl.getLevel()).toBe(2);
  });

  it('does not count grace toward the hold after any level transition', () => {
    const ctrl = createQualityController({ profile: 'desktop', storage: null, nowMs: 0 });
    let now = feedFrames(ctrl, 0, 4_975, 25);
    expect(ctrl.getLevel()).toBe(3);
    now = feedFrames(ctrl, now, 25, 25);
    expect(ctrl.getLevel()).toBe(2);
    now = feedFrames(ctrl, now, 4_975, 25);
    expect(ctrl.getLevel()).toBe(2);
    now = feedFrames(ctrl, now, 25, 25);
    expect(ctrl.getLevel()).toBe(1);
    now = feedFrames(ctrl, now, 4_975, 25);
    expect(ctrl.getLevel()).toBe(1);
    feedFrames(ctrl, now, 25, 25);
    expect(ctrl.getLevel()).toBe(0);
  });

  it('starts fresh grace on resume from frame suspension or explicit nested reasons', () => {
    for (const explicit of [false, true]) {
      const ctrl = createQualityController({ profile: 'desktop', storage: null, nowMs: 0, downgradeHoldMs: 2_000, graceMs: 1_000 });
      let now = feedFrames(ctrl, 0, 2_000, 25); // 1 s accepted pressure, no downgrade yet
      expect(ctrl.getLevel()).toBe(3);
      if (explicit) {
        ctrl.setSuspended('pause', true, now);
        ctrl.setSuspended('hidden', true, now);
      }
      now = feedFrames(ctrl, now, 4_000, 100, !explicit);
      if (explicit) {
        ctrl.setSuspended('pause', false, now);
        now = feedFrames(ctrl, now, 4_000, 100);
        expect(ctrl.getLevel()).toBe(3);
        ctrl.setSuspended('hidden', false, now);
      } else {
        ctrl.recordFrame(100, now += 100); // first resumed frame
      }
      now = feedFrames(ctrl, now, 2_975, 25);
      expect(ctrl.getLevel()).toBe(3);
      feedFrames(ctrl, now, 25, 25);
      expect(ctrl.getLevel()).toBe(2);
    }
  });

  it('manual modes lock the level and ignore frame times', () => {
    const ctrl = createQualityController({ profile: 'desktop', storage: null, nowMs: 0 });
    ctrl.setMode('low');
    expect(ctrl.getLevel()).toBe(0);
    feedFrames(ctrl, 1_000, 30_000, 8);
    expect(ctrl.getLevel()).toBe(0);

    ctrl.setMode('high');
    expect(ctrl.getLevel()).toBe(3);
    feedFrames(ctrl, 32_000, 15_000, 40);
    expect(ctrl.getLevel()).toBe(3);
  });
});
