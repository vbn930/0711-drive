import { createHash } from 'node:crypto';
import fs from 'node:fs';

const here = new URL('./', import.meta.url);

function inspect(data) {
  const jsonLength = data.readUInt32LE(12);
  const gltf = JSON.parse(data.subarray(20, 20 + jsonLength));
  const binary = data.subarray(28 + jsonLength);
  const embedded = gltf.images?.length ?? 0;
  if (embedded || gltf.textures?.length) throw new Error('Unexpected embedded texture');

  function values(index, width) {
    const acc = gltf.accessors[index];
    const view = gltf.bufferViews[acc.bufferView];
    const [size, read] = {
      5120: [1, 'readInt8'], 5123: [2, 'readUInt16LE'],
      5125: [4, 'readUInt32LE'], 5126: [4, 'readFloatLE'],
    }[acc.componentType];
    const start = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const stride = view.byteStride ?? width * size;
    return Array.from({ length: acc.count }, (_, i) =>
      Array.from({ length: width }, (_, j) => binary[read](start + i * stride + j * size)),
    );
  }

  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const primitives = [];
  for (const mesh of gltf.meshes) {
    for (const primitive of mesh.primitives) {
      const positions = values(primitive.attributes.POSITION, 3);
      const normals = values(primitive.attributes.NORMAL, 3);
      const indices = values(primitive.indices, 1).flat();
      const vertices = new Map(), incidence = new Map();
      const welded = positions.map(p => {
        const key = p.join(',');
        if (!vertices.has(key)) vertices.set(key, vertices.size);
        p.forEach((v, j) => { min[j] = Math.min(min[j], v); max[j] = Math.max(max[j], v); });
        return vertices.get(key);
      });
      const dot = (a, b) => a.reduce((s, v, j) => s + v * b[j], 0);
      const sub = (a, b) => a.map((v, j) => v - b[j]);
      const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a];
      let degenerate = 0, opposing = 0, volume = 0;
      for (let i = 0; i < indices.length; i += 3) {
        const face = indices.slice(i, i + 3);
        const [a, b, c] = face.map(j => positions[j]);
        const normal = cross(sub(b, a), sub(c, a));
        if (Math.hypot(...normal) < 1e-10) degenerate++;
        if (face.reduce((sum, j) => sum + dot(normal, normals[j]), 0) <= 0) opposing++;
        volume += dot(a, cross(b, c)) / 6;
        for (let j = 0; j < 3; j++) {
          const u = welded[face[j]], v = welded[face[(j + 1) % 3]];
          const key = u < v ? `${u}/${v}` : `${v}/${u}`;
          const edge = incidence.get(key) ?? { count: 0, direction: 0 };
          edge.count++;
          edge.direction += u < v ? 1 : -1;
          incidence.set(key, edge);
        }
      }
      const edges = [...incidence.values()];
      primitives.push({
        material: gltf.materials[primitive.material].name,
        triangles: indices.length / 3,
        degenerate_triangles: degenerate,
        opposite_average_normal: opposing,
        open_edges: edges.filter(e => e.count === 1).length,
        nonmanifold_edges: edges.filter(e => e.count > 2).length,
        unbalanced_oriented_edges: edges.filter(e => e.direction !== 0).length,
        signed_volume_m3: Number(volume.toFixed(3)),
      });
    }
  }

  return {
    sha256: createHash('sha256').update(data).digest('hex'),
    bytes: data.length,
    triangles: primitives.reduce((sum, p) => sum + p.triangles, 0),
    draw_calls: primitives.length,
    embedded_images: embedded,
    glb_bounds_m: [min, max],
    primitives,
  };
}

const report = {
  method: 'Exact packed-position weld per primitive, oriented edge incidence, opposing vertex normals, degeneracy and signed volume. Sculta checks source components separately.',
  limits: 'Primitive-local closure and winding do not measure physical clearances or prove separation between materials.',
  results: {},
};
let valid = true;
for (const name of ['nwz1.glb', 'nwz1-far.glb']) {
  const result = inspect(fs.readFileSync(new URL(`glb/${name}`, here)));
  const far = name.endsWith('-far.glb');
  report.results[name] = result;
  console.log(name, result.bytes, result.triangles, result.draw_calls, result.sha256);
  const bad = result.primitives.filter(p => p.degenerate_triangles || p.opposite_average_normal ||
    p.open_edges || p.nonmanifold_edges || p.unbalanced_oriented_edges || p.signed_volume_m3 <= 0);
  if (bad.length) console.error('Invalid packed primitives', bad);
  valid &&= !bad.length && result.triangles <= (far ? 1500 : 30000) && result.draw_calls <= (far ? 2 : 6);
}
if (!valid) process.exit(1);
const reportFile = new URL('validation.json', here);
const output = JSON.stringify(report, null, 2) + '\n';
if (process.argv.includes('--write')) fs.writeFileSync(reportFile, output);
else if (fs.readFileSync(reportFile, 'utf8').replaceAll('\r\n', '\n') !== output) {
  throw new Error('validation.json differs from the packed mesh report');
}
