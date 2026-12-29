import {
  GRAVEL_SURFACE_LIFT,
  ROAD_SURFACE_LIFT,
  type BuildingFootprint,
  type CollisionWorld,
  type Contact,
  type HeightSampler,
  type StaticCollider,
  type SurfaceKind,
  type WorldSurfaceSample,
} from '../../src/contracts/world.ts';

export interface FakeBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface FakeSamplerOptions {
  isRoad?: (x: number, z: number) => boolean;
  /** Optional surface classifier; takes precedence over isRoad when provided. */
  surfaceAt?: (x: number, z: number) => SurfaceKind;
  bounds?: FakeBounds | null;
  chunkId?: string;
}

function resolveSurface(
  options: FakeSamplerOptions,
  x: number,
  z: number,
): { kind: SurfaceKind; lift: number } {
  const kind: SurfaceKind = options.surfaceAt
    ? options.surfaceAt(x, z)
    : options.isRoad?.(x, z)
      ? 'road'
      : 'terrain';
  const lift =
    kind === 'road'
      ? ROAD_SURFACE_LIFT
      : kind === 'gravel' || kind === 'parking'
        ? GRAVEL_SURFACE_LIFT
        : 0;
  return { kind, lift };
}

function inBounds(bounds: FakeBounds | null | undefined, x: number, z: number, radius = 0): boolean {
  if (!bounds) return true;
  return (
    x - radius >= bounds.minX &&
    x + radius <= bounds.maxX &&
    z - radius >= bounds.minZ &&
    z + radius <= bounds.maxZ
  );
}

export interface FlatSamplerOptions extends FakeSamplerOptions {
  y?: number;
}

/** Flat horizontal terrain at constant height `y` (default 0). */
export function createFlatHeightSampler(options: FlatSamplerOptions = {}): HeightSampler {
  const y = options.y ?? 0;
  const bounds = options.bounds ?? null;
  const chunkId = options.chunkId ?? 'fake_flat';

  return {
    heightAt(x: number, z: number): number | null {
      if (!inBounds(bounds, x, z)) return null;
      return y;
    },
    sample(x: number, z: number): WorldSurfaceSample | null {
      if (!inBounds(bounds, x, z)) return null;
      const { kind, lift } = resolveSurface(options, x, z);
      return {
        terrainY: y,
        driveY: y + lift,
        normal: [0, 1, 0],
        grade: 0,
        kind,
        chunkId,
      };
    },
    contains(x: number, z: number, radius: number): boolean {
      return inBounds(bounds, x, z, radius);
    },
  };
}

export interface RampSamplerOptions extends FakeSamplerOptions {
  /** dy/dx slope (rise over run along +X). Default 0. */
  slopeX?: number;
  /** dy/dz slope (rise over run along +Z). Default 0. */
  slopeZ?: number;
  /** Height at (0, 0). Default 0. */
  baseY?: number;
}

/** Planar ramp terrain: y(x, z) = baseY + slopeX * x + slopeZ * z. */
export function createRampHeightSampler(options: RampSamplerOptions = {}): HeightSampler {
  const slopeX = options.slopeX ?? 0;
  const slopeZ = options.slopeZ ?? 0;
  const baseY = options.baseY ?? 0;
  const bounds = options.bounds ?? null;
  const chunkId = options.chunkId ?? 'fake_ramp';

  const invLen = 1 / Math.hypot(slopeX, 1, slopeZ);
  const normal: [number, number, number] = [-slopeX * invLen, invLen, -slopeZ * invLen];
  const grade = Math.hypot(slopeX, slopeZ);

  return {
    heightAt(x: number, z: number): number | null {
      if (!inBounds(bounds, x, z)) return null;
      return baseY + slopeX * x + slopeZ * z;
    },
    sample(x: number, z: number): WorldSurfaceSample | null {
      if (!inBounds(bounds, x, z)) return null;
      const terrainY = baseY + slopeX * x + slopeZ * z;
      const { kind, lift } = resolveSurface(options, x, z);
      return {
        terrainY,
        driveY: terrainY + lift,
        normal: [normal[0], normal[1], normal[2]],
        grade,
        kind,
        chunkId,
      };
    },
    contains(x: number, z: number, radius: number): boolean {
      return inBounds(bounds, x, z, radius);
    },
  };
}

export interface StepSamplerOptions extends FakeSamplerOptions {
  /** Step height delta in metres. */
  stepHeight: number;
  /** Coordinate along `axis` where the step begins. Default 0. */
  stepAt?: number;
  /** Axis along which the step occurs. Default 'z'. */
  axis?: 'x' | 'z';
  /** Height before the step. Default 0. */
  baseY?: number;
  /** Optional linear ramp width in metres (0 = abrupt step). Default 0. */
  rampWidth?: number;
}

/** Step (or short ramp) terrain along X or Z for testing curb/step handling. */
export function createStepHeightSampler(options: StepSamplerOptions): HeightSampler {
  const stepHeight = options.stepHeight;
  const stepAt = options.stepAt ?? 0;
  const axis = options.axis ?? 'z';
  const baseY = options.baseY ?? 0;
  const rampWidth = Math.max(0, options.rampWidth ?? 0);
  const bounds = options.bounds ?? null;
  const chunkId = options.chunkId ?? 'fake_step';

  const evalCoord = (x: number, z: number): number => (axis === 'x' ? x : z);

  return {
    heightAt(x: number, z: number): number | null {
      if (!inBounds(bounds, x, z)) return null;
      const c = evalCoord(x, z);
      if (c < stepAt) return baseY;
      if (rampWidth > 0 && c < stepAt + rampWidth) {
        const t = (c - stepAt) / rampWidth;
        return baseY + stepHeight * t;
      }
      return baseY + stepHeight;
    },
    sample(x: number, z: number): WorldSurfaceSample | null {
      if (!inBounds(bounds, x, z)) return null;
      const c = evalCoord(x, z);
      let terrainY = baseY;
      let normal: [number, number, number] = [0, 1, 0];
      let grade = 0;

      if (c < stepAt) {
        terrainY = baseY;
      } else if (rampWidth > 0 && c < stepAt + rampWidth) {
        const t = (c - stepAt) / rampWidth;
        terrainY = baseY + stepHeight * t;
        const slope = stepHeight / rampWidth;
        grade = Math.abs(slope);
        const invLen = 1 / Math.hypot(slope, 1);
        normal = axis === 'x' ? [-slope * invLen, invLen, 0] : [0, invLen, -slope * invLen];
      } else {
        terrainY = baseY + stepHeight;
      }

      const { kind, lift } = resolveSurface(options, x, z);
      return {
        terrainY,
        driveY: terrainY + lift,
        normal,
        grade,
        kind,
        chunkId,
      };
    },
    contains(x: number, z: number, radius: number): boolean {
      return inBounds(bounds, x, z, radius);
    },
  };
}

/** No-op CollisionWorld backed by a HeightSampler (for isolated unit tests). */
export function createNoOpCollisionWorld(
  heights: HeightSampler = createFlatHeightSampler(),
): CollisionWorld {
  return {
    heights,
    add(_colliders: readonly StaticCollider[]): void {
      // no-op
    },
    addFootprints(_footprints: readonly BuildingFootprint[]): void {
      // no-op
    },
    setGroupEnabled(_group: string, _enabled: boolean): void {
      // no-op
    },
    resolveCircle(
      _fromX: number,
      _fromZ: number,
      _toX: number,
      _toZ: number,
      _radius: number,
    ): Contact | null {
      return null;
    },
    isClear(x: number, z: number, radius: number, maxGrade?: number): boolean {
      if (!heights.contains(x, z, radius)) return false;
      const s = heights.sample(x, z);
      if (!s) return false;
      if (maxGrade !== undefined && s.grade > maxGrade) return false;
      return true;
    },
  };
}
