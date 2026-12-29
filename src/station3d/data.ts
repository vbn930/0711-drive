/**
 * `campus-station/0.1`: the S-Bahn station Universität with its stops, written by
 * scripts/station/build-station.mjs. Positions are world metres.
 */
import type { QualityProfile } from '../contracts/app.ts';
import type { BuildingFootprint, StaticCollider } from '../contracts/world.ts';
import type { FetchLike } from '../world3d/loader.ts';
import type { BuildingData, ChunkManifest, Vec2, Vec3 } from '../world3d/types.ts';
import type { GroundOpening } from '../world3d/openings.ts';

export const SUPPORTED_STATION_SCHEMA = 'campus-station/0.1';

export interface StationPart {
  id: string;
  position: Vec3;
  /** x0, z0, x1, z1 */
  box: [number, number, number, number];
  near: string;
  /** Without a far model the near one serves every distance. */
  far?: string;
  switchDistanceM?: Record<QualityProfile, number>;
  /** Not drawn beyond this distance; default: where the fog is closed. */
  hideDistanceM?: Partial<Record<QualityProfile, number>>;
  /** Ground this part replaces while it is drawn. */
  openings: GroundOpening[];
}

type Roof = number | [height: number, x0: number, z0: number, perX: number, perZ: number];

export interface Lod2Fix {
  id: string;
  chunk: string;
  /** Number of surfaces the correction was made for. */
  count: number;
  base: number;
  drop: 'all' | number[];
  parts: { roof: Roof; base?: number; ring: Vec2[] }[];
  walls: { from: Vec2; to: Vec2; low: number; high: number }[];
}

export interface StationData {
  schema: string;
  attribution: string;
  chunks: string[];
  parts: StationPart[];
  /** [id, ax, az, bx, bz] walls and [id, x, z, radius] posts. */
  colliders: ([string, number, number, number, number] | [string, number, number, number])[];
  footprints: { id: string; ring: number[] }[];
  /** By part: [x0, z0, x1, z1, foot, top] of walls the chase camera must not pass. */
  cameraWalls: Record<string, [number, number, number, number, number, number][]>;
  lod2Fixes: Lod2Fix[];
}

const numbers = (v: unknown, length?: number): boolean =>
  Array.isArray(v) && (length === undefined || v.length === length) && v.every(Number.isFinite);
const ring = (v: unknown): boolean => numbers(v) && (v as number[]).length >= 6 && (v as number[]).length % 2 === 0;
const text = (v: unknown): boolean => typeof v === 'string' && v.length > 0;

export function parseStationData(raw: unknown): StationData {
  const d = raw as StationData;
  const need = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`Invalid station file: ${what}`);
  };
  need(!!d && typeof d === 'object', 'expected JSON object');
  need(d.schema === SUPPORTED_STATION_SCHEMA, `schema "${d.schema}", expected "${SUPPORTED_STATION_SCHEMA}"`);
  need(Array.isArray(d.chunks) && d.chunks.length > 0 && d.chunks.every(text), 'chunks');
  need(Array.isArray(d.parts) && d.parts.length > 0 && Array.isArray(d.colliders) && Array.isArray(d.footprints), 'missing section');
  need(Array.isArray(d.lod2Fixes) && !!d.cameraWalls, 'missing section');
  const ids = new Set<string>();
  const positive = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  for (const p of d.parts) {
    const at = `part "${p?.id}"`;
    need(text(p?.id) && text(p.near) && numbers(p.position, 3) && numbers(p.box, 4), at);
    need(!ids.has(p.id), `duplicate part id "${p.id}"`);
    ids.add(p.id);
    need(p.box[0] <= p.box[2] && p.box[1] <= p.box[3], `${at}: inverted box`);
    if (p.far !== undefined) {
      need(text(p.far), `${at}: far model`);
      need(positive(p.switchDistanceM?.desktop) && positive(p.switchDistanceM?.mobile), `${at}: switch distance`);
    }
    if (p.hideDistanceM !== undefined) {
      const hide = p.hideDistanceM;
      need(
        !!hide && typeof hide === 'object' && !Array.isArray(hide) &&
          (hide.desktop === undefined || positive(hide.desktop)) &&
          (hide.mobile === undefined || positive(hide.mobile)),
        `${at}: hide distance`,
      );
    }
    need(Array.isArray(p.openings) && p.openings.every(ring), `${at}: openings`);
    need((d.cameraWalls[p.id] ?? []).every((w) => numbers(w, 6)), `${at}: camera walls`);
  }
  for (const [id, ...v] of d.colliders) {
    need(text(id) && (numbers(v, 4) || (numbers(v, 3) && v[2]! > 0)), `collider "${id}"`);
  }
  for (const f of d.footprints) need(text(f.id) && ring(f.ring), `footprint "${f.id}"`);
  for (const f of d.lod2Fixes) {
    need(text(f.id) && text(f.chunk) && f.count > 0 && f.parts.every((p) => p.ring.every((q) => numbers(q, 2))), `roof "${f.id}"`);
  }
  return d;
}

export async function loadStationData(url: string, fetchImpl: FetchLike): Promise<StationData> {
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
  return parseStationData(await res.json());
}

/** Solid parts of the station. They stay whatever is loaded, so nothing can drive into the open plaza. */
export function stationColliders(data: StationData): { colliders: StaticCollider[]; footprints: BuildingFootprint[] } {
  return {
    colliders: data.colliders.map((c): StaticCollider => {
      const base = { sourceId: `station:${c[0]}`, kind: 'prop' as const };
      return c.length === 5
        ? { ...base, shape: 'segment', ax: c[1], az: c[2], bx: c[3], bz: c[4] }
        : { ...base, shape: 'circle', x: c[1], z: c[2], radius: c[3] };
    }),
    footprints: data.footprints.map((f) => ({ id: `station:${f.id}`, rings: [f.ring] })),
  };
}

/**
 * Replaces the roofs of LoD2 buildings that are one large ramp in the official data. A building
 * whose surfaces no longer match the correction is left as it is.
 */
export function correctLod2Roofs(
  fixes: readonly Lod2Fix[],
  chunk: Pick<ChunkManifest, 'id' | 'worldPosition'>,
  buildings: readonly BuildingData[],
): BuildingData[] {
  const [ox, , oz] = chunk.worldPosition;
  return buildings.map((building) => {
    const fix = fixes.find((f) => f.id === building.id && f.chunk === chunk.id);
    if (!fix) return building;
    if (building.surfaces.length !== fix.count) {
      console.warn(`${fix.id}: the LoD2 data changed, so its roof is not corrected`);
      return building;
    }
    const { drop } = fix;
    const surfaces = drop === 'all' ? [] : building.surfaces.filter((_, i) => !drop.includes(i));
    const local = (points: Vec3[]) => points.flatMap(([x, y, z]) => [x - ox, y, z - oz]);
    const wall = ([x0, z0]: Vec2, [x1, z1]: Vec2, low: number, h0: number, h1: number) => {
      surfaces.push({ kind: 'wall', rings: [local([[x0, h0, z0], [x1, h1, z1], [x1, low, z1], [x0, low, z0]])] });
    };
    for (const { roof, ring: outline, base = fix.base } of fix.parts) {
      let area = 0;
      outline.forEach(([x, z], i) => {
        const [u, w] = outline[(i + 1) % outline.length];
        area += x * w - u * z;
      });
      const up = area < 0 ? outline : [...outline].reverse(); // counter-clockwise from above
      const y = ([x, z]: Vec2) =>
        typeof roof === 'number' ? roof : roof[0] + (x - roof[1]) * roof[3] + (z - roof[2]) * roof[4];
      surfaces.push({ kind: 'roof', rings: [local(up.map((q): Vec3 => [q[0], y(q), q[1]]))] });
      up.forEach((q, i) => {
        const next = up[(i + 1) % up.length];
        wall(next, q, base, y(next), y(q));
      });
    }
    for (const { from, to, low, high } of fix.walls) wall(from, to, low, high, high);
    return { ...building, surfaces };
  });
}
