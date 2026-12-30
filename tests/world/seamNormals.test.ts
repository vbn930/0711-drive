import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ChunkStreamer, type PilotManifest } from '../../src/world3d/index.ts';
import { allCampusTerrains, campusManifest } from '../integration/realWorld.ts';
import { route, texturesManifest } from './fixtures.ts';

const facadeLib = { materials: new Map(), estimatedGpuBytes: 0, setLight() {}, dispose() {} };

function seamAngle(): { maxDeg: number; repaired: number; maxComponentDiff: number } {
  const streamer = new ChunkStreamer({
    manifestUrl: '/world/campus/manifest.json',
    manifest: campusManifest as PilotManifest,
    route,
    texturesManifest,
    facadeLib,
    profile: 'mobile',
    maxAnisotropy: 1,
    preloadedTerrains: allCampusTerrains,
    loadChunkDataFn: async () => { throw new Error('not used'); },
    loadTextureFn: async () => ({ texture: new THREE.Texture(), gpuBytes: 1 }),
  });
  const make = (streamer as unknown as {
    makeTerrain(meta: (typeof campusManifest)['chunks'][number], heights: Float32Array, stride: 1 | 4): THREE.BufferGeometry;
  }).makeTerrain.bind(streamer);
  const west = campusManifest.chunks.find((c) => c.id === 'c_2028_21596')!;
  const east = campusManifest.chunks.find((c) => c.id === 'c_2029_21596')!;
  const gw = west.terrain.width;
  const westGeo = make(west, allCampusTerrains.get(west.id)!, 1);
  const eastGeo = make(east, allCampusTerrains.get(east.id)!, 1);
  let maxDeg = 0, repaired = 0, maxComponentDiff = 0;
  const wn = westGeo.getAttribute('normal');
  const en = eastGeo.getAttribute('normal');
  for (let r = 0; r < west.terrain.height; r++) {
    const a = r * gw + (gw - 1);
    const b = r * gw;
    const diff = Math.max(
      Math.abs(wn.getX(a) - en.getX(b)),
      Math.abs(wn.getY(a) - en.getY(b)),
      Math.abs(wn.getZ(a) - en.getZ(b)),
    );
    maxComponentDiff = Math.max(maxComponentDiff, diff);
    // Float32 components can have ~0.02 deg arccos noise even when identical.
    const unit = Math.hypot(wn.getX(a), wn.getY(a), wn.getZ(a)) || 1;
    const dot = Math.max(-1, Math.min(1,
      (wn.getX(a) / unit) * en.getX(b) + (wn.getY(a) / unit) * en.getY(b) + (wn.getZ(a) / unit) * en.getZ(b)));
    const deg = Math.acos(dot) * 180 / Math.PI;
    maxDeg = Math.max(maxDeg, deg);
    if (deg > 0.1) repaired++;
  }
  westGeo.dispose();
  eastGeo.dispose();
  streamer.disposeAll();
  return { maxDeg, repaired, maxComponentDiff };
}

describe('continuous terrain normals across tile seams', () => {
  it('coincident seam vertices carry the same normal on both neighbours', () => {
    const { maxDeg, repaired, maxComponentDiff } = seamAngle();
    expect(repaired).toBe(0);
    expect(maxDeg).toBeLessThan(0.1);
    expect(maxComponentDiff).toBeLessThan(1e-6);
  });
});
