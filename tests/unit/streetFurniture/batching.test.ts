import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  createStreetFurnitureSector, makeStreetFurnitureGeometry,
  STREET_FURNITURE_KINDS, STREET_FURNITURE_LODS,
  type StreetFurnitureKind, type StreetFurnitureLod, type StreetFurniturePlacement,
} from '../../../src/streetFurniture/index.ts';

const row = (
  kind: StreetFurnitureKind,
  lod: StreetFurnitureLod,
  x = 0, y = 0, z = 0, heading = 0,
): StreetFurniturePlacement => ({kind, lod, x, y, z, heading});

describe('street furniture batching', () => {
  it('creates no mesh or material for an empty sector and safely disposes it', () => {
    const sector = createStreetFurnitureSector([]);
    expect(sector.root.children).toEqual([]);
    expect(sector.meshes).toEqual([]);
    expect(sector.counts).toEqual({instances: 0, triangles: 0, drawCalls: 0});
    expect(() => { sector.dispose(); sector.dispose(); }).not.toThrow();
  });

  it('dispatches every kind and LOD into a valid custom-colored geometry', () => {
    expect(new Set(STREET_FURNITURE_KINDS).size).toBe(17);
    for (const kind of STREET_FURNITURE_KINDS) {
      for (const lod of STREET_FURNITURE_LODS) {
        const geometry = makeStreetFurnitureGeometry(kind, lod);
        try {
          const position = geometry.getAttribute('position');
          expect(position.count).toBeGreaterThan(0);
          expect(geometry.getAttribute('normal').count).toBe(position.count);
          expect(geometry.getAttribute('color').count).toBe(position.count);
          expect((geometry.index?.count ?? position.count) % 3).toBe(0);
        } finally { geometry.dispose(); }
      }
    }
  });

  it('groups both LODs and object/sign kinds in stable order using one material', () => {
    const rows = Object.freeze([
      Object.freeze(row('314', 'far')),
      Object.freeze(row('roadLamp', 'far')),
      Object.freeze(row('roadLamp', 'near', 1)),
      Object.freeze(row('314', 'far', 2)),
      Object.freeze(row('roadLamp', 'near', 3)),
    ]);
    const first = createStreetFurnitureSector(rows);
    const second = createStreetFurnitureSector([rows[1], rows[2], rows[0], rows[4], rows[3]]);
    try {
      const expected = ['street-furniture:roadLamp:near', 'street-furniture:roadLamp:far', 'street-furniture:314:far'];
      expect(first.meshes.map((mesh) => mesh.name)).toEqual(expected);
      expect(second.meshes.map((mesh) => mesh.name)).toEqual(expected);
      expect(first.root.children).toEqual(first.meshes);
      expect(first.meshes.map((mesh) => mesh.count)).toEqual([2, 1, 2]);
      expect(new Set(first.meshes.map((mesh) => mesh.material)).size).toBe(1);
      expect(first.meshes[0].material).not.toBe(second.meshes[0].material);
      expect(first.meshes[0].geometry).not.toBe(second.meshes[0].geometry);
      expect(first.meshes[0].material).toBeInstanceOf(THREE.MeshStandardMaterial);
      expect((first.meshes[0].material as THREE.MeshStandardMaterial).vertexColors).toBe(true);
      expect(first.counts.instances).toBe(5);
      expect(first.counts.drawCalls).toBe(3);
      expect(first.counts.triangles).toBe(first.meshes.reduce((sum, mesh) =>
        sum + (mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position').count) / 3 * mesh.count, 0));
      for (let i = 0; i < first.meshes.length; i++) {
        expect(first.meshes[i].instanceMatrix.array).toEqual(second.meshes[i].instanceMatrix.array);
      }
    } finally { first.dispose(); second.dispose(); }
  });

  it('preserves placement translation, rotation, local scale and instance order', () => {
    const sector = createStreetFurnitureSector([
      row('bench', 'near', 6, 2, -3, Math.PI / 2),
      row('bench', 'near', -4, 1, 8, -Math.PI / 2),
    ]);
    try {
      const matrix = new THREE.Matrix4();
      sector.meshes[0].getMatrixAt(0, matrix);
      const translation = new THREE.Vector3().setFromMatrixPosition(matrix);
      expect(translation.toArray()).toEqual([6, 2, -3]);
      const forward = new THREE.Vector3(0, 0, 1).transformDirection(matrix);
      expect(forward.x).toBeCloseTo(1);
      expect(forward.y).toBeCloseTo(0);
      expect(forward.z).toBeCloseTo(0);
      expect(new THREE.Vector3().setFromMatrixScale(matrix).toArray()).toEqual([1, 1, 1]);
      sector.meshes[0].getMatrixAt(1, matrix);
      expect(new THREE.Vector3().setFromMatrixPosition(matrix).toArray()).toEqual([-4, 1, 8]);
      expect(new THREE.Vector3(0, 0, 1).transformDirection(matrix).x).toBeCloseTo(-1);
      expect(sector.meshes[0].boundingBox).not.toBeNull();
      expect(sector.meshes[0].boundingSphere).not.toBeNull();
    } finally { sector.dispose(); }
  });

  it('disposes instance buffers, each geometry and one material exactly once', () => {
    const sector = createStreetFurnitureSector([row('bench', 'near'), row('bench', 'far'), row('205', 'near')]);
    const host = new THREE.Group();
    host.add(sector.root);
    const meshListeners = sector.meshes.map((mesh) => {
      const listener = vi.fn();
      mesh.addEventListener('dispose', listener);
      return listener;
    });
    const geometryListeners = sector.meshes.map((mesh) => {
      const listener = vi.fn();
      mesh.geometry.addEventListener('dispose', listener);
      return listener;
    });
    const materialListener = vi.fn();
    (sector.meshes[0].material as THREE.Material).addEventListener('dispose', materialListener);
    sector.dispose();
    sector.dispose();
    expect(host.children).toEqual([]);
    expect(sector.root.children).toEqual([]);
    expect(materialListener).toHaveBeenCalledTimes(1);
    for (const listener of [...meshListeners, ...geometryListeners]) expect(listener).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid kinds, levels and nonfinite/overflow transforms before batching', () => {
    const sample = row('bench', 'near');
    for (const invalid of [
      {...sample, kind: 'unknown'},
      {...sample, lod: 'medium'},
      {...sample, x: NaN},
      {...sample, y: Infinity},
      {...sample, z: 1e100},
      {...sample, heading: -Infinity},
      {...sample, x: '1'},
      null,
    ]) {
      expect(() => createStreetFurnitureSector([sample, invalid as StreetFurniturePlacement]))
        .toThrow('Invalid street furniture placement at index 1');
    }
    expect(() => makeStreetFurnitureGeometry('unknown' as StreetFurnitureKind, 'near')).toThrow('Unknown street furniture kind');
    expect(() => makeStreetFurnitureGeometry('bench', 'other' as StreetFurnitureLod)).toThrow('Unknown street furniture LOD');
  });
});
