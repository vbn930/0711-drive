import type { ChunkManifest, HeightsPackMeta } from './types.ts';

export const HEIGHTS_ENCODING_LEGACY = 'int16-le';
export const HEIGHTS_ENCODING_GRADIENT = 'int16-le-gradient-zigzag-split';
export const HEIGHTS_ENCODINGS = [HEIGHTS_ENCODING_LEGACY, HEIGHTS_ENCODING_GRADIENT] as const;
export const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Pure-JS SHA-256 for synchronous callers; runtime boot uses crypto.subtle (faster). */
export function sha256Hex(bytes: Uint8Array): string {
  const bitHigh = Math.floor(bytes.length / 0x20000000);
  const bitLow = (bytes.length << 3) >>> 0;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, bitHigh, false);
  view.setUint32(paddedLength - 4, bitLow, false);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  let hex = '';
  for (let i = 0; i < 8; i++) hex += h[i].toString(16).padStart(8, '0');
  return hex;
}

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
  options: { skipDigestCheck?: boolean } = {},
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
  if (!SHA256_HEX_RE.test(String(pack.sha256))) {
    fail('manifest sha256 is missing or invalid');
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
  if (!options.skipDigestCheck) {
    const actual = sha256Hex(new Uint8Array(buffer));
    if (actual !== String(pack.sha256).toLowerCase()) {
      fail(`SHA-256 mismatch: expected ${pack.sha256}, got ${actual}`);
    }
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
    const d = (chunk!.terrain as { detail?: any }).detail;
    if (d) {
      const size = (width - 1) * spacing;
      const x1 = d.x + (d.width - 1) * d.spacing;
      const z1 = d.z + (d.height - 1) * d.spacing;
      if (!(
        Number.isFinite(d.spacing) && d.spacing > 0 && spacing % d.spacing === 0 &&
        d.x > 0 && d.z > 0 && x1 < size && z1 < size &&
        [d.x, d.z, x1, z1].every((v: number) => v % spacing === 0) &&
        Number.isInteger(d.width) && Number.isInteger(d.height) &&
        d.width >= 2 && d.height >= 2 && d.width <= 101 && d.height <= 101 &&
        Array.isArray(d.heightsMm) && d.heightsMm.length === d.width * d.height &&
        d.heightsMm.every((v: unknown) => typeof v === 'number' && Number.isFinite(v))
      )) fail(`chunk ${id} invalid detail grid`);
    }
    const stated = (chunk!.terrain as { byteOffset?: number }).byteOffset;
    if (stated !== undefined && stated !== i * recordBytes) {
      fail(`chunk ${id} states byteOffset ${stated}, chunkOrder puts it at ${i * recordBytes}`);
    }
    if (encoding === HEIGHTS_ENCODING_LEGACY) {
      // Explicit little-endian view: Int16Array reads host byte order.
      const view = new DataView(buffer);
      const out = new Int16Array(cells);
      const base = i * recordBytes;
      for (let k = 0; k < cells; k++) out[k] = view.getInt16(base + k * 2, true);
      result.set(id, out);
    } else {
      const loOffset = i * cells;
      const hiOffset = totalCells + i * cells;
      result.set(id, decodeGradientZigzagGrid(bytes, loOffset, hiOffset, width, height));
    }
  });
  return result;
}
