// Decode the committed packed heights file to concatenated raw little-endian int16 bytes.
import {decodeHeightsPackI16, int16GridToRawBytes} from '../../src/world3d/heightsCodec.ts';

export function decodeManifestPackRaw(manifest, encoded) {
  const pack = manifest.heightsPack;
  const bytes = Buffer.from(encoded);
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const decoded = decodeHeightsPackI16(ab, pack, manifest.chunks);
  const out = Buffer.alloc(pack.bytes);
  for (let idx = 0; idx < manifest.chunks.length; idx++) {
    const c = manifest.chunks[idx];
    const raw = Buffer.from(int16GridToRawBytes(decoded.get(c.id)));
    if (c.terrain.byteOffset !== idx * raw.length || raw.length !== c.terrain.bytes) {
      throw new Error(`heights pack layout mismatch for ${c.id}`);
    }
    raw.copy(out, c.terrain.byteOffset);
  }
  return out;
}
