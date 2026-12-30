/** The game's physics world built from the committed 56-chunk campus assets, as main.ts builds it. */
import fs from 'node:fs';
import path from 'node:path';
import buildingsJson from '../../assets/world/buildings/buildings.json';
import collidersJson from '../../assets/world/colliders.json';
import roadsJson from '../../assets/world/roads.json';
import stationJson from '../../assets/world/station/station.json';
import vegetationJson from '../../assets/world/vegetation.json';
import campusMapRaw from '../../src/data/campus-map.json';
import {
  createGroundPlan,
  lod2Group,
  mergeBuildingColliders,
  modelGroup,
  parseBuildingsData,
} from '../../src/buildings3d/data.ts';
import type { Pose2D } from '../../src/contracts/drive.ts';
import { Fleet } from '../../src/fleet/fleet.ts';
import { toWorldMap } from '../../src/geo/coords.ts';
import { createCollisionWorld, createRoadInfo, withRoadSurface } from '../../src/physics/index.ts';
import {
  createPropsLayer,
  createVegetationFromData,
  parseCampusRoadsAsset,
  type VegetationAssetInput,
} from '../../src/layers/index.ts';
import { parseStationData, stationColliders } from '../../src/station3d/data.ts';
import type { ControlState, KeyboardInputManager } from '../../src/sim/input.ts';
import { GameSimulation } from '../../src/sim/simulation.ts';
import type { CampusMapData } from '../../src/types/map.ts';
import { createTerrainHeightSampler } from '../../src/world3d/heightSampler.ts';
import { parseCollidersFile } from '../../src/world3d/colliders.ts';
import { decodeHeightsPack } from '../../src/world3d/loader.ts';
import type { PilotManifest } from '../../src/world3d/types.ts';

const CAMPUS_DIR = path.resolve('assets/world/campus');
export const campusManifest = JSON.parse(
  fs.readFileSync(path.join(CAMPUS_DIR, 'manifest.json'), 'utf8'),
) as PilotManifest;
const heightsRaw = fs.readFileSync(path.join(CAMPUS_DIR, campusManifest.heightsPack!.file));
const heightsBuf = heightsRaw.buffer.slice(
  heightsRaw.byteOffset,
  heightsRaw.byteOffset + heightsRaw.byteLength,
);
export const allCampusTerrains = decodeHeightsPack(
  heightsBuf,
  campusManifest.heightsPack!,
  campusManifest.chunks,
);

export const worldMap = toWorldMap(campusMapRaw as unknown as CampusMapData);
export const campusRoads = parseCampusRoadsAsset(roadsJson);
export const spawn: Pose2D = {
  x: worldMap.spawn.position[0],
  z: worldMap.spawn.position[1],
  heading: worldMap.spawn.heading,
};

export const heights = createTerrainHeightSampler(
  campusManifest.chunks,
  allCampusTerrains,
  campusManifest.chunkSize,
);
export const parsed = parseCollidersFile(collidersJson);
export const vegetation = createVegetationFromData(
  vegetationJson as unknown as VegetationAssetInput,
  heights,
  'desktop',
);
export const props = createPropsLayer(worldMap, heights, campusRoads.edgeBarriers, campusRoads.guardRails);

export const keys: Pick<KeyboardInputManager, 'clearAndRequireFreshPress'> = {
  clearAndRequireFreshPress() {},
};

export const buildings = parseBuildingsData(buildingsJson);
export const groundPlan = createGroundPlan(buildings.ground);

export const station = parseStationData(stationJson);

export const NEUTRAL: ControlState = {
  throttle: false, brake: false, steerLeft: false, steerRight: false, handbrake: false,
};
export const THROTTLE: ControlState = { ...NEUTRAL, throttle: true };

/** `models`: the hand-made buildings are shown, as after loading; otherwise their LoD2 bodies. */
export function createGame(start: Pose2D = spawn, models = true) {
  const roads = createRoadInfo(worldMap, campusRoads);
  const world = createCollisionWorld(withRoadSurface(heights, roads, groundPlan));
  const solid = mergeBuildingColliders(parsed, buildings.buildings);
  world.add(solid.colliders);
  world.add(vegetation.colliders);
  world.add(props.colliders);
  world.addFootprints(solid.footprints);
  const stationSolid = stationColliders(station);
  world.add(stationSolid.colliders);
  world.addFootprints(stationSolid.footprints);
  for (const { id } of buildings.buildings) {
    world.setGroupEnabled(modelGroup(id), models);
    world.setGroupEnabled(lod2Group(id), !models);
  }
  const sim = new GameSimulation(start, { world, roads });
  const fleet = new Fleet(sim);
  return { roads, world, sim, fleet };
}
