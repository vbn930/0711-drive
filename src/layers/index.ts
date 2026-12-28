export {
  createRoadLayer,
  loadCampusRoads,
  parseCampusRoadsAsset,
  SUPPORTED_ROADS_SCHEMA,
} from './roadLayer.ts';
export {
  createVegetation,
  createVegetationFromData,
  parseVegetationAsset,
  createBroadleafTreeGeometry,
  createConiferTreeGeometry,
  LEGACY_VEGETATION_SCHEMAS,
  MAX_TREES_PER_CHUNK,
  type TreeKind,
  type TreeInstanceRecord,
  type VegetationStats,
  type VegetationAsset,
  type VegetationAssetV2,
  type VegetationAssetInput,
} from './vegetationLayer.ts';
export { createPropsLayer, createEdgeBarrierGeometry } from './propsLayer.ts';
