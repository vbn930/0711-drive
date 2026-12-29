// Pure-JS glTF 2.0 binary (.glb) packer for generated building meshes.
// Uses KHR_mesh_quantization (int8 normals, uint8 RGBA vertex colours) matching v04-buildings/scripts/build-models.mjs.
// Zero Node-only dependencies (uses DataView + Uint8Array + TextEncoder).
import { SHARED_MATERIALS } from './shared-palette.js';

/**
 * Pack generator output ({ parts }) into a Uint8Array containing a valid .glb file.
 * @param {string} name
 * @param {{ parts: Array<{ material: string, position: Float32Array, normal: Float32Array, uv: Float32Array, color: Float32Array, index: Uint16Array | Uint32Array }> }} meshSet
 */
export function packToGlb(name, meshSet) {
  const chunks = [];
  const views = [];
  const accessors = [];
  const meshes = [];
  const nodes = [];
  const materials = [];
  let offset = 0;

  const addView = (bytes, target, accessor) => {
    const padLen = (4 - (bytes.byteLength % 4)) % 4;
    views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength, target });
    chunks.push(bytes);
    if (padLen) chunks.push(new Uint8Array(padLen));
    offset += bytes.byteLength + padLen;
    accessors.push({ bufferView: views.length - 1, ...accessor });
    return accessors.length - 1;
  };

  for (const part of meshSet.parts) {
    const spec = SHARED_MATERIALS[part.material];
    const N = part.position.length / 3;
    const posBytes = new Uint8Array(part.position.buffer, part.position.byteOffset, part.position.byteLength);
    const uvBytes = new Uint8Array(part.uv.buffer, part.uv.byteOffset, part.uv.byteLength);

    // Quantize normals to normalized int8 (stride 4)
    const norBuf = new Int8Array(N * 4);
    for (let i = 0; i < N; i++) {
      norBuf[i * 4] = Math.max(-127, Math.min(127, Math.round(part.normal[i * 3] * 127)));
      norBuf[i * 4 + 1] = Math.max(-127, Math.min(127, Math.round(part.normal[i * 3 + 1] * 127)));
      norBuf[i * 4 + 2] = Math.max(-127, Math.min(127, Math.round(part.normal[i * 3 + 2] * 127)));
      norBuf[i * 4 + 3] = 0;
    }

    // Quantize RGBA vertex colours to normalized uint8
    const colBuf = new Uint8Array(N * 4);
    for (let i = 0; i < N * 4; i++) {
      colBuf[i] = Math.max(0, Math.min(255, Math.round(part.color[i] * 255)));
    }

    const idxBytes = new Uint8Array(part.index.buffer, part.index.byteOffset, part.index.byteLength);
    const isU32 = part.index instanceof Uint32Array;

    // Bounding box for POSITION accessor
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < 3; j++) {
        const v = part.position[i * 3 + j];
        if (v < min[j]) min[j] = v;
        if (v > max[j]) max[j] = v;
      }
    }

    const posAcc = addView(posBytes, 34962, { componentType: 5126, count: N, type: 'VEC3', min, max });
    const norAcc = addView(new Uint8Array(norBuf.buffer), 34962, { componentType: 5120, normalized: true, count: N, type: 'VEC3' });
    views[accessors[norAcc].bufferView].byteStride = 4;
    const uvAcc = addView(uvBytes, 34962, { componentType: 5126, count: N, type: 'VEC2' });
    const colAcc = addView(colBuf, 34962, { componentType: 5121, normalized: true, count: N, type: 'VEC4' });
    const idxAcc = addView(idxBytes, 34963, { componentType: isU32 ? 5125 : 5123, count: part.index.length, type: 'SCALAR' });

    materials.push({
      name: part.material,
      pbrMetallicRoughness: {
        baseColorFactor: [0.6, 0.6, 0.6, spec.opacity ?? 1],
        metallicFactor: spec.metalness ?? 0,
        roughnessFactor: spec.roughness ?? 0.9,
      },
      ...(spec.opacity !== undefined ? { alphaMode: 'BLEND', doubleSided: true } : {}),
      extras: { sharedMaterial: part.material },
    });
    meshes.push({
      name: part.material,
      primitives: [
        {
          attributes: { POSITION: posAcc, NORMAL: norAcc, TEXCOORD_0: uvAcc, COLOR_0: colAcc },
          indices: idxAcc,
          material: materials.length - 1,
        },
      ],
    });
    nodes.push({ name: part.material, mesh: meshes.length - 1 });
  }

  const gltf = {
    asset: { version: '2.0', generator: 'v04-generator/0.1' },
    extensionsUsed: ['KHR_mesh_quantization'],
    extensionsRequired: ['KHR_mesh_quantization'],
    scene: 0,
    scenes: [{ name, nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials,
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: offset }],
  };

  const encoder = new TextEncoder();
  const jsonRaw = encoder.encode(JSON.stringify(gltf));
  const jsonPad = (4 - (jsonRaw.byteLength % 4)) % 4;
  const jsonLen = jsonRaw.byteLength + jsonPad;
  const totalLen = 12 + 8 + jsonLen + 8 + offset;

  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  // Header
  out.set([0x67, 0x6c, 0x54, 0x46], 0); // 'glTF'
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  // JSON chunk
  dv.setUint32(12, jsonLen, true);
  out.set([0x4a, 0x53, 0x4f, 0x4e], 16); // 'JSON'
  out.set(jsonRaw, 20);
  for (let i = 0; i < jsonPad; i++) out[20 + jsonRaw.byteLength + i] = 0x20;
  // BIN chunk
  const binStart = 20 + jsonLen;
  dv.setUint32(binStart, offset, true);
  out.set([0x42, 0x49, 0x4e, 0x00], binStart + 4); // 'BIN\0'
  let cur = binStart + 8;
  for (const c of chunks) {
    out.set(c, cur);
    cur += c.byteLength;
  }
  return out;
}
