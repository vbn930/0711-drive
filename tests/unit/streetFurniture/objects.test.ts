import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { makeObjectGeometry, OBJECT_KINDS, type ObjectKind } from '../../../src/streetFurniture/objects.ts';

const caps: Record<ObjectKind, number> = {
  roadLamp: 80, pedestrianLamp: 80, sphereBollard: 80, postBollard: 80,
  cycleRack: 60, bench: 100, bin: 60, concreteBlock: 80,
};
const height: Record<ObjectKind, number> = {
  roadLamp: 7, pedestrianLamp: 3.8, sphereBollard: .4, postBollard: .9,
  cycleRack: .9, bench: .81, bin: .828, concreteBlock: .4,
};
const bounds: Partial<Record<ObjectKind, [number, number]>> = {
  pedestrianLamp: [.75, .75], sphereBollard: [.44, .44], postBollard: [.076, .076],
  cycleRack: [.9, .048], bench: [2, .4], concreteBlock: [.95, .45],
};
const vertices = (g: THREE.BufferGeometry) => g.getAttribute('position').count;
const vec = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number) => new THREE.Vector3().fromBufferAttribute(a, i);

function checkFaces(g: THREE.BufferGeometry) {
  const p = g.getAttribute('position'), n = g.getAttribute('normal'), c = g.getAttribute('color');
  const em = g.getAttribute('emissiveMask');
  expect(g.index).toBeNull();
  expect(p.itemSize).toBe(3); expect(n.itemSize).toBe(3); expect(c.itemSize).toBe(3); expect(em.itemSize).toBe(1);
  expect(n.count).toBe(p.count); expect(c.count).toBe(p.count); expect(em.count).toBe(p.count);
  expect(p.count % 3).toBe(0);
  for (const a of [p, n, c, em]) {
    expect(a.array).toBeInstanceOf(Float32Array);
    expect(Array.from(a.array).every(Number.isFinite)).toBe(true);
  }
  expect(Array.from(c.array).every(t => t >= 0 && t <= 1)).toBe(true);
  expect(Array.from(em.array).every(t => t === 0 || t === 1)).toBe(true);
  let signedVolume = 0;
  for (let i = 0; i < p.count; i += 3) {
    const a = vec(p, i), b = vec(p, i + 1), d = vec(p, i + 2);
    const cross = b.clone().sub(a).cross(d.clone().sub(a));
    expect(cross.lengthSq()).toBeGreaterThan(1e-14);
    cross.normalize();
    for (let j = 0; j < 3; j++) {
      const normal = vec(n, i + j);
      expect(normal.length()).toBeCloseTo(1, 5);
      expect(normal.dot(cross)).toBeGreaterThan(.9999);
    }
    signedVolume += a.dot(b.clone().cross(d)) / 6;
  }
  return signedVolume;
}

describe('procedural low-poly street furniture', () => {
  it.each(OBJECT_KINDS)('%s uses deterministic finite non-indexed triangles within near/far budgets', kind => {
    const near = makeObjectGeometry(kind, 'near'), far = makeObjectGeometry(kind, 'far');
    try {
      expect(vertices(near) / 3).toBeLessThanOrEqual(caps[kind]);
      expect(vertices(far) / 3).toBeLessThanOrEqual(Math.floor(vertices(near) / 12));
      expect(checkFaces(near)).toBeGreaterThan(0);
      checkFaces(far);
      for (const [lod, g] of [['near', near], ['far', far]] as const) {
        expect(g.boundingBox).not.toBeNull(); expect(g.boundingSphere).not.toBeNull();
        expect(g.boundingSphere!.radius).toBeGreaterThan(0);
        expect(g.boundingBox!.min.y).toBeCloseTo(0, 5);
        expect(g.boundingBox!.max.y).toBeCloseTo(height[kind], 2);
        const duplicate = makeObjectGeometry(kind, lod);
        try {
          for (const name of ['position', 'normal', 'color', 'emissiveMask']) {
            expect(duplicate.getAttribute(name).array).toEqual(g.getAttribute(name).array);
          }
        } finally { duplicate.dispose(); }
      }
      if (bounds[kind]) {
        const [width, depth] = bounds[kind]!;
        const size = near.boundingBox!.getSize(new THREE.Vector3());
        expect(size.x).toBeCloseTo(width, 2);
        expect(Math.abs(size.z - depth)).toBeLessThanOrEqual(depth * .055 + .0001);
      }
    } finally { near.dispose(); far.dispose(); }
  });

  it('marks only lamp lenses with emissiveMask = 1 and keeps all other objects at 0', () => {
    for (const kind of OBJECT_KINDS) {
      for (const lod of ['near', 'far'] as const) {
        const g = makeObjectGeometry(kind, lod);
        try {
          const em = g.getAttribute('emissiveMask').array as Float32Array;
          const pos = g.getAttribute('position');
          const litVertices = Array.from(em).filter(v => v > 0).length;
          if (kind === 'roadLamp' || kind === 'pedestrianLamp') {
            expect(litVertices).toBeGreaterThan(0);
            expect(litVertices).toBeLessThan(em.length);
            // Every emissive vertex must be up in the luminaire head/disc, never on the pole.
            const minLitY = kind === 'roadLamp' ? 6.8 : 3.7;
            for (let i = 0; i < em.length; i++) {
              if (em[i] > 0) expect(pos.getY(i)).toBeGreaterThanOrEqual(minLitY);
            }
          } else {
            expect(litVertices).toBe(0);
          }
        } finally { g.dispose(); }
      }
    }
  });

  it('uses the road lamp pole origin and +X arm convention', () => {
    const g = makeObjectGeometry('roadLamp', 'near');
    try {
      expect(g.boundingBox!.min.x).toBeCloseTo(-.07, 5);
      expect(g.boundingBox!.max.x).toBeCloseTo(1.725, 5);
      expect(g.boundingBox!.getSize(new THREE.Vector3()).z).toBeCloseTo(.20, 5);
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.FrontSide }));
      const ray = new THREE.Raycaster(new THREE.Vector3(-1, 2, 0), new THREE.Vector3(1, 0, 0));
      const hit = ray.intersectObject(mesh)[0];
      expect(hit).toBeDefined();
      expect(hit.point.x).toBeLessThan(0);
      expect(hit.face!.normal.x).toBeLessThan(0);
      mesh.material.dispose();
    } finally { g.dispose(); }
  });

  it('keeps the rack open beneath its rounded top and places body on +X from bin pole', () => {
    const rack = makeObjectGeometry('cycleRack', 'near'), bin = makeObjectGeometry('bin', 'near');
    const material = new THREE.MeshBasicMaterial({ side: THREE.FrontSide });
    try {
      const mesh = new THREE.Mesh(rack, material);
      const ray = new THREE.Raycaster(new THREE.Vector3(0, .5, -1), new THREE.Vector3(0, 0, 1));
      expect(ray.intersectObject(mesh)).toHaveLength(0);
      ray.ray.origin.set(0, .876, -1);
      expect(ray.intersectObject(mesh).length).toBeGreaterThan(0);
      expect(bin.boundingBox!.min.x).toBeCloseTo(-.025, 5);
      expect(bin.boundingBox!.max.x).toBeCloseTo(.365, 5);
      expect(bin.boundingBox!.getSize(new THREE.Vector3()).z).toBeCloseTo(.34, 5);
    } finally { rack.dispose(); bin.dispose(); material.dispose(); }
  });
});
