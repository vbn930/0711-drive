/** The game's physics world built from the committed assets and pilot terrain, as main.ts builds it. */
import collidersJson from '../../assets/world/colliders.json';
import vegetationJson from '../../assets/world/vegetation.json';
import campusMapRaw from '../../src/data/campus-map.json';
import type { Pose2D } from '../../src/contracts/drive.ts';
import { Fleet } from '../../src/fleet/fleet.ts';
import { toWorldMap } from '../../src/geo/coords.ts';
import { createCollisionWorld, createRoadInfo, withRoadSurface } from '../../src/physics/index.ts';
import { createPropsLayer, createVegetationFromData, type VegetationAsset } from '../../src/layers/index.ts';
import type { ControlState, KeyboardInputManager } from '../../src/sim/input.ts';
import { GameSimulation } from '../../src/sim/simulation.ts';
import type { CampusMapData } from '../../src/types/map.ts';
import { createTerrainHeightSampler } from '../../src/world3d/heightSampler.ts';
import { parseCollidersFile } from '../../src/world3d/colliders.ts';
import { loadAllRealTerrains, manifest } from '../world/fixtures.ts';

export const worldMap = toWorldMap(campusMapRaw as unknown as CampusMapData);
export const spawn: Pose2D = {
  x: worldMap.spawn.position[0],
  z: worldMap.spawn.position[1],
  heading: worldMap.spawn.heading,
};

export const heights = createTerrainHeightSampler(manifest.chunks, loadAllRealTerrains(), manifest.chunkSize);
export const parsed = parseCollidersFile(collidersJson);
export const vegetation = createVegetationFromData(vegetationJson as unknown as VegetationAsset, heights, 'desktop');
export const props = createPropsLayer(worldMap, heights);

export const keys: Pick<KeyboardInputManager, 'clearAndRequireFreshPress'> = {
  clearAndRequireFreshPress() {},
};

export const NEUTRAL: ControlState = {
  throttle: false, brake: false, steerLeft: false, steerRight: false, handbrake: false,
};
export const THROTTLE: ControlState = { ...NEUTRAL, throttle: true };

export function createGame(start: Pose2D = spawn) {
  const roads = createRoadInfo(worldMap);
  const world = createCollisionWorld(withRoadSurface(heights, roads));
  world.add(parsed.colliders);
  world.add(vegetation.colliders);
  world.add(props.colliders);
  world.addFootprints(parsed.footprints);
  const sim = new GameSimulation(start, { world, roads });
  const fleet = new Fleet(sim);
  return { roads, world, sim, fleet };
}
