import * as THREE from 'three';

/** Convex ring seen from above: flat [x0, z0, x1, z1, ...], any winding. */
export type GroundOpening = readonly number[];

interface Ring {
  points: [number, number][];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** A corner of a piece: a vertex of the mesh, or a new one with interpolated attributes. */
interface Corner {
  id: number;
  data: number[];
}

function toRing(opening: GroundOpening, originX: number, originZ: number): Ring {
  const points: [number, number][] = [];
  let area = 0;
  for (let i = 0; i < opening.length; i += 2) {
    points.push([opening[i] - originX, opening[i + 1] - originZ]);
    const j = (i + 2) % opening.length;
    area += opening[i] * opening[j + 1] - opening[j] * opening[i + 1];
  }
  if (area < 0) points.reverse();
  const xs = points.map((p) => p[0]);
  const zs = points.map((p) => p[1]);
  return { points, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

/** Splits a convex piece on a ring: the parts outside, and whether anything lay inside. */
function subtract(piece: Corner[], ring: Ring): { outside: Corner[][]; touched: boolean } {
  let inside = piece;
  const outside: Corner[][] = [];
  const { points } = ring;
  for (let e = 0; e < points.length && inside.length > 2; e++) {
    const [ax, az] = points[e];
    const [bx, bz] = points[(e + 1) % points.length];
    const side = (c: Corner) => (bx - ax) * (c.data[2] - az) - (bz - az) * (c.data[0] - ax);
    const keep: Corner[] = [];
    const away: Corner[] = [];
    inside.forEach((c, i) => {
      const next = inside[(i + 1) % inside.length];
      const p = side(c);
      const q = side(next);
      if (p >= 0) keep.push(c);
      if (p <= 0) away.push(c);
      if ((p > 0 && q < 0) || (p < 0 && q > 0)) {
        const t = p / (p - q);
        const cut = { id: -1, data: c.data.map((v, k) => v + (next.data[k] - v) * t) };
        keep.push(cut);
        away.push(cut);
      }
    });
    if (away.length > 2) outside.push(away);
    inside = keep;
  }
  return inside.length > 2 ? { outside, touched: true } : { outside: [piece], touched: false };
}

function doubleArea(a: number[], b: number[], c: number[]): number {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
}

/**
 * Cuts convex openings out of a terrain geometry whose origin lies at world (originX, originZ).
 * Triangles on an edge are split exactly there and every attribute is interpolated, so height,
 * normal and aerial image stay as they were. Returns false when no opening touches the geometry.
 */
export function cutGroundOpenings(
  geometry: THREE.BufferGeometry,
  openings: readonly GroundOpening[],
  originX: number,
  originZ: number,
): boolean {
  const rings = openings.map((o) => toRing(o, originX, originZ));
  // `position` first: the cut reads x and z from the first three numbers of a corner.
  const names = ['position', ...Object.keys(geometry.attributes).filter((n) => n !== 'position')];
  const attributes = names.map((n) => geometry.getAttribute(n) as THREE.BufferAttribute);
  const position = attributes[0].array;
  const index = geometry.getIndex()!.array;
  const out = new Uint32Array(index.length);
  let kept = 0;
  let touched = false;
  const extra: number[] = [];
  const added: number[][] = names.map(() => []);
  let count = attributes[0].count;

  const corner = (id: number): Corner => ({
    id,
    data: attributes.flatMap((a) => Array.from({ length: a.itemSize }, (_, k) => a.array[id * a.itemSize + k])),
  });
  const vertexOf = (c: Corner): number => {
    if (c.id < 0) {
      c.id = count++;
      let at = 0;
      attributes.forEach((a, k) => {
        added[k].push(...c.data.slice(at, at + a.itemSize));
        at += a.itemSize;
      });
    }
    return c.id;
  };

  for (let t = 0; t < index.length; t += 3) {
    const a = index[t];
    const b = index[t + 1];
    const c = index[t + 2];
    const ax = position[a * 3], bx = position[b * 3], cx = position[c * 3];
    const az = position[a * 3 + 2], bz = position[b * 3 + 2], cz = position[c * 3 + 2];
    let pieces: Corner[][] | null = null;
    for (const ring of rings) {
      if (
        (ax <= ring.minX && bx <= ring.minX && cx <= ring.minX) ||
        (ax >= ring.maxX && bx >= ring.maxX && cx >= ring.maxX) ||
        (az <= ring.minZ && bz <= ring.minZ && cz <= ring.minZ) ||
        (az >= ring.maxZ && bz >= ring.maxZ && cz >= ring.maxZ)
      ) continue;
      const next: Corner[][] = [];
      let hit = false;
      for (const piece of pieces ?? [[corner(a), corner(b), corner(c)]]) {
        const result = subtract(piece, ring);
        hit ||= result.touched;
        next.push(...result.outside);
      }
      if (hit) pieces = next;
    }
    if (!pieces) {
      out[kept++] = a;
      out[kept++] = b;
      out[kept++] = c;
      continue;
    }
    touched = true;
    for (const piece of pieces) {
      for (let i = 2; i < piece.length; i++) {
        if (doubleArea(piece[0].data, piece[i - 1].data, piece[i].data) <= 1e-7) continue;
        extra.push(vertexOf(piece[0]), vertexOf(piece[i - 1]), vertexOf(piece[i]));
      }
    }
  }
  if (!touched) return false;

  attributes.forEach((a, k) => {
    const array = new Float32Array(a.array.length + added[k].length);
    array.set(a.array);
    array.set(added[k], a.array.length);
    geometry.setAttribute(names[k], new THREE.BufferAttribute(array, a.itemSize));
  });
  const indices = new Uint32Array(kept + extra.length);
  indices.set(out.subarray(0, kept));
  indices.set(extra, kept);
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  return true;
}
