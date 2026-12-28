export type Vec2 = [number, number];

export interface RoadSegmentMeta {
  wayId: string;
  name: string;
  highway: string;
  startIdx: number;
  endIdx: number;
}

export interface AnchorPoint {
  name: string;
  nodeId: string;
  position: Vec2;
}

export interface SpawnSpec {
  position: Vec2;
  roadAnchor: Vec2;
  heading: number;
  pullOffLength: number;
  pullOffWidth: number;
}

export interface SpurGate {
  nodeId: string;
  position: Vec2;
  normal: Vec2;
  barrierTag: string;
  accessTag: string;
}

export interface TurningApron {
  center: Vec2;
  radius: number;
}

export interface SpurData {
  wayId: string;
  name: string;
  points: Vec2[];
  nodeIds: string[];
  totalLength: number;
  gate: SpurGate;
  turningApron: TurningApron;
}

export interface BuildingData {
  id: string;
  name: string;
  address: string;
  landmarkKey: string | null;
  height: number;
  style: string;
  center: Vec2;
  polygon: Vec2[];
}

export interface WoodData {
  id: string;
  polygon: Vec2[];
}

export interface TransitStopData {
  id: string;
  name: string;
  position: Vec2;
}

export interface SignData {
  text: string;
  subtext: string;
  position: Vec2;
  facing: number;
}

export interface BranchClosureData {
  id: string;
  label: string;
  position: Vec2;
  normal: Vec2;
  width: number;
  kind: 'gate' | 'boundary';
}

export interface CampusMapData {
  meta: {
    version: number;
    name: string;
    origin: { lat: number; lon: number };
    loopLengthMeters: number;
    spurLengthMeters: number;
    mainRoadHalfWidth: number;
    spurRoadHalfWidth: number;
    attribution: string;
    attributionUrl: string;
    license: string;
  };
  spawn: SpawnSpec;
  anchors: Record<string, AnchorPoint>;
  loop: {
    points: Vec2[];
    segments: RoadSegmentMeta[];
  };
  spur: SpurData;
  buildings: BuildingData[];
  woods: WoodData[];
  /** [x, z, scale, coniferFlag] */
  trees: [number, number, number, number][];
  busStops: TransitStopData[];
  subwayEntrances: TransitStopData[];
  signs: SignData[];
  branchClosures: BranchClosureData[];
}
