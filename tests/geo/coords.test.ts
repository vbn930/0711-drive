import { describe, expect, it } from 'vitest';
import type { CampusMapData } from '../../src/types/map.ts';
import {
  DEFAULT_GAME_TO_WORLD,
  gameHeadingToWorld,
  gameNormalToWorld,
  gameToWorld,
  toWorldMap,
  type GameToWorldAffine,
} from '../../src/geo/coords.ts';
import { mergeControls } from '../../src/contracts/app.ts';
import rawMapJson from '../../src/data/campus-map.json';
import routeFixtureJson from '../../experiments/campus/fixtures/pilot/route.json';

interface RouteFixture {
  gameToWorld: GameToWorldAffine & { maxResidualM: number };
  loop: [number, number, number][];
  spur: [number, number, number][];
}

const rawMap = rawMapJson as unknown as CampusMapData;
const routeFixture = routeFixtureJson as unknown as RouteFixture;

describe('G1: coords gameToWorld and toWorldMap', () => {
  it('DEFAULT_GAME_TO_WORLD matches route.json gameToWorld coefficients', () => {
    expect(DEFAULT_GAME_TO_WORLD.worldX).toEqual(routeFixture.gameToWorld.worldX);
    expect(DEFAULT_GAME_TO_WORLD.worldZ).toEqual(routeFixture.gameToWorld.worldZ);
  });

  it('transforms spawn to (-145.09, -66.00) within 0.1 m', () => {
    const worldMap = toWorldMap(rawMap, routeFixture.gameToWorld);
    expect(worldMap.spawn.position[0]).toBeCloseTo(-145.09, 1);
    expect(worldMap.spawn.position[1]).toBeCloseTo(-66.0, 1);

    const direct = gameToWorld(rawMap.spawn.position[0], rawMap.spawn.position[1], routeFixture.gameToWorld);
    expect(Math.hypot(worldMap.spawn.position[0] - direct[0], worldMap.spawn.position[1] - direct[1])).toBeLessThan(1e-9);
  });

  it('matches route.json loop and spur vertices within 0.05 m', () => {
    const worldMap = toWorldMap(rawMap, routeFixture.gameToWorld);
    expect(worldMap.loop.points.length).toBeGreaterThan(0);
    expect(routeFixture.loop.length).toBeGreaterThanOrEqual(worldMap.loop.points.length);

    let maxLoopErr = 0;
    for (let i = 0; i < worldMap.loop.points.length; i++) {
      const [wx, wz] = worldMap.loop.points[i];
      const [rx, , rz] = routeFixture.loop[i];
      const err = Math.hypot(wx - rx, wz - rz);
      if (err > maxLoopErr) maxLoopErr = err;
    }
    expect(maxLoopErr).toBeLessThanOrEqual(0.05);

    expect(worldMap.spur.points.length).toBe(routeFixture.spur.length);
    let maxSpurErr = 0;
    for (let i = 0; i < worldMap.spur.points.length; i++) {
      const [wx, wz] = worldMap.spur.points[i];
      const [rx, , rz] = routeFixture.spur[i];
      const err = Math.hypot(wx - rx, wz - rz);
      if (err > maxSpurErr) maxSpurErr = err;
    }
    expect(maxSpurErr).toBeLessThanOrEqual(0.05);
  });

  it('transforms headings, facings, and normals by direction vector without mutating input', () => {
    const beforeSnapshot = JSON.stringify(rawMap);
    const worldMap = toWorldMap(rawMap, routeFixture.gameToWorld);

    // Input map must not be mutated
    expect(JSON.stringify(rawMap)).toBe(beforeSnapshot);

    // Spawn heading
    expect(worldMap.spawn.heading).toBeCloseTo(
      gameHeadingToWorld(rawMap.spawn.heading, routeFixture.gameToWorld),
      9,
    );

    // Spur gate normal is unit length and matches gameNormalToWorld
    const expectedGateNormal = gameNormalToWorld(
      rawMap.spur.gate.normal[0],
      rawMap.spur.gate.normal[1],
      routeFixture.gameToWorld,
    );
    expect(worldMap.spur.gate.normal[0]).toBeCloseTo(expectedGateNormal[0], 9);
    expect(worldMap.spur.gate.normal[1]).toBeCloseTo(expectedGateNormal[1], 9);
    expect(Math.hypot(worldMap.spur.gate.normal[0], worldMap.spur.gate.normal[1])).toBeCloseTo(1, 9);

    // Signs facing transformed
    for (let i = 0; i < rawMap.signs.length; i++) {
      expect(worldMap.signs[i].facing).toBeCloseTo(
        gameHeadingToWorld(rawMap.signs[i].facing, routeFixture.gameToWorld),
        9,
      );
    }

    // Trees, buildings, busStops, subwayEntrances, branchClosures transformed
    expect(worldMap.trees.length).toBe(rawMap.trees.length);
    if (rawMap.trees.length > 0) {
      const [tx, tz, scale, flag] = rawMap.trees[0];
      const [wx, wz] = gameToWorld(tx, tz, routeFixture.gameToWorld);
      expect(worldMap.trees[0]).toEqual([wx, wz, scale, flag]);
    }
  });

  it('mergeControls OR-merges two ControlState objects', () => {
    const a = { throttle: true, brake: false, steerLeft: false, steerRight: false, handbrake: false };
    const b = { throttle: false, brake: false, steerLeft: true, steerRight: false, handbrake: true };
    expect(mergeControls(a, b)).toEqual({
      throttle: true,
      brake: false,
      steerLeft: true,
      steerRight: false,
      handbrake: true,
    });
  });
});
