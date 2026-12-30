import { describe, it, expect } from 'vitest';
import { BODY_DISC_RADIUS, VEHICLE_BOX } from '../../src/contracts/drive.ts';
// @ts-expect-error plain Node ESM
import { WALL_TOLERANCE_M, GROUND_DEPTH_M, applyKnownScene } from '../../tools/building-kit/lib/scene.mjs';
// @ts-expect-error plain Node ESM
import { MAX_CHROMA_DISTANCE, MAX_BRIGHTNESS_DISTANCE, MAX_WINDOW_SHARE_DIFF, AREA_TOLERANCE_M2, COLOUR_TOLERANCE } from '../../tools/building-kit/lib/verify.mjs';

describe('scene and presentation checks', () => {
  it('uses the game vehicle envelope and documented derived thresholds', () => {
    expect(VEHICLE_BOX.widthM).toBe(BODY_DISC_RADIUS * 2);
    expect(VEHICLE_BOX.heightM).toBe(1.7);
    expect(WALL_TOLERANCE_M).toBe(0.40);
    expect(GROUND_DEPTH_M).toBe(0.12);
    expect(MAX_CHROMA_DISTANCE).toBe(0.02);
    expect(MAX_BRIGHTNESS_DISTANCE).toBe(0.5);
    expect(MAX_WINDOW_SHARE_DIFF).toBe(0.55);
    expect(AREA_TOLERANCE_M2).toBe(0.0001);
    expect(COLOUR_TOLERANCE).toBe(0.0005);
  });
  it('reports known ground samples only by exact position, kind and gap; new or larger gap fails', () => {
    const frozen = { lod: 'near', placement: 'config', kind: 'gap', x: 1, z: 2, gapM: 0.2 };
    const known = { nwz1: { 'ground contact': { samples: [frozen] } } };
    const base = { name: 'ground contact', result: 'fail', sampleFailures: [frozen] };
    const frozenCheck = applyKnownScene('nwz1', [base], known)[0];
    expect(frozenCheck.result).toBe('not checked');
    expect(frozenCheck.detail).toContain('known, not passed');
    // second 0.10 m gap beside the frozen 0.20 m gap is not hidden by the larger frozen value
    const second = applyKnownScene('nwz1', [{ ...base, sampleFailures: [frozen, { lod: 'near', placement: 'config', kind: 'gap', x: 4, z: 2, gapM: 0.1 }] }], known)[0];
    expect(second.result).toBe('fail');
    expect(second.detail).toContain('new gap sample');
    const raised = applyKnownScene('nwz1', [{ ...base, sampleFailures: [{ ...frozen, gapM: 0.3 }] }], known)[0];
    expect(raised.result).toBe('fail');
    expect(raised.detail).toContain('frozen known failure exceeded');
    const moved = applyKnownScene('nwz1', [{ ...base, sampleFailures: [{ ...frozen, x: 3 }] }], known)[0];
    expect(moved.result).toBe('fail');
    expect(applyKnownScene('eti', [base], known)[0].result).toBe('fail');
  });
});
