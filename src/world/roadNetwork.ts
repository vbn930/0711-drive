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

const BAY_EXTRA_WIDTH = 0.52;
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

export interface BarrierCollider {
  id: string;
  label: string;
  cx: number;
  cz: number;
  nx: number;
  nz: number;
  tx: number;
  tz: number;
  halfWidth: number;
  halfThickness: number;
  kind: 'gate' | 'boundary';
}

export interface SurfaceQuery {
  distanceToCenterline: number;
  allowedHalfWidth: number;
  curbLimit: number;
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

export interface CollisionResolution {
  x: number;
  z: number;
  collided: boolean;
  normalX: number;
  normalZ: number;
  barrierId: string | null;
}

function orientedBoxSignedDist(
  x: number,
  z: number,
  cx: number,
  cz: number,
  sinH: number,
  cosH: number,
  halfLen: number,
  halfWid: number
): { dist: number; nx: number; nz: number } {
  const sx = x - cx;
  const sz = z - cz;
  const lf = sx * sinH + sz * cosH;
  const lr = -sx * cosH + sz * sinH;
  const clampedF = Math.max(-halfLen, Math.min(halfLen, lf));
  const clampedR = Math.max(-halfWid, Math.min(halfWid, lr));
  const df = lf - clampedF;
  const dr = lr - clampedR;
  const outDist = Math.hypot(df, dr);

  let inF = 0;
  let inR = 0;
  let signed: number;

  if (outDist > 0) {
    signed = outDist;
    inF = -df / outDist;
    inR = -dr / outDist;
  } else {
    // Inside box: compute exact distance and inward normal of the nearest face
    const dFront = halfLen - lf;
    const dBack = halfLen + lf;
    const dRight = halfWid - lr;
    const dLeft = halfWid + lr;
    const minFace = Math.min(dFront, dBack, dRight, dLeft);
    signed = -minFace;
    if (minFace === dFront) {
      inF = -1;
      inR = 0;
    } else if (minFace === dBack) {
      inF = 1;
      inR = 0;
    } else if (minFace === dRight) {
      inF = 0;
      inR = -1;
    } else {
      inF = 0;
      inR = 1;
    }
  }

  return {
    dist: signed,
    nx: inF * sinH - inR * cosH,
    nz: inF * cosH + inR * sinH,
  };
}

export class RoadNetwork {
  readonly map: CampusMapData;
  readonly edges: RoadEdge[] = [];
  readonly barriers: BarrierCollider[] = [];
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

    // Build explicit barrier colliders (Allmandring gate + closed off-route branches)
    for (const bc of map.branchClosures) {
      const nLen = Math.hypot(bc.normal[0], bc.normal[1]) || 1;
      const nx = bc.normal[0] / nLen;
      const nz = bc.normal[1] / nLen;
      this.barriers.push({
        id: bc.id,
        label: bc.label,
        cx: bc.position[0],
        cz: bc.position[1],
        nx,
        nz,
        tx: -nz,
        tz: nx,
        halfWidth: bc.width * 0.5,
        halfThickness: bc.kind === 'gate' ? 1.15 : 0.85,
        kind: bc.kind,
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
   * Registers local verge parking bays on the parking side of the nearest road edge.
   * Each bay widens the playable curb by 0.52 m over a 6 m flat section with 6 m tapers
   * on both ends (18 m total), leaving the opposite side of the road untouched.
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

    const curbMargin = 1.35;
    let bayCurbExtra = 0;
    let baySurfaceSigned = Infinity;
    for (const bay of this.parkingBays) {
      const dx = x - bay.cx;
      const dz = z - bay.cz;
      const along = Math.abs(dx * bay.tx + dz * bay.tz);
      const out = dx * bay.ox + dz * bay.oz;
      if (out > 0 && along < BAY_FLAT_HALF + BAY_TAPER) {
        const t = 1 - Math.max(0, along - BAY_FLAT_HALF) / BAY_TAPER;
        bayCurbExtra = Math.max(bayCurbExtra, BAY_EXTRA_WIDTH * t);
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
      curbLimit: allowedHalfWidth + curbMargin + bayCurbExtra,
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
   * Computes exact signed distance outside the playable footprint (asphalt + 1.35 m curb/verge).
   * Negative or zero means inside playable footprint; positive means penetrating the outer roadside curb/barrier.
   */
  private playableFootprintSignedDist(x: number, z: number): { dist: number; nx: number; nz: number } {
    const curbMargin = 1.35;
    let bestDist = Infinity;
    let bestNx = 0;
    let bestNz = 0;

    // 1. All road edges
    for (let i = 0; i < this.edges.length; i++) {
      const e = this.edges[i];
      const vx = x - e.ax;
      const vz = z - e.az;
      const proj = Math.max(0, Math.min(e.length, vx * e.tx + vz * e.tz));
      const px = e.ax + e.tx * proj;
      const pz = e.az + e.tz * proj;
      const dx = x - px;
      const dz = z - pz;
      const d = Math.hypot(dx, dz);
      const signed = d - (e.halfWidth + curbMargin);
      if (signed < bestDist) {
        bestDist = signed;
        if (d > 1e-6) {
          // Normal points INWARD toward the road centerline
          bestNx = -dx / d;
          bestNz = -dz / d;
        } else {
          bestNx = 0;
          bestNz = 0;
        }
      }
    }

    // 2. Spawn pull-off bay (with exact inward normal both outside AND inside box)
    const pullBox = orientedBoxSignedDist(
      x,
      z,
      this.map.spawn.position[0],
      this.map.spawn.position[1],
      this.pullOffSin,
      this.pullOffCos,
      this.map.spawn.pullOffLength * 0.5 + 1.2,
      this.map.spawn.pullOffWidth * 0.5 + curbMargin
    );
    if (pullBox.dist < bestDist) {
      bestDist = pullBox.dist;
      bestNx = pullBox.nx;
      bestNz = pullBox.nz;
    }

    // 3. Allmandring turning apron circle
    const apron = this.map.spur.turningApron;
    const adx = x - apron.center[0];
    const adz = z - apron.center[1];
    const ad = Math.hypot(adx, adz);
    const apronSigned = ad - (apron.radius + curbMargin);
    if (apronSigned < bestDist) {
      bestDist = apronSigned;
      if (ad > 1e-6) {
        bestNx = -adx / ad;
        bestNz = -adz / ad;
      }
    }

    // 4. Local verge parking bays (flat + linear taper, parking side only)
    const slope = BAY_EXTRA_WIDTH / BAY_TAPER;
    const invSlopeLen = 1 / Math.hypot(1, slope);
    for (const bay of this.parkingBays) {
      const dx = x - bay.cx;
      const dz = z - bay.cz;
      const s = dx * bay.tx + dz * bay.tz;
      const r = dx * bay.ox + dz * bay.oz;
      if (r <= 0 || Math.abs(s) > BAY_FLAT_HALF + BAY_TAPER + 1.0) continue;
      const outer = bay.halfWidth + curbMargin + BAY_EXTRA_WIDTH;
      const dFlat = r - outer;
      const dPos = (r - outer + slope * (s - BAY_FLAT_HALF)) * invSlopeLen;
      const dNeg = (r - outer + slope * (-s - BAY_FLAT_HALF)) * invSlopeLen;
      let baySigned = dFlat;
      let bNx = -bay.ox;
      let bNz = -bay.oz;
      if (dPos >= baySigned && dPos >= dNeg) {
        baySigned = dPos;
        bNx = (-slope * bay.tx - bay.ox) * invSlopeLen;
        bNz = (-slope * bay.tz - bay.oz) * invSlopeLen;
      } else if (dNeg > baySigned) {
        baySigned = dNeg;
        bNx = (slope * bay.tx - bay.ox) * invSlopeLen;
        bNz = (slope * bay.tz - bay.oz) * invSlopeLen;
      }
      if (baySigned < bestDist) {
        bestDist = baySigned;
        bestNx = bNx;
        bestNz = bNz;
      }
    }

    return { dist: bestDist, nx: bestNx, nz: bestNz };
  }

  /**
   * Resolves vehicle bounding radius against explicit gate/branch barriers AND the continuous roadside curb boundary.
   * Guarantees the vehicle cannot tunnel past the Allmandring gate or escape the playable footprint.
   */
  resolveVehicleCollisions(x: number, z: number, vehicleRadius: number): CollisionResolution {
    let rx = x;
    let rz = z;
    let collided = false;
    let outNx = 0;
    let outNz = 0;
    let barrierId: string | null = null;

    // 1. Explicit gate & branch barriers (e.g., Allmandring motor_vehicle=no gate)
    for (const b of this.barriers) {
      const dx = rx - b.cx;
      const dz = rz - b.cz;
      const alongT = dx * b.tx + dz * b.tz;
      const alongN = dx * b.nx + dz * b.nz;

      if (Math.abs(alongT) <= b.halfWidth + vehicleRadius) {
        // For the Allmandring gate, enforce a strict one-sided half-space wall so the car can never cross behind the gate
        if (b.kind === 'gate') {
          const minAllowedN = b.halfThickness + vehicleRadius;
          if (alongN < minAllowedN) {
            const push = minAllowedN - alongN;
            rx += b.nx * push;
            rz += b.nz * push;
            collided = true;
            outNx = b.nx;
            outNz = b.nz;
            barrierId = b.id;
          }
        } else {
          // OBB resolution for closed branch boundaries
          const clampedT = Math.max(-b.halfWidth, Math.min(b.halfWidth, alongT));
          const clampedN = Math.max(-b.halfThickness, Math.min(b.halfThickness, alongN));
          const diffT = alongT - clampedT;
          const diffN = alongN - clampedN;
          const dist = Math.hypot(diffT, diffN);
          if (dist < vehicleRadius) {
            const push = vehicleRadius - dist;
            let pNx = b.nx;
            let pNz = b.nz;
            if (dist > 1e-5) {
              pNx = (diffT * b.tx + diffN * b.nx) / dist;
              pNz = (diffT * b.tz + diffN * b.nz) / dist;
            }
            rx += pNx * push;
            rz += pNz * push;
            collided = true;
            outNx = pNx;
            outNz = pNz;
            barrierId = b.id;
          }
        }
      }
    }

    // 2. Continuous roadside curb / hedge / boundary containment
    const bound = this.playableFootprintSignedDist(rx, rz);
    const penetration = bound.dist + vehicleRadius;
    if (penetration > 0) {
      rx += bound.nx * penetration;
      rz += bound.nz * penetration;
      collided = true;
      outNx = bound.nx;
      outNz = bound.nz;
      if (!barrierId) barrierId = 'roadside_curb';
    }

    return {
      x: rx,
      z: rz,
      collided,
      normalX: outNx,
      normalZ: outNz,
      barrierId,
    };
  }

  /**
   * Returns true if the given pose has safe usable clearance from all static barriers
   * (especially the Allmandring gate), so resetting here won't immediately re-collide on throttle.
   */
  hasBarrierClearance(
    x: number,
    z: number,
    heading: number,
    vehicleRadius: number,
    minForwardClearance = 6.5,
    minRadialClearance = 4.0
  ): boolean {
    const fx = Math.sin(heading);
    const fz = Math.cos(heading);

    for (const b of this.barriers) {
      const dx = x - b.cx;
      const dz = z - b.cz;
      const alongT = dx * b.tx + dz * b.tz;
      const alongN = dx * b.nx + dz * b.nz;
      const faceGap = alongN - b.halfThickness - vehicleRadius;

      if (Math.abs(alongT) <= b.halfWidth + vehicleRadius + 3.0) {
        if (b.kind === 'gate') {
          if (faceGap < minRadialClearance) return false;
          // If facing toward the gate, require extra usable forward re-acceleration room
          const facingTowardGate = -(fx * b.nx + fz * b.nz);
          if (facingTowardGate > 0.1 && faceGap < minForwardClearance) return false;
        } else {
          const absFaceGap = Math.abs(alongN) - b.halfThickness - vehicleRadius;
          if (absFaceGap < minRadialClearance) return false;
        }
      }

      // Also sample forward lookahead points along heading to ensure forward path is clear of barriers
      for (const d of [2.0, 4.0, minForwardClearance]) {
        const sx = x + fx * d;
        const sz = z + fz * d;
        const sdx = sx - b.cx;
        const sdz = sz - b.cz;
        const sT = sdx * b.tx + sdz * b.tz;
        const sN = sdx * b.nx + sdz * b.nz;
        if (Math.abs(sT) <= b.halfWidth + vehicleRadius) {
          if (b.kind === 'gate' && sN < b.halfThickness + vehicleRadius) return false;
          if (b.kind !== 'gate' && Math.abs(sN) < b.halfThickness + vehicleRadius) return false;
        }
      }
    }
    return true;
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
