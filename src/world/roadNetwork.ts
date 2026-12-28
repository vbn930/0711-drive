import type { RoadInfo } from '../contracts/drive.ts';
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

const BAY_SURFACE_EXTRA = 0.75;
const BAY_FLAT_HALF = 3.0;
const BAY_TAPER = 6.0;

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
  kind: 'loop' | 'spur';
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
  inPullOff: boolean;
  inTurningApron: boolean;
  nearestLandmark: { name: string; address: string; distance: number } | null;
}

export class RoadNetwork {
  readonly map: CampusMapData;
  readonly edges: RoadEdge[] = [];
  readonly landmarks: { name: string; address: string; x: number; z: number }[] = [];

  private readonly pullOffSin: number;
  private readonly pullOffCos: number;
  private parkingBays: TaperedParkingBay[] = [];

  constructor(map: CampusMapData) {
    this.map = map;
    this.pullOffSin = Math.sin(map.spawn.heading);
    this.pullOffCos = Math.cos(map.spawn.heading);

    // Build loop edges with road name per segment
    const pts = map.loop.points;
    for (const seg of map.loop.segments) {
      for (let i = seg.startIdx; i < seg.endIdx; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (len < 1e-4) continue;
        this.edges.push({
          ax: a[0],
          az: a[1],
          bx: b[0],
          bz: b[1],
          tx: dx / len,
          tz: dz / len,
          length: len,
          halfWidth: map.meta.mainRoadHalfWidth,
          roadName: seg.name,
          kind: 'loop',
        });
      }
    }

    // Build Allmandring spur edges
    const spurPts = map.spur.points;
    for (let i = 1; i < spurPts.length; i++) {
      const a = spurPts[i - 1];
      const b = spurPts[i];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      this.edges.push({
        ax: a[0],
        az: a[1],
        bx: b[0],
        bz: b[1],
        tx: dx / len,
        tz: dz / len,
        length: len,
        halfWidth: map.meta.spurRoadHalfWidth,
        roadName: map.spur.name,
        kind: 'spur',
      });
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

  /**
   * Computes signed distance to the nearest navigable surface (negative = inside asphalt,
   * positive = outside asphalt) and road metadata.
   */
  querySurface(x: number, z: number): SurfaceQuery {
    let bestSignedDist = Infinity;
    let bestEdge = this.edges[0];
    let bestNearestX = 0;
    let bestNearestZ = 0;
    let bestDistToCenter = Infinity;

    for (let i = 0; i < this.edges.length; i++) {
      const e = this.edges[i];
      const vx = x - e.ax;
      const vz = z - e.az;
      const proj = Math.max(0, Math.min(e.length, vx * e.tx + vz * e.tz));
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
    }

    // Check authored spawn pull-off bay (aligned box merged into Universitätsstraße)
    const sx = x - this.map.spawn.position[0];
    const sz = z - this.map.spawn.position[1];
    const localForward = sx * this.pullOffSin + sz * this.pullOffCos;
    const localRight = -sx * this.pullOffCos + sz * this.pullOffSin;
    const halfLen = this.map.spawn.pullOffLength * 0.5;
    const halfWid = this.map.spawn.pullOffWidth * 0.5;
    const dxBox = Math.max(0, Math.abs(localForward) - halfLen);
    const dzBox = Math.max(0, Math.abs(localRight) - halfWid);
    const pullOffDist = Math.hypot(dxBox, dzBox);
    const inPullOff = pullOffDist <= 0.001;

    // Check Allmandring turning apron circle before the gate
    const apron = this.map.spur.turningApron;
    const distToApronCenter = Math.hypot(x - apron.center[0], z - apron.center[1]);
    const apronSigned = distToApronCenter - apron.radius;
    const inTurningApron = apronSigned <= 0;

    // Effective allowed half-width / curb limit
    let allowedHalfWidth = bestEdge.halfWidth;
    let roadName = bestEdge.roadName;
    let nearestX = bestNearestX;
    let nearestZ = bestNearestZ;
    let distToCenter = bestDistToCenter;

    // If pull-off or turning apron gives more navigable room than the road centerline alone, use its boundary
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

    let baySurfaceSigned = Infinity;
    for (const bay of this.parkingBays) {
      const dx = x - bay.cx;
      const dz = z - bay.cz;
      const along = Math.abs(dx * bay.tx + dz * bay.tz);
      const out = dx * bay.ox + dz * bay.oz;
      if (out > 0 && along < BAY_FLAT_HALF + BAY_TAPER) {
        const t = 1 - Math.max(0, along - BAY_FLAT_HALF) / BAY_TAPER;
        baySurfaceSigned = Math.min(baySurfaceSigned, out - (bay.halfWidth + BAY_SURFACE_EXTRA * t));
      }
    }

    const effectiveSigned = Math.min(bestSignedDist, pullOffDist - 0.1, apronSigned, baySurfaceSigned);
    const isOnRoad = effectiveSigned <= 0.15;

    // Nearest landmark within 120 m
    let nearestLandmark: SurfaceQuery['nearestLandmark'] = null;
    let bestLmDist = 120;
    for (const lm of this.landmarks) {
      const d = Math.hypot(x - lm.x, z - lm.z);
      if (d < bestLmDist) {
        bestLmDist = d;
        nearestLandmark = { name: lm.name, address: lm.address, distance: Math.round(d) };
      }
    }

    return {
      distanceToCenterline: distToCenter,
      allowedHalfWidth,
      roadName,
      nearestX,
      nearestZ,
      tangentX: bestEdge.tx,
      tangentZ: bestEdge.tz,
      isOnRoad,
      inPullOff,
      inTurningApron,
      nearestLandmark,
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
}

/**
 * Road names, HUD landmarks and the road/terrain kind for off-road driving. No
 * collision: curbs, branch closures and the gate half-space are never consulted.
 * Pass the world-frame map (toWorldMap).
 */
export function createRoadInfo(map: CampusMapData): NetworkRoadInfo {
  const network = new RoadNetwork(map);
  return {
    network,
    isOnRoad: (x, z) => network.querySurface(x, z).isOnRoad,
    describe(x, z) {
      const surface = network.querySurface(x, z);
      const near = surface.isOnRoad ||
        surface.distanceToCenterline - surface.allowedHalfWidth <= ROAD_NAME_RANGE_M;
      return {
        roadName: near ? surface.roadName : 'Campus Vaihingen',
        nearestLandmark: surface.nearestLandmark,
      };
    },
  };
}
