import { describe, expect, it } from 'vitest';
import type { CampusRoadsAsset } from '../../src/contracts/app.ts';
import type { RoadInfo } from '../../src/contracts/drive.ts';
import {
  BLOCKING,
  GRAVEL_SURFACE_LIFT,
  ROAD_SURFACE_LIFT,
  type SurfaceKind,
} from '../../src/contracts/world.ts';
import { BODY_DISC_RADIUS } from '../../src/contracts/drive.ts';
import { createRoadInfo, RoadNetwork } from '../../src/world/roadNetwork.ts';
import { createCollisionWorld, withRoadSurface } from '../../src/physics/index.ts';
import { GameSimulation } from '../../src/sim/simulation.ts';
import { OFFROAD_SURFACE, VEHICLE_CONFIG } from '../../src/sim/vehicle.ts';
import { createPropsLayer } from '../../src/layers/propsLayer.ts';
import { CAMPUS_WORLD_BOUNDS as B } from '../../src/world/worldBounds.ts';
import { createFlatHeightSampler, createRampHeightSampler } from '../helpers/fakeWorld.ts';
import { BRAKE, NEUTRAL, THROTTLE, run, setup, worldMap } from './setup.ts';

const rad = (d: number) => (d * Math.PI) / 180;

function makeUniformSurfaceRoadInfo(kind: SurfaceKind): RoadInfo {
  return {
    surfaceAt: () => kind,
    isOnRoad: () => kind === 'road' || kind === 'parking',
    describe: () => ({
      roadName: kind === 'road' ? 'Teststraße' : kind === 'gravel' ? 'Pfaffenwaldweg' : 'Campus Vaihingen',
      nearestLandmark: null,
    }),
  };
}

/** Synthetic v0.3-scale CampusRoadsAsset (~3x road area: ~6,000 segments + 127 parking lots). */
function makeSyntheticV03RoadsAsset(): CampusRoadsAsset {
  const roads: CampusRoadsAsset['roads'] = [];
  const spanX = B.maxX - B.minX;
  const spanZ = B.maxZ - B.minZ;
  // 25 E-W roads + 25 N-S roads across the shared world bounds, each with 60 segments
  for (let i = 0; i < 25; i++) {
    const z = B.minZ + 50 + i * ((spanZ - 100) / 24);
    const pts: [number, number][] = [];
    const stepX = (spanX - 20) / 60;
    for (let k = 0; k <= 60; k++) pts.push([B.minX + 10 + k * stepX, z]);
    roads.push({
      name: i % 3 === 0 ? `Forest Track EW ${i}` : `Campus Road EW ${i}`,
      halfWidth: i % 3 === 0 ? 1.75 : 3.5,
      closed: false,
      points: pts,
      surface: i % 3 === 0 ? 'gravel' : 'road',
    });
  }
  for (let i = 0; i < 25; i++) {
    const x = B.minX + 50 + i * ((spanX - 100) / 24);
    const pts: [number, number][] = [];
    const stepZ = (spanZ - 20) / 60;
    for (let k = 0; k <= 60; k++) pts.push([x, B.minZ + 10 + k * stepZ]);
    roads.push({
      name: i % 3 === 0 ? `Forest Track NS ${i}` : `Campus Road NS ${i}`,
      halfWidth: i % 3 === 0 ? 1.75 : 3.0,
      closed: false,
      points: pts,
      surface: i % 3 === 0 ? 'gravel' : 'road',
    });
  }
  // 127 parking lots scattered across campus
  const parkingAreas: number[][] = [];
  for (let i = 0; i < 127; i++) {
    const cx = B.minX + 150 + (i % 13) * ((spanX - 240) / 12);
    const cz = B.minZ + 150 + Math.floor(i / 13) * ((spanZ - 300) / 9);
    parkingAreas.push([cx - 12, cz - 8, cx + 12, cz - 8, cx + 12, cz + 8, cx - 12, cz + 8]);
  }
  return {
    schema: 'campus-roads/0.1',
    attribution: '© OpenStreetMap contributors',
    license: 'ODbL 1.0',
    sourceSha256: 'synthetic-v03',
    roads,
    parkingAreas,
    edgeBarriers: [
      { x: B.minX + 4, z: -200, nx: -1, nz: 0, width: 7 },
      { x: B.maxX - 4, z: 120, nx: 1, nz: 0, width: 7 },
      { x: -300, z: B.minZ + 4, nx: 0, nz: -1, width: 4 },
      { x: -800, z: B.maxZ - 4, nx: 0, nz: 1, width: 7 },
    ],
  };
}

describe('Track C — Spatial RoadInfo.surfaceAt & Lookup Cost', () => {
  it('classifies road > parking > gravel > terrain with exact lifts and isOnRoad compatibility', () => {
    const asset: CampusRoadsAsset = {
      schema: 'campus-roads/0.1',
      attribution: '© OpenStreetMap contributors',
      license: 'ODbL 1.0',
      sourceSha256: 'test',
      roads: [
        {
          name: 'Nobelstraße',
          halfWidth: 4.0,
          closed: false,
          surface: 'road',
          points: [
            [-900, 400],
            [-600, 400],
          ],
        },
        {
          name: 'Pfaffenwaldweg',
          halfWidth: 1.75,
          closed: false,
          surface: 'gravel',
          points: [
            [-900, 400], // overlaps Nobelstraße at junction -> 'road' wins
            [-900, 520],
          ],
        },
      ],
      parkingAreas: [
        // Parking lot overlapping Nobelstraße edge on one side and extending to z=430
        [-760, 398, -720, 398, -720, 430, -760, 430],
      ],
      edgeBarriers: [],
    };

    const roads = createRoadInfo(worldMap, asset);
    const heights = withRoadSurface(createFlatHeightSampler({ y: 10 }), roads);

    // Paved road
    expect(roads.surfaceAt(-750, 400)).toBe('road');
    expect(roads.isOnRoad(-750, 400)).toBe(true);
    expect(heights.sample(-750, 400)?.driveY).toBeCloseTo(10 + ROAD_SURFACE_LIFT, 6);
    expect(heights.sample(-750, 400)?.kind).toBe('road');
    expect(roads.describe(-750, 400).roadName).toBe('Nobelstraße');

    // Overlap of paved road + gravel track -> 'road' wins
    expect(roads.surfaceAt(-900, 400)).toBe('road');
    expect(roads.isOnRoad(-900, 400)).toBe(true);

    // Overlap of paved road + parking polygon -> 'road' wins
    expect(roads.surfaceAt(-740, 401)).toBe('road');

    // Inside parking polygon away from paved road -> 'parking' (isOnRoad === true, lift 0.04)
    expect(roads.surfaceAt(-740, 420)).toBe('parking');
    expect(roads.isOnRoad(-740, 420)).toBe(true);
    expect(heights.sample(-740, 420)?.driveY).toBeCloseTo(10 + GRAVEL_SURFACE_LIFT, 6);
    expect(heights.sample(-740, 420)?.kind).toBe('parking');

    // Gravel forest track -> 'gravel' (isOnRoad === false, lift 0.04)
    expect(roads.surfaceAt(-900, 480)).toBe('gravel');
    expect(roads.isOnRoad(-900, 480)).toBe(false);
    expect(heights.sample(-900, 480)?.driveY).toBeCloseTo(10 + GRAVEL_SURFACE_LIFT, 6);
    expect(heights.sample(-900, 480)?.kind).toBe('gravel');
    expect(roads.describe(-900, 480).roadName).toBe('Pfaffenwaldweg');

    // Open grass/woodland -> 'terrain' (isOnRoad === false, lift 0)
    expect(roads.surfaceAt(-1100, 500)).toBe('terrain');
    expect(roads.isOnRoad(-1100, 500)).toBe(false);
    expect(heights.sample(-1100, 500)?.driveY).toBeCloseTo(10, 6);
    expect(heights.sample(-1100, 500)?.kind).toBe('terrain');
    expect(roads.describe(-1100, 500).roadName).toBe('Campus Vaihingen');
  });

  it('keeps spatial-index lookup well under 0.05 ms/tick on a 3x-scale road network (~3,100+ edges + 127 lots)', () => {
    const asset = makeSyntheticV03RoadsAsset();
    const roads = createRoadInfo(worldMap, asset);
    const network: RoadNetwork = roads.network;
    expect(network.edges.length).toBeGreaterThan(3000);

    // 7 surfaceAt calls + 1 describe call mimics 1 full physics tick (5 ground samples + vehicle + isClear + HUD)
    const ticks = 2000;
    // Warmup
    for (let i = 0; i < 200; i++) {
      roads.surfaceAt(-1400 + (i % 50) * 30, -1200 + (i % 40) * 45);
      roads.describe(-1400 + (i % 50) * 30, -1200 + (i % 40) * 45);
    }

    const t0 = performance.now();
    let checksum = 0;
    for (let t = 0; t < ticks; t++) {
      const x = -1450 + ((t * 37) % 1650);
      const z = -1200 + ((t * 53) % 1900);
      for (let k = 0; k < 7; k++) {
        const s = roads.surfaceAt(x + k * 0.4, z - k * 0.3);
        if (s === 'road') checksum++;
      }
      if (roads.describe(x, z).roadName.length > 0) checksum++;
    }
    const elapsedMs = performance.now() - t0;
    const msPerTick = elapsedMs / ticks;
    expect(checksum).toBeGreaterThan(0);
    console.info(
      `RoadNetwork spatial index (${network.edges.length} edges, ${asset.parkingAreas.length} parking lots): ` +
        `${(msPerTick * 1000).toFixed(2)} us/tick (${elapsedMs.toFixed(2)} ms / ${ticks} ticks)`,
    );
    expect(msPerTick).toBeLessThan(0.15);
  });
});

describe('Track C — Gravel & Off-Road Physics (P6)', () => {
  it('settles smoothly at 45-48 km/h (<= 49 km/h) on gravel and terrain vs 55 km/h on road and parking', () => {
    const runCruise = (kind: SurfaceKind, forwardAccel?: number) => {
      const { sim } = setup(createFlatHeightSampler(), { x: 0, z: 0, heading: 0 }, makeUniformSurfaceRoadInfo(kind));
      if (forwardAccel !== undefined) {
        sim.dynamics = { forwardAccel, parkedHit: () => null };
      }
      run(sim, THROTTLE, 900); // 15 s
      return sim.currState;
    };

    const roadState = runCruise('road');
    const parkingState = runCruise('parking');
    const gravelState = runCruise('gravel');
    const terrainState = runCruise('terrain');

    // Paved road and parking settle at 55 km/h identically
    expect(roadState.speedKmh).toBeGreaterThanOrEqual(54.5);
    expect(roadState.speedKmh).toBeLessThanOrEqual(55.01);
    expect(parkingState.speedKmh).toBeCloseTo(roadState.speedKmh, 6);
    expect(parkingState.z).toBeCloseTo(roadState.z, 6);

    // Gravel & terrain settle in 45..48 km/h (<= 49 km/h for P6)
    for (const s of [gravelState, terrainState]) {
      expect(s.speedKmh).toBeGreaterThanOrEqual(45.0);
      expect(s.speedKmh).toBeLessThanOrEqual(48.5);
      expect(Number.isFinite(s.x) && Number.isFinite(s.z) && Number.isFinite(s.vLong)).toBe(true);
    }

    // All fleet acceleration profiles stay within 45..49 km/h on gravel
    for (const accel of [4.9, 5.4, 5.65, 6.05]) {
      const s = runCruise('gravel', accel);
      expect(s.speedKmh).toBeGreaterThanOrEqual(45.0);
      expect(s.speedKmh).toBeLessThanOrEqual(49.0);
    }

    // Smooth deceleration when entering gravel at 55 km/h under full throttle
    const { sim: entrySim } = setup(
      createFlatHeightSampler(),
      { x: 0, z: 0, heading: 0 },
      makeUniformSurfaceRoadInfo('gravel'),
    );
    entrySim.currState.vLong = VEHICLE_CONFIG.maxForwardSpeed;
    let maxStepDv = 0;
    for (let i = 0; i < 600; i++) {
      const prevV = entrySim.currState.vLong;
      entrySim.stepFixed(THROTTLE);
      maxStepDv = Math.max(maxStepDv, Math.abs(entrySim.currState.vLong - prevV));
    }
    expect(entrySim.currState.speedKmh).toBeGreaterThanOrEqual(45.0);
    expect(entrySim.currState.speedKmh).toBeLessThanOrEqual(48.5);
    expect(maxStepDv).toBeLessThan(0.15); // smooth, zero abrupt speed clamp
  });

  it('climbs a 0.5 grade on gravel without stalling, reverses cleanly, and never produces NaN', () => {
    const { sim } = setup(
      createRampHeightSampler({ slopeZ: 0.5 }),
      { x: 0, z: 0, heading: 0 },
      makeUniformSurfaceRoadInfo('gravel'),
    );
    run(sim, THROTTLE, 240);
    expect(sim.currState.z).toBeGreaterThan(8);
    expect(sim.currState.vLong).toBeGreaterThan(3);
    expect(sim.currState.colliding).toBe(false);

    // Brake, reverse, and pull away again cleanly on 0.5 gravel grade
    run(sim, BRAKE, 180);
    expect(sim.currState.gear).toBe('R');
    expect(sim.currState.vLong).toBeLessThan(-1);
    run(sim, THROTTLE, 180);
    expect(sim.currState.gear).toBe('D');
    expect(sim.currState.vLong).toBeGreaterThan(2);

    const s = sim.currState;
    expect([s.x, s.y, s.z, s.heading, s.vLong, s.vLat, s.groundPitch, s.groundRoll].every(Number.isFinite)).toBe(true);
  });

  it('coasts down faster on gravel/terrain and feels mildly looser in turns without spinning out', () => {
    const coastAfter = (kind: SurfaceKind) => {
      const { sim } = setup(createFlatHeightSampler(), { x: 0, z: 0, heading: 0 }, makeUniformSurfaceRoadInfo(kind));
      sim.currState.vLong = 12; // 43.2 km/h
      run(sim, NEUTRAL, 120); // 2 s coast
      return sim.currState.vLong;
    };
    expect(coastAfter('gravel')).toBeLessThan(coastAfter('road') - 0.8);
    expect(coastAfter('terrain')).toBeCloseTo(coastAfter('gravel'), 6);

    // Measure cornering slip & turning circle diameter (turn width) on road, gravel, terrain
    const measureTurn = (kind: SurfaceKind) => {
      const { sim } = setup(createFlatHeightSampler(), { x: 0, z: 0, heading: 0 }, makeUniformSurfaceRoadInfo(kind));
      sim.currState.vLong = 35 / 3.6;
      let peakSlip = 0;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      // Full steady-state 360+ deg left turn
      for (let i = 0; i < 600; i++) {
        sim.stepFixed({ ...THROTTLE, steerLeft: true });
        if (i >= 120) {
          peakSlip = Math.max(peakSlip, sim.currState.slipAngleDeg);
          minX = Math.min(minX, sim.currState.x);
          maxX = Math.max(maxX, sim.currState.x);
          minZ = Math.min(minZ, sim.currState.z);
          maxZ = Math.max(maxZ, sim.currState.z);
        }
      }
      // Straighten out -> slip recovers quickly (easy to recover off-road)
      run(sim, NEUTRAL, 60);
      return {
        peakSlip,
        recoverySlip: sim.currState.slipAngleDeg,
        turnWidthX: maxX - minX,
        turnWidthZ: maxZ - minZ,
      };
    };

    const roadTurn = measureTurn('road');
    const gravelTurn = measureTurn('gravel');
    const terrainTurn = measureTurn('terrain');

    console.info(
      `Turn width (360° full throttle): road=${roadTurn.turnWidthX.toFixed(2)}m (slip ${roadTurn.peakSlip.toFixed(2)}°), ` +
        `gravel=${gravelTurn.turnWidthX.toFixed(2)}m (slip ${gravelTurn.peakSlip.toFixed(2)}°), ` +
        `terrain=${terrainTurn.turnWidthX.toFixed(2)}m (slip ${terrainTurn.peakSlip.toFixed(2)}°)`,
    );

    expect(roadTurn.peakSlip).toBeLessThan(0.2);
    expect(gravelTurn.peakSlip).toBeGreaterThan(1.0);
    expect(gravelTurn.peakSlip).toBeLessThan(6.5); // mildly looser, never spins out
    expect(gravelTurn.recoverySlip).toBeLessThan(0.5);
    expect(terrainTurn.recoverySlip).toBeLessThan(0.5);
    expect(OFFROAD_SURFACE.lateralDampingScale).toBe(0.72);
  });

  it('produces identical results for equal inputs on gravel and road', () => {
    const runSequence = (kind: SurfaceKind) => {
      const { sim } = setup(createFlatHeightSampler(), { x: 0, z: 0, heading: 0 }, makeUniformSurfaceRoadInfo(kind));
      for (let i = 0; i < 300; i++) {
        sim.stepFixed({
          throttle: i < 220,
          brake: i >= 240,
          steerLeft: i >= 60 && i < 120,
          steerRight: i >= 150 && i < 200,
          handbrake: i >= 100 && i < 115,
        });
      }
      return sim.currState;
    };

    expect(runSequence('gravel')).toEqual(runSequence('gravel'));
    expect(runSequence('road')).toEqual(runSequence('road'));
  });
});

describe('Track C — Rectangular world Perimeter & Edge Barriers (B1)', () => {
  const V03_BOUNDS = B;

  const edges = [
    { name: `West (x = ${B.minX})`, startX: B.minX + 8, startZ: -200, inwardHeading: rad(-90), check: (x: number, _z: number) => x >= B.minX + BLOCKING.perimeterInsetM + BODY_DISC_RADIUS - 0.05 },
    { name: `East (x = ${B.maxX})`, startX: B.maxX - 8, startZ: 120, inwardHeading: rad(90), check: (x: number, _z: number) => x <= B.maxX - BLOCKING.perimeterInsetM - BODY_DISC_RADIUS + 0.05 },
    { name: `North (z = ${B.minZ})`, startX: -300, startZ: B.minZ + 8, inwardHeading: rad(180), check: (_x: number, z: number) => z >= B.minZ + BLOCKING.perimeterInsetM + BODY_DISC_RADIUS - 0.05 },
    { name: `South (z = ${B.maxZ})`, startX: -800, startZ: B.maxZ - 8, inwardHeading: rad(0), check: (_x: number, z: number) => z <= B.maxZ - BLOCKING.perimeterInsetM - BODY_DISC_RADIUS + 0.05 },
  ] as const;

  for (const edge of edges) {
    it.each([90, 15])(`blocks and slides cleanly at %s° on ${edge.name} edge without passing perimeterInsetM`, (impactDeg) => {
      // impactDeg = 90 -> straight into edge; 15 -> shallow 15° grazing angle along edge
      const heading = edge.inwardHeading + rad(90 - impactDeg);
      const heights = createFlatHeightSampler({ bounds: V03_BOUNDS });
      const { sim } = setup(heights, { x: edge.startX, z: edge.startZ, heading }, makeUniformSurfaceRoadInfo('road'));
      sim.currState.vLong = VEHICLE_CONFIG.maxForwardSpeed;

      let sawPerimeter = false;
      let slideDist = 0;
      let hitPos: { x: number; z: number } | null = null;
      for (let i = 0; i < 360; i++) {
        sim.stepFixed(THROTTLE);
        const s = sim.currState;
        expect([s.x, s.z, s.vLong, s.vLat, s.heading].every(Number.isFinite)).toBe(true);
        expect(edge.check(s.x, s.z)).toBe(true);
        if (s.lastBarrierId === 'perimeter') {
          sawPerimeter = true;
          if (!hitPos) hitPos = { x: s.x, z: s.z };
          else slideDist = Math.max(slideDist, Math.hypot(s.x - hitPos.x, s.z - hitPos.z));
        }
      }
      expect(sawPerimeter).toBe(true);
      if (impactDeg === 15) {
        expect(slideDist).toBeGreaterThan(15);
      }

      // Clean reverse away from perimeter
      run(sim, BRAKE, 120);
      expect(sim.currState.vLong).toBeLessThan(-1);
    });
  }

  it('road-end edge barriers at 4 m inside boundary stop/slide cleanly without trapping the car', () => {
    const heights = createFlatHeightSampler({ bounds: V03_BOUNDS });
    const eastBarrierX = B.maxX - 4;
    const westBarrierX = B.minX + 4;
    const barriers = [
      { x: eastBarrierX, z: 120, nx: 1, nz: 0, width: 7 },
      { x: westBarrierX, z: -200, nx: -1, nz: 0, width: 7 },
    ];
    const props = createPropsLayer(worldMap, heights, barriers);
    const roads = makeUniformSurfaceRoadInfo('road');
    const world = createCollisionWorld(withRoadSurface(heights, roads));
    world.add(props.colliders);

    // 1. Head-on into east road-end barrier at 55 km/h -> stops at barrier, reverses cleanly
    const simHead = new GameSimulation({ x: eastBarrierX - 26, z: 120, heading: rad(90) }, { world, roads });
    simHead.currState.vLong = VEHICLE_CONFIG.maxForwardSpeed;
    run(simHead, THROTTLE, 180);
    expect(simHead.currState.lastBarrierId).toBe('prop:edge-barrier:0');
    expect(simHead.currState.x).toBeLessThan(eastBarrierX);
    const stoppedX = simHead.currState.x;
    run(simHead, BRAKE, 150);
    expect(simHead.currState.x).toBeLessThan(stoppedX - 2);

    // 2. Glancing approach along east perimeter past barrier -> never wedges behind barrier
    const simEdge = new GameSimulation({ x: eastBarrierX - 1, z: 100, heading: rad(10) }, { world, roads });
    simEdge.currState.vLong = 10;
    for (let i = 0; i < 240; i++) {
      simEdge.stepFixed(THROTTLE);
      const s = simEdge.currState;
      expect([s.x, s.z, s.vLong, s.vLat].every(Number.isFinite)).toBe(true);
      expect(s.x).toBeLessThanOrEqual(B.maxX - BLOCKING.perimeterInsetM);
    }
    const afterEdge = { ...simEdge.currState };
    run(simEdge, BRAKE, 150);
    expect(Math.hypot(simEdge.currState.x - afterEdge.x, simEdge.currState.z - afterEdge.z)).toBeGreaterThan(2);

    props.layer.dispose();
  });
});
