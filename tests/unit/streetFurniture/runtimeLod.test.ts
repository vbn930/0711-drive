import { describe, expect, it } from 'vitest';
import type { ChunkContext } from '../../../src/contracts/app.ts';
import type { HeightSampler } from '../../../src/contracts/world.ts';
import {
  STREET_FURNITURE_KINDS,
  makeStreetFurnitureGeometry,
  type StreetFurnitureKind,
} from '../../../src/streetFurniture/index.ts';
import {
  createStreetFurnitureLayerFromAsset,
  parseStreetFurnitureAsset,
  STREET_FURNITURE_RANGE,
  type StreetFurnitureAsset,
  type StreetFurnitureAssetRow,
} from '../../../src/streetFurniture/layer.ts';

const COMPACT: readonly StreetFurnitureKind[] = [
  'cycleRack', 'bench', 'bin', 'postBollard', 'sphereBollard', 'concreteBlock',
];
const LANDMARK: readonly StreetFurnitureKind[] = [
  'roadLamp', 'pedestrianLamp',
  '205', '206', '240', '260', '239', '250', '274.1', '301', '314',
];

const flatHeights: HeightSampler = {
  sample: () => null,
  heightAt: () => 0,
  contains: () => true,
};
const chunk: ChunkContext = { id: 'zone', originX: 0, originZ: 0, size: 250, stride: 1 };

function assetWith(rows: StreetFurnitureAssetRow[]): StreetFurnitureAsset {
  return parseStreetFurnitureAsset({
    schema: 'campus-street-furniture/0.1',
    license: 'test',
    attribution: 'test',
    zones: { zone: rows },
  });
}
const row = (kind: StreetFurnitureKind, x = 0, z = 0): StreetFurnitureAssetRow => ({ kind, x, y: 0, z, heading: 0 });
const trisOf = (kind: StreetFurnitureKind, lod: 'near' | 'far'): number => {
  const g = makeStreetFurnitureGeometry(kind, lod);
  try { return g.getAttribute('position').count / 3; } finally { g.dispose(); }
};
const meshOf = (group: any): any => group.children[0].children[0];

describe('street furniture per-placement mobile/desktop LOD', () => {
  it.each(COMPACT)('%s is near at 28 m, far to 80 m, hidden beyond', (kind) => {
    const bundle = createStreetFurnitureLayerFromAsset(assetWith([row(kind)]), flatHeights, 'mobile');
    try {
      const group = bundle.layer.mount(chunk)!;
      bundle.update(0, 0);
      expect(group.visible).toBe(true);
      expect(bundle.stats().visibleTriangles).toBe(trisOf(kind, 'near'));
      bundle.update(28, 0);
      expect(bundle.stats().visibleTriangles).toBe(trisOf(kind, 'near'));
      bundle.update(32, 0);
      expect(bundle.stats().visibleTriangles).toBe(trisOf(kind, 'far'));
      bundle.update(80, 0);
      expect(group.visible).toBe(true);
      expect(bundle.stats().visibleTriangles).toBe(trisOf(kind, 'far'));
      bundle.update(84, 0);
      expect(group.visible).toBe(false);
      expect(bundle.stats().visibleZones).toBe(0);
      expect(bundle.stats().visibleTriangles).toBe(0);
    } finally {
      bundle.dispose();
    }
  });

  it.each(LANDMARK)('%s keeps near detail to 55 m and stays visible to 120 m', (kind) => {
    const bundle = createStreetFurnitureLayerFromAsset(assetWith([row(kind)]), flatHeights, 'mobile');
    try {
      const group = bundle.layer.mount(chunk)!;
      bundle.update(0, 0);
      expect(bundle.stats().visibleTriangles).toBe(trisOf(kind, 'near'));
      bundle.update(52, 0);
      expect(bundle.stats().visibleTriangles).toBe(trisOf(kind, 'near'));
      bundle.update(56, 0);
      expect(bundle.stats().visibleTriangles).toBe(trisOf(kind, 'far'));
      bundle.update(120, 0);
      expect(group.visible).toBe(true);
      expect(bundle.stats().visibleTriangles).toBe(trisOf(kind, 'far'));
      bundle.update(124, 0);
      expect(group.visible).toBe(false);
      expect(bundle.stats().visibleTriangles).toBe(0);
    } finally {
      bundle.dispose();
    }
  });

  it('keeps desktop ranges unchanged for compact props and landmarks', () => {
    expect(STREET_FURNITURE_RANGE.desktop).toEqual({ viewM: 220, nearM: 80, smallViewM: 220, smallNearM: 80 });
    expect(STREET_FURNITURE_RANGE.mobile).toEqual({ viewM: 120, nearM: 55, smallViewM: 80, smallNearM: 28 });
    const bundle = createStreetFurnitureLayerFromAsset(assetWith([row('cycleRack')]), flatHeights, 'desktop');
    try {
      const group = bundle.layer.mount(chunk)!;
      bundle.update(0, 0);
      expect(group.visible).toBe(true);
      expect(bundle.stats().visibleTriangles).toBe(trisOf('cycleRack', 'near'));
      bundle.update(80, 0);
      expect(bundle.stats().visibleTriangles).toBe(trisOf('cycleRack', 'near'));
      bundle.update(84, 0);
      expect(bundle.stats().visibleTriangles).toBe(trisOf('cycleRack', 'far'));
      bundle.update(220, 0);
      expect(group.visible).toBe(true);
      expect(bundle.stats().visibleTriangles).toBe(trisOf('cycleRack', 'far'));
      bundle.update(224, 0);
      expect(group.visible).toBe(false);
      expect(bundle.stats().visibleTriangles).toBe(0);
    } finally {
      bundle.dispose();
    }
  });

  it('rebuilds an empty zone that becomes visible again', () => {
    const bundle = createStreetFurnitureLayerFromAsset(assetWith([row('cycleRack')]), flatHeights, 'mobile');
    try {
      const group = bundle.layer.mount(chunk)!;
      bundle.update(0, 0);
      expect(group.visible).toBe(true);
      expect(bundle.stats().visibleTriangles).toBe(trisOf('cycleRack', 'near'));
      // Inside the 120 m zone view but beyond the 80 m compact-prop view: no placements left.
      bundle.update(90, 0);
      expect(group.visible).toBe(false);
      expect(bundle.stats().visibleZones).toBe(0);
      expect(bundle.stats().visibleTriangles).toBe(0);
      bundle.update(0, 0);
      expect(group.visible).toBe(true);
      expect(bundle.stats().visibleZones).toBe(1);
      expect(bundle.stats().visibleTriangles).toBe(trisOf('cycleRack', 'near'));
    } finally {
      bundle.dispose();
    }
  });

  it('does not rebuild repeatedly while shaking on a cell border and disposes old geometry on real changes', () => {
    const bundle = createStreetFurnitureLayerFromAsset(assetWith([row('cycleRack')]), flatHeights, 'mobile');
    try {
      const group = bundle.layer.mount(chunk)!;
      bundle.update(29.5, 0); // raw cell centre 28 m: rack is near (28 m).
      expect(bundle.stats().visibleTriangles).toBe(trisOf('cycleRack', 'near'));
      let disposed = 0;
      const firstMesh = meshOf(group);
      firstMesh.geometry.addEventListener('dispose', () => disposed++);
      for (const x of [29.9, 30.1, 29.8, 30.2, 29.9]) bundle.update(x, 0);
      expect(disposed).toBe(0);
      expect(meshOf(group)).toBe(firstMesh);
      // Crossing the 1 m boundary margin changes the cell once and disposes the old geometry.
      bundle.update(31.2, 0);
      expect(disposed).toBe(1);
      expect(bundle.stats().visibleTriangles).toBe(trisOf('cycleRack', 'far'));
      const secondMesh = meshOf(group);
      expect(secondMesh).not.toBe(firstMesh);
      let secondDisposed = 0;
      secondMesh.geometry.addEventListener('dispose', () => secondDisposed++);
      for (const x of [31.1, 30.9, 31.0, 31.2]) bundle.update(x, 0);
      expect(disposed).toBe(1);
      expect(secondDisposed).toBe(0);
      expect(meshOf(group)).toBe(secondMesh);
    } finally {
      bundle.dispose();
    }
  });

  it('gives the same result at a pose after a teleport as on a fresh arrival', () => {
    const asset = assetWith([row('cycleRack')]);
    const fresh = createStreetFurnitureLayerFromAsset(asset, flatHeights, 'mobile');
    const moved = createStreetFurnitureLayerFromAsset(asset, flatHeights, 'mobile');
    try {
      const freshGroup = fresh.layer.mount(chunk)!;
      fresh.update(30.5, 0);
      const expected = fresh.stats();
      expect(expected.visibleTriangles).toBe(trisOf('cycleRack', 'far'));
      const group = moved.layer.mount(chunk)!;
      moved.update(29.5, 0);
      for (const x of [29.9, 30.1, 31.2]) moved.update(x, 0);
      moved.update(500, 0);
      moved.update(30.5, 0);
      expect(moved.stats()).toEqual(expected);
      expect(Array.from(meshOf(group).geometry.getAttribute('position').array))
        .toEqual(Array.from(meshOf(freshGroup).geometry.getAttribute('position').array));
    } finally {
      fresh.dispose();
      moved.dispose();
    }
  });

  it('covers every street furniture kind in the LOD tables', () => {
    expect(COMPACT.length + LANDMARK.length).toBe(STREET_FURNITURE_KINDS.length);
    expect(new Set([...COMPACT, ...LANDMARK]).size).toBe(STREET_FURNITURE_KINDS.length);
  });
});
