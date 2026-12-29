import type { RoadPolyline } from '../contracts/app.ts';

type Vec2 = [number, number];
type Vec3 = [number, number, number];

interface RoadEnd {
  at: Vec2;
  /** Unit direction into the road. */
  dir: Vec2;
  half: number;
}

export interface RoadJoint {
  at: Vec2;
  a: RoadEnd;
  b: RoadEnd;
}

export interface JointFill {
  asphalt: Vec3[];
  shoulder: Vec3[];
}

/** The filling reaches this far below both roads and lies this much lower, so it never flickers through them. */
const OVERLAP_M = 0.4;
const BELOW_M = 0.003;
/** Joints straighter than this (sine of the bend) have no visible gap. */
const MIN_BEND = 0.002;

/** Places where exactly two paved roads end; at a crossing the roads cover each other's gaps. */
export function roadJoints(roads: readonly RoadPolyline[]): RoadJoint[] {
  const nodes = new Map<string, RoadEnd[]>();
  for (const road of roads) {
    const p = road.points;
    if (road.surface === 'gravel' || road.closed || p.length < 2) continue;
    for (const [end, next] of [[p[0], p[1]], [p[p.length - 1], p[p.length - 2]]]) {
      const length = Math.hypot(next[0] - end[0], next[1] - end[1]) || 1;
      const key = end.map((v) => v.toFixed(2)).join();
      const node = nodes.get(key) ?? [];
      nodes.set(key, node);
      node.push({ at: end, dir: [(next[0] - end[0]) / length, (next[1] - end[1]) / length], half: road.halfWidth });
    }
  }
  return [...nodes.values()].filter((n) => n.length === 2).map(([a, b]) => ({ at: a.at, a, b }));
}

/**
 * Triangles for the wedge on the outside of a bend. Each road ends square to its own direction,
 * so without this the ground shows through between them.
 */
export function fillJoint(
  { at: [x, z], a, b }: RoadJoint,
  heightAt: (x: number, z: number) => number | null,
  lift: { surface: number; kerbInner: number; kerbOuter: number; kerbWidth: number },
): JointFill {
  const fill: JointFill = { asphalt: [], shoulder: [] };
  if (Math.abs(a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0]) < MIN_BEND) return fill;

  /** Unit vector across a road, pointing to the outside of the bend. */
  const outward = (road: RoadEnd, other: RoadEnd): Vec2 => {
    const n: Vec2 = [-road.dir[1], road.dir[0]];
    return n[0] * other.dir[0] + n[1] * other.dir[1] > 0 ? [-n[0], -n[1]] : n;
  };
  const na = outward(a, b);
  const nb = outward(b, a);
  const point = (road: RoadEnd, n: Vec2, across: number, up: number, along: number): Vec3 | null => {
    const u = x + n[0] * across + road.dir[0] * along;
    const w = z + n[1] * across + road.dir[1] * along;
    const h = heightAt(u, w);
    return h === null ? null : [u, h + up - BELOW_M, w];
  };
  // Follow the same rounded outer cap as the road surface classifier; a chord leaves
  // an uncovered wedge at sharp bends. Retain the overlap beneath both ribbons.
  const thetaA = Math.atan2(na[1], na[0]);
  const delta = Math.atan2(na[0] * nb[1] - na[1] * nb[0], na[0] * nb[0] + na[1] * nb[1]);
  const arcSegments = Math.max(1, Math.ceil(Math.abs(delta) * (Math.max(a.half, b.half) + lift.kerbWidth) / 0.6));
  const row = (acrossA: number, acrossB: number, up: number): (Vec3 | null)[] => {
    const result = [point(a, na, acrossA, up, OVERLAP_M), point(a, na, acrossA, up, 0)];
    for (let i = 1; i < arcSegments; i++) {
      const t = i / arcSegments;
      const theta = thetaA + delta * t;
      const across = acrossA + (acrossB - acrossA) * t;
      const u = x + Math.cos(theta) * across;
      const w = z + Math.sin(theta) * across;
      const h = heightAt(u, w);
      result.push(h === null ? null : [u, h + up - BELOW_M, w]);
    }
    result.push(point(b, nb, acrossB, up, 0), point(b, nb, acrossB, up, OVERLAP_M));
    return result;
  };
  const strip = (out: Vec3[], p: (Vec3 | null)[], q: (Vec3 | null)[]) => {
    for (let i = 0; i < p.length - 1; i++) {
      for (const [e, f, g] of [[p[i], p[i + 1], q[i + 1]], [p[i], q[i + 1], q[i]]]) {
        if (!e || !f || !g) continue;
        const up = (f[2] - e[2]) * (g[0] - e[0]) - (f[0] - e[0]) * (g[2] - e[2]);
        if (Math.abs(up) > 1e-6) out.push(e, ...(up > 0 ? [f, g] : [g, f]));
      }
    }
  };
  const rows = Math.max(2, Math.ceil(Math.max(a.half, b.half) / 0.6));
  for (let i = 0; i < rows; i++) {
    const [t, u] = [i / rows, (i + 1) / rows];
    strip(fill.asphalt, row(a.half * t, b.half * t, lift.surface), row(a.half * u, b.half * u, lift.surface));
  }
  strip(fill.shoulder, row(a.half, b.half, lift.kerbInner), row(a.half + lift.kerbWidth, b.half + lift.kerbWidth, lift.kerbOuter));
  return fill;
}
