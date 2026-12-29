import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  createStreetFurnitureSector,
  getSharedStreetFurnitureGeometry,
  getSharedStreetFurnitureMaterial,
  getStreetFurnitureNightGlow,
  makeStreetFurnitureGeometry,
  setStreetFurnitureNightGlow,
  STREET_FURNITURE_KINDS,
  STREET_FURNITURE_LODS,
  type StreetFurnitureKind,
  type StreetFurnitureLod,
  type StreetFurniturePlacement,
} from '../../../src/streetFurniture/index.ts';

const row = (
  kind: StreetFurnitureKind,
  lod: StreetFurnitureLod,
  x = 0, y = 0, z = 0, heading = 0,
): StreetFurniturePlacement => ({ kind, lod, x, y, z, heading });

describe('street furniture batching', () => {
  it('creates no mesh for an empty sector and safely disposes it', () => {
    const sector = createStreetFurnitureSector([]);
    expect(sector.root.children).toEqual([]);
    expect(sector.meshes).toEqual([]);
    expect(sector.counts).toEqual({ instances: 0, triangles: 0, drawCalls: 0 });
    expect(() => { sector.dispose(); sector.dispose(); }).not.toThrow();
  });

  it('dispatches every kind and LOD into a valid custom-colored geometry with emissiveMask', () => {
    expect(new Set(STREET_FURNITURE_KINDS).size).toBe(17);
    for (const kind of STREET_FURNITURE_KINDS) {
      for (const lod of STREET_FURNITURE_LODS) {
        const shared = getSharedStreetFurnitureGeometry(kind, lod);
        expect(getSharedStreetFurnitureGeometry(kind, lod)).toBe(shared);
        const geometry = makeStreetFurnitureGeometry(kind, lod);
        try {
          expect(geometry).not.toBe(shared);
          const position = geometry.getAttribute('position');
          expect(position.count).toBeGreaterThan(0);
          expect(geometry.getAttribute('normal').count).toBe(position.count);
          expect(geometry.getAttribute('color').count).toBe(position.count);
          expect(geometry.getAttribute('emissiveMask').count).toBe(position.count);
          expect((geometry.index?.count ?? position.count) % 3).toBe(0);
        } finally { geometry.dispose(); }
      }
    }
  });

  it('merges all kinds and LODs of a zone into one Mesh with one shared material across zones', () => {
    const allKinds: StreetFurniturePlacement[] = [];
    for (let i = 0; i < STREET_FURNITURE_KINDS.length; i++) {
      allKinds.push(row(STREET_FURNITURE_KINDS[i], 'near', i * 3, 0, 0, 0.25));
      allKinds.push(row(STREET_FURNITURE_KINDS[i], 'far', i * 3, 0, 5, -0.25));
    }
    const first = createStreetFurnitureSector(allKinds);
    const second = createStreetFurnitureSector([...allKinds].reverse());
    try {
      expect(first.meshes).toHaveLength(1);
      expect(first.counts.drawCalls).toBe(1);
      expect(first.counts.instances).toBe(34);
      expect(first.root.children).toEqual(first.meshes);
      expect(first.meshes[0].material).toBe(getSharedStreetFurnitureMaterial());
      expect(second.meshes[0].material).toBe(first.meshes[0].material);
      expect(first.meshes[0].material).toBeInstanceOf(THREE.MeshStandardMaterial);
      expect((first.meshes[0].material as THREE.MeshStandardMaterial).vertexColors).toBe(true);
      expect(first.meshes[0].geometry).not.toBe(second.meshes[0].geometry);

      const expectedTris = allKinds.reduce(
        (sum, p) => sum + getSharedStreetFurnitureGeometry(p.kind, p.lod).getAttribute('position').count / 3,
        0,
      );
      expect(first.counts.triangles).toBe(expectedTris);
      expect(first.meshes[0].geometry.getAttribute('position').count / 3).toBe(expectedTris);
      // Same canonical geometry ordering regardless of input permutation of different kinds.
      expect(first.meshes[0].geometry.getAttribute('position').array)
        .toEqual(second.meshes[0].geometry.getAttribute('position').array);
    } finally { first.dispose(); second.dispose(); }
  });

  it('bakes placement translation and Y-heading rotation accurately into merged vertices and normals', () => {
    const sector = createStreetFurnitureSector([
      row('205', 'near', 6, 2, -3, Math.PI / 2),
    ]);
    try {
      const geo = sector.meshes[0].geometry;
      const pos = geo.getAttribute('position');
      const norm = geo.getAttribute('normal');
      const box = geo.boundingBox!;
      expect(box.min.y).toBeCloseTo(2, 5);
      expect(box.max.y).toBeCloseTo(2 + 2 + 0.7794, 4);
      // Local +Z sign front turns toward +X under heading = +PI/2.
      let sawForwardX = false;
      for (let i = 0; i < pos.count; i++) {
        if (pos.getY(i) > 3.9 && norm.getX(i) > 0.999) {
          sawForwardX = true;
          expect(pos.getX(i)).toBeGreaterThan(6.04);
          expect(Math.abs(pos.getZ(i) - (-3))).toBeLessThan(0.5);
        }
      }
      expect(sawForwardX).toBe(true);
    } finally { sector.dispose(); }
  });

  it('disposes sector geometry cleanly across many zone lifecycles without disposing shared material', () => {
    const sharedMat = getSharedStreetFurnitureMaterial();
    const sharedMatDispose = vi.fn();
    sharedMat.addEventListener('dispose', sharedMatDispose);
    const sharedGeo = getSharedStreetFurnitureGeometry('bench', 'near');
    const sharedGeoDispose = vi.fn();
    sharedGeo.addEventListener('dispose', sharedGeoDispose);

    try {
      const host = new THREE.Group();
      let disposedCount = 0;
      for (let i = 0; i < 60; i++) {
        const sector = createStreetFurnitureSector([
          row('bench', 'near', i * 4, 0, 0),
          row('roadLamp', 'near', i * 4, 0, 2),
          row('205', 'far', i * 4, 0, -2),
        ]);
        host.add(sector.root);
        sector.meshes[0].geometry.addEventListener('dispose', () => { disposedCount++; });
        sector.dispose();
        sector.dispose();
      }
      expect(disposedCount).toBe(60);
      expect(host.children).toEqual([]);
      expect(sharedMatDispose).not.toHaveBeenCalled();
      expect(sharedGeoDispose).not.toHaveBeenCalled();
    } finally {
      sharedMat.removeEventListener('dispose', sharedMatDispose);
      sharedGeo.removeEventListener('dispose', sharedGeoDispose);
    }
  });

  it('controls night lamp glow with one shared uniform clamped to [0, 1]', () => {
    const prev = getStreetFurnitureNightGlow();
    try {
      const mat = getSharedStreetFurnitureMaterial();
      const uniform = mat.userData.lampGlowUniform as THREE.IUniform<number>;
      setStreetFurnitureNightGlow(0);
      expect(getStreetFurnitureNightGlow()).toBe(0);
      expect(uniform.value).toBe(0);
      setStreetFurnitureNightGlow(0.65);
      expect(getStreetFurnitureNightGlow()).toBeCloseTo(0.65, 6);
      expect(uniform.value).toBeCloseTo(0.65, 6);
      setStreetFurnitureNightGlow(1.5);
      expect(getStreetFurnitureNightGlow()).toBe(1);
      setStreetFurnitureNightGlow(-0.2);
      expect(getStreetFurnitureNightGlow()).toBe(0);
      expect(() => setStreetFurnitureNightGlow(Number.NaN)).toThrow(TypeError);
    } finally {
      setStreetFurnitureNightGlow(prev);
    }
  });

  it('rejects invalid kinds, levels and nonfinite/overflow transforms before batching', () => {
    const sample = row('bench', 'near');
    for (const invalid of [
      { ...sample, kind: 'unknown' },
      { ...sample, lod: 'medium' },
      { ...sample, x: NaN },
      { ...sample, y: Infinity },
      { ...sample, z: 1e100 },
      { ...sample, heading: -Infinity },
      { ...sample, x: '1' },
      null,
    ]) {
      expect(() => createStreetFurnitureSector([sample, invalid as StreetFurniturePlacement]))
        .toThrow('Invalid street furniture placement at index 1');
    }
    expect(() => makeStreetFurnitureGeometry('unknown' as StreetFurnitureKind, 'near')).toThrow('Unknown street furniture kind');
    expect(() => makeStreetFurnitureGeometry('bench', 'other' as StreetFurnitureLod)).toThrow('Unknown street furniture LOD');
  });
});
