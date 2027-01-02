// Pure-JS indexed geometry builder & 2D polygon triangulator (with hole bridging).
// Zero Node or DOM dependencies; safe in Web Workers.
import { SHARED_MATERIALS } from './shared-palette.js';

/** Seeded deterministic PRNG (Mulberry32). */
export function createRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

/** Signed area of a 2D ring in (x, z). Negative = CCW when viewed from +Y. */
export function signedAreaXZ(ring) {
  let area = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area * 0.5;
}

/** Remove duplicate consecutive vertices and merge nearly-collinear edges. */
export function simplifyRing(ring, angleTolDeg = 2.5, minEdgeLen = 0.12) {
  let pts = [];
  for (const p of ring) {
    if (pts.length === 0 || Math.hypot(p[0] - pts[pts.length - 1][0], p[1] - pts[pts.length - 1][1]) > 0.02) {
      pts.push([p[0], p[1]]);
    }
  }
  if (pts.length > 1 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) <= 0.02) {
    pts.pop();
  }
  const original = pts.map(p => [...p]);
  const cosTol = Math.cos((angleTolDeg * Math.PI) / 180);
  let changed = true;
  let guard = 0;
  while (changed && pts.length > 3 && guard++ < 8) {
    changed = false;
    const next = [];
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const prev = pts[(i - 1 + n) % n];
      const curr = pts[i];
      const nxt = pts[(i + 1) % n];
      const ax = curr[0] - prev[0], az = curr[1] - prev[1];
      const bx = nxt[0] - curr[0], bz = nxt[1] - curr[1];
      const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
      if (la < minEdgeLen || lb < minEdgeLen) {
        changed = true;
        continue;
      }
      const dot = (ax * bx + az * bz) / (la * lb);
      if (dot > cosTol) {
        changed = true;
        continue;
      }
      next.push(curr);
    }
    if (next.length >= 3) pts = next;
    else break;
  }
  // A run of locally nearly-collinear vertices can describe a large curve.
  const distanceToRing = (p, r) => Math.min(...r.map((a, i) => {
    const b = r[(i + 1) % r.length], dx = b[0] - a[0], dz = b[1] - a[1];
    const denom = dx * dx + dz * dz;
    const t = denom > 0 ? Math.max(0, Math.min(1, ((p[0]-a[0])*dx + (p[1]-a[1])*dz) / denom)) : 0;
    return Math.hypot(p[0]-a[0]-t*dx, p[1]-a[1]-t*dz);
  }));
  const before = signedAreaXZ(original), after = signedAreaXZ(pts);
  if (Math.sign(before) !== Math.sign(after) || Math.abs(after-before) > Math.max(0.01, Math.abs(before)*0.02) ||
      original.some(p => distanceToRing(p, pts) > 0.25) ||
      pts.some((a,i) => { const b=pts[(i+1)%pts.length]; return distanceToRing([(a[0]+b[0])/2,(a[1]+b[1])/2],original)>0.25; })) {
    return original;
  }
  return pts;
}

/** Point-in-triangle test in 2D (CCW in standard XY; we pass (x, -z) so CCW = positive area). */
function cross2(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function pointInTri(p, a, b, c) {
  const c1 = cross2(a, b, p);
  const c2 = cross2(b, c, p);
  const c3 = cross2(c, a, p);
  return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9;
}

/**
 * Bridge holes into outer polygon (in standard 2D CCW coordinates: x east, y north = -z).
 * Outer ring must be CCW (area > 0), holes CW (area < 0).
 */
function bridgeHoles(outer, holes) {
  let poly = outer.map((p) => [p[0], p[1]]);
  // Sort holes by rightmost vertex descending
  const sortedHoles = holes
    .filter((h) => h.length >= 3)
    .map((h) => {
      let maxIdx = 0;
      for (let i = 1; i < h.length; i++) {
        if (h[i][0] > h[maxIdx][0] || (h[i][0] === h[maxIdx][0] && h[i][1] < h[maxIdx][1])) maxIdx = i;
      }
      return { pts: h, maxIdx, maxX: h[maxIdx][0] };
    })
    .sort((a, b) => b.maxX - a.maxX);

  for (const hole of sortedHoles) {
    const hPts = hole.pts;
    const M = hPts[hole.maxIdx];
    // Cast ray +X from M to find closest intersection with poly edges
    let bestT = Infinity;
    let bestEdge = -1;
    let bestVert = -1;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      if ((a[1] > M[1]) === (b[1] > M[1])) continue;
      const t = a[0] + ((M[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1]) - M[0];
      if (t >= -1e-6 && t < bestT) {
        bestT = t;
        bestEdge = i;
      }
    }
    if (bestEdge === -1) {
      // Fallback: nearest visible vertex
      let minDist = Infinity;
      for (let i = 0; i < poly.length; i++) {
        const d = Math.hypot(poly[i][0] - M[0], poly[i][1] - M[1]);
        if (d < minDist) { minDist = d; bestVert = i; }
      }
    } else {
      const a = poly[bestEdge], b = poly[(bestEdge + 1) % poly.length];
      const I = [M[0] + bestT, M[1]];
      const PIdx = a[0] >= b[0] ? bestEdge : (bestEdge + 1) % poly.length;
      const P = poly[PIdx];
      // Check if any reflex vertex of poly lies inside triangle (M, I, P)
      let chosen = PIdx;
      let bestAngle = Infinity;
      for (let i = 0; i < poly.length; i++) {
        if (i === PIdx) continue;
        const v = poly[i];
        if (v[0] < M[0] - 1e-6) continue;
        const inT = cross2(M, I, P) >= 0 ? pointInTri(v, M, I, P) : pointInTri(v, M, P, I);
        if (inT) {
          const ang = Math.abs(Math.atan2(v[1] - M[1], v[0] - M[0]));
          if (ang < bestAngle) { bestAngle = ang; chosen = i; }
        }
      }
      bestVert = chosen;
    }
    // Splice hole into poly at bestVert
    const merged = [];
    for (let i = 0; i <= bestVert; i++) merged.push(poly[i]);
    for (let i = 0; i < hPts.length; i++) merged.push(hPts[(hole.maxIdx + i) % hPts.length]);
    merged.push(hPts[hole.maxIdx]);
    merged.push(poly[bestVert]);
    for (let i = bestVert + 1; i < poly.length; i++) merged.push(poly[i]);
    poly = merged;
  }
  return poly;
}

/**
 * Triangulate a 2D polygon in (x, z) with optional holes.
 * Returns { vertices: [[x, z], ...], indices: [i0, i1, i2, ...] } with triangles CCW when viewed from +Y.
 */
export function triangulatePolygonXZ(outerXZ, holesXZ = []) {
  // Convert to (x, y = -z) so CCW from +Y is positive signed area
  const toXY = (ring) => ring.map(([x, z]) => [x, -z]);
  const areaXY = (ring) => {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return a * 0.5;
  };
  let outer = toXY(outerXZ);
  if (areaXY(outer) < 0) outer.reverse();
  const holes = holesXZ.map((h) => {
    const hh = toXY(h);
    if (areaXY(hh) > 0) hh.reverse();
    return hh;
  });

  // A hole outside the outer ring cannot be triangulated as a roof.
  const inside = (p, ring) => {
    let hit = false;
    for (let i=0,j=ring.length-1;i<ring.length;j=i++) {
      const a=ring[i], b=ring[j];
      if ((a[1]>p[1]) !== (b[1]>p[1]) && p[0] < (b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0]) hit=!hit;
    }
    return hit;
  };
  if (holes.some(h => h.some(p => !inside(p, outer)))) throw new Error('Roof triangulation: courtyard hole lies outside outer footprint');
  const targetArea = areaXY(outer) + holes.reduce((sum,h)=>sum+areaXY(h),0);
  const poly = holes.length > 0 ? bridgeHoles(outer, holes) : outer;
  const n = poly.length;
  const idx = Array.from({ length: n }, (_, i) => i);
  const triangles = [];
  let guard = n * n + 100;

  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[(i - 1 + idx.length) % idx.length];
      const i1 = idx[i];
      const i2 = idx[(i + 1) % idx.length];
      const a = poly[i0], b = poly[i1], c = poly[i2];
      if (cross2(a, b, c) <= 1e-8) continue;
      let contains = false;
      for (let j = 0; j < idx.length; j++) {
        const k = idx[j];
        if (k === i0 || k === i1 || k === i2) continue;
        const p = poly[k];
        if ((p[0] === a[0] && p[1] === a[1]) || (p[0] === b[0] && p[1] === b[1]) || (p[0] === c[0] && p[1] === c[1])) continue;
        if (pointInTri(p, a, b, c)) { contains = true; break; }
      }
      if (!contains) {
        triangles.push(i0, i1, i2);
        idx.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) {
      // Degenerate/collinear fallback: clip smallest positive-or-zero angle
      let best = 0;
      for (let i = 0; i < idx.length; i++) {
        const a = poly[idx[(i - 1 + idx.length) % idx.length]];
        const b = poly[idx[i]];
        const c = poly[idx[(i + 1) % idx.length]];
        if (cross2(a, b, c) >= -1e-6) { best = i; break; }
      }
      const i0 = idx[(best - 1 + idx.length) % idx.length];
      const i1 = idx[best];
      const i2 = idx[(best + 1) % idx.length];
      if (Math.abs(cross2(poly[i0], poly[i1], poly[i2])) > 1e-8) triangles.push(i0, i1, i2);
      idx.splice(best, 1);
    }
  }
  if (idx.length === 3) triangles.push(idx[0], idx[1], idx[2]);
  let coveredArea=0;
  for(let i=0;i<triangles.length;i+=3){
    const a=poly[triangles[i]],b=poly[triangles[i+1]],c=poly[triangles[i+2]];
    const twiceArea=cross2(a,b,c);
    if (!(twiceArea>1e-8)) throw new Error('Roof triangulation: inverted or degenerate triangle');
    coveredArea += twiceArea*0.5;
  }
  if (!(targetArea>0) || Math.abs(coveredArea-targetArea)>Math.max(1e-5,targetArea*1e-6)) {
    throw new Error('Roof triangulation: triangles do not cover the expected polygon area');
  }

  return {
    vertices: poly.map(([x, y]) => [x, -y]),
    indices: triangles,
  };
}

/**
 * Multi-material mesh builder. Collects triangles grouped by sharedMaterial name,
 * and outputs compact typed arrays ready for Three.js BufferGeometry or GLB packing.
 */
export class MeshCollector {
  constructor() {
    this.buckets = new Map();
  }

  _bucket(material) {
    let b = this.buckets.get(material);
    if (!b) {
      if (!SHARED_MATERIALS[material]) throw new Error(`Unknown shared material: ${material}`);
      b = { pos: [], nor: [], uv: [], col: [], idx: [] };
      this.buckets.set(material, b);
    }
    return b;
  }

  /**
   * Add a quad (v0, v1, v2, v3) in CCW order facing normal (nx, ny, nz).
   * color is [r, g, b, a] in linear [0..1].
   */
  addQuad(material, v0, v1, v2, v3, normal, uvs, color = [1, 1, 1, 1]) {
    const b = this._bucket(material);
    const base = b.pos.length / 3;
    const verts = [v0, v1, v2, v3];
    for (let i = 0; i < 4; i++) {
      b.pos.push(verts[i][0], verts[i][1], verts[i][2]);
      b.nor.push(normal[0], normal[1], normal[2]);
      b.uv.push(uvs[i][0], uvs[i][1]);
      b.col.push(color[0], color[1], color[2], color[3] ?? 1);
    }
    b.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /** Add a single triangle (v0, v1, v2) facing normal. */
  addTri(material, v0, v1, v2, normal, uvs, color = [1, 1, 1, 1]) {
    const b = this._bucket(material);
    const base = b.pos.length / 3;
    const verts = [v0, v1, v2];
    for (let i = 0; i < 3; i++) {
      b.pos.push(verts[i][0], verts[i][1], verts[i][2]);
      b.nor.push(normal[0], normal[1], normal[2]);
      b.uv.push(uvs[i][0], uvs[i][1]);
      b.col.push(color[0], color[1], color[2], color[3] ?? 1);
    }
    b.idx.push(base, base + 1, base + 2);
  }

  /**
   * Add an oriented box in wall-local coordinates:
   * origin (ox, oz), tangent (tx, tz), outward normal (nx, nz),
   * u in [u0, u1], depth d in [d0, d1] (along +N), y in [y0, y1].
   * facesMask: bitmask of which faces to emit (default all 6: +N=1, -N=2, +T=4, -T=8, +Y=16, -Y=32).
   */
  addWallBox(material, ox, oz, tx, tz, nx, nz, u0, u1, d0, d1, y0, y1, color = [1, 1, 1, 1], facesMask = 63) {
    if (u1 <= u0 + 1e-5 || d1 <= d0 + 1e-5 || y1 <= y0 + 1e-5) return;
    const m = SHARED_MATERIALS[material].metresPerTile || 4;
    const pt = (u, d, y) => [ox + tx * u + nx * d, y, oz + tz * u + nz * d];
    const p000 = pt(u0, d0, y0), p100 = pt(u1, d0, y0), p101 = pt(u1, d0, y1), p001 = pt(u0, d0, y1);
    const p010 = pt(u0, d1, y0), p110 = pt(u1, d1, y0), p111 = pt(u1, d1, y1), p011 = pt(u0, d1, y1);
    const du = (u1 - u0) / m, dd = (d1 - d0) / m, dy = (y1 - y0) / m;
    const su0 = u0 / m, su1 = u1 / m, sy0 = -y0 / m, sy1 = -y1 / m;

    if (facesMask & 1) { // +N (front)
      this.addQuad(material, p010, p110, p111, p011, [nx, 0, nz], [[su0, sy0], [su1, sy0], [su1, sy1], [su0, sy1]], color);
    }
    if (facesMask & 2) { // -N (back)
      this.addQuad(material, p100, p000, p001, p101, [-nx, 0, -nz], [[su1, sy0], [su0, sy0], [su0, sy1], [su1, sy1]], color);
    }
    if (facesMask & 4) { // +T (right)
      this.addQuad(material, p110, p100, p101, p111, [tx, 0, tz], [[0, sy0], [dd, sy0], [dd, sy1], [0, sy1]], color);
    }
    if (facesMask & 8) { // -T (left)
      this.addQuad(material, p000, p010, p011, p001, [-tx, 0, -tz], [[0, sy0], [dd, sy0], [dd, sy1], [0, sy1]], color);
    }
    if (facesMask & 16) { // +Y (top)
      this.addQuad(material, p011, p111, p101, p001, [0, 1, 0], [[0, 0], [du, 0], [du, dd], [0, dd]], color);
    }
    if (facesMask & 32) { // -Y (bottom)
      this.addQuad(material, p000, p100, p110, p010, [0, -1, 0], [[0, 0], [du, 0], [du, dd], [0, dd]], color);
    }
  }

  /** Export finalized parts with typed arrays. */
  finalize() {
    const parts = [];
    let totalTriangles = 0;
    for (const [material, b] of this.buckets) {
      if (b.idx.length === 0) continue;
      const vertCount = b.pos.length / 3;
      const position = new Float32Array(b.pos);
      const normal = new Float32Array(b.nor);
      const uv = new Float32Array(b.uv);
      const color = new Float32Array(b.col);
      const index = vertCount > 65535 ? new Uint32Array(b.idx) : new Uint16Array(b.idx);
      const triangles = b.idx.length / 3;
      totalTriangles += triangles;
      parts.push({ material, position, normal, uv, color, index, triangles, vertices: vertCount });
    }
    return { parts, triangles: totalTriangles, drawCalls: parts.length };
  }
}

/** Losslessly index exact position/normal/UV/RGBA tuples in a generated mesh.
 * Existing callers keep their original byte output unless they opt in.
 * The order of triangles and each expanded float32 attribute is unchanged.
 */
export function indexExactMesh(mesh) {
  return {...mesh,parts:mesh.parts.map(part=>{
    const groups=[['position',3],['normal',3],['uv',2],['color',4]];
    const bitViews=groups.map(([k])=>new Uint32Array(part[k].buffer,part[k].byteOffset,part[k].length));
    const arrays=groups.map(()=>[]),seen=new Map(),indices=[];
    for(const i of part.index){
      const key=bitViews.flatMap((bits,j)=>Array.from(bits.subarray(i*groups[j][1],(i+1)*groups[j][1]))).join(',');
      let n=seen.get(key);
      if(n===undefined){
        n=seen.size;seen.set(key,n);
        groups.forEach(([k,w],j)=>arrays[j].push(...part[k].subarray(i*w,(i+1)*w)));
      }
      indices.push(n);
    }
    const next={...part,index:seen.size>65535?Uint32Array.from(indices):Uint16Array.from(indices),vertices:seen.size};
    groups.forEach(([k],j)=>next[k]=Float32Array.from(arrays[j]));
    return next;
  })};
}
