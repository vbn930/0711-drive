import type { CreateDistrictTracker, DistrictId, RoadPolyline } from '../contracts/app.ts';
import type { ZoneDef } from './districts.ts';

export const DISTRICT_TIMING = {
  enterMs: 400,
  cooldownMs: 20_000,
  /** The current zone is kept until the car is this far outside it. */
  exitMarginM: 6,
} as const;

export interface ZoneEnterEvent<Id extends string> {
  id: Id;
  firstVisit: boolean;
  timeMs: number;
}

export interface ZoneTracker<Id extends string> {
  update(x: number, z: number, timeMs: number): ZoneEnterEvent<Id> | null;
  readonly current: Id | null;
  onEnter(listener: (event: ZoneEnterEvent<Id>) => void): () => void;
  /** Fired whenever `current` changes; `announced` is false when silent (null or in cooldown). */
  onChange?(listener: (current: Id | null, announced: boolean) => void): () => void;
  reset(x: number, z: number, timeMs: number): ZoneEnterEvent<Id> | null;
}

type Point = readonly [number, number];

function segmentDistance(x: number, z: number, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - a[0] - t * dx, z - a[1] - t * dz);
}

function pathDistance(x: number, z: number, points: readonly Point[], closed: boolean): number {
  let best = Infinity;
  const last = closed ? points.length : points.length - 1;
  for (let i = 0; i < last; i++) {
    best = Math.min(best, segmentDistance(x, z, points[i], points[(i + 1) % points.length]));
  }
  return best;
}

function inPolygon(x: number, z: number, points: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, az] = points[i];
    const [bx, bz] = points[j];
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
  }
  return inside;
}

export function zoneContains(
  zone: ZoneDef<string>,
  roads: readonly RoadPolyline[],
  x: number,
  z: number,
  marginM = 0,
): boolean {
  return zone.shapes.some((shape) => {
    if (shape.type === 'circle') return Math.hypot(x - shape.x, z - shape.z) <= shape.r + marginM;
    if (shape.type === 'polygon') {
      return inPolygon(x, z, shape.points) || (marginM > 0 && pathDistance(x, z, shape.points, true) <= marginM);
    }
    return roads.some(
      (road) => road.name === shape.road && pathDistance(x, z, road.points, road.closed) <= shape.halfWidthM + marginM,
    );
  });
}

export function createZoneTracker<Id extends string>(
  zones: readonly ZoneDef<Id>[],
  roads: readonly RoadPolyline[],
): ZoneTracker<Id> {
  const byPriority = [...zones].sort((a, b) => b.priority - a.priority);
  const listeners = new Set<(event: ZoneEnterEvent<Id>) => void>();
  const changeListeners = new Set<(current: Id | null, announced: boolean) => void>();
  const visited = new Set<Id>();
  const announcedAt = new Map<Id, number>();
  let current: ZoneDef<Id> | null = null;
  let pending: { zone: ZoneDef<Id> | null; since: number } | null = null;

  function zoneAt(x: number, z: number): ZoneDef<Id> | null {
    return byPriority.find((zone) => zoneContains(zone, roads, x, z)) ?? null;
  }

  function enter(zone: ZoneDef<Id> | null, timeMs: number): ZoneEnterEvent<Id> | null {
    pending = null;
    if (zone === current) return null;
    current = zone;
    if (!zone) {
      changeListeners.forEach((listener) => listener(null, false));
      return null;
    }
    const last = announcedAt.get(zone.id);
    if (last !== undefined && timeMs - last < DISTRICT_TIMING.cooldownMs) {
      changeListeners.forEach((listener) => listener(zone.id, false));
      return null;
    }
    const event = { id: zone.id, firstVisit: !visited.has(zone.id), timeMs };
    visited.add(zone.id);
    announcedAt.set(zone.id, timeMs);
    changeListeners.forEach((listener) => listener(zone.id, true));
    listeners.forEach((listener) => listener(event));
    return event;
  }

  return {
    get current() {
      return current?.id ?? null;
    },
    update(x, z, timeMs) {
      let next = zoneAt(x, z);
      if (
        current &&
        (next?.priority ?? -Infinity) <= current.priority &&
        zoneContains(current, roads, x, z, DISTRICT_TIMING.exitMarginM)
      ) {
        next = current;
      }
      if (next === current) {
        pending = null;
        return null;
      }
      if (!pending || pending.zone !== next) pending = { zone: next, since: timeMs };
      return timeMs - pending.since >= DISTRICT_TIMING.enterMs ? enter(next, timeMs) : null;
    },
    reset(x, z, timeMs) {
      return enter(zoneAt(x, z), timeMs);
    },
    onEnter(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onChange(listener) {
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
  };
}

export const createDistrictTracker: CreateDistrictTracker = (zones, roads) =>
  createZoneTracker<DistrictId>(zones, roads);
