/** assets/world/signs/signs.json, written by scripts/build-signs.mjs. */
export const SIGNS_SCHEMA = 'campus-signs-game/0.1';

export type SignType =
  | 'navy_building_board'
  | 'white_number_panel'
  | 'white_guide_post'
  | 'street_name_plate'
  | 'campus_direction_arrow'
  | 'bus_sbahn_sign'
  | 'dorm_campus_board';

export interface SignLine {
  style: string;
  /** Absent for a line that could not be confirmed: it stays blank. */
  text?: string;
}

/** One physical blade, board or panel of a sign. */
export interface SignPanelData {
  part: string | null;
  lines: SignLine[];
}

export interface SignRecord {
  id: string;
  type: SignType;
  /** World metres. */
  x: number;
  z: number;
  /** rotation.y of the front face. */
  yaw: number;
  facing: 'estimated';
  mount: 'posts' | 'facade' | 'overpass';
  /** Bottom of a wall or overpass sign above the ground, metres. */
  elevation?: number;
  width: number;
  height: number;
  totalHeight: number;
  colours: Record<string, string>;
  position: { method: string; accuracyM: number };
  /** Street name plates: one yaw per plate, each along its street. */
  plates?: { yaw: number }[];
  /** Guide posts sharing one pole: sideways shift of this sign's blades from the pole. */
  panelShiftM?: number;
  /** Another sign on the same pole carries the taller post already. */
  omitPost?: boolean;
  panels: SignPanelData[];
}

export interface ParodyGeometry {
  position: number[];
  normal: number[];
  color: number[];
}
export interface ParodySignRecord extends Omit<SignRecord, 'type'> {
  type: 'parody_mesh';
  parody: {
    sourceSha256: string;
    baseY: number;
    near: ParodyGeometry;
    far: ParodyGeometry;
    footprint: [number, number][];
    switchDistanceM: number;
    switchDistanceMobileM: number;
    replaceSignId?: string;
    /** A facade mark is visible only with the certified detailed near host. */
    hostBuildingId?: string;
    /** A facade mark attached to a verified kept LoD2 body in its owning chunk. */
    lod2HostId?: string;
    /** Maximum gap to the delivered wall, in metres; never above the global 0.15m cap. */
    maxWallGapM?: number;
  };
}
export type CampusSignRecord = SignRecord | ParodySignRecord;
export interface SignsAsset {
  schema: typeof SIGNS_SCHEMA;
  license: string;
  attribution: string;
  sources: Record<string, string>;
  signs: CampusSignRecord[];
}
