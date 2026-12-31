import type { BuildingsFile, BuildingData, SurfaceData, BuildingSurfaceKind } from './types.ts';

export const CHUNK_GEOMETRY_ENCODING = 'indexed-tuples-v1';
const KINDS: readonly BuildingSurfaceKind[] = ['ground', 'wall', 'roof'];

type EncodedSurface = [number, number[][]];
type EncodedBuilding = Omit<BuildingData, 'surfaces'> & {
  vertices: number[];
  surfaces: EncodedSurface[];
};
export type EncodedBuildingsFile = Omit<BuildingsFile, 'buildings'> & {
  geometryEncoding: typeof CHUNK_GEOMETRY_ENCODING;
  buildings: EncodedBuilding[];
};

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function assertFiniteMetadata(value: unknown, message: string): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(message);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) assertFiniteMetadata(item, message);
    return;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) {
      assertFiniteMetadata(item, message);
    }
  }
}

/** Expand a legacy or indexed-tuples-v1 chunk buildings payload. */
export function expandChunkBuildings(doc: unknown): BuildingsFile {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('Invalid chunk buildings payload');
  }
  const input = doc as Record<string, unknown>;
  if (!('geometryEncoding' in input)) {
    return doc as BuildingsFile;
  }
  if (input.geometryEncoding !== CHUNK_GEOMETRY_ENCODING) {
    throw new Error('Unknown chunk geometry encoding');
  }
  if (!Array.isArray(input.buildings)) {
    throw new Error('Invalid indexed buildings list');
  }
  const buildings = input.buildings.map((raw): BuildingData => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Invalid indexed building');
    }
    const { vertices: rawVertices, surfaces, ...rest } = raw as Record<string, unknown>;
    if (
      !Array.isArray(rawVertices) ||
      rawVertices.length % 3 !== 0 ||
      !rawVertices.every(isFiniteNumber)
    ) {
      throw new Error('Invalid indexed vertices');
    }
    const vertices = rawVertices as number[];
    if (!Array.isArray(surfaces)) {
      throw new Error('Invalid indexed surfaces');
    }
    const vertexCount = vertices.length / 3;
    const expanded = surfaces.map((surface): SurfaceData => {
      if (!Array.isArray(surface) || surface.length !== 2) {
        throw new Error('Invalid indexed surface');
      }
      const [kindIndex, rings] = surface as [unknown, unknown];
      if (
        typeof kindIndex !== 'number' ||
        !Number.isInteger(kindIndex) ||
        kindIndex < 0 ||
        kindIndex >= KINDS.length
      ) {
        throw new Error('Invalid indexed surface');
      }
      if (!Array.isArray(rings)) {
        throw new Error('Invalid indexed surface');
      }
      const kind = KINDS[kindIndex === 0 ? 0 : kindIndex];
      return {
        kind,
        rings: rings.map((ring) => {
          if (!Array.isArray(ring) || ring.length < 3) {
            throw new Error('Invalid indexed ring');
          }
          const flat = new Array<number>(ring.length * 3);
          for (let i = 0; i < ring.length; i++) {
            const index = ring[i];
            if (
              typeof index !== 'number' ||
              !Number.isInteger(index) ||
              index < 0 ||
              index >= vertexCount
            ) {
              throw new Error('Invalid vertex index');
            }
            const base = (index === 0 ? 0 : index) * 3;
            flat[3 * i] = vertices[base];
            flat[3 * i + 1] = vertices[base + 1];
            flat[3 * i + 2] = vertices[base + 2];
          }
          return flat;
        }),
      };
    });
    assertFiniteMetadata(rest, 'Invalid indexed building metadata');
    return { ...rest, surfaces: expanded } as BuildingData;
  });
  const { geometryEncoding: _encoding, ...rest } = input;
  for (const [key, value] of Object.entries(rest)) {
    if (key !== 'buildings') assertFiniteMetadata(value, 'Invalid chunk buildings metadata');
  }
  return { ...rest, buildings } as BuildingsFile;
}

/** Parse chunk buildings JSON and expand indexed geometry if present. */
export function parseChunkBuildings(text: string): BuildingsFile {
  return expandChunkBuildings(JSON.parse(text));
}

function vertexKey(x: number, y: number, z: number): string {
  const part = (value: number) => (Object.is(value, -0) ? '-0' : String(value));
  return `${part(x)},${part(y)},${part(z)}`;
}

/** Encode a legacy buildings file to the versioned indexed-tuples-v1 form. */
export function encodeChunkBuildings(doc: BuildingsFile): EncodedBuildingsFile {
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.buildings)) {
    throw new Error('Invalid chunk buildings payload');
  }
  const topMetadata = Object.fromEntries(Object.entries(doc).filter(([key]) => key !== 'buildings'));
  assertFiniteMetadata(topMetadata, 'Invalid chunk buildings metadata');
  const buildings = doc.buildings.map((raw): EncodedBuilding => {
    const vertices: number[] = [];
    const seen = new Map<string, number>();
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.surfaces)) {
      throw new Error('Invalid building payload');
    }
    const rawMetadata = Object.fromEntries(
      Object.entries(raw).filter(([key]) => key !== 'vertices' && key !== 'surfaces'),
    );
    assertFiniteMetadata(rawMetadata, 'Invalid building metadata');
    const surfaces = raw.surfaces.map((surface): EncodedSurface => {
      if (!surface || typeof surface !== 'object' || !Array.isArray(surface.rings)) {
        throw new Error('Invalid surface metadata for indexed encoding');
      }
      const own = Object.keys(surface);
      if (own.length !== 2 || !own.includes('kind') || !own.includes('rings')) {
        throw new Error('Invalid surface metadata for indexed encoding');
      }
      const kindIndex = KINDS.indexOf(surface.kind);
      if (kindIndex < 0) throw new Error(`Unknown building surface kind ${String(surface.kind)}`);
      const rings = surface.rings.map((ring) => {
        if (!Array.isArray(ring) || ring.length % 3 !== 0 || ring.length < 9) {
          throw new Error('Invalid surface ring');
        }
        const indexed: number[] = [];
        for (let i = 0; i < ring.length; i += 3) {
          const x = ring[i];
          const y = ring[i + 1];
          const z = ring[i + 2];
          if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) {
            throw new Error('Invalid surface ring');
          }
          const key = vertexKey(x, y, z);
          let index = seen.get(key);
          if (index === undefined) {
            index = vertices.length / 3;
            seen.set(key, index);
            vertices.push(x, y, z);
          }
          indexed.push(index);
        }
        return indexed;
      });
      return [kindIndex, rings];
    });
    const { surfaces: _surfaces, ...rest } = raw;
    return { ...rest, surfaces, vertices };
  });
  return { ...doc, geometryEncoding: CHUNK_GEOMETRY_ENCODING, buildings };
}
