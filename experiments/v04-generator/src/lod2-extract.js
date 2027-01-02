// Pure-JS helper to extract a building's footprint, heights, and local ground grid from assets/world LoD2 JSON.
// Zero Node or DOM dependencies.

/**
 * Extract a generator-ready LoD2 input from a raw campus chunk building object.
 * @param {object} building - entry from chunks/<id>/buildings.json
 * @param {[number, number, number]} chunkWorldPos - chunk.worldPosition [wx, 0, wz]
 * @param {(wx: number, wz: number) => number} [worldHeightAt] - optional world terrain height function
 */
export function extractLod2Building(building, chunkWorldPos, worldHeightAt = null, { allowMultipart = false } = {}) {
  const groundSurfs = building.surfaces.filter((s) => s.kind === 'ground');
  // The current generator accepts a single outer ring and its holes.
  // Never silently discard another footprint component.
  if (groundSurfs.length > 1 && !allowMultipart) throw new Error(`LoD2 building ${building.id} has ${groundSurfs.length} ground surfaces; multipart footprint is unsupported and requires explicit modelling`);
  const groundSurf = groundSurfs[0];
  const roofSurfs = building.surfaces.filter((s) => s.kind === 'roof');
  if (!groundSurf || !groundSurf.rings || groundSurf.rings.length === 0) {
    throw new Error(`LoD2 building ${building.id} has no ground surface`);
  }

  // Convert all rings to world (x, z)
  const toWorldRing = (flat) => {
    const pts = [];
    for (let i = 0; i < flat.length; i += 3) {
      pts.push([chunkWorldPos[0] + flat[i], chunkWorldPos[2] + flat[i + 2]]);
    }
    return pts;
  };

  const allWorld = groundSurfs.map(s => toWorldRing(s.rings[0]));
  const area = ring => Math.abs(ring.reduce((sum,p,i) => { const q = ring[(i+1)%ring.length]; return sum+p[0]*q[1]-q[0]*p[1];},0));
  const outerWorld = [...allWorld].sort((a,b)=>area(b)-area(a))[0];
  const holesWorld = groundSurf.rings.slice(1).map(toWorldRing);

  // Compute centroid of outer bounding box as local origin [cx, 0, cz]
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of allWorld.flat()) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;

  const outerRing = outerWorld.map(([x, z]) => [+(x - cx).toFixed(4), +(z - cz).toFixed(4)]);
  const holes = holesWorld.map((r) => r.map(([x, z]) => [+(x - cx).toFixed(4), +(z - cz).toFixed(4)]));

  // Top Y from roof surfaces or baseY + measuredHeight
  let topY = building.baseY + building.measuredHeight;
  if (roofSurfs.length > 0) {
    let maxY = -Infinity;
    for (const s of roofSurfs) {
      for (const r of s.rings) {
        for (let i = 1; i < r.length; i += 3) {
          if (r[i] > maxY) maxY = r[i];
        }
      }
    }
    if (Number.isFinite(maxY)) topY = maxY;
  }

  // Build a compact 2.5m ground height grid covering the building footprint (transferable to a Web Worker!)
  let groundSamples = null;
  if (typeof worldHeightAt === 'function') {
    const pad = 4;
    const step = 2.5;
    const originX = minX - cx - pad;
    const originZ = minZ - cz - pad;
    const nx = Math.max(2, Math.ceil((maxX - minX + pad * 2) / step) + 1);
    const nz = Math.max(2, Math.ceil((maxZ - minZ + pad * 2) / step) + 1);
    const heights = new Float32Array(nx * nz);
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const wx = cx + originX + ix * step;
        const wz = cz + originZ + iz * step;
        const h = worldHeightAt(wx, wz);
        heights[iz * nx + ix] = Number.isFinite(h) ? h : building.baseY;
      }
    }
    groundSamples = { originX, originZ, step, nx, nz, heights };
  }

  return {
    id: building.id,
    addresses: building.addresses || [],
    baseY: building.baseY,
    topY: +topY.toFixed(3),
    worldPosition: [+cx.toFixed(3), 0, +cz.toFixed(3)],
    outerRing,
    holes,
    groundComponents: allWorld.map(r=>r.map(([x,z])=>[+(x-cx).toFixed(4),+(z-cz).toFixed(4)])),
    groundSamples,
  };
}
