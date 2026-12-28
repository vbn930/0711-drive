import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  createVegetationFromData,
  parseVegetationAsset,
  MAX_TREES_PER_CHUNK,
  type VegetationAsset,
  type VegetationAssetV2,
} from '../../src/layers/vegetationLayer.ts';
import {
  SUPPORTED_VEGETATION_SCHEMA_V2,
  type ChunkContext,
  type VegetationTuple,
} from '../../src/contracts/app.ts';
import { createRampHeightSampler } from '../helpers/fakeWorld.ts';

function collectInstancedMeshes(root: THREE.Object3D): THREE.InstancedMesh[] {
  const out: THREE.InstancedMesh[] = [];
  root.traverse((o) => {
    if (o instanceof THREE.InstancedMesh) out.push(o);
  });
  return out;
}

/** Deterministic shuffled chunk of synthetic v0.2 tuples spanning a 250 m chunk evenly. */
function makeShuffledV2Chunk(originX: number, originZ: number, count: number): VegetationTuple[] {
  const raw: Array<{ tuple: VegetationTuple; key: number }> = [];
  const cols = Math.ceil(Math.sqrt(count));
  for (let i = 0; i < count; i++) {
    const gx = i % cols;
    const gz = Math.floor(i / cols);
    const x = +(originX + ((gx + 0.5) / cols) * 240 + 5).toFixed(2);
    const z = +(originZ + ((gz + 0.5) / cols) * 240 + 5).toFixed(2);
    const radiusCm = 28 + (i % 15); // 0.28..0.42 m
    const heightDm = 75 + (i % 50); // 7.5..12.4 m
    const kindBit: 0 | 1 = i % 3 === 0 ? 1 : 0;
    // Deterministic hash order (mirrors Track A's shuffled order inside each chunk)
    let h = (2166136261 ^ i) >>> 0;
    h = Math.imul(h, 16777619) >>> 0;
    raw.push({ tuple: [x, z, radiusCm, heightDm, kindBit], key: h >>> 0 });
  }
  raw.sort((a, b) => a.key - b.key);
  return raw.map((r) => r.tuple);
}

describe('Track C — Compact Vegetation v0.2, Mobile Thinning & Stride-1 Shadows (S3)', () => {
  it('parses campus-vegetation/0.2 tuples accurately and still accepts legacy v0.1 objects', () => {
    const v2: VegetationAssetV2 = {
      schema: SUPPORTED_VEGETATION_SCHEMA_V2,
      attribution: '© OpenStreetMap contributors',
      license: 'ODbL 1.0',
      sourceSha256: 'abc123',
      chunks: {
        c_test: [
          [-100.5, 42.25, 35, 95, 0],
          [-80.0, 60.0, 42, 128, 1],
        ],
      },
    };
    const parsedV2 = parseVegetationAsset(v2);
    expect(parsedV2.chunks.c_test).toHaveLength(2);
    expect(parsedV2.chunks.c_test[0]).toMatchObject({
      x: -100.5,
      z: 42.25,
      radius: 0.35,
      height: 9.5,
      kind: 'broadleaf',
    });
    expect(parsedV2.chunks.c_test[1]).toMatchObject({
      x: -80.0,
      z: 60.0,
      radius: 0.42,
      height: 12.8,
      kind: 'conifer',
    });
    expect(parsedV2.stats.broadleaf).toBe(1);
    expect(parsedV2.stats.conifer).toBe(1);

    // Legacy campus-vegetation/0.1 format still accepted
    const v1: VegetationAsset = {
      schema: 'campus-vegetation/0.1',
      attribution: '© OpenStreetMap contributors',
      license: 'ODbL 1.0',
      sourceSha256: 'def456',
      trunkRadiusBaseM: 0.35,
      stats: { total: 1, osmTree: 1, osmTreeRow: 0, woodFill: 0, broadleaf: 1, conifer: 0, chunksWithTrees: 1 },
      chunks: {
        c_legacy: [{ id: 'n:1', x: 10, z: 20, radius: 0.33, height: 8.8, kind: 'broadleaf' }],
      },
    };
    const parsedV1 = parseVegetationAsset(v1);
    expect(parsedV1.chunks.c_legacy[0]).toEqual(v1.chunks.c_legacy[0]);

    // Rejects unknown schema and malformed tuples
    expect(() => parseVegetationAsset({ schema: 'campus-vegetation/9.9', chunks: {} })).toThrow();
    expect(() =>
      parseVegetationAsset({
        schema: SUPPORTED_VEGETATION_SCHEMA_V2,
        chunks: { c_bad: [[0, 0, -5, 90, 0]] },
      }),
    ).toThrow();
  });

  it('halves rendered instances on mobile stride-4 chunks with even spread while keeping 100% collider coverage', () => {
    const tuples = makeShuffledV2Chunk(-500, -500, MAX_TREES_PER_CHUNK);
    const broadleafTotal = tuples.filter((t) => t[4] === 0).length;
    const coniferTotal = tuples.filter((t) => t[4] === 1).length;

    const asset: VegetationAssetV2 = {
      schema: SUPPORTED_VEGETATION_SCHEMA_V2,
      attribution: '© OpenStreetMap contributors',
      license: 'ODbL 1.0',
      sourceSha256: 'test',
      chunks: { c_forest: tuples },
    };

    const heights = createRampHeightSampler({ slopeX: 0.02, slopeZ: -0.01, baseY: 5 });
    const mobileBundle = createVegetationFromData(asset, heights, 'mobile');

    // Colliders cover EVERY tree regardless of mobile profile or stride-4 thinning
    expect(mobileBundle.colliders).toHaveLength(MAX_TREES_PER_CHUNK);

    const chunk1: ChunkContext = { id: 'c_forest', originX: -500, originZ: -500, size: 250, stride: 1 };
    const group = mobileBundle.layer.mount(chunk1)!;
    expect(group).not.toBeNull();

    const meshes = collectInstancedMeshes(group);
    expect(meshes).toHaveLength(2);
    const bMesh = meshes.find((m) => m.name.startsWith('trees-broadleaf:'))!;
    const cMesh = meshes.find((m) => m.name.startsWith('trees-conifer:'))!;
    expect(bMesh.count).toBe(broadleafTotal);
    expect(cMesh.count).toBe(coniferTotal);
    expect(bMesh.castShadow).toBe(false);
    expect(cMesh.castShadow).toBe(false);

    // Transition to stride-4 on mobile -> halves count in-place with zero reallocation
    const disposeSpyB = vi.spyOn(bMesh, 'dispose');
    const disposeSpyC = vi.spyOn(cMesh, 'dispose');
    mobileBundle.layer.setStride({ ...chunk1, stride: 4 });
    expect(bMesh.count).toBe(Math.ceil(broadleafTotal / 2));
    expect(cMesh.count).toBe(Math.ceil(coniferTotal / 2));
    expect(disposeSpyB).not.toHaveBeenCalled();
    expect(disposeSpyC).not.toHaveBeenCalled();

    // First half of shuffled instances remains spread across all 4 quadrants of the chunk
    const mat = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quadrants = [0, 0, 0, 0];
    for (const m of meshes) {
      for (let i = 0; i < m.count; i++) {
        m.getMatrixAt(i, mat);
        pos.setFromMatrixPosition(mat);
        const qx = pos.x >= -375 ? 1 : 0;
        const qz = pos.z >= -375 ? 2 : 0;
        quadrants[qx + qz]++;
      }
    }
    for (const qCount of quadrants) {
      expect(qCount).toBeGreaterThanOrEqual(15);
    }

    // Back to stride-1 restores full count
    mobileBundle.layer.setStride(chunk1);
    expect(bMesh.count).toBe(broadleafTotal);
    expect(cMesh.count).toBe(coniferTotal);

    mobileBundle.layer.dispose();
  });

  it('enables desktop tree shadows on stride-1 chunks only and keeps full desktop tree count on stride-4', () => {
    const tuples = makeShuffledV2Chunk(-250, -250, 80);
    const asset: VegetationAssetV2 = {
      schema: SUPPORTED_VEGETATION_SCHEMA_V2,
      attribution: '© OpenStreetMap contributors',
      license: 'ODbL 1.0',
      sourceSha256: 'test',
      chunks: { c_desk: tuples },
    };

    const heights = createRampHeightSampler({ slopeX: 0.01, slopeZ: 0.01, baseY: 2 });
    const desktopBundle = createVegetationFromData(asset, heights, 'desktop');
    expect(desktopBundle.colliders).toHaveLength(80);

    // Mount directly at stride-4 -> full count, shadows OFF
    const chunk4: ChunkContext = { id: 'c_desk', originX: -250, originZ: -250, size: 250, stride: 4 };
    const group = desktopBundle.layer.mount(chunk4)!;
    const meshes = collectInstancedMeshes(group);
    const totalCount4 = meshes.reduce((sum, m) => sum + m.count, 0);
    expect(totalCount4).toBe(80);
    for (const m of meshes) {
      expect(m.castShadow).toBe(false);
      expect(m.receiveShadow).toBe(false);
    }

    // Upgrade to stride-1 -> shadows ON
    desktopBundle.layer.setStride({ ...chunk4, stride: 1 });
    for (const m of meshes) {
      expect(m.castShadow).toBe(true);
      expect(m.receiveShadow).toBe(true);
    }

    // Downgrade back to stride-4 -> shadows OFF again, full count retained
    desktopBundle.layer.setStride(chunk4);
    expect(meshes.reduce((sum, m) => sum + m.count, 0)).toBe(80);
    for (const m of meshes) {
      expect(m.castShadow).toBe(false);
      expect(m.receiveShadow).toBe(false);
    }

    desktopBundle.layer.dispose();
  });
});
