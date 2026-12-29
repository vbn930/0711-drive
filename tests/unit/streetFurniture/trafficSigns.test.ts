import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  makeSignGeometry,
  SIGN_KINDS,
  SIGN_LAYER_STEP_Z,
  SIGN_PLATE_BACK_Z,
  SIGN_PLATE_FRONT_Z,
  SIGN_POLE_RADIUS,
  type SignKind,
} from '../../../src/streetFurniture/trafficSigns.ts';

const size: Record<SignKind, [number, number]> = {
  '205': [.9, .7794], '206': [.9, .9], '240': [.6, .6], '260': [.6, .6],
  '239': [.42, .42], '250': [.6, .6], '274.1': [.84, 1.26], '301': [.9, .7794], '314': [.42, .42],
};

const ROUND_SIGNS: readonly SignKind[] = ['240', '260', '239', '250'];

function distinctFrontLayerZs(g: THREE.BufferGeometry): number[] {
  const p = g.getAttribute('position');
  const zs = new Set<number>();
  for (let i = 0; i < p.count; i += 3) {
    const a = new THREE.Vector3().fromBufferAttribute(p, i);
    const b = new THREE.Vector3().fromBufferAttribute(p, i + 1);
    const c = new THREE.Vector3().fromBufferAttribute(p, i + 2);
    const cross = b.clone().sub(a).cross(c.clone().sub(a));
    if (cross.z > 0 && a.y >= 2 - 1e-5 && Math.abs(a.z - b.z) < 1e-6 && Math.abs(a.z - c.z) < 1e-6) {
      zs.add(Math.round(a.z * 1e6) / 1e6);
    }
  }
  return [...zs].sort((x, y) => x - y);
}

describe('procedural traffic signs', () => {
  it.each(SIGN_KINDS)('%s stays within geometry budgets and actual representative dimensions', (kind) => {
    const [width, height] = size[kind];
    const n = makeSignGeometry(kind, 'near'), f = makeSignGeometry(kind, 'far');
    for (const [g, budget] of [[n, 160], [f, 40]] as const) {
      expect(g.index).toBeNull();
      const p = g.getAttribute('position'), normal = g.getAttribute('normal'), color = g.getAttribute('color');
      const emissiveMask = g.getAttribute('emissiveMask');
      expect(p.count % 3).toBe(0);
      expect(p.count / 3).toBeGreaterThan(0);
      expect(p.count / 3).toBeLessThanOrEqual(budget);
      for (const a of [p, normal, color]) {
        expect(a.array).toBeInstanceOf(Float32Array);
        expect(a.itemSize).toBe(3);
        expect(a.count).toBe(p.count);
        expect(Array.from(a.array).every(Number.isFinite)).toBe(true);
      }
      expect(emissiveMask.itemSize).toBe(1);
      expect(emissiveMask.count).toBe(p.count);
      expect(Array.from(emissiveMask.array).every((v) => v === 0)).toBe(true);

      const box = g.boundingBox!;
      expect(box.min.y).toBeCloseTo(0, 6);
      expect(box.max.y).toBeCloseTo(2 + height, 5);
      expect(box.max.x - box.min.x).toBeCloseTo(width, 5);
      expect(box.min.x + box.max.x).toBeCloseTo(0, 5);
      const groundVertices = Array.from({ length: p.count }, (_, i) => i).filter((i) => p.getY(i) === 0);
      expect(groundVertices.length).toBeGreaterThan(0);
      for (const i of groundVertices) expect(Math.hypot(p.getX(i), p.getZ(i))).toBeCloseTo(SIGN_POLE_RADIUS, 5);

      let front = false, back = false;
      for (let i = 0; i < p.count; i += 3) {
        const a = new THREE.Vector3().fromBufferAttribute(p, i);
        const b = new THREE.Vector3().fromBufferAttribute(p, i + 1);
        const c = new THREE.Vector3().fromBufferAttribute(p, i + 2);
        const cross = b.sub(a).cross(c.sub(a));
        expect(cross.length()).toBeGreaterThan(1e-10);
        cross.normalize();
        for (let j = 0; j < 3; j++) {
          const nn = new THREE.Vector3().fromBufferAttribute(normal, i + j);
          expect(nn.length()).toBeCloseTo(1, 5);
          expect(nn.dot(cross)).toBeGreaterThan(.9999);
        }
        if (a.y >= 2 - 1e-5 && a.z >= SIGN_PLATE_FRONT_Z - 1e-6 && cross.z > .999) front = true;
        if (a.y >= 2 - 1e-5 && Math.abs(a.z - SIGN_PLATE_BACK_Z) < 1e-6 && cross.z < -.999) back = true;
      }
      expect(front).toBe(true);
      expect(back).toBe(true);
      expect(Array.from(color.array).every((v) => v >= 0 && v <= 1)).toBe(true);
      g.dispose();
    }
  });

  it.each(SIGN_KINDS)('%s keeps the plate clearly in front of the pole', (kind) => {
    for (const lod of ['near', 'far'] as const) {
      const g = makeSignGeometry(kind, lod);
      try {
        const p = g.getAttribute('position');
        let poleMaxZ = -Infinity;
        let plateMinZ = Infinity;
        for (let i = 0; i < p.count; i++) {
          const y = p.getY(i);
          const z = p.getZ(i);
          if (y < 2 - 1e-5) poleMaxZ = Math.max(poleMaxZ, z);
          if (y >= 2 - 1e-5 && z > SIGN_POLE_RADIUS + 1e-4) plateMinZ = Math.min(plateMinZ, z);
        }
        expect(poleMaxZ).toBeCloseTo(SIGN_POLE_RADIUS, 5);
        expect(plateMinZ - poleMaxZ).toBeGreaterThanOrEqual(0.008);
        expect(SIGN_PLATE_FRONT_Z - poleMaxZ).toBeGreaterThanOrEqual(0.018);
      } finally {
        g.dispose();
      }
    }
  });

  it.each(SIGN_KINDS)('%s spaces front artwork layers well above depth precision at 80 m', (kind) => {
    for (const lod of ['near', 'far'] as const) {
      const g = makeSignGeometry(kind, lod);
      try {
        const zs = distinctFrontLayerZs(g);
        expect(zs.length).toBeGreaterThanOrEqual(1);
        for (let i = 1; i < zs.length; i++) {
          expect(zs[i] - zs[i - 1]).toBeGreaterThanOrEqual(SIGN_LAYER_STEP_Z - 1e-6);
        }
      } finally {
        g.dispose();
      }
    }
  });

  it.each(ROUND_SIGNS)('round sign %s uses at least 16 sides near and 8 sides far', (kind) => {
    const [w, h] = size[kind];
    const centre = 2 + h / 2;
    for (const [lod, minSides] of [['near', 16], ['far', 8]] as const) {
      const g = makeSignGeometry(kind, lod);
      try {
        const p = g.getAttribute('position');
        const outerAngles = new Set<number>();
        const targetRadius = w / 2;
        for (let i = 0; i < p.count; i++) {
          const z = p.getZ(i);
          if (Math.abs(z - SIGN_PLATE_FRONT_Z) > 1e-5) continue;
          const x = p.getX(i);
          const y = p.getY(i) - centre;
          const r = Math.hypot(x, y);
          if (Math.abs(r - targetRadius) < 1e-3) {
            outerAngles.add(Math.round(Math.atan2(y, x) * 1e4));
          }
        }
        expect(outerAngles.size).toBeGreaterThanOrEqual(minSides);
      } finally {
        g.dispose();
      }
    }
  });

  it.each(SIGN_KINDS)('%s is deterministic at both LODs', (kind) => {
    for (const lod of ['near', 'far'] as const) {
      const a = makeSignGeometry(kind, lod), b = makeSignGeometry(kind, lod);
      for (const name of ['position', 'normal', 'color', 'emissiveMask']) {
        expect(a.getAttribute(name).array).toEqual(b.getAttribute(name).array);
      }
      a.dispose();
      b.dispose();
    }
  });
});
