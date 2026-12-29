import { describe, it, expect } from 'vitest';
import { BODY_DISC_RADIUS, VEHICLE_BOX } from '../../src/contracts/drive.ts';
// @ts-expect-error plain Node ESM
import { WALL_TOLERANCE_M, GROUND_DEPTH_M, applyKnownScene } from '../../tools/building-kit/lib/scene.mjs';
// @ts-expect-error plain Node ESM
import { MAX_GLOW_SHARE, MAX_CHROMA_DISTANCE, MAX_BRIGHTNESS_DISTANCE, MAX_WINDOW_SHARE_DIFF } from '../../tools/building-kit/lib/verify.mjs';

describe('scene and presentation checks', () => {
  it('uses the game vehicle envelope and documented derived thresholds', () => {
    expect(VEHICLE_BOX.widthM).toBe(BODY_DISC_RADIUS * 2);
    expect(VEHICLE_BOX.heightM).toBe(1.7);
    expect(WALL_TOLERANCE_M).toBe(1.15);
    expect(GROUND_DEPTH_M).toBe(0.12);
    expect(MAX_GLOW_SHARE).toBe(0.25);
    expect(MAX_CHROMA_DISTANCE).toBe(0.02);
    expect(MAX_BRIGHTNESS_DISTANCE).toBe(0.5);
    expect(MAX_WINDOW_SHARE_DIFF).toBe(0.55);
  });
  it('reports the known NWZ I depth only at or below its frozen gap; any increase fails again', () => {
    const known = { nwz1: { 'ground contact': { gapM: -0.0591 } } };
    const base = { name: 'ground contact', result: 'fail', gapM: -0.05907, detail: 'depth 0.06 m' };
    const frozen = applyKnownScene('nwz1', [base], known)[0];
    expect(frozen.result).toBe('not checked');
    expect(frozen.detail).toContain('known, not passed');
    expect(frozen.detail).toContain('-0.0591');
    const worse = applyKnownScene('nwz1', [{ ...base, gapM: -0.03 }], known)[0];
    expect(worse.result).toBe('fail');
    expect(worse.detail).toContain('frozen known failure exceeded');
    const other = applyKnownScene('eti', [{ ...base, gapM: -0.3 }], known)[0];
    expect(other.result).toBe('fail');
  });
});
