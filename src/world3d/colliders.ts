import type {
  BuildingFootprint,
  SegmentCollider,
  StaticCollider,
} from '../contracts/world.ts';
import {
  SUPPORTED_COLLIDERS_SCHEMA,
  type CollidersFile,
  type CollidersPerimeter,
} from './types.ts';

export interface ParsedColliders {
  colliders: StaticCollider[];
  footprints: BuildingFootprint[];
  perimeter: CollidersPerimeter;
}

export function validateCollidersFile(raw: unknown): CollidersFile {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid colliders file: expected JSON object');
  }
  const c = raw as Partial<CollidersFile>;
  if (c.schema !== SUPPORTED_COLLIDERS_SCHEMA) {
    throw new Error(
      `Unsupported colliders schema "${String(c.schema)}"; expected "${SUPPORTED_COLLIDERS_SCHEMA}"`,
    );
  }
  if (
    !Array.isArray(c.ids) ||
    !Array.isArray(c.segments) ||
    !Array.isArray(c.footprints) ||
    !Array.isArray(c.corridors) ||
    !c.perimeter
  ) {
    throw new Error('Invalid colliders file: missing required fields');
  }
  return c as CollidersFile;
}

/**
 * Expand compact `assets/world/colliders.json` into contract-compliant
 * `StaticCollider[]` and `BuildingFootprint[]`.
 */
export function parseCollidersFile(raw: unknown): ParsedColliders {
  const file = validateCollidersFile(raw);
  const colliders: StaticCollider[] = [];

  for (const poly of file.segments) {
    if (!Array.isArray(poly) || poly.length < 6) continue;
    const idIdx = poly[0];
    const closed = poly[1] === 1;
    const sourceId = file.ids[idIdx];
    if (!sourceId) continue;

    const vertCount = Math.floor((poly.length - 2) / 2);
    if (vertCount < 2) continue;

    const segCount = closed ? vertCount : vertCount - 1;
    for (let i = 0; i < segCount; i++) {
      const j = (i + 1) % vertCount;
      const ax = poly[2 + i * 2];
      const az = poly[2 + i * 2 + 1];
      const bx = poly[2 + j * 2];
      const bz = poly[2 + j * 2 + 1];
      const seg: SegmentCollider = {
        shape: 'segment',
        kind: 'building',
        sourceId,
        ax,
        az,
        bx,
        bz,
      };
      colliders.push(seg);
    }
  }

  const footprints: BuildingFootprint[] = [];
  for (const entry of file.footprints) {
    const idIdx = entry[0];
    const rings = entry[1];
    const corridorIdx = entry[2];
    const id = file.ids[idIdx];
    if (!id || !Array.isArray(rings)) continue;

    const fp: BuildingFootprint = { id, rings };
    if (corridorIdx !== undefined) {
      const cor = file.corridors[corridorIdx];
      if (cor) {
        fp.corridor = {
          centerline: cor.centerline,
          halfWidthM: cor.halfWidthM,
        };
      }
    }
    footprints.push(fp);
  }

  return {
    colliders,
    footprints,
    perimeter: file.perimeter,
  };
}
