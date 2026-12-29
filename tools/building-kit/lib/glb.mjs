// Reads a finished GLB into flat arrays, whatever made it.
import fs from 'node:fs';
import { createHash } from 'node:crypto';

const TYPES = { 5120: [Int8Array, 127], 5121: [Uint8Array, 255], 5122: [Int16Array, 32767], 5123: [Uint16Array, 65535], 5125: [Uint32Array, 1], 5126: [Float32Array, 1] };
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

export function parseGlb(data) {
  if (data.toString('latin1', 0, 4) !== 'glTF' || data.readUInt32LE(8) !== data.length) throw new Error('not a complete GLB file');
  const length = data.readUInt32LE(12), json = JSON.parse(data.subarray(20, 20 + length)), bin = data.subarray(28 + length);
  const read = (index) => {
    const a = json.accessors[index], v = json.bufferViews[a.bufferView], [Type, scale] = TYPES[a.componentType], n = WIDTH[a.type], size = Type.BYTES_PER_ELEMENT;
    const start = (v.byteOffset ?? 0) + (a.byteOffset ?? 0), stride = v.byteStride ?? n * size, out = new Float64Array(a.count * n);
    if (start + stride * (a.count - 1) + n * size > bin.length) throw new Error(`accessor ${index} reads past the end of the file`);
    const view = new DataView(bin.buffer, bin.byteOffset, bin.length), get = `get${Type.name.replace('Array', '')}`;
    for (let i = 0; i < a.count; i++) for (let k = 0; k < n; k++) out[i * n + k] = view[get](start + i * stride + k * size, true) / (a.normalized ? scale : 1);
    return out;
  };
  const parts = [], moved = [];
  for (const node of json.nodes ?? []) {
    if (node.mesh === undefined) continue;
    if (node.translation || node.rotation || node.scale || node.matrix || node.children) moved.push(node.name ?? node.mesh);
    for (const p of json.meshes[node.mesh].primitives) {
      const position = read(p.attributes.POSITION), m = json.materials?.[p.material];
      parts.push({
        material: m?.extras?.sharedMaterial ?? null, name: m?.name ?? '', mode: p.mode ?? 4, position,
        normal: p.attributes.NORMAL === undefined ? null : read(p.attributes.NORMAL),
        uv: p.attributes.TEXCOORD_0 === undefined ? null : read(p.attributes.TEXCOORD_0),
        color: p.attributes.COLOR_0 === undefined ? null : read(p.attributes.COLOR_0),
        index: p.indices === undefined ? Float64Array.from({ length: position.length / 3 }, (_, i) => i) : read(p.indices),
      });
    }
  }
  return {
    parts, moved, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'),
    images: json.images?.length ?? 0, textures: json.textures?.length ?? 0, triangles: parts.reduce((s, p) => s + p.index.length / 3, 0), drawCalls: parts.length,
  };
}
export const readGlb = (file) => parseGlb(fs.readFileSync(file));
