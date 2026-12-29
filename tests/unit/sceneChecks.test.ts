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
    expect(WALL_TOLERANCE_M).toBe(0.40);
    expect(GROUND_DEPTH_M).toBe(0.12);
    expect(MAX_GLOW_SHARE).toBe(0.25);
    expect(MAX_CHROMA_DISTANCE).toBe(0.02);
    expect(MAX_BRIGHTNESS_DISTANCE).toBe(0.5);
    expect(MAX_WINDOW_SHARE_DIFF).toBe(0.55);
  });
  it('reports the known NWZ I depth only for its frozen LODs and place; far raise or extra failure fails', () => {
    const known = { nwz1: { 'ground contact': { gapM: -0.0591 } } };
    const place = [-329.457, -89.951];
    const base = { name: 'ground contact', result: 'fail', failures: [
      { lod: 'near', placement: 'config', kind: 'gap', gapM: -0.059, at: [place[0], 0, place[1]] },
      { lod: 'far', placement: 'config', kind: 'gap', gapM: -0.059, at: [place[0], 0, place[1]] },
    ] };
    const frozen = applyKnownScene('nwz1', [base], known)[0];
    expect(frozen.result).toBe('not checked');
    expect(frozen.detail).toContain('known, not passed');
    expect(frozen.detail).toContain('-0.0591');
    const raised = applyKnownScene('nwz1', [{ ...base, failures: [base.failures[0], { ...base.failures[1], gapM: 0.4 }] }], known)[0];
    expect(raised.result).toBe('fail');
    expect(raised.detail).toContain('frozen known failure exceeded');
    const moved = applyKnownScene('nwz1', [{ ...base, failures: [base.failures[0], { ...base.failures[1], at: [place[0] + 2, 0, place[1]] }] }], known)[0];
    expect(moved.result).toBe('fail');
    const other = applyKnownScene('eti', [base], known)[0];
    expect(other.result).toBe('fail');
  });
});
