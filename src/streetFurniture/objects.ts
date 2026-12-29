import * as THREE from 'three';

export const OBJECT_KINDS = [
  'roadLamp', 'pedestrianLamp', 'sphereBollard', 'postBollard',
  'cycleRack', 'bench', 'bin', 'concreteBlock',
] as const;
export type ObjectKind = typeof OBJECT_KINDS[number];

type Point = readonly [number, number, number];
type Ring = readonly Point[];
type RGB = THREE.Color;
const color = (hex: string): RGB => new THREE.Color(hex);

/** Authored low-poly forms; all dimensions in metres. +Y up, +X along the long axis.
 * Lamp arm and bin body extend toward +X from the pole base. Rack is in XY,
 * and the bench seat faces +Z. Unlit outdoor swatches are converted to linear
 * vertex colors by THREE.Color. No external geometry or textures are required. */
class MeshBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly emissiveMasks: number[] = [];

  tri(a: Point, b: Point, c: Point, tint: RGB, emissive = 0): void {
    const n = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).cross(
      new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2]),
    );
    if (n.lengthSq() < 1e-18) throw new Error('Degenerate street furniture triangle');
    n.normalize();
    for (const p of [a, b, c]) {
      this.positions.push(...p);
      this.normals.push(n.x, n.y, n.z);
      this.colors.push(tint.r, tint.g, tint.b);
      this.emissiveMasks.push(emissive);
    }
  }

  quad(a: Point, b: Point, c: Point, d: Point, tint: RGB, emissive = 0): void {
    this.tri(a, b, c, tint, emissive);
    this.tri(a, c, d, tint, emissive);
  }

  doubleQuad(a: Point, b: Point, c: Point, d: Point, tint: RGB, emissive = 0): void {
    this.quad(a, b, c, d, tint, emissive);
    this.quad(d, c, b, a, tint, emissive);
  }

  /** Rings wind counterclockwise about the sweep's positive tangent. */
  connect(a: Ring, b: Ring, tint: RGB, emissive = 0): void {
    for (let i = 0; i < a.length; i++) {
      const j = (i + 1) % a.length;
      this.quad(a[i], a[j], b[j], b[i], tint, emissive);
    }
  }

  cap(r: Ring, forward: boolean, tint: RGB, emissive = 0): void {
    for (let i = 1; i < r.length - 1; i++) {
      if (forward) this.tri(r[0], r[i], r[i + 1], tint, emissive);
      else this.tri(r[0], r[i + 1], r[i], tint, emissive);
    }
  }

  tip(r: Ring, p: Point, forward: boolean, tint: RGB, emissive = 0): void {
    for (let i = 0; i < r.length; i++) {
      const j = (i + 1) % r.length;
      if (forward) this.tri(r[i], r[j], p, tint, emissive);
      else this.tri(r[j], r[i], p, tint, emissive);
    }
  }

  sweep(rings: Ring[], tint: RGB, bottom = tint, top = tint, emissive = 0, bottomEmissive = emissive, topEmissive = emissive): void {
    this.cap(rings[0], false, bottom, bottomEmissive);
    for (let i = 1; i < rings.length; i++) this.connect(rings[i - 1], rings[i], tint, emissive);
    this.cap(rings[rings.length - 1], true, top, topEmissive);
  }

  finish(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setAttribute('emissiveMask', new THREE.Float32BufferAttribute(this.emissiveMasks, 1));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/** Horizontal CCW ring viewed from above, with square/circular outlines. */
function circle(y: number, radius: number, n: number, cx = 0, cz = 0): Ring {
  return Array.from({ length: n }, (_, i) => {
    const t = 2 * Math.PI * i / n;
    return [cx + radius * Math.cos(t), y, cz - radius * Math.sin(t)] as const;
  });
}
function rectangle(y: number, width: number, depth: number, cx = 0, cz = 0): Ring {
  const w = width / 2, d = depth / 2;
  return [[cx + w, y, cz + d], [cx + w, y, cz - d], [cx - w, y, cz - d], [cx - w, y, cz + d]];
}
function cuboid(b: MeshBuilder, cx: number, cz: number, w: number, d: number, y0: number, y1: number, tint: RGB, emissive = 0): void {
  b.sweep([rectangle(y0, w, d, cx, cz), rectangle(y1, w, d, cx, cz)], tint, tint, tint, emissive);
}
function tube(b: MeshBuilder, y0: number, y1: number, r0: number, r1: number, n: number, tint: RGB, cx = 0, cz = 0): void {
  b.sweep([circle(y0, r0, n, cx, cz), circle(y1, r1, n, cx, cz)], tint);
}
/** Sweep along an XY polyline with a symmetric plane-normal ring at each bend. */
function bentTube(b: MeshBuilder, path: readonly (readonly [number, number])[], radii: readonly number[], sides: number, tint: RGB, zScales?: readonly number[]): void {
  const rings = path.map(([x, y], i) => {
    const before = path[Math.max(0, i - 1)];
    const after = path[Math.min(path.length - 1, i + 1)];
    const inLength = Math.hypot(x - before[0], y - before[1]) || 1;
    const outLength = Math.hypot(after[0] - x, after[1] - y) || 1;
    const tx = (x - before[0]) / inLength + (after[0] - x) / outLength;
    const ty = (y - before[1]) / inLength + (after[1] - y) / outLength;
    const length = Math.hypot(tx, ty);
    return Array.from({ length: sides }, (_, j) => {
      const t = 2 * Math.PI * j / sides;
      const r = radii[i];
      // A sweep in XY uses in-plane normal (-ty, tx) and +Z; their cross is the tangent.
      return [x - ty / length * r * Math.cos(t), y + tx / length * r * Math.cos(t), r * Math.sin(t) * (zScales?.[i] ?? 1)] as const;
    });
  });
  b.sweep(rings, tint);
}

function roadLamp(b: MeshBuilder, near: boolean): void {
  const pole = color('#8B9291'), head = color('#A3A6A2'), lens = color('#E3E4DF');
  if (near) {
    tube(b, 0, 6.955, .07, .038, 8, pole);
    // Horizontal 6-sided tube, extending from the post's tip to the light head.
    bentTube(b, [[0, 6.955], [1.5, 6.955]], [.038, .038], 6, pole);
    cuboid(b, 1.5, 0, .45, .20, 6.91, 7, head);
    cuboid(b, 1.5, 0, .37, .15, 6.902, 6.912, lens, 1);
  } else {
    // Two swept triangular sections retain the recognizable L shape at a very low cost.
    // The wider terminal ring gives a visible light-head silhouette in the distance.
    bentTube(b, [[0, 0], [0, 6.96], [1.725, 6.95]], [.07, .038, .05], 3, pole, [1, 1, 2.3]);
    // Downward-facing emissive lens plate beneath the far head so distant lamps glow at night.
    b.quad([1.32, 6.89, .08], [1.32, 6.89, -.08], [1.68, 6.89, -.08], [1.68, 6.89, .08], lens, 1);
  }
}
function pedestrianLamp(b: MeshBuilder, near: boolean): void {
  const pole = color('#9CA3A3'), disc = color('#A9AAA0'), lens = color('#E2E0C8');
  if (near) {
    tube(b, 0, 3.765, .045, .045, 10, pole);
    const bot = circle(3.73, .30, 8), mid = circle(3.765, .375, 8), top = circle(3.8, .32, 8);
    b.cap(bot, false, lens, 1);
    b.connect(bot, mid, lens, 1);
    b.connect(mid, top, disc, 0);
    b.cap(top, true, disc, 0);
  } else {
    tube(b, 0, 3.765, .045, .045, 3, pole);
    const rim = circle(3.765, .375, 4);
    b.tip(rim, [0, 3.73, 0], false, lens, 1);
    b.tip(rim, [0, 3.8, 0], true, disc, 0);
  }
}
function sphereBollard(b: MeshBuilder, near: boolean): void {
  const tint = color('#686B68');
  // Truncate the lower 4 cm of the 44 cm sphere instead of sinking geometry below grade.
  const n = near ? 10 : 5;
  const ys = near ? [0, .08, .18, .31] : [0, .18];
  const rings = ys.map(y => circle(y, Math.sqrt(.22 ** 2 - (y - .18) ** 2), n));
  b.cap(rings[0], false, tint);
  for (let i = 1; i < rings.length; i++) b.connect(rings[i - 1], rings[i], tint);
  b.tip(rings[rings.length - 1], [0, .4, 0], true, tint);
}
function postBollard(b: MeshBuilder, near: boolean): void {
  const tint = color('#777D78');
  if (near) b.sweep([circle(0, .038, 10), circle(.88, .038, 10), circle(.9, .032, 10)], tint);
  else tube(b, 0, .9, .038, .038, 4, tint);
}
function cycleRack(b: MeshBuilder, near: boolean): void {
  const tint = color('#A6ADAE');
  if (near) {
    const radius = .024, x = .426, top = .876, bend = .11, bendY = top - bend, o = x - bend;
    const p = bend / Math.sqrt(2);
    const path = [[-x, 0], [-x, bendY], [-o - p, bendY + p], [-o, top], [o, top], [o + p, bendY + p], [x, bendY], [x, 0]] as const;
    bentTube(b, path, path.map(() => radius), 4, tint);
  } else {
    // Two thin, parallel U silhouettes preserve both 0.90 m dimensions and tube depth.
    // Front/back faces have outward winding. Open narrow edges are negligible at far LOD.
    for (const z of [-.024, .024]) {
      const q = (a: Point, c: Point, d: Point, e: Point) => z > 0 ? b.quad(a, c, d, e, tint) : b.quad(e, d, c, a, tint);
      q([-.45, 0, z], [-.402, 0, z], [-.402, .852, z], [-.45, .852, z]);
      q([.402, 0, z], [.45, 0, z], [.45, .852, z], [.402, .852, z]);
      q([-.45, .852, z], [.45, .852, z], [.45, .9, z], [-.45, .9, z]);
    }
    b.quad([-.45, .9, .024], [.45, .9, .024], [.45, .9, -.024], [-.45, .9, -.024], tint);
  }
}
function bench(b: MeshBuilder, near: boolean): void {
  const wood = color('#9F774F'), steel = color('#929A9D');
  if (near) {
    for (const z of [-.14, 0, .14]) cuboid(b, 0, z, 2, .12, .425, .48, wood);
    // Two broad separated horizontal back boards; simplified from a slatted seat.
    for (const y of [.60, .755]) cuboid(b, 0, -.17, 2, .055, y - .055, y + .055, wood);
    for (const x of [-.78, .78]) {
      // Rear upright is continuous up to the backrest. Front leg has a tapered profile.
      cuboid(b, x, -.17, .055, .055, 0, .81, steel);
      const x0 = x - .0275, x1 = x + .0275;
      const a: Point = [x0, .425, -.15], c: Point = [x0, 0, .18], d: Point = [x0, .425, .2];
      const A: Point = [x1, .425, -.15], C: Point = [x1, 0, .18], D: Point = [x1, .425, .2];
      b.tri(a, c, d, steel); b.tri(A, D, C, steel);
      b.quad(A, C, c, a, steel); b.quad(C, D, d, c, steel); b.quad(D, A, a, d, steel);
    }
  } else {
    // Keep the seat solid; the back and legs are two-sided silhouettes at distance.
    cuboid(b, 0, 0, 2, .4, .425, .48, wood);
    b.doubleQuad([-1, .545, -.1975], [1, .545, -.1975], [1, .81, -.1975], [-1, .81, -.1975], wood);
    for (const x of [-.78, .78]) b.doubleQuad([x, 0, -.1975], [x, 0, .2], [x, .425, .2], [x, .425, -.1975], steel);
  }
}
function bin(b: MeshBuilder, near: boolean): void {
  const body = color('#515658'), post = color('#8B9292'), opening = color('#272B2C');
  if (near) {
    cuboid(b, 0, 0, .05, .05, 0, .79, post);
    const rings = [circle(.348, .17, 8, .195), circle(.828, .17, 8, .195), circle(.828, .115, 8, .195)];
    b.cap(rings[0], false, body);
    b.connect(rings[0], rings[1], body);
    b.connect(rings[1], rings[2], body);
    b.cap(rings[2], true, opening);
  } else {
    // Open underside is never seen above grade; the post is a two-sided narrow panel.
    const a = rectangle(.348, .34, .34, .195), c = rectangle(.828, .34, .34, .195);
    b.connect(a, c, body); b.cap(c, true, opening);
    b.doubleQuad([-.025, 0, 0], [.025, 0, 0], [.025, .79, 0], [-.025, .79, 0], post);
  }
}
function concreteBlock(b: MeshBuilder, near: boolean): void {
  const tint = color('#B4ABA0');
  if (!near) { cuboid(b, 0, 0, .95, .45, 0, .4, tint); return; }
  const ring = (y: number, w: number, d: number, c: number): Ring => {
    const x = w / 2, z = d / 2;
    return [[x, y, z - c], [x, y, -z + c], [x - c, y, -z], [-x + c, y, -z], [-x, y, -z + c], [-x, y, z - c], [-x + c, y, z], [x - c, y, z]];
  };
  b.sweep([ring(0, .91, .41, .018), ring(.02, .95, .45, .02), ring(.38, .95, .45, .02), ring(.4, .91, .41, .018)], tint);
}

/** A single non-indexed, colored, flat-normal mesh per object/LOD. */
export function makeObjectGeometry(kind: ObjectKind, lod: 'near' | 'far'): THREE.BufferGeometry {
  const builder = new MeshBuilder();
  const near = lod === 'near';
  switch (kind) {
    case 'roadLamp': roadLamp(builder, near); break;
    case 'pedestrianLamp': pedestrianLamp(builder, near); break;
    case 'sphereBollard': sphereBollard(builder, near); break;
    case 'postBollard': postBollard(builder, near); break;
    case 'cycleRack': cycleRack(builder, near); break;
    case 'bench': bench(builder, near); break;
    case 'bin': bin(builder, near); break;
    case 'concreteBlock': concreteBlock(builder, near); break;
  }
  return builder.finish();
}
