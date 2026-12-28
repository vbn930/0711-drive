import type { CampusRoadsAsset } from '../contracts/app.ts';
import type { RoadInfo } from '../contracts/drive.ts';
import type { SurfaceKind } from '../contracts/world.ts';
import type { CampusMapData, Vec2 } from '../types/map.ts';

interface TaperedParkingBay {
  cx: number;
  cz: number;
  tx: number;
  tz: number;
  ox: number;
  oz: number;
  halfWidth: number;
}

interface ParkingPolygon {
  ring: readonly number[];
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

const BAY_SURFACE_EXTRA = 0.75;
const BAY_FLAT_HALF = 3.0;
const BAY_TAPER = 6.0;
const SURFACE_MARGIN_M = 0.15;
const PULL_OFF_MARGIN_M = 0.25; // matches v0.2: pullOffDist - 0.1 <= 0.15
const GRID_CELL_M = 20;
const GRID_OFFSET = 32768;
const GRID_STRIDE = 65536;

export interface RoadEdge {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  tx: number;
  tz: number;
  length: number;
  halfWidth: number;
  roadName: string;
  kind: 'loop' | 'spur' | 'campus';
  surface: 'road' | 'gravel';
}

export interface SurfaceQuery {
  distanceToCenterline: number;
  allowedHalfWidth: number;
  roadName: string;
  nearestX: number;
  nearestZ: number;
  tangentX: number;
  tangentZ: number;
  isOnRoad: boolean;
  surface: SurfaceKind;
  inPullOff: boolean;
  inTurningApron: boolean;
  nearestLandmark: { name: string; address: string; distance: number } | null;
}

function cellCoord(v: number): number {
  return Math.floor(v / GRID_CELL_M);
}

function cellKey(ix: number, iz: number): number {
  return (ix + GRID_OFFSET) * GRID_STRIDE + (iz + GRID_OFFSET);
}

function pointInFlatRing(x: number, z: number, ring: readonly number[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i];
    const zi = ring[i + 1];
    const xj = ring[j];
    const zj = ring[j + 1];
    if (zi > z !== zj > z && x < xi + ((xj - xi) * (z - zi)) / (zj - zi)) {
      inside = !inside;
    }
  }
  return inside;
}

export class RoadNetwork {
  readonly map: CampusMapData;
  readonly edges: RoadEdge[] = [];
  readonly landmarks: { name: string; address: string; x: number; z: number }[] = [];

  private readonly pullOffSin: number;
  private readonly pullOffCos: number;
  private readonly edgeGrid = new Map<number, RoadEdge[]>();
  private readonly parkingGrid = new Map<number, ParkingPolygon[]>();
  private maxEdgeHalfWidth = 0;
  private parkingBays: TaperedParkingBay[] = [];

  constructor(map: CampusMapData, campusRoads?: CampusRoadsAsset) {
    this.map = map;
    this.pullOffSin = Math.sin(map.spawn.heading);
    this.pullOffCos = Math.cos(map.spawn.heading);

    // Build loop edges with road name per segment
    const pts = map.loop.points;
    for (const seg of map.loop.segments) {
      for (let i = seg.startIdx; i < seg.endIdx; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        this.addEdge(a[0], a[1], b[0], b[1], map.meta.mainRoadHalfWidth, seg.name, 'loop', 'road');
      }
    }

    // Build Allmandring spur edges
    const spurPts = map.spur.points;
    for (let i = 1; i < spurPts.length; i++) {
      const a = spurPts[i - 1];
      const b = spurPts[i];
      this.addEdge(a[0], a[1], b[0], b[1], map.meta.spurRoadHalfWidth, map.spur.name, 'spur', 'road');
    }

    // Index full v0.3 campus roads & parking polygons when provided
    if (campusRoads) {
      for (const road of campusRoads.roads) {
        const rPts = road.points;
        if (rPts.length < 2) continue;
        const surface: 'road' | 'gravel' = road.surface === 'gravel' ? 'gravel' : 'road';
        const name = road.name?.trim() || (surface === 'gravel' ? 'Pfaffenwald Trail' : 'Campus Road');
        const segCount = road.closed ? rPts.length : rPts.length - 1;
        for (let i = 0; i < segCount; i++) {
          const a = rPts[i];
          const b = rPts[(i + 1) % rPts.length];
          this.addEdge(a[0], a[1], b[0], b[1], road.halfWidth, name, 'campus', surface);
        }
      }

      for (const ring of campusRoads.parkingAreas) {
        if (!ring || ring.length < 6) continue;
        let minX = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxZ = -Infinity;
        for (let i = 0; i < ring.length; i += 2) {
          const rx = ring[i];
          const rz = ring[i + 1];
          if (rx < minX) minX = rx;
          if (rx > maxX) maxX = rx;
          if (rz < minZ) minZ = rz;
          if (rz > maxZ) maxZ = rz;
        }
        if (!Number.isFinite(minX)) continue;
        const poly: ParkingPolygon = { ring, minX, minZ, maxX, maxZ };
        const ix0 = cellCoord(minX);
        const ix1 = cellCoord(maxX);
        const iz0 = cellCoord(minZ);
        const iz1 = cellCoord(maxZ);
        for (let ix = ix0; ix <= ix1; ix++) {
          for (let iz = iz0; iz <= iz1; iz++) {
            const key = cellKey(ix, iz);
            const bucket = this.parkingGrid.get(key);
            if (bucket) bucket.push(poly);
            else this.parkingGrid.set(key, [poly]);
          }
        }
      }
    }

    // Collect named landmarks for HUD proximity indicator
    for (const b of map.buildings) {
      if (b.landmarkKey && b.name) {
        this.landmarks.push({
          name: b.name,
          address: b.address,
          x: b.center[0],
          z: b.center[1],
        });
      }
    }
    if (map.anchors.transitFrontage) {
      this.landmarks.push({
        name: 'Universität S-Bahn & Bus',
        address: 'Universitätsstraße',
        x: map.anchors.transitFrontage.position[0],
        z: map.anchors.transitFrontage.position[1],
      });
    }
    if (map.anchors.northwestBend) {
      this.landmarks.push({
        name: 'Pfaffenwald',
        address: 'Pfaffenwaldring Nord',
        x: map.anchors.northwestBend.position[0],
        z: map.anchors.northwestBend.position[1],
      });
    }
  }

  private addEdge(
    ax: number,
    az: number,
    bx: number,
    bz: number,
    halfWidth: number,
    roadName: string,
    kind: RoadEdge['kind'],
    surface: 'road' | 'gravel',
  ): void {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) return;
    const edge: RoadEdge = {
      ax,
      az,
      bx,
      bz,
      tx: dx / len,
      tz: dz / len,
      length: len,
      halfWidth,
      roadName,
      kind,
      surface,
    };
    this.edges.push(edge);
    if (halfWidth > this.maxEdgeHalfWidth) this.maxEdgeHalfWidth = halfWidth;

    const pad = halfWidth + SURFACE_MARGIN_M;
    const ix0 = cellCoord(Math.min(ax, bx) - pad);
    const ix1 = cellCoord(Math.max(ax, bx) + pad);
    const iz0 = cellCoord(Math.min(az, bz) - pad);
    const iz1 = cellCoord(Math.max(az, bz) + pad);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const key = cellKey(ix, iz);
        const bucket = this.edgeGrid.get(key);
        if (bucket) bucket.push(edge);
        else this.edgeGrid.set(key, [edge]);
      }
    }
  }

  /**
   * Registers verge parking bays on the parking side of the nearest road edge.
   * Each bay widens the road surface by 0.75 m over a 6 m flat section with 6 m
   * tapers on both ends (18 m total), leaving the opposite side untouched.
   */
  setParkingBays(poses: readonly { x: number; z: number }[]): void {
    this.parkingBays = [];
    for (const p of poses) {
      let bestDist = Infinity;
      let bestEdge: RoadEdge | null = null;
      let bestPx = 0;
      let bestPz = 0;
      for (const e of this.edges) {
        if (e.surface !== 'road') continue;
        const vx = p.x - e.ax;
        const vz = p.z - e.az;
        const proj = Math.max(0, Math.min(e.length, vx * e.tx + vz * e.tz));
        const px = e.ax + e.tx * proj;
        const pz = e.az + e.tz * proj;
        const dist = Math.hypot(p.x - px, p.z - pz);
        if (dist < bestDist) {
          bestDist = dist;
          bestEdge = e;
          bestPx = px;
          bestPz = pz;
        }
      }
      if (!bestEdge || bestDist < 1e-4) continue;
      this.parkingBays.push({
        cx: bestPx,
        cz: bestPz,
        tx: bestEdge.tx,
        tz: bestEdge.tz,
        ox: (p.x - bestPx) / bestDist,
        oz: (p.z - bestPz) / bestDist,
        halfWidth: bestEdge.halfWidth,
      });
    }
  }

  private pullOffDistance(x: number, z: number): number {
    const sx = x - this.map.spawn.position[0];
    const sz = z - this.map.spawn.position[1];
    const localForward = sx * this.pullOffSin + sz * this.pullOffCos;
    const localRight = -sx * this.pullOffCos + sz * this.pullOffSin;
    const halfLen = this.map.spawn.pullOffLength * 0.5;
    const halfWid = this.map.spawn.pullOffWidth * 0.5;
    const dxBox = Math.max(0, Math.abs(localForward) - halfLen);
    const dzBox = Math.max(0, Math.abs(localRight) - halfWid);
    return Math.hypot(dxBox, dzBox);
  }

  private isInParkingPolygon(x: number, z: number): boolean {
    if (this.parkingGrid.size === 0) return false;
    const bucket = this.parkingGrid.get(cellKey(cellCoord(x), cellCoord(z)));
    if (!bucket) return false;
    for (let i = 0; i < bucket.length; i++) {
      const poly = bucket[i];
      if (x < poly.minX || x > poly.maxX || z < poly.minZ || z > poly.maxZ) continue;
      if (pointInFlatRing(x, z, poly.ring)) return true;
    }
    return false;
  }

  private isInVergeBay(x: number, z: number): boolean {
    for (let i = 0; i < this.parkingBays.length; i++) {
      const bay = this.parkingBays[i];
      const dx = x - bay.cx;
      const dz = z - bay.cz;
      const along = Math.abs(dx * bay.tx + dz * bay.tz);
      const out = dx * bay.ox + dz * bay.oz;
      if (out > 0 && along < BAY_FLAT_HALF + BAY_TAPER) {
        const t = 1 - Math.max(0, along - BAY_FLAT_HALF) / BAY_TAPER;
        if (out - (bay.halfWidth + BAY_SURFACE_EXTRA * t) <= SURFACE_MARGIN_M) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Allocation-free O(1) spatial-grid surface classifier.
   * Priority: 'road' > 'parking' > 'gravel' > 'terrain'.
   */
  surfaceAt(x: number, z: number): SurfaceKind {
    const bucket = this.edgeGrid.get(cellKey(cellCoord(x), cellCoord(z)));
    let onGravel = false;
    if (bucket) {
      for (let i = 0; i < bucket.length; i++) {
        const e = bucket[i];
        const vx = x - e.ax;
        const vz = z - e.az;
        let proj = vx * e.tx + vz * e.tz;
        if (proj < 0) proj = 0;
        else if (proj > e.length) proj = e.length;
        const dx = x - (e.ax + e.tx * proj);
        const dz = z - (e.az + e.tz * proj);
        const reach = e.halfWidth + SURFACE_MARGIN_M;
        if (dx * dx + dz * dz <= reach * reach) {
          if (e.surface === 'road') return 'road';
          onGravel = true;
        }
      }
    }

    if (this.pullOffDistance(x, z) <= PULL_OFF_MARGIN_M) return 'road';

    const apron = this.map.spur.turningApron;
    const adx = x - apron.center[0];
    const adz = z - apron.center[1];
    const apronReach = apron.radius + SURFACE_MARGIN_M;
    if (adx * adx + adz * adz <= apronReach * apronReach) return 'road';

    if (this.isInVergeBay(x, z)) return 'road';

    if (this.isInParkingPolygon(x, z)) return 'parking';

    return onGravel ? 'gravel' : 'terrain';
  }

  private nearestLandmark(x: number, z: number): SurfaceQuery['nearestLandmark'] {
    let best: SurfaceQuery['nearestLandmark'] = null;
    let bestLmDist = 120;
    for (let i = 0; i < this.landmarks.length; i++) {
      const lm = this.landmarks[i];
      const d = Math.hypot(x - lm.x, z - lm.z);
      if (d < bestLmDist) {
        bestLmDist = d;
        best = { name: lm.name, address: lm.address, distance: Math.round(d) };
      }
    }
    return best;
  }

  /**
   * Fast HUD metadata lookup bounded by ROAD_NAME_RANGE_M via the spatial grid.
   */
  describeNear(x: number, z: number, rangeM = ROAD_NAME_RANGE_M): {
    roadName: string;
    nearestLandmark: { name: string; address: string; distance: number } | null;
  } {
    const landmark = this.nearestLandmark(x, z);
    const ix0 = cellCoord(x);
    const iz0 = cellCoord(z);
    const cellRadius = Math.ceil((rangeM + this.maxEdgeHalfWidth + SURFACE_MARGIN_M) / GRID_CELL_M);

    let bestSigned = Infinity;
    let bestRoadName: string | null = null;
    let bestIsPavedHit = false;

    for (let dx = -cellRadius; dx <= cellRadius; dx++) {
      for (let dz = -cellRadius; dz <= cellRadius; dz++) {
        const bucket = this.edgeGrid.get(cellKey(ix0 + dx, iz0 + dz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const e = bucket[i];
          const vx = x - e.ax;
          const vz = z - e.az;
          let proj = vx * e.tx + vz * e.tz;
          if (proj < 0) proj = 0;
          else if (proj > e.length) proj = e.length;
          const dist = Math.hypot(x - (e.ax + e.tx * proj), z - (e.az + e.tz * proj));
          const signed = dist - e.halfWidth;
          const isPavedHit = e.surface === 'road' && signed <= SURFACE_MARGIN_M;
          if (isPavedHit && !bestIsPavedHit) {
            bestIsPavedHit = true;
            bestSigned = signed;
            bestRoadName = e.roadName;
          } else if (isPavedHit === bestIsPavedHit && signed < bestSigned) {
            bestSigned = signed;
            bestRoadName = e.roadName;
          }
        }
      }
    }

    const pullOffDist = this.pullOffDistance(x, z);
    if (pullOffDist <= PULL_OFF_MARGIN_M || pullOffDist < bestSigned) {
      bestSigned = Math.min(bestSigned, pullOffDist - 0.1);
      bestRoadName = 'Universitätsstraße';
    }

    const apron = this.map.spur.turningApron;
    const apronSigned = Math.hypot(x - apron.center[0], z - apron.center[1]) - apron.radius;
    if (apronSigned <= 0 || apronSigned < bestSigned) {
      bestSigned = Math.min(bestSigned, apronSigned);
      bestRoadName = 'Allmandring';
    }

    if (bestRoadName !== null && bestSigned <= rangeM) {
      return { roadName: bestRoadName, nearestLandmark: landmark };
    }

    if (this.isInParkingPolygon(x, z)) {
      return { roadName: 'Campus Parking', nearestLandmark: landmark };
    }

    return { roadName: 'Campus Vaihingen', nearestLandmark: landmark };
  }

  /**
   * Computes signed distance to the nearest navigable surface (negative = inside road,
   * positive = outside) and road metadata. Uses the spatial grid first and falls back
   * to a full scan only when queried far from every indexed road.
   */
  querySurface(x: number, z: number): SurfaceQuery {
    let bestSignedDist = Infinity;
    let bestEdge = this.edges[0];
    let bestNearestX = 0;
    let bestNearestZ = 0;
    let bestDistToCenter = Infinity;

    const consider = (e: RoadEdge) => {
      const vx = x - e.ax;
      const vz = z - e.az;
      let proj = vx * e.tx + vz * e.tz;
      if (proj < 0) proj = 0;
      else if (proj > e.length) proj = e.length;
      const px = e.ax + e.tx * proj;
      const pz = e.az + e.tz * proj;
      const dist = Math.hypot(x - px, z - pz);
      const signed = dist - e.halfWidth;
      if (signed < bestSignedDist) {
        bestSignedDist = signed;
        bestEdge = e;
        bestNearestX = px;
        bestNearestZ = pz;
        bestDistToCenter = dist;
      }
    };

    const ix0 = cellCoord(x);
    const iz0 = cellCoord(z);
    const searchRadiusM = ROAD_NAME_RANGE_M;
    const cellRadius = Math.ceil((searchRadiusM + this.maxEdgeHalfWidth + SURFACE_MARGIN_M) / GRID_CELL_M);
    for (let dx = -cellRadius; dx <= cellRadius; dx++) {
      for (let dz = -cellRadius; dz <= cellRadius; dz++) {
        const bucket = this.edgeGrid.get(cellKey(ix0 + dx, iz0 + dz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) consider(bucket[i]);
      }
    }

    // If nothing within guaranteed local radius, fall back to full edge scan for exact global nearest.
    if (bestSignedDist > searchRadiusM) {
      for (let i = 0; i < this.edges.length; i++) consider(this.edges[i]);
    }

    const pullOffDist = this.pullOffDistance(x, z);
    const inPullOff = pullOffDist <= 0.001;

    const apron = this.map.spur.turningApron;
    const distToApronCenter = Math.hypot(x - apron.center[0], z - apron.center[1]);
    const apronSigned = distToApronCenter - apron.radius;
    const inTurningApron = apronSigned <= 0;

    let allowedHalfWidth = bestEdge.halfWidth;
    let roadName = bestEdge.roadName;
    let nearestX = bestNearestX;
    let nearestZ = bestNearestZ;
    let distToCenter = bestDistToCenter;

    if (inPullOff || pullOffDist < bestSignedDist) {
      roadName = 'Universitätsstraße';
    }
    if (inTurningApron || apronSigned < bestSignedDist) {
      roadName = 'Allmandring';
      if (apronSigned < bestSignedDist) {
        nearestX = apron.center[0];
        nearestZ = apron.center[1];
        distToCenter = distToApronCenter;
        allowedHalfWidth = apron.radius;
      }
    }

    const surface = this.surfaceAt(x, z);
    const isOnRoad = surface === 'road' || surface === 'parking';

    return {
      distanceToCenterline: distToCenter,
      allowedHalfWidth,
      roadName,
      nearestX,
      nearestZ,
      tangentX: bestEdge.tx,
      tangentZ: bestEdge.tz,
      isOnRoad,
      surface,
      inPullOff,
      inTurningApron,
      nearestLandmark: this.nearestLandmark(x, z),
    };
  }

  /**
   * Utility for route-continuity tests: measures total closed loop length from edges.
   */
  getLoopLength(): number {
    return this.edges
      .filter((e) => e.kind === 'loop')
      .reduce((sum, e) => sum + e.length, 0);
  }

  getSpurLength(): number {
    return this.edges
      .filter((e) => e.kind === 'spur')
      .reduce((sum, e) => sum + e.length, 0);
  }

  getLoopPolyline(): Vec2[] {
    return this.map.loop.points;
  }

  getSpurPolyline(): Vec2[] {
    return this.map.spur.points;
  }
}

/** Beyond this distance from the tarmac the HUD names the campus, not the nearest road. */
const ROAD_NAME_RANGE_M = 25;

export interface NetworkRoadInfo extends RoadInfo {
  readonly network: RoadNetwork;
  surfaceAt(x: number, z: number): SurfaceKind;
}

/**
 * Road names, HUD landmarks and the road/parking/gravel/terrain surface classifier.
 * No collision: curbs, branch closures and the gate half-space are never consulted.
 * Pass the world-frame map (toWorldMap) and optional v0.3 CampusRoadsAsset.
 */
export function createRoadInfo(map: CampusMapData, campusRoads?: CampusRoadsAsset): NetworkRoadInfo {
  const network = new RoadNetwork(map, campusRoads);
  return {
    network,
    surfaceAt: (x, z) => network.surfaceAt(x, z),
    isOnRoad: (x, z) => {
      const s = network.surfaceAt(x, z);
      return s === 'road' || s === 'parking';
    },
    describe: (x, z) => network.describeNear(x, z, ROAD_NAME_RANGE_M),
  };
}
