// Pure-JS procedural building generator from a validated building card + LoD2 footprint/heights.
// Zero Node or DOM dependencies: identical module runs in Node build scripts and Browser Web Workers.
import { SHARED_MATERIALS, computeMaterialTint } from './shared-palette.js';
import { assertValidCard, unwrapCard } from './validator.js';
import { resolveCard } from './presets.js';
import { drawHouseNumber, houseNumberWidth } from './house-number.js';
import {
  MeshCollector,
  createRng,
  hashString,
  signedAreaXZ,
  simplifyRing,
  triangulatePolygonXZ,
} from './mesh-builder.js';

export const NEAR_MAX_TRIANGLES = 30000;
export const NEAR_MAX_DRAW_CALLS = 8;
export const FAR_MAX_TRIANGLES = 1500;
export const FAR_MAX_DRAW_CALLS = 2;

const CAR_CLEARANCE_M = 2.8;

/** Sample ground height from either a function or a transferable groundSamples grid. */
function makeGroundSampler(lod2) {
  if (typeof lod2.groundAt === 'function') return lod2.groundAt;
  const g = lod2.groundSamples;
  if (g && g.heights && g.nx > 1 && g.nz > 1) {
    return (lx, lz) => {
      const fx = (lx - g.originX) / g.step;
      const fz = (lz - g.originZ) / g.step;
      const ix = Math.max(0, Math.min(g.nx - 2, Math.floor(fx)));
      const iz = Math.max(0, Math.min(g.nz - 2, Math.floor(fz)));
      const tx = Math.max(0, Math.min(1, fx - ix));
      const tz = Math.max(0, Math.min(1, fz - iz));
      const h00 = g.heights[iz * g.nx + ix];
      const h10 = g.heights[iz * g.nx + ix + 1];
      const h01 = g.heights[(iz + 1) * g.nx + ix];
      const h11 = g.heights[(iz + 1) * g.nx + ix + 1];
      return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
    };
  }
  const fallback = lod2.baseY ?? 0;
  return () => fallback;
}

/** Classify an edge's outward normal (nx, nz) into cardinal face name. */
function classifyFace(nx, nz) {
  if (Math.abs(nz) >= Math.abs(nx)) return nz < 0 ? 'north' : 'south';
  return nx > 0 ? 'east' : 'west';
}

/** Compute dominant building axis angle from the longest outer edges, and OBB extents. */
function computeOBB(ring) {
  let bestLen = 0, bestAngle = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len > bestLen) {
      bestLen = len;
      bestAngle = Math.atan2(dz, dx);
    }
  }
  // Snap axis so u points roughly east (+x) and v points roughly south (+z), matching T x Y = (-uz, 0, ux)
  let ang = bestAngle;
  while (ang > Math.PI / 4) ang -= Math.PI / 2;
  while (ang < -Math.PI / 4) ang += Math.PI / 2;
  const ux = Math.cos(ang), uz = Math.sin(ang); // east-ish (+x)
  const vx = -uz, vz = ux; // south-ish (+z), right-handed with (ux, uz) and +Y
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const [x, z] of ring) {
    const u = x * ux + z * uz;
    const v = x * vx + z * vz;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  return { ux, uz, vx, vz, minU, maxU, minV, maxV, width: maxU - minU, length: maxV - minV };
}

/** Convert an OBB box { u0, v0, u1, v1 } into a 4-vertex CCW local ring in (x, z). */
function obbBoxToRing(obb, box) {
  const u0 = obb.minU + box.u0 * obb.width;
  const u1 = obb.minU + box.u1 * obb.width;
  const v0 = obb.minV + box.v0 * obb.length;
  const v1 = obb.minV + box.v1 * obb.length;
  const pt = (u, v) => [u * obb.ux + v * obb.vx, u * obb.uz + v * obb.vz];
  // CCW from +Y: (u0,v0) -> (u0,v1) -> (u1,v1) -> (u1,v0)
  return [pt(u0, v0), pt(u0, v1), pt(u1, v1), pt(u1, v0)];
}

/** Compute far_windows.png UV coordinates for a given window type and bay fraction. */
function farWindowUV(row, bayIndex, hFrac) {
  const u = bayIndex / 4;
  const v = (row * 128 + 2 + (1 - Math.max(0, Math.min(1, hFrac))) * 124) / 512;
  return [u, v];
}

function chooseFarRow(pattern) {
  if (pattern.windowType === 'full_height') return pattern.widthShare < 0.45 ? 1 : 0;
  if (pattern.windowType === 'band' || pattern.windowType === 'punched') return 2;
  return 0;
}

/** Resolve effective window settings for a given face, storey, and bay index. */
function resolveBayWindow(faceSpec, storeyIdx, bayIdx, applyExceptions = true) {
  const pat = faceSpec.pattern;
  let winType = pat.windowType;
  let widthShare = pat.widthShare;
  let sill = pat.sill;
  let head = pat.head;
  let divisions = pat.divisions;
  let frameColour = pat.frameColour;
  let shading = pat.shading;
  let recess = pat.recess ?? 0.12;
  let mergeAdjacent = Boolean(pat.mergeAdjacent);

  if (Array.isArray(faceSpec.storeyOverrides)) {
    for (const ov of faceSpec.storeyOverrides) {
      if (ov.storey === storeyIdx) {
        if (ov.windowType !== undefined) winType = ov.windowType;
        if (ov.widthShare !== undefined) widthShare = ov.widthShare;
        if (ov.sill !== undefined) sill = ov.sill;
        if (ov.head !== undefined) head = ov.head;
        if (ov.divisions !== undefined) divisions = ov.divisions;
        if (ov.frameColour !== undefined) frameColour = ov.frameColour;
        if (ov.shading !== undefined) shading = ov.shading;
      }
    }
  }
  if (applyExceptions && Array.isArray(faceSpec.exceptions)) {
    for (const ex of faceSpec.exceptions) {
      if (bayIdx >= ex.bays[0] && bayIdx <= ex.bays[1]) {
        if (!ex.storeys || ex.storeys.includes(storeyIdx)) {
          if (ex.windowType !== undefined) winType = ex.windowType;
          if (ex.widthShare !== undefined) widthShare = ex.widthShare;
          if (ex.sill !== undefined) sill = ex.sill;
          if (ex.head !== undefined) head = ex.head;
          if (ex.divisions !== undefined) divisions = ex.divisions;
          if (ex.shading !== undefined) shading = ex.shading;
        }
      }
    }
  }
  return { winType, widthShare, sill, head, divisions, frameColour, shading, recess, mergeAdjacent };
}

/** Subtract sorted/unsorted intervals [{ u0, u1 }] from [a, b], returning remaining [u0, u1] spans. */
function subtractSpans(a, b, cuts) {
  let spans = [[a, b]];
  for (const c of cuts) {
    const next = [];
    for (const [s0, s1] of spans) {
      if (c.u1 <= s0 + 1e-4 || c.u0 >= s1 - 1e-4) {
        next.push([s0, s1]);
      } else {
        if (c.u0 > s0 + 1e-4) next.push([s0, c.u0]);
        if (c.u1 < s1 - 1e-4) next.push([c.u1, s1]);
      }
    }
    spans = next;
  }
  return spans;
}

/** Generate an octagonal column prism from y0 to y1 centered at (cx, cz). */
function addColumn(collector, material, cx, cz, radius, y0, y1, color, segs = 8) {
  const m = SHARED_MATERIALS[material].metresPerTile || 4;
  const pts = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push([cx + Math.cos(a) * radius, cz - Math.sin(a) * radius]); // CCW from +Y
  }
  for (let i = 0; i < segs; i++) {
    const p0 = pts[i], p1 = pts[(i + 1) % segs];
    const dx = p1[0] - p0[0], dz = p1[1] - p0[1];
    const len = Math.hypot(dx, dz);
    const nx = -dz / len, nz = dx / len;
    const u0 = (i / segs) * (2 * Math.PI * radius) / m;
    const u1 = ((i + 1) / segs) * (2 * Math.PI * radius) / m;
    collector.addQuad(
      material,
      [p0[0], y0, p0[1]],
      [p1[0], y0, p1[1]],
      [p1[0], y1, p1[1]],
      [p0[0], y1, p0[1]],
      [nx, 0, nz],
      [[u0, -y0 / m], [u1, -y0 / m], [u1, -y1 / m], [u0, -y1 / m]],
      color,
    );
  }
  // Support columns and entrance bollards are solid, not open tubes.
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[0], b = pts[i], c = pts[i + 1];
    const uv = [a, b, c].map(([x, z]) => [x / m, z / m]);
    collector.addTri(material, [a[0], y1, a[1]], [b[0], y1, b[1]], [c[0], y1, c[1]], [0, 1, 0], uv, color);
  }
}

/**
 * Generate near geometry, far geometry, colliders, and metadata for one building.
 * Supports single-volume LoD2 footprints (default) OR multi-volume cards (overhangs, columns, steps, cuts).
 */
export function generateBuilding(rawCard, lod2, options = {}) {
  const resolved = resolveCard(rawCard, { baseCard: options.baseCard ?? null });
  if (!options.skipValidation) assertValidCard(resolved);
  const card = unwrapCard(resolved);

  if (!lod2 || !Array.isArray(lod2.outerRing) || lod2.outerRing.length < 3) {
    throw new Error('lod2.outerRing must have at least 3 vertices');
  }
  if (typeof lod2.topY !== 'number' || typeof lod2.baseY !== 'number' || lod2.topY <= lod2.baseY) {
    throw new Error('lod2.topY must be greater than lod2.baseY');
  }

  const rng = createRng(card.seed ?? hashString(card.id));
  const groundAt = makeGroundSampler(lod2);

  // Normalize LoD2 outer ring for OBB reference & default volume
  let lod2Outer = simplifyRing(lod2.outerRing);
  if (signedAreaXZ(lod2Outer) > 0) lod2Outer.reverse();
  const lod2OBB = computeOBB(lod2Outer);

  const coverHoles = Boolean(card.roof?.coverHoles);
  const lod2Holes = coverHoles
    ? []
    : (lod2.holes || [])
        .map((h) => simplifyRing(h))
        .filter((h) => h.length >= 3)
        .map((h) => (signedAreaXZ(h) < 0 ? h.reverse() : h));

  // Build normalized list of volumes to generate
  const rawVolumes =
    Array.isArray(card.volumes) && card.volumes.length > 0
      ? card.volumes
      : [
          {
            id: 'main',
            outline: lod2Outer,
            holes: lod2Holes,
            bottomY: 'ground',
            topY: 'lod2Top',
            isDefault: true,
          },
        ];

  const near = new MeshCollector();
  const far = new MeshCollector();
  const generatedWindows = [];
  const colliderParts = [];
  let totalEdges = 0;
  let globalMinY = Infinity, globalMaxY = -Infinity;
  let globalMinX = Infinity, globalMaxX = -Infinity, globalMinZ = Infinity, globalMaxZ = -Infinity;
  let primaryOuterRing = lod2Outer;
  let primaryHoles = lod2Holes;
  let primaryStoreys = [];

  // Pre-estimate total bays across all volumes for compactMode check
  let estTotalBays = 0;
  const preparedVolumes = rawVolumes.map((vol, vIdx) => {
    let ring = Array.isArray(vol.outline) ? simplifyRing(vol.outline) : obbBoxToRing(lod2OBB, vol.outline);
    if (signedAreaXZ(ring) > 0) ring.reverse();
    const holes = (vol.holes || [])
      .map((h) => simplifyRing(h))
      .filter((h) => h.length >= 3)
      .map((h) => (signedAreaXZ(h) < 0 ? h.reverse() : h));
    const vFaces = vol.faces ? { ...card.faces, ...vol.faces } : card.faces;
    const vStoreyHeights = vol.storeys?.heights ?? card.storeys.heights;
    for (const r of [ring, ...holes]) {
      for (let i = 0; i < r.length; i++) {
        const a = r[i], b = r[(i + 1) % r.length];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 1e-6) continue;
        const nx = -(b[1] - a[1]) / len, nz = (b[0] - a[0]) / len;
        const face = classifyFace(nx, nz);
        const fs = vFaces[face] ?? vFaces.default;
        const bw = fs.bayWidth ?? (fs.bays ? len / fs.bays : 2.5);
        estTotalBays += Math.max(1, Math.round(len / bw)) * vStoreyHeights.length;
      }
    }
    return { vol, vIdx, ring, holes, vFaces, vStoreyHeights };
  });

  const compactMode = estTotalBays > 480;

  for (const { vol, vIdx, ring, holes, vFaces, vStoreyHeights } of preparedVolumes) {
    if (vIdx === 0) {
      primaryOuterRing = ring;
      primaryHoles = holes;
    }

    const volTopY = vol.topY === 'lod2Top' ? lod2.topY : vol.topY;
    const parapetH = vol.roof?.parapetHeight ?? card.roof.edge.parapetHeight ?? 0.35;
    const parapetW = vol.roof?.parapetWidth ?? card.roof.edge.parapetWidth ?? 0.35;
    const roofDeckY = volTopY - parapetH;

    const wallMat = vol.wall?.material ?? card.wall.material;
    const wallColour = vol.wall?.colour ?? card.wall.colour;
    const wallTint = computeMaterialTint(wallMat, wallColour);
    const bandTint = computeMaterialTint(wallMat, vol.wall?.bandColour ?? card.wall.bandColour ?? wallColour);
    const bandH = vol.wall?.bandHeight ?? card.wall.bandHeight ?? 0.3;
    const panelJoint = vol.wall?.panelJoint ?? card.wall.panelJoint ?? 0;
    const horizTex = (vol.wall?.textureOrientation ?? card.wall.textureOrientation) === 'horizontal';
    const plinthHeight = vol.storeys?.plinthHeight ?? card.storeys.plinthHeight ?? 0.15;
    const roofMat = vol.roof?.material ?? card.roof.material;
    const roofColour = vol.roof?.colour ?? card.roof.colour;
    const roofTint = computeMaterialTint(roofMat, roofColour);
    const parapetTint = computeMaterialTint(wallMat, vol.roof?.edgeColour ?? card.roof.edge.colour ?? wallColour);

    // Sample ground heights around this volume
    let minGroundVol = Infinity, maxGroundVol = -Infinity;
    for (const [x, z] of ring) {
      const g = groundAt(x, z);
      if (g < minGroundVol) minGroundVol = g;
      if (g > maxGroundVol) maxGroundVol = g;
      if (x < globalMinX) globalMinX = x;
      if (x > globalMaxX) globalMaxX = x;
      if (z < globalMinZ) globalMinZ = z;
      if (z > globalMaxZ) globalMaxZ = z;
    }

    const isOverhang = typeof vol.bottomY === 'number' && vol.bottomY > minGroundVol + 0.25;
    const volBottomY = typeof vol.bottomY === 'number' ? vol.bottomY : Math.min(minGroundVol, lod2.baseY) - 0.8;
    if (volBottomY < globalMinY) globalMinY = volBottomY;
    if (volTopY > globalMaxY) globalMaxY = volTopY;

    // Storeys stacked top-down from roofDeckY
    const storeyCount = vStoreyHeights.length;
    const totalStoreyH = vStoreyHeights.reduce((s, h) => s + h, 0);
    const floorBaseY = isOverhang ? Math.max(volBottomY, roofDeckY - totalStoreyH) : roofDeckY - totalStoreyH;
    const storeys = [];
    let curY = floorBaseY;
    // A tall requested stack on an elevated volume must not extend into
    // the parapet. Preserve floor proportions within the available height.
    const storeyScale = Math.min(1, (roofDeckY - floorBaseY) / totalStoreyH);
    if (!(storeyScale > 0)) throw new Error(`Volume ${vol.id}: roof deck must be above floor base`);
    for (let i = 0; i < storeyCount; i++) {
      const h = vStoreyHeights[i] * storeyScale;
      const nextY = i === storeyCount - 1 ? roofDeckY : curY + h;
      storeys.push({ index: i, y0: curY, y1: nextY, h: nextY - curY });
      curY = nextY;
    }
    if (vIdx === 0) primaryStoreys = storeys;

    // Collect edges for this volume
    const allRings = [{ ring, isHole: false }, ...holes.map((h) => ({ ring: h, isHole: true }))];
    const edges = [];
    for (const { ring: r, isHole } of allRings) {
      const n = r.length;
      for (let i = 0; i < n; i++) {
        const a = r[i], b = r[(i + 1) % n];
        const dx = b[0] - a[0], dz = b[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (len < 1e-6) continue;
        const tx = dx / len, tz = dz / len;
        const nx = -tz, nz = tx;
        const face = isHole && vFaces.courtyard ? 'courtyard' : classifyFace(nx, nz);
        const faceSpec = vFaces[face] ?? vFaces.default;
        const samples = Math.max(2, Math.ceil(len / 4));
        let minG = Infinity, maxG = -Infinity;
        for (let s = 0; s <= samples; s++) {
          const f = s / samples;
          const g = groundAt(a[0] + dx * f, a[1] + dz * f);
          if (g < minG) minG = g;
          if (g > maxG) maxG = g;
        }
        edges.push({ a, b, dx, dz, len, tx, tz, nx, nz, face, faceSpec, isHole, minG, maxG });
      }
    }
    totalEdges += edges.length;

    const primaryEdgeByFace = {};
    for (const e of edges) {
      if (e.isHole) continue;
      if (!primaryEdgeByFace[e.face] || e.len > primaryEdgeByFace[e.face].len) {
        primaryEdgeByFace[e.face] = e;
      }
    }

    const wallTileM = SHARED_MATERIALS[wallMat].metresPerTile || 4;
    const glassTileM = SHARED_MATERIALS.glass.metresPerTile || 2;
    const frameTileM = SHARED_MATERIALS.window_frame.metresPerTile || 2;
    const volEntrances = vol.entrances ?? (vIdx === 0 && !isOverhang ? card.entrances || [] : []);
    const volBalconies = vol.balconies ?? (vIdx === 0 ? card.balconies || [] : []);
    const volStairs = vol.outsideStairs ?? (vIdx === 0 ? card.outsideStairs || [] : []);
    const volCuts = vol.cuts || [];

    // Helper: emit UV respecting horizontal/vertical textureOrientation
    const wallUVs = (u0, u1, y0, y1) => {
      if (horizTex) {
        return [
          [-y0 / wallTileM, u0 / wallTileM],
          [-y0 / wallTileM, u1 / wallTileM],
          [-y1 / wallTileM, u1 / wallTileM],
          [-y1 / wallTileM, u0 / wallTileM],
        ];
      }
      return [
        [u0 / wallTileM, -y0 / wallTileM],
        [u1 / wallTileM, -y0 / wallTileM],
        [u1 / wallTileM, -y1 / wallTileM],
        [u0 / wallTileM, -y1 / wallTileM],
      ];
    };

    // ---------- BUILD WALLS FOR THIS VOLUME ----------
    for (let edgeIdx = 0; edgeIdx < edges.length; edgeIdx++) {
      const firstWindow = generatedWindows.length;
      const e = edges[edgeIdx];
      const { a, len, tx, tz, nx, nz, faceSpec } = e;
      const ox = a[0], oz = a[1];
      const edgeBottom = isOverhang ? volBottomY : Math.min(e.minG, lod2.baseY) - 0.8;

      let bayCount;
      if (faceSpec.bayWidth && (!faceSpec.bays || e !== primaryEdgeByFace[e.face])) {
        bayCount = Math.max(1, Math.round(len / faceSpec.bayWidth));
      } else if (faceSpec.bays && e === primaryEdgeByFace[e.face]) {
        bayCount = faceSpec.bays;
      } else if (faceSpec.bayWidth) {
        bayCount = Math.max(1, Math.round(len / faceSpec.bayWidth));
      } else {
        bayCount = Math.max(1, Math.round(len / 2.6));
      }
      const bayW = len / bayCount;

      const edgeEntrances = volEntrances.filter((ent) => ent && primaryEdgeByFace[ent.face] === e);
      const edgeCuts = volCuts.filter((ct) => ct && primaryEdgeByFace[ct.face] === e);
      // Unify entrances and cuts into portal list
      const portals = [
        ...edgeEntrances.map((ent) => ({
          position: ent.position,
          width: ent.width,
          height: ent.height,
          depth: ent.recess ?? 0.35,
          door: ent.door,
          canopy: ent.canopy,
          ramp: ent.ramp,
          railing: Boolean(ent.ramp),
          objects: ent.objects || [],
          paintedNumber: ent.paintedNumber,
          bottomY: ent.bottomY ?? null,
          bottomOffset: 0,
        })),
        ...edgeCuts.map((ct) => ({
          position: ct.position,
          width: ct.width,
          height: ct.height,
          depth: ct.depth,
          door: ct.door ?? 'recessed_glass',
          canopy: null,
          ramp: ct.ramp ?? null,
          railing: ct.railing ?? Boolean(ct.ramp),
          objects: ct.objects || [],
          bottomY: ct.bottomY ?? null,
          bottomOffset: ct.bottomOffset ?? 0,
        })),
      ];

      // Compute absolute vertical & horizontal bounds for each portal on this edge
      const portalBoxes = portals.map((pt) => {
        const cx = pt.position * len;
        // Compute portal threshold: explicit bottomY (e.g. street-level bridge entrance over sunken lawn) or local ground
        const gEnt = groundAt(ox + tx * cx, oz + tz * cx);
        const y0 =
          typeof pt.bottomY === 'number'
            ? pt.bottomY
            : isOverhang
              ? Math.max(volBottomY, gEnt + pt.bottomOffset)
              : Math.max(edgeBottom + 0.15, gEnt + pt.bottomOffset + (pt.ramp ? 0.10 : -0.05));
        const st0Head = storeys[0] ? storeys[0].y1 - bandH : roofDeckY - 0.25;
        let y1 = Math.min(roofDeckY - 0.25, y0 + pt.height);
        if (pt.door === 'metal_glass' && st0Head > y0 + 2.5 && Math.abs(y1 - st0Head) < 0.8) {
          y1 = st0Head;
        }
        const u0 = Math.max(0.2, cx - pt.width / 2);
        const u1 = Math.min(len - 0.2, cx + pt.width / 2);
        return { ...pt, cx, u0, u1, y0, y1 };
      });

      const panelCol = (k) => {
        const s = 0.94 + 0.06 * (((k * 0.7548777 + edgeIdx * 0.31 + vIdx * 0.17) % 1 + 1) % 1);
        return [wallTint[0] * s, wallTint[1] * s, wallTint[2] * s, 1];
      };

      const wallQuad = (u0, u1, y0, y1, col = [...wallTint, 1], d = 0) => {
        if (u1 <= u0 + 1e-4 || y1 <= y0 + 1e-4) return;
        const p0 = [ox + tx * u0 + nx * d, y0, oz + tz * u0 + nz * d];
        const p1 = [ox + tx * u1 + nx * d, y0, oz + tz * u1 + nz * d];
        const p2 = [ox + tx * u1 + nx * d, y1, oz + tz * u1 + nz * d];
        const p3 = [ox + tx * u0 + nx * d, y1, oz + tz * u0 + nz * d];
        near.addQuad(wallMat, p0, p1, p2, p3, [nx, 0, nz], wallUVs(u0, u1, y0, y1), col);
      };

      const glassQuad = (u0, u1, y0, y1, recessD, forcedLit = null) => {
        if (u1 <= u0 + 1e-4 || y1 <= y0 + 1e-4) return;
        const r = rng();
        const shadeR = 0.64 + 0.34 * r;
        const shadeG = 0.74 + 0.24 * r;
        const shadeB = 0.74 + 0.24 * r;
        const lit = forcedLit !== null ? forcedLit : rng() < 0.38 ? 0.45 + rng() * 0.55 : 0;
        const p0 = [ox + tx * u0 - nx * recessD, y0, oz + tz * u0 - nz * recessD];
        const p1 = [ox + tx * u1 - nx * recessD, y0, oz + tz * u1 - nz * recessD];
        const p2 = [ox + tx * u1 - nx * recessD, y1, oz + tz * u1 - nz * recessD];
        const p3 = [ox + tx * u0 - nx * recessD, y1, oz + tz * u0 - nz * recessD];
        near.addQuad(
          'glass',
          p0, p1, p2, p3,
          [nx, 0, nz],
          [[u0 / glassTileM, -y0 / glassTileM], [u1 / glassTileM, -y0 / glassTileM], [u1 / glassTileM, -y1 / glassTileM], [u0 / glassTileM, -y1 / glassTileM]],
          [shadeR, shadeG, shadeB, lit],
        );
      };

      const recordWindow = (storey, bay, u0, u1, y0, y1, recess, type) => {
        const corners = [[u0, y0], [u1, y0], [u1, y1], [u0, y1]].map(([u, y]) =>
          [ox + tx * u - nx * recess, y, oz + tz * u - nz * recess]);
        generatedWindows.push({
          edgeIdx, storey, bay, u0, u1, y0, y1, edgeLen: len, wallY0: edgeBottom, wallY1: volTopY,
          corners, normal: [nx, 0, nz], type, face: e.face,
        });
      };

      // Emit a 100% watertight recessed window opening with CORRECT outward-facing reveal winding!
      const emitRecessedWindow = (wu0, wu1, wy0, wy1, rec, fCol, revealCol) => {
        const p00f = [ox + tx * wu0, wy0, oz + tz * wu0];
        const p10f = [ox + tx * wu1, wy0, oz + tz * wu1];
        const p11f = [ox + tx * wu1, wy1, oz + tz * wu1];
        const p01f = [ox + tx * wu0, wy1, oz + tz * wu0];
        const p00b = [p00f[0] - nx * rec, wy0, p00f[2] - nz * rec];
        const p10b = [p10f[0] - nx * rec, wy0, p10f[2] - nz * rec];
        const p11b = [p11f[0] - nx * rec, wy1, p11f[2] - nz * rec];
        const p01b = [p01f[0] - nx * rec, wy1, p01f[2] - nz * rec];

        const rU = (wu1 - wu0) / frameTileM, rH = (wy1 - wy0) / frameTileM, rD = rec / frameTileM;
        // Verified right-hand winding: T x Y = N, so (+T) x (-N) = +Y, (+T) x (+N) = -Y, (-N) x (+Y) = +T, (+N) x (+Y) = -T
        near.addQuad('window_frame', p00f, p10f, p10b, p00b, [0, 1, 0], [[0, 0], [rU, 0], [rU, rD], [0, rD]], revealCol); // sill (+Y)
        near.addQuad('window_frame', p01b, p11b, p11f, p01f, [0, -1, 0], [[0, 0], [rU, 0], [rU, rD], [0, rD]], revealCol); // head (-Y)
        near.addQuad('window_frame', p00f, p00b, p01b, p01f, [tx, 0, tz], [[0, 0], [rD, 0], [rD, rH], [0, rH]], revealCol); // left jamb (+T)
        near.addQuad('window_frame', p10b, p10f, p11f, p11b, [-tx, 0, -tz], [[0, 0], [rD, 0], [rD, rH], [0, rH]], revealCol); // right jamb (-T)
        void fCol;
      };

      // 1. Solid plinth from edgeBottom up to floorBaseY (clipped around portals!)
      if (floorBaseY > edgeBottom + 0.01) {
        const plinthCuts = portalBoxes.filter((pb) => pb.y0 < floorBaseY && pb.y1 > edgeBottom);
        for (const [s0, s1] of subtractSpans(0, len, plinthCuts)) {
          wallQuad(s0, s1, edgeBottom, floorBaseY, [...wallTint, 1], 0);
        }
        for (const pb of plinthCuts) {
          if (pb.y0 > edgeBottom + 0.01) wallQuad(pb.u0, pb.u1, edgeBottom, Math.min(floorBaseY, pb.y0), [...wallTint, 1], 0);
          if (pb.y1 < floorBaseY - 0.01) wallQuad(pb.u0, pb.u1, Math.max(edgeBottom, pb.y1), floorBaseY, [...wallTint, 1], 0);
        }
      }

      // 2. Parapet band at top of wall (from roofDeckY to volTopY)
      if (parapetH > 0.01) {
        wallQuad(0, len, roofDeckY, volTopY, [...parapetTint, 1], 0);
      }

      // 3. Per-storey facade bays
      const shifts = faceSpec.pattern.storeyShift || [0];
      const hasCornerGlass = Boolean(faceSpec.pattern.cornerGlass) && !e.isHole && len > 6;

      for (let sIdx = 0; sIdx < storeyCount; sIdx++) {
        const st = storeys[sIdx];
        const shift = shifts[sIdx % shifts.length] || 0;
        const isTopStorey = sIdx === storeyCount - 1;
        // On the top storey, the roof parapet (roofDeckY..volTopY) already forms the top horizontal band;
        // only inter-storey bands subtract bandH from the storey height.
        const effBandH = isTopStorey ? 0 : bandH;
        const yBand0 = st.y1 - effBandH;
        const yWindowMax = Math.max(st.y0 + 0.5, yBand0);

        // Horizontal spandrel / slab band between storeys — continuous proud strip, clipped around portals
        if (effBandH > 0.02) {
          const bandCuts = portalBoxes.filter((pb) => pb.y1 > yBand0 + 0.01 && pb.y0 < st.y1 - 0.01);
          const bandD = panelJoint > 0 ? 0.012 : 0;
          for (const [s0, s1] of subtractSpans(0, len, bandCuts)) {
            wallQuad(s0, s1, yBand0, st.y1, [...bandTint, 1], bandD);
            if (bandD > 0) {
              // Close top and bottom edges of proud floor band so it reads as a crisp continuous band
              near.addWallBox(wallMat, ox, oz, tx, tz, nx, nz, s0, s1, 0, bandD, yBand0, st.y1, [...bandTint, 1], 16 | 32);
            }
          }
          for (const pb of bandCuts) {
            if (pb.y0 > yBand0 + 1e-4) wallQuad(pb.u0, pb.u1, yBand0, Math.min(st.y1, pb.y0), [...bandTint, 1], bandD);
            if (pb.y1 < st.y1 - 0.01) wallQuad(pb.u0, pb.u1, Math.max(yBand0, pb.y1), st.y1, [...bandTint, 1], bandD);
          }
        }

        // Portals overlapping this storey's window zone [st.y0, yBand0]
        const storeyPortals = portalBoxes.filter((pb) => pb.y1 > st.y0 + 0.05 && pb.y0 < yBand0 - 0.05);

        // Pre-compute irregular grouped screen heights for 'panel_white' (3..7 neighbouring panes share one height!)
        const screenDrops = new Float32Array(bayCount);
        let runIdx = 0;
        while (runIdx < bayCount) {
          const runLen = 3 + Math.floor(rng() * 5); // 3 to 7 consecutive bays share one screen height
          const rVal = rng();
          const drop = rVal < 0.28 ? 0 : rVal < 0.52 ? 0.32 : rVal < 0.78 ? 0.60 : 0.88;
          for (let k = runIdx; k < Math.min(bayCount, runIdx + runLen); k++) screenDrops[k] = drop;
          runIdx += runLen;
        }

        // Evaluate each bay: if a bay only partially overlaps a portal, trim it to its free sub-span.
        // Rule: on 'punched' facades, reject narrow slit sub-bays (< 82% of bayW) so plain plaster stays clean beside entrances;
        // on modular 'full_height' / 'band' facades, allow trimming down to 52% of bayW.
        const bayInfos = [];
        for (let bIdx = 0; bIdx < bayCount; bIdx++) {
          let bu0 = bIdx * bayW;
          let bu1 = (bIdx + 1) * bayW;
          const origBu0 = bu0, origBu1 = bu1;
          const win = resolveBayWindow(faceSpec, sIdx, bIdx, e === primaryEdgeByFace[e.face]);
          const cuts = storeyPortals.filter((pb) => bu1 > pb.u0 + 0.02 && bu0 < pb.u1 - 0.02);
          let hitPortal = null;
          let partialPortalFill = null;
          if (cuts.length > 0) {
            const freeSpans = subtractSpans(bu0, bu1, cuts).sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]));
            const minKeepW = win.winType === 'punched' ? Math.max(1.8, bayW * 0.82) : Math.min(1.1, bayW * 0.52);
            if (freeSpans.length > 0 && freeSpans[0][1] - freeSpans[0][0] >= minKeepW) {
              partialPortalFill = { origBu0, origBu1, keep0: freeSpans[0][0], keep1: freeSpans[0][1], cuts };
              bu0 = freeSpans[0][0];
              bu1 = freeSpans[0][1];
            } else {
              hitPortal = cuts[0];
            }
          }
          const bMidU = (bu0 + bu1) * 0.5;
          const localG = groundAt(ox + tx * bMidU, oz + tz * bMidU);
          const nominalSill = st.y0 + win.sill;
          const groundSill = isOverhang ? st.y0 : localG + plinthHeight;
          const wy0 = Math.max(nominalSill, groundSill);
          const wy1 = Math.min(yWindowMax, st.y0 + win.head);
          const canOpen = len >= 0.15 && !hitPortal && win.winType !== 'none' && wy1 - wy0 > 0.4;
          bayInfos.push({ bIdx, bu0, bu1, origBu0, origBu1, localG, hitPortal, partialPortalFill, win, wy0, wy1, canOpen });
        }

        // Fill portal-overlapping regions with exact surround wall (zero overlap with portal!)
        for (const bi of bayInfos) {
          if (!bi.hitPortal && !bi.partialPortalFill) continue;
          const pCol = panelCol(bi.bIdx + sIdx * 37);
          const fillRegions = bi.partialPortalFill
            ? subtractSpans(bi.origBu0, bi.origBu1, [{ u0: bi.partialPortalFill.keep0, u1: bi.partialPortalFill.keep1 }])
            : [[bi.origBu0, bi.origBu1]];
          for (const [f0, f1] of fillRegions) {
            const cuts = storeyPortals.filter((pb) => f1 > pb.u0 + 0.01 && f0 < pb.u1 - 0.01);
            for (const [s0, s1] of subtractSpans(f0, f1, cuts)) {
              wallQuad(s0, s1, st.y0, yBand0, pCol);
            }
            for (const pb of cuts) {
              const ov0 = Math.max(f0, pb.u0), ov1 = Math.min(f1, pb.u1);
              if (pb.y0 > st.y0 + 0.01) wallQuad(ov0, ov1, st.y0, Math.min(yBand0, pb.y0), pCol);
              if (pb.y1 < yBand0 - 0.01) wallQuad(ov0, ov1, Math.max(st.y0, pb.y1), yBand0, pCol);
            }
          }
        }

        // Process non-portal bays: merge contiguous 'band' runs into a single continuous ribbon opening!
        let biIdx = 0;
        while (biIdx < bayCount) {
          const bi = bayInfos[biIdx];
          if (bi.hitPortal) { biIdx++; continue; }
          if (!bi.canOpen) {
            wallQuad(bi.bu0, bi.bu1, st.y0, yBand0, panelCol(bi.bIdx + sIdx * 37));
            biIdx++;
            continue;
          }

          const isMergedRun = bi.win.winType === 'band' || (bi.win.winType === 'punched' && bi.win.mergeAdjacent);
          if (isMergedRun) {
            // Collect maximal contiguous run of band / grouped-punched bays with compatible vertical span
            let endIdx = biIdx;
            while (
              endIdx + 1 < bayCount &&
              bayInfos[endIdx + 1].canOpen &&
              Math.abs(bayInfos[endIdx + 1].bu0 - bayInfos[endIdx].bu1) < 1e-4 &&
              (bayInfos[endIdx + 1].win.winType === 'band' || (bayInfos[endIdx + 1].win.winType === 'punched' && bayInfos[endIdx + 1].win.mergeAdjacent)) &&
              Math.abs(bayInfos[endIdx + 1].wy0 - bi.wy0) < 0.35 &&
              Math.abs(bayInfos[endIdx + 1].wy1 - bi.wy1) < 0.15
            ) {
              endIdx++;
            }
            const first = bayInfos[biIdx], last = bayInfos[endIdx];
            const ru0 = first.bu0, ru1 = last.bu1;
            const padL = biIdx === 0 ? 0.14 : 0.04;
            const padR = endIdx === bayCount - 1 ? 0.14 : 0.04;
            const wu0 = ru0 + padL, wu1 = ru1 - padR;
            const wy0 = Math.max(...bayInfos.slice(biIdx, endIdx + 1).map((x) => x.wy0));
            const wy1 = Math.min(...bayInfos.slice(biIdx, endIdx + 1).map((x) => x.wy1));

            if (wu1 - wu0 <= 0.25 || wy1 - wy0 <= 0.4) {
              wallQuad(ru0, ru1, st.y0, yBand0, panelCol(first.bIdx));
              biIdx = endIdx + 1;
              continue;
            }

            recordWindow(sIdx, first.bIdx, wu0, wu1, wy0, wy1, first.win.recess, first.win.winType);

            const pCol = panelCol(first.bIdx + sIdx * 37);
            // Continuous spandrel below, lintel above, and end piers only at run ends!
            if (wy0 > st.y0 + 0.01) wallQuad(ru0, ru1, st.y0, wy0, pCol);
            if (wy1 < yBand0 - 0.01) wallQuad(ru0, ru1, wy1, yBand0, pCol);
            if (wu0 > ru0 + 0.005) wallQuad(ru0, wu0, wy0, wy1, pCol);
            if (wu1 < ru1 - 0.005) wallQuad(wu1, ru1, wy0, wy1, pCol);

            const rec = first.win.recess;
            const fTint = computeMaterialTint('window_frame', first.win.frameColour);
            const fCol = [...fTint, 1];
            const revealCol = [wallTint[0] * 0.85, wallTint[1] * 0.85, wallTint[2] * 0.85, 1];
            emitRecessedWindow(wu0, wu1, wy0, wy1, rec, fCol, revealCol);

            const fd = rec - 0.025;
            const frameStrip = (fu0, fu1, fy0, fy1, col = fCol) => {
              const q0 = [ox + tx * fu0 - nx * fd, fy0, oz + tz * fu0 - nz * fd];
              const q1 = [ox + tx * fu1 - nx * fd, fy0, oz + tz * fu1 - nz * fd];
              const q2 = [ox + tx * fu1 - nx * fd, fy1, oz + tz * fu1 - nz * fd];
              const q3 = [ox + tx * fu0 - nx * fd, fy1, oz + tz * fu0 - nz * fd];
              near.addQuad('window_frame', q0, q1, q2, q3, [nx, 0, nz], [[0, 0], [0.2, 0], [0.2, 0.5], [0, 0.5]], col);
            };

            // Continuous horizontal transom rail (upper pane ~1/3, lower pane ~2/3)
            const transomY = wy0 + (wy1 - wy0) * 0.66;
            if (first.win.shading === 'panel_white' || first.win.shading === 'transom') {
              frameStrip(wu0, wu1, transomY - 0.035, transomY + 0.035, [0.85, 0.86, 0.87, 1]);
            }

            // Emit glass per bay in the ribbon (for per-room night lit variation) + thin light mullions + grouped white screens
            const fw = 0.045;
            for (let k = biIdx; k <= endIdx; k++) {
              const b = bayInfos[k];
              const gu0 = Math.max(wu0, b.bu0);
              const gu1 = Math.min(wu1, b.bu1);
              glassQuad(gu0, gu1, wy0, wy1, rec);
              // Thin mullion between bays (always on primary faces; every bay in ribbon)
              if (k > biIdx) frameStrip(gu0 - fw * 0.5, gu0 + fw * 0.5, wy0, wy1);
              // Inner division mullion (gives ~1.25 m pane width on 2.5 m bays!)
              if (!compactMode || e === primaryEdgeByFace[e.face]) {
                for (let d = 1; d < b.win.divisions; d++) {
                  const mu = gu0 + ((gu1 - gu0) * d) / b.win.divisions;
                  frameStrip(mu - fw * 0.45, mu + fw * 0.45, wy0, wy1);
                }
              }
              // Grouped irregular white external screens on lower pane
              if (b.win.shading === 'panel_white') {
                const dropFrac = screenDrops[k];
                if (dropFrac > 0.05) {
                  const sy1 = transomY - 0.02;
                  const sy0 = Math.max(wy0 + 0.03, sy1 - (sy1 - wy0) * dropFrac);
                  const sd = rec - 0.06; // slightly in front of glass, inside reveal
                  const p0 = [ox + tx * (gu0 + 0.03) - nx * sd, sy0, oz + tz * (gu0 + 0.03) - nz * sd];
                  const p1 = [ox + tx * (gu1 - 0.03) - nx * sd, sy0, oz + tz * (gu1 - 0.03) - nz * sd];
                  const p2 = [ox + tx * (gu1 - 0.03) - nx * sd, sy1, oz + tz * (gu1 - 0.03) - nz * sd];
                  const p3 = [ox + tx * (gu0 + 0.03) - nx * sd, sy1, oz + tz * (gu0 + 0.03) - nz * sd];
                  near.addQuad('window_frame', p0, p1, p2, p3, [nx, 0, nz], [[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]], [0.95, 0.95, 0.94, 1]);
                }
              }
            }
            biIdx = endIdx + 1;
            continue;
          }

          // Non-band (punched / full_height) individual bay
          const { bu0, bu1, bIdx, win, wy0, wy1 } = bi;
          const curBayW = bu1 - bu0;
          const wWidth = Math.min(curBayW - 0.14, curBayW * win.widthShare);
          const margin = curBayW - wWidth;
          const offset = shifts.length > 1 ? Math.min(margin - 0.04, Math.max(0.04, shift * curBayW - wWidth * 0.15)) : margin * 0.5;
          let wu0 = bu0 + offset;
          let wu1 = wu0 + wWidth;
          const edgePad = hasCornerGlass && (bIdx === 0 || bIdx === bayCount - 1) ? 0.04 : 0.08;
          if (wu0 < edgePad) { wu0 = edgePad; wu1 = Math.min(bu1 - 0.04, wu0 + wWidth); }
          if (wu1 > len - edgePad) { wu1 = len - edgePad; wu0 = Math.max(bu0 + 0.04, wu1 - wWidth); }

          if (wu1 - wu0 <= 0.22 || wy1 - wy0 <= 0.4) {
            wallQuad(bu0, bu1, st.y0, yBand0, panelCol(bIdx + sIdx * 37));
            biIdx++;
            continue;
          }

          recordWindow(sIdx, bIdx, wu0, wu1, wy0, wy1, win.recess, win.winType);

          const pCol = panelCol(bIdx + sIdx * 37);
          const jt = panelJoint > 0 ? panelJoint * 0.4 : 0;

          // Subtle watertight panel joint backing (medium shadow tone so vertical lines do not stand out harshly)
          if (jt > 0.002) {
            const jCol = [0.46, 0.47, 0.49, 1];
            wallQuad(bu0, Math.min(wu0, bu0 + jt + 0.008), st.y0, yBand0, jCol, -0.010);
            wallQuad(Math.max(wu1, bu1 - jt - 0.008), bu1, st.y0, yBand0, jCol, -0.010);
            if (wy0 > st.y0 + 0.01) wallQuad(bu0, bu1, st.y0, Math.min(wy0, st.y0 + jt + 0.008), jCol, -0.010);
            if (wy1 < yBand0 - 0.01) wallQuad(bu0, bu1, Math.max(wy1, yBand0 - jt - 0.008), yBand0, jCol, -0.010);
          }

          if (wy0 > st.y0 + 0.01) wallQuad(bu0 + jt, bu1 - jt, st.y0 + jt, wy0, pCol);
          if (wy1 < yBand0 - 0.01) wallQuad(bu0 + jt, bu1 - jt, wy1, yBand0 - jt, pCol);
          if (wu0 > bu0 + 0.005) wallQuad(bu0 + jt, wu0, wy0, wy1, pCol);
          if (wu1 < bu1 - 0.005) wallQuad(wu1, bu1 - jt, wy0, wy1, pCol);

          const rec = win.recess;
          const fTint = computeMaterialTint('window_frame', win.frameColour);
          const fCol = [...fTint, 1];
          const revealCol = [wallTint[0] * 0.85, wallTint[1] * 0.85, wallTint[2] * 0.85, 1];
          emitRecessedWindow(wu0, wu1, wy0, wy1, rec, fCol, revealCol);

          glassQuad(wu0, wu1, wy0, wy1, rec);

          const fw = Math.min(0.06, (wu1 - wu0) * 0.12);
          const fd = rec - 0.025;
          const frameStrip = (fu0, fu1, fy0, fy1) => {
            const q0 = [ox + tx * fu0 - nx * fd, fy0, oz + tz * fu0 - nz * fd];
            const q1 = [ox + tx * fu1 - nx * fd, fy0, oz + tz * fu1 - nz * fd];
            const q2 = [ox + tx * fu1 - nx * fd, fy1, oz + tz * fu1 - nz * fd];
            const q3 = [ox + tx * fu0 - nx * fd, fy1, oz + tz * fu0 - nz * fd];
            near.addQuad('window_frame', q0, q1, q2, q3, [nx, 0, nz], [[0, 0], [0.1, 0], [0.1, 0.5], [0, 0.5]], fCol);
          };
          if (!compactMode) {
            frameStrip(wu0, wu0 + fw, wy0, wy1);
            frameStrip(wu1 - fw, wu1, wy0, wy1);
            frameStrip(wu0, wu1, wy0, wy0 + fw);
            frameStrip(wu0, wu1, wy1 - fw, wy1);
          }
          if (!compactMode || e === primaryEdgeByFace[e.face]) {
            for (let d = 1; d < win.divisions; d++) {
              const mu = wu0 + ((wu1 - wu0) * d) / win.divisions;
              frameStrip(mu - fw * 0.5, mu + fw * 0.5, wy0, wy1);
            }
          }

          if (win.shading === 'overhang' && !compactMode) {
            near.addWallBox('window_frame', ox, oz, tx, tz, nx, nz, wu0 - 0.05, wu1 + 0.05, 0.0, 0.35, wy1, wy1 + 0.08, fCol, 1 | 4 | 8 | 16 | 32);
          } else if (win.shading === 'vent_flaps' && !compactMode) {
            // Vertical ventilation flap on the wider pier: linear equivalents of hand-made sRGB (0.13 open near-black, 0.76 closed visible grey)
            const leftW = wu0 - bu0, rightW = bu1 - wu1;
            if (Math.max(leftW, rightW) > 0.28) {
              const opened = rng() < 0.27;
              const flapCol = opened ? [0.018, 0.020, 0.022, 1] : [0.54, 0.55, 0.57, 1];
              const fW = opened ? 0.22 : 0.30;
              const flU0 = rightW >= leftW ? wu1 + Math.max(0.06, (rightW - fW) * 0.45) : bu0 + Math.max(0.06, (leftW - fW) * 0.45);
              near.addWallBox('window_frame', ox, oz, tx, tz, nx, nz, flU0, flU0 + fW, 0.0, 0.026, wy0 + 0.55, wy1 - 0.28, flapCol, 1 | 4 | 8 | 16 | 32);
            }
          }

          biIdx++;
        }
      }

      // 4. Portals (entrances + 3D recessed cuts) — real cut-away depth with closed walls, ceiling, floor!
      for (const pb of portalBoxes) {
        const { u0: eu0, u1: eu1, y0: ey0, y1: ey1, depth: rec, cx } = pb;
        const fCol = [0.35, 0.38, 0.40, 1];
        const sideCol = [...wallTint, 1];

        if (pb.paintedNumber) {
          const { text, colour, side, heightAboveGround, letterHeight, jambGap = 0.22 } = pb.paintedNumber;
          const width = houseNumberWidth(text, letterHeight);
          const u0 = side === 'left' ? eu0 - jambGap - width : eu1 + jambGap;
          const u1 = u0 + width;
          const u = (u0 + u1) / 2;
          const y0 = groundAt(ox + tx * u, oz + tz * u) + heightAboveGround;
          const y1 = y0 + letterHeight;
          const openings = [...portalBoxes, ...generatedWindows.slice(firstWindow)];
          if (u0 < 0.08 || u1 > len - 0.08 || y1 >= roofDeckY ||
              openings.some((opening) => u0 < opening.u1 && u1 > opening.u0 && y0 < opening.y1 && y1 > opening.y0)) {
            throw new Error(`Painted house number "${text}" must fit on a plain wall beside its entrance`);
          }
          const paint = [...computeMaterialTint(wallMat, colour), 1];
          // Keep the paint just in front of the plaster so the depth buffer
          // resolves it at the far end of the near model's range.
          drawHouseNumber(text, letterHeight, u0, y0,
            (left, right, bottom, top) => wallQuad(left, right, bottom, top, paint, 0.008));
        }

        // 3D recessed opening enclosure (inward-facing left wall, right wall, ceiling soffit, floor)
        const p00f = [ox + tx * eu0, ey0, oz + tz * eu0];
        const p10f = [ox + tx * eu1, ey0, oz + tz * eu1];
        const p11f = [ox + tx * eu1, ey1, oz + tz * eu1];
        const p01f = [ox + tx * eu0, ey1, oz + tz * eu0];
        const p00b = [p00f[0] - nx * rec, ey0, p00f[2] - nz * rec];
        const p10b = [p10f[0] - nx * rec, ey0, p10f[2] - nz * rec];
        const p11b = [p11f[0] - nx * rec, ey1, p11f[2] - nz * rec];
        const p01b = [p01f[0] - nx * rec, ey1, p01f[2] - nz * rec];
        const rU = (eu1 - eu0) / wallTileM, rH = (ey1 - ey0) / wallTileM, rD = rec / wallTileM;

        near.addQuad(wallMat, p00f, p10f, p10b, p00b, [0, 1, 0], [[0, 0], [rU, 0], [rU, rD], [0, rD]], [0.7, 0.7, 0.7, 1]); // floor (+Y)
        near.addQuad(wallMat, p01b, p11b, p11f, p01f, [0, -1, 0], [[0, 0], [rU, 0], [rU, rD], [0, rD]], sideCol); // ceiling (-Y)
        near.addQuad(wallMat, p00f, p00b, p01b, p01f, [tx, 0, tz], [[0, 0], [rD, 0], [rD, rH], [0, rH]], sideCol); // left side (+T)
        near.addQuad(wallMat, p10b, p10f, p11f, p11b, [-tx, 0, -tz], [[0, 0], [rD, 0], [rD, rH], [0, rH]], sideCol); // right side (-T)

        // Door assembly at back of recess (d = -rec)
        if (pb.door === 'solid') {
          wallQuad(eu0, eu1, ey0, ey1, [0.3, 0.32, 0.34, 1], -rec);
        } else if (pb.door === 'metal_glass') {
          // Shared Informatik-style metal door leaves with narrow vertical glass strips + full-width fanlight transom!
          const transomY = Math.min(ey1 - 0.50, ey0 + 2.48);
          // Fanlight glass above door (full width & height up to ey1 with zero gaps, central mullion in front)
          const midU = (eu0 + eu1) * 0.5;
          glassQuad(eu0, eu1, transomY, ey1, rec, 0.35);
          // Metal door leaves background
          wallQuad(eu0, eu1, ey0, transomY + 0.08, [0.90, 0.90, 0.90, 1], -rec + 0.01);
          // Transom bar & center stile
          near.addWallBox('window_frame', ox, oz, tx, tz, nx, nz, eu0, eu1, -rec, -rec + 0.05, transomY, transomY + 0.08, fCol, 1 | 16 | 32);
          near.addWallBox('window_frame', ox, oz, tx, tz, nx, nz, midU - 0.035, midU + 0.035, -rec, -rec + 0.05, ey0, ey1, fCol, 1 | 4 | 8);
          // 3 narrow vertical glass strips per door leaf (matching informatik.sculta proportions)
          const leafW = (eu1 - eu0) * 0.5;
          for (const leafBase of [eu0, midU]) {
            for (const [f0, f1] of [[0.09, 0.31], [0.36, 0.44], [0.53, 0.63]]) {
              glassQuad(leafBase + leafW * f0, leafBase + leafW * f1, ey0 + 0.12, transomY - 0.10, rec - 0.025, 0.35);
            }
          }
        } else {
          // Glazed double door / recessed glass entrance
          glassQuad(eu0, eu1, ey0, ey1, rec, 0.4);
          const midU = (eu0 + eu1) * 0.5;
          near.addWallBox('window_frame', ox, oz, tx, tz, nx, nz, midU - 0.04, midU + 0.04, -rec, -rec + 0.06, ey0, ey1, fCol, 1 | 4 | 8);
          near.addWallBox('window_frame', ox, oz, tx, tz, nx, nz, eu0, eu1, -rec, -rec + 0.06, Math.min(ey1 - 0.2, ey0 + 2.2), Math.min(ey1 - 0.1, ey0 + 2.3), fCol, 1 | 16 | 32);
        }

        // Canopy
        if (pb.canopy && pb.canopy.depth > 0) {
          const cDepth = pb.canopy.depth;
          const cThick = pb.canopy.thickness ?? 0.18;
          near.addWallBox('window_frame', ox, oz, tx, tz, nx, nz, eu0 - 0.4, eu1 + 0.4, 0, cDepth, ey1, ey1 + cThick, [0.85, 0.86, 0.87, 1], 63);
        }

        // Terrain-following concrete access ramp / apron + sloped railing (never buried, never floating!)
        if (pb.ramp && pb.ramp.length > 0) {
          const rLen = pb.ramp.length;
          const rW = pb.ramp.width ?? pb.width;
          const rU0 = Math.max(0.1, cx - rW / 2);
          const rU1 = Math.min(len - 0.1, cx + rW / 2);
          const segs = Math.max(2, Math.ceil(rLen / 2.0));
          const rCol = [0.84, 0.83, 0.80, 1];
          const railCol = [0.66, 0.68, 0.70, 1];
          const cTile = SHARED_MATERIALS.concrete.metresPerTile || 4;
          // Sample terrain height at each step along the ramp so the deck sits cleanly above terrain
          const deckY = [];
          const baseSkirt = [];
          for (let s = 0; s <= segs; s++) {
            const d = (s / segs) * rLen;
            const gx = ox + tx * cx + nx * d;
            const gz = oz + tz * cx + nz * d;
            const gLocal = groundAt(gx, gz);
            const t = s / segs;
            // Smoothly interpolate from door threshold ey0 to outer terrain + 0.12 m, always >= gLocal + 0.10 m
            const yTarget = ey0 * (1 - t) + (gLocal + 0.12) * t;
            deckY.push(s === 0 ? ey0 : Math.max(yTarget, gLocal + 0.10));
            baseSkirt.push(Math.min(ey0, gLocal) - 0.65);
          }
          const pt = (u, d, y) => [ox + tx * u + nx * d, y, oz + tz * u + nz * d];
          for (let s = 0; s < segs; s++) {
            const d0 = (s / segs) * rLen, d1 = ((s + 1) / segs) * rLen;
            const yt0 = deckY[s], yt1 = deckY[s + 1];
            const yb = Math.min(baseSkirt[s], baseSkirt[s + 1]);
            // Top sloped deck (+Y-ish)
            const slLen = Math.hypot(d1 - d0, yt1 - yt0);
            const ny = (d1 - d0) / slLen, nn = -(yt1 - yt0) / slLen;
            near.addQuad('concrete', pt(rU0, d1, yt1), pt(rU1, d1, yt1), pt(rU1, d0, yt0), pt(rU0, d0, yt0), [nx * nn, ny, nz * nn], [[0, 0], [(rU1 - rU0) / cTile, 0], [(rU1 - rU0) / cTile, slLen / cTile], [0, slLen / cTile]], rCol);
            // Left skirt (-T) and Right skirt (+T)
            near.addQuad('concrete', pt(rU0, d0, yb), pt(rU0, d1, yb), pt(rU0, d1, yt1), pt(rU0, d0, yt0), [-tx, 0, -tz], [[0, 0], [1, 0], [1, 1], [0, 1]], rCol);
            near.addQuad('concrete', pt(rU1, d1, yb), pt(rU1, d0, yb), pt(rU1, d0, yt0), pt(rU1, d1, yt1), [tx, 0, tz], [[0, 0], [1, 0], [1, 1], [0, 1]], rCol);
            if (s === segs - 1) {
              // Front apron face (+N)
              near.addQuad('concrete', pt(rU0, d1, yb), pt(rU1, d1, yb), pt(rU1, d1, yt1), pt(rU0, d1, yt1), [nx, 0, nz], [[0, 0], [1, 0], [1, 0.3], [0, 0.3]], rCol);
            }
            if (pb.railing) {
              // Sloped side handrails + posts on both sides of the ramp
              for (const ru of [rU0 + 0.04, rU1 - 0.04]) {
                near.addQuad('window_frame', pt(ru, d0, yt0 + 0.88), pt(ru, d1, yt1 + 0.88), pt(ru, d1, yt1 + 0.96), pt(ru, d0, yt0 + 0.96), [-tx, 0, -tz], [[0, 0], [1, 0], [1, 0.1], [0, 0.1]], railCol);
                near.addQuad('window_frame', pt(ru, d1, yt1 + 0.88), pt(ru, d0, yt0 + 0.88), pt(ru, d0, yt0 + 0.96), pt(ru, d1, yt1 + 0.96), [tx, 0, tz], [[0, 0], [1, 0], [1, 0.1], [0, 0.1]], railCol);
                near.addWallBox('window_frame', ox, oz, tx, tz, nx, nz, ru - 0.03, ru + 0.03, d1 - 0.03, d1 + 0.03, yt1, yt1 + 0.96, railCol, 1 | 2 | 4 | 8 | 16);
              }
            }
          }
        }

        // Reusable entrance objects (bollards, concrete steles, etc.) with simple colliders
        for (const obj of pb.objects || []) {
          const ou = cx + obj.offsetU;
          const od = obj.offsetOut;
          const wx = ox + tx * ou + nx * od;
          const wz = oz + tz * ou + nz * od;
          const og = groundAt(wx, wz) - 0.15;
          const oMat = obj.material ?? (obj.kind === 'stele' ? 'concrete' : 'window_frame');
          const oTint = [...computeMaterialTint(oMat, obj.colour ?? SHARED_MATERIALS[oMat].meanColour), 1];
          if (obj.kind === 'bollard') {
            const rad = obj.radius ?? 0.07;
            addColumn(near, oMat, wx, wz, rad, og, og + obj.height, oTint, 8);
            colliderParts.push({ kind: 'column', x: wx, z: wz, radius: rad + 0.03, minY: og, maxY: og + obj.height });
          } else {
            const w = obj.width ?? 0.85, d = obj.depth ?? 0.35;
            near.addWallBox(oMat, ox, oz, tx, tz, nx, nz, ou - w * 0.5, ou + w * 0.5, od - d * 0.5, od + d * 0.5, og, og + obj.height, oTint, 1 | 2 | 4 | 8 | 16);
            colliderParts.push({ kind: 'column', x: wx, z: wz, radius: Math.max(w, d) * 0.5, minY: og, maxY: og + obj.height });
          }
        }
      }

      // 5. Balconies on this edge
      const edgeBalconies = volBalconies.filter((b) => b && primaryEdgeByFace[b.face] === e);
      for (const bal of edgeBalconies) {
        const cx = bal.position * len;
        const bu0 = Math.max(0.2, cx - bal.width / 2);
        const bu1 = Math.min(len - 0.2, cx + bal.width / 2);
        const rCol = [...computeMaterialTint('window_frame', bal.railingColour ?? '#555a60'), 1];
        for (const sIdx of bal.storeys) {
          const st = storeys[sIdx];
          if (!st) continue;
          near.addWallBox('concrete_precast', ox, oz, tx, tz, nx, nz, bu0, bu1, 0, bal.depth, st.y0 - 0.18, st.y0 + 0.02, [0.95, 0.95, 0.94, 1], 1 | 4 | 8 | 16 | 32);
          near.addWallBox('window_frame', ox, oz, tx, tz, nx, nz, bu0, bu1, bal.depth - 0.06, bal.depth, st.y0 + 0.02, st.y0 + 1.05, rCol, 1 | 2 | 16);
          near.addWallBox('window_frame', ox, oz, tx, tz, nx, nz, bu0, bu0 + 0.06, 0, bal.depth, st.y0 + 0.02, st.y0 + 1.05, rCol, 4 | 8 | 16);
          near.addWallBox('window_frame', ox, oz, tx, tz, nx, nz, bu1 - 0.06, bu1, 0, bal.depth, st.y0 + 0.02, st.y0 + 1.05, rCol, 4 | 8 | 16);
        }
      }

      // 6. Outside stairs on this edge
      const edgeStairs = volStairs.filter((st) => st && primaryEdgeByFace[st.face] === e);
      for (const stair of edgeStairs) {
        const cx = stair.position * len;
        const su0 = Math.max(0.2, cx - stair.width / 2);
        const su1 = Math.min(len - 0.2, cx + stair.width / 2);
        const topS = storeys[Math.min(storeyCount - 1, stair.topStorey)];
        const sy0 = Math.max(edgeBottom + 0.2, groundAt(ox + tx * cx, oz + tz * cx));
        const sy1 = topS ? topS.y0 : floorBaseY + 3;
        const col = [0.65, 0.67, 0.7, 1];
        for (let sIdx = 1; sIdx <= Math.min(storeyCount - 1, stair.topStorey); sIdx++) {
          const ly = storeys[sIdx].y0;
          near.addWallBox('window_frame', ox, oz, tx, tz, nx, nz, su0, su1, 0, stair.depth, ly - 0.14, ly, col, 1 | 4 | 8 | 16 | 32);
        }
        near.addWallBox('window_frame', ox, oz, tx, tz, nx, nz, su0, su0 + 0.12, stair.depth - 0.2, stair.depth, sy0, sy1 + 1.0, col, 1 | 4 | 8 | 16);
        near.addWallBox('window_frame', ox, oz, tx, tz, nx, nz, su1 - 0.12, su1, stair.depth - 0.2, stair.depth, sy0, sy1 + 1.0, col, 1 | 4 | 8 | 16);
      }

      // 7. FAR MODEL WALL (max 2 draw calls: 'far_windows' + 'render', keeping exact volume silhouette!)
      const farBodyTint = computeMaterialTint('render', wallColour);
      const farCol = [...farBodyTint, 1];
      const farTile = SHARED_MATERIALS.render.metresPerTile;
      const farWallQuad = (mat, y0, y1, uvs, col) => {
        if (y1 <= y0 + 0.01) return;
        const p0 = [ox, y0, oz];
        const p1 = [ox + tx * len, y0, oz + tz * len];
        const p2 = [ox + tx * len, y1, oz + tz * len];
        const p3 = [ox, y1, oz];
        far.addQuad(mat, p0, p1, p2, p3, [nx, 0, nz], uvs, col);
      };
      if (floorBaseY > edgeBottom + 0.01) {
        farWallQuad('render', edgeBottom, floorBaseY, [[0, 0], [len / farTile, 0], [len / farTile, (floorBaseY - edgeBottom) / farTile], [0, (floorBaseY - edgeBottom) / farTile]], farCol);
      }
      if (parapetH > 0.01) {
        farWallQuad('render', roofDeckY, volTopY, [[0, 0], [len / farTile, 0], [len / farTile, parapetH / farTile], [0, parapetH / farTile]], farCol);
      }
      const farRow = chooseFarRow(faceSpec.pattern);
      if (len < 0.15) {
        farWallQuad('render', floorBaseY, roofDeckY, [[0, 0], [len / farTile, 0], [len / farTile, (roofDeckY-floorBaseY)/farTile], [0, (roofDeckY-floorBaseY)/farTile]], farCol);
      } else if (edges.length <= 24 && preparedVolumes.length <= 3) {
        for (let sIdx = 0; sIdx < storeyCount; sIdx++) {
          const st = storeys[sIdx];
          const y0 = st.y0, y1 = st.y1 - bandH;
          const shift = shifts[sIdx % shifts.length] || 0;
          if (faceSpec.pattern.windowType === 'none') {
            farWallQuad('render', y0, st.y1, [[0, 0], [len / farTile, 0], [len / farTile, st.h / farTile], [0, st.h / farTile]], farCol);
          } else {
            farWallQuad('far_windows', y0, y1, [farWindowUV(farRow, shift, 0), farWindowUV(farRow, shift + bayCount, 0), farWindowUV(farRow, shift + bayCount, 1), farWindowUV(farRow, shift, 1)], [1, 1, 1, 1]);
            if (bandH > 0.02) {
              farWallQuad('render', y1, st.y1, [[0, 0], [len / farTile, 0], [len / farTile, bandH / farTile], [0, bandH / farTile]], farCol);
            }
          }
        }
      } else {
        farWallQuad('far_windows', floorBaseY, roofDeckY, [farWindowUV(farRow, 0, 0), farWindowUV(farRow, bayCount, 0), farWindowUV(farRow, bayCount, 1), farWindowUV(farRow, 0, 1)], [1, 1, 1, 1]);
      }
    }

    // Shared option: Glass corner posts at corners where both adjacent faces have cornerGlass: true
    if (!compactMode) {
      const n = ring.length;
      for (let i = 0; i < n; i++) {
        const prev = ring[(i - 1 + n) % n], curr = ring[i], nxt = ring[(i + 1) % n];
        const l1 = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
        const l2 = Math.hypot(nxt[0] - curr[0], nxt[1] - curr[1]);
        if (l1 < 4 || l2 < 4) continue;
        const n1x = -(curr[1] - prev[1]) / l1, n1z = (curr[0] - prev[0]) / l1;
        const n2x = -(nxt[1] - curr[1]) / l2, n2z = (nxt[0] - curr[0]) / l2;
        const f1 = vFaces[classifyFace(n1x, n1z)] ?? vFaces.default;
        const f2 = vFaces[classifyFace(n2x, n2z)] ?? vFaces.default;
        if (!f1?.pattern?.cornerGlass || !f2?.pattern?.cornerGlass) continue;
        // Inset a subtle glass corner post slightly proud of the corner reveal
        const gY = groundAt(curr[0], curr[1]);
        const tx = (nxt[0] - curr[0]) / l2, tz = (nxt[1] - curr[1]) / l2;
        for (const st of storeys) {
          const y0 = Math.max(st.y0, gY + plinthHeight);
          const y1 = st.y1 - bandH;
          if (y1 - y0 < 0.5) continue;
          near.addWallBox('glass', curr[0], curr[1], tx, tz, n2x, n2z, -0.02, 0.24, -0.24, 0.02, y0, y1, [0.72, 0.80, 0.80, 0.3], 1 | 4 | 8);
        }
      }
    }

    // ---------- ROOF DECK, CLOSED UNDERSIDE (FOR OVERHANGS), AND PARAPET ----------
    const triRoof = triangulatePolygonXZ(ring, holes);
    const roofTileM = SHARED_MATERIALS[roofMat].metresPerTile || 4;
    const farRoofTint = computeMaterialTint('render', roofColour);
    const farTileM = SHARED_MATERIALS.render.metresPerTile;
    const soffitTint = [wallTint[0] * 0.78, wallTint[1] * 0.78, wallTint[2] * 0.78, 1];

    for (let i = 0; i < triRoof.indices.length; i += 3) {
      const a = triRoof.vertices[triRoof.indices[i]];
      const b = triRoof.vertices[triRoof.indices[i + 1]];
      const c = triRoof.vertices[triRoof.indices[i + 2]];
      // Roof (+Y)
      near.addTri(
        roofMat,
        [a[0], roofDeckY, a[1]],
        [b[0], roofDeckY, b[1]],
        [c[0], roofDeckY, c[1]],
        [0, 1, 0],
        [[a[0] / roofTileM, a[1] / roofTileM], [b[0] / roofTileM, b[1] / roofTileM], [c[0] / roofTileM, c[1] / roofTileM]],
        [...roofTint, 1],
      );
      far.addTri(
        'render',
        [a[0], roofDeckY, a[1]],
        [b[0], roofDeckY, b[1]],
        [c[0], roofDeckY, c[1]],
        [0, 1, 0],
        [[a[0] / farTileM, a[1] / farTileM], [b[0] / farTileM, b[1] / farTileM], [c[0] / farTileM, c[1] / farTileM]],
        [...farRoofTint, 1],
      );
      // Closed underside (-Y, reversed winding a, c, b) for overhanging volumes!
      if (isOverhang) {
        near.addTri(
          wallMat,
          [a[0], volBottomY, a[1]],
          [c[0], volBottomY, c[1]],
          [b[0], volBottomY, b[1]],
          [0, -1, 0],
          [[a[0] / wallTileM, a[1] / wallTileM], [c[0] / wallTileM, c[1] / wallTileM], [b[0] / wallTileM, b[1] / wallTileM]],
          soffitTint,
        );
        far.addTri(
          'render',
          [a[0], volBottomY, a[1]],
          [c[0], volBottomY, c[1]],
          [b[0], volBottomY, b[1]],
          [0, -1, 0],
          [[a[0] / farTileM, a[1] / farTileM], [c[0] / farTileM, c[1] / farTileM], [b[0] / farTileM, b[1] / farTileM]],
          soffitTint,
        );
      }
    }

    // Parapet coping rim
    if (parapetH > 0.01 && parapetW > 0.05) {
      for (const e of edges) {
        near.addWallBox(wallMat, e.a[0], e.a[1], e.tx, e.tz, e.nx, e.nz, 0, e.len, -parapetW, 0, roofDeckY, volTopY, [...parapetTint, 1], 2 | 16);
      }
    }

    // Support columns underneath overhanging volumes (and column colliders!)
    if (vol.columns) {
      const colMat = 'concrete_precast';
      const colTint = [...computeMaterialTint(colMat, vol.columns.colour ?? '#d0cdc6'), 1];
      const colList = [];
      if (Array.isArray(vol.columns)) {
        for (const c of vol.columns) colList.push(c);
      } else {
        const spacing = vol.columns.spacing ?? 5.0;
        const inset = vol.columns.inset ?? 0.6;
        const radius = vol.columns.radius ?? 0.25;
        // Place columns along outer edges inset by `inset`
        for (const e of edges) {
          if (e.isHole) continue;
          const count = Math.max(2, Math.round(e.len / spacing) + 1);
          for (let k = 0; k < count; k++) {
            const u = (k / (count - 1)) * e.len;
            const cx = e.a[0] + e.tx * u - e.nx * inset;
            const cz = e.a[1] + e.tz * u - e.nz * inset;
            // Avoid duplicate columns at corners
            if (!colList.some((p) => Math.hypot(p.x - cx, p.z - cz) < radius * 2.5)) {
              colList.push({ x: cx, z: cz, radius });
            }
          }
        }
      }
      for (const c of colList) {
        const gY = groundAt(c.x, c.z) - 0.5;
        const topC = isOverhang ? volBottomY : roofDeckY;
        if (topC > gY + 0.2) {
          addColumn(near, colMat, c.x, c.z, c.radius, gY, topC, colTint, 8);
          addColumn(far, 'render', c.x, c.z, c.radius, gY, topC, colTint, 4);
          colliderParts.push({
            kind: 'column',
            x: c.x,
            z: c.z,
            radius: c.radius,
            minY: gY,
            maxY: topC,
          });
        }
      }
    }

    // Car-level collider: ONLY include this volume if a car can actually hit it (bottomY < localGround + CAR_CLEARANCE_M)!
    if (!isOverhang || volBottomY < maxGroundVol + CAR_CLEARANCE_M) {
      colliderParts.push({
        kind: 'prism',
        volumeId: vol.id,
        footprint: ring,
        minY: volBottomY,
        maxY: volTopY,
      });
    }
  }

  // ---------- ROOF OBJECTS (on top of primary/LoD2 OBB) ----------
  const primaryRoofDeckY = (rawVolumes[0].topY === 'lod2Top' ? lod2.topY : rawVolumes[0].topY) - (card.roof.edge.parapetHeight ?? 0.35);
  for (const obj of card.roof.objects || []) {
    const u0 = lod2OBB.minU + obj.u0 * lod2OBB.width;
    const u1 = lod2OBB.minU + obj.u1 * lod2OBB.width;
    const v0 = lod2OBB.minV + obj.v0 * lod2OBB.length;
    const v1 = lod2OBB.minV + obj.v1 * lod2OBB.length;
    const oy0 = primaryRoofDeckY;
    const oy1 = primaryRoofDeckY + obj.height;
    const ox = u0 * lod2OBB.ux + v0 * lod2OBB.vx;
    const oz = u0 * lod2OBB.uz + v0 * lod2OBB.vz;
    const oLen = u1 - u0;
    const oDepth = v1 - v0;
    const oTint = computeMaterialTint(obj.material, obj.colour ?? SHARED_MATERIALS[obj.material].meanColour);
    near.addWallBox(obj.material, ox, oz, lod2OBB.ux, lod2OBB.uz, lod2OBB.vx, lod2OBB.vz, 0, oLen, 0, oDepth, oy0, oy1, [...oTint, 1], 1 | 2 | 4 | 8 | 16);
    if (obj.height >= 0.4) {
      const fTint = computeMaterialTint('render', obj.colour ?? SHARED_MATERIALS[obj.material].meanColour);
      far.addWallBox('render', ox, oz, lod2OBB.ux, lod2OBB.uz, lod2OBB.vx, lod2OBB.vz, 0, oLen, 0, oDepth, oy0, oy1, [...fTint, 1], 1 | 2 | 4 | 8 | 16);
    }
  }

  const nearResult = near.finalize();
  const farResult = far.finalize();

  const colliders = {
    aabb: { min: [globalMinX, globalMinY, globalMinZ], max: [globalMaxX, globalMaxY, globalMaxZ] },
    footprint: primaryOuterRing,
    minY: globalMinY,
    maxY: globalMaxY,
    parts: colliderParts,
  };

  return {
    id: card.id,
    worldPosition: lod2.worldPosition || [0, 0, 0],
    near: nearResult,
    far: farResult,
    colliders,
    stats: {
      nearTriangles: nearResult.triangles,
      nearDrawCalls: nearResult.drawCalls,
      farTriangles: farResult.triangles,
      farDrawCalls: farResult.drawCalls,
      edges: totalEdges,
      volumes: preparedVolumes.length,
      windows: generatedWindows.length,
      withinBudget:
        nearResult.triangles <= NEAR_MAX_TRIANGLES &&
        nearResult.drawCalls <= NEAR_MAX_DRAW_CALLS &&
        farResult.triangles <= FAR_MAX_TRIANGLES &&
        farResult.drawCalls <= FAR_MAX_DRAW_CALLS,
    },
    _debug: { windows: generatedWindows, outerRing: primaryOuterRing, holes: primaryHoles, storeys: primaryStoreys, obb: lod2OBB },
  };
}
