import type { ChunkManifest, HeightsPackMeta } from './types.ts';

export const HEIGHTS_ENCODING_LEGACY = 'int16-le';
export const HEIGHTS_ENCODING_GRADIENT = 'int16-le-gradient-zigzag-split';
export const HEIGHTS_ENCODINGS = [HEIGHTS_ENCODING_LEGACY, HEIGHTS_ENCODING_GRADIENT] as const;

/**
 * Decode one 2-D int16 grid from the split byte planes of the gradient coding.
 * `loOffset` and `hiOffset` point into the shared low/high byte planes.
 * Predictor: first row uses the left sample, first column the upper sample,
 * interior left + upper - upper-left. Residuals are zigzagged signed 16-bit
 * modular differences, so every int16 bit pattern round-trips exactly.
 */
export function decodeGradientZigzagGrid(
  bytes: Uint8Array,
  loOffset: number,
  hiOffset: number,
  width: number,
  height: number,
): Int16Array {
  const count = width * height;
  const out = new Int16Array(count);
  let i = 0;
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++, i++) {
      const zz = bytes[loOffset + i] | (bytes[hiOffset + i] << 8);
      const delta = (zz >>> 1) ^ -(zz & 1);
      let predicted: number;
      if (r === 0) predicted = c === 0 ? 0 : out[i - 1];
      else if (c === 0) predicted = out[i - width];
      else predicted = out[i - 1] + out[i - width] - out[i - width - 1];
      out[i] = predicted + delta;
    }
  }
  return out;
}

/** Raw little-endian int16 bytes of a decoded chunk (what chunk.terrain.sha256 covers). */
export function int16GridToRawBytes(values: Int16Array): Uint8Array {
  const bytes = new Uint8Array(values.length * 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < values.length; i++) view.setInt16(i * 2, values[i], true);
  return bytes;
}

/**
 * Validate a packed heights file and return the decoded int16 grid per chunk.
 * Supports the legacy contiguous int16-le records and the gradient/split coding.
 */
export function decodeHeightsPackI16(
  buffer: ArrayBuffer,
  pack: HeightsPackMeta,
  chunks: readonly ChunkManifest[],
): Map<string, Int16Array> {
  const fail = (reason: string): never => {
    throw new Error(`Invalid heights pack ${pack.file}: ${reason}`);
  };
  const encoding = String(pack.encoding);
  if (encoding !== HEIGHTS_ENCODING_LEGACY && encoding !== HEIGHTS_ENCODING_GRADIENT) {
    fail(`unsupported encoding "${encoding}"`);
  }
  if (!Number.isFinite(pack.scale) || !Number.isFinite(pack.offset)) {
    fail('scale and offset must be finite');
  }
  const order = pack.chunkOrder;
  if (!Array.isArray(order) || order.length !== pack.chunkCount) {
    fail('chunkOrder does not list chunkCount chunks');
  }
  if (order.length !== chunks.length || new Set(order).size !== order.length) {
    fail(`expected each of the ${chunks.length} manifest chunks exactly once`);
  }
  const byId = new Map(chunks.map((c) => [c.id, c]));
  const gridWidth = pack.gridWidth;
  const gridHeight = pack.gridHeight;
  const cells = gridWidth * gridHeight;
  const recordBytes = cells * 2;
  const expected = recordBytes * order.length;
  if (buffer.byteLength !== expected || pack.bytes !== expected) {
    fail(`expected ${expected} bytes, got ${buffer.byteLength} (manifest says ${pack.bytes})`);
  }

  const result = new Map<string, Int16Array>();
  const bytes = new Uint8Array(buffer);
  const totalCells = cells * order.length;
  order.forEach((id, i) => {
    const chunk = byId.get(id);
    if (!chunk) fail(`unknown chunk "${id}"`);
    const { width, height, spacing } = chunk!.terrain;
    if (width !== gridWidth || height !== gridHeight || spacing !== pack.spacing) {
      fail(`chunk ${id} has a different terrain grid`);
    }
    const stated = (chunk!.terrain as { byteOffset?: number }).byteOffset;
    if (stated !== undefined && stated !== i * recordBytes) {
      fail(`chunk ${id} states byteOffset ${stated}, chunkOrder puts it at ${i * recordBytes}`);
    }
    if (encoding === HEIGHTS_ENCODING_LEGACY) {
      const view = new Int16Array(buffer, i * recordBytes, cells);
      result.set(id, view.slice());
    } else {
      const loOffset = i * cells;
      const hiOffset = totalCells + i * cells;
      result.set(id, decodeGradientZigzagGrid(bytes, loOffset, hiOffset, width, height));
    }
  });
  return result;
}
