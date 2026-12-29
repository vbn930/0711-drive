// Tests the committed game GLBs, not merely the pilot or collision rings.
// Run: node --test scripts/station/test-delivery-geometry.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const asset = new URL('../../assets/world/station/', import.meta.url);
const data = JSON.parse(readFileSync(new URL('station.json', asset), 'utf8'));
const stops = data.parts.find((p) => p.id === 'stops');
function inside(ring, x, z) {
  let odd = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if ((ring[i + 1] > z) !== (ring[j + 1] > z) &&
        x < ring[i] + (ring[j] - ring[i]) * (z - ring[i + 1]) / (ring[j + 1] - ring[i + 1])) odd = !odd;
  }
  return odd;
}
for (const lod of ['near', 'far']) test(`delivered ${lod} stops cover the cut exit wells`, async () => {
  const b = gunzipSync(readFileSync(new URL(stops[lod], asset)));
  const { scene } = await new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), '');
  scene.position.set(...stops.position);
  scene.updateMatrixWorld(true);
  const meshes = [];
  scene.traverse((object) => {
    if (object instanceof THREE.Mesh) {
      // Model materials on the floors are front-facing. A back-facing
      // surface cannot be relied on to close the opening.
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) material.side = THREE.FrontSide;
      meshes.push(object);
    }
  });
  assert.ok(meshes.length > 0);
  assert.equal(stops.openings.length, 2);
  const ray = new THREE.Raycaster();
  for (const [i, ring] of stops.openings.entries()) {
    const xs = ring.filter((_, n) => n % 2 === 0);
    const zs = ring.filter((_, n) => n % 2 === 1);
    let sampled = 0;
    const misses = [];
    // Dense deterministic grid, not a few centre points: the old far
    // asset lost a thin but several-square-metre area beside the escalator.
    for (let x = Math.min(...xs) + 0.05; x < Math.max(...xs); x += 0.2) {
      for (let z = Math.min(...zs) + 0.05; z < Math.max(...zs); z += 0.2) {
        if (!inside(ring, x, z)) continue;
        sampled++;
        ray.set(new THREE.Vector3(x, 10, z), new THREE.Vector3(0, -1, 0));
        if (!ray.intersectObjects(meshes, false).length) misses.push([+x.toFixed(2), +z.toFixed(2)]);
      }
    }
    assert.ok(sampled > 1000, 'test should cover each entire opening');
    assert.equal(misses.length, 0, `exit ${i} uncovered at ${JSON.stringify(misses.slice(0, 4))} (${misses.length}/${sampled} samples)`);
  }
});

const plaza = data.parts.find((p) => p.id === 'plaza');
for (const lod of ['near', 'far']) test(`delivered ${lod} plaza glass has no open crest seam`, async () => {
  const b = gunzipSync(readFileSync(new URL(plaza[lod], asset)));
  const { scene } = await new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), '');
  scene.updateMatrixWorld(true);
  const glass = [];
  scene.traverse((object) => {
    if (object instanceof THREE.Mesh && object.material.name === 'glass_roof') {
      object.material.side = THREE.DoubleSide;
      glass.push(object);
    }
  });
  assert.ok(glass.length > 0);
  const ray = new THREE.Raycaster();
  let sampled = 0, misses = 0;
  // Just inside the 11.9 m crest radius, mismatched polygons leave open
  // wedges where the outer band and the inner funnel ought to meet.
  for (let angle = 0; angle < 360; angle += 0.5) {
    const t = angle * Math.PI / 180;
    for (let r = 11.6; r < 11.87; r += 0.015) {
      sampled++;
      ray.set(new THREE.Vector3(r * Math.sin(t), 12, -r * Math.cos(t)), new THREE.Vector3(0, -1, 0));
      if (!ray.intersectObjects(glass, false).length) misses++;
    }
  }
  assert.ok(sampled > 10000);
  assert.equal(misses, 0, `glass crest open at ${misses}/${sampled} samples`);
});

test('camera walls cover the high end of sloped visual noise barrier in both LODs', async () => {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(data.cameraWalls.stops.flatMap(([x0, z0, x1, z1, foot, top]) => [
    x0, foot, z0, x1, foot, z1, x1, top, z1,
    x0, foot, z0, x1, top, z1, x0, top, z0,
  ]), 3));
  const wall = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  // Original longest segment, approaching its high end at world y=7.2.
  // Its previous analytical wall stopped at y=6.833 although the model
  // still had corrugated metal here.
  const a = [-140.4, -51.6], b = [-173.6, -33.5];
  const dx = b[0] - a[0], dz = b[1] - a[1], length = Math.hypot(dx, dz);
  const nx = -dz / length, nz = dx / length;
  for (const lod of ['near', 'far']) {
    const packed = gunzipSync(readFileSync(new URL(stops[lod], asset)));
    const { scene } = await new GLTFLoader().parseAsync(packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength), '');
    scene.position.set(...stops.position);
    scene.updateMatrixWorld(true);
    const metal = [];
    scene.traverse((object) => {
      if (object instanceof THREE.Mesh && object.material.name === 'metal_corrugated') {
        object.material.side = THREE.DoubleSide;
        metal.push(object);
      }
    });
    for (const t of [0.8, 0.9, 0.95]) {
      const x = a[0] + dx * t, z = a[1] + dz * t;
      const ray = new THREE.Raycaster(new THREE.Vector3(x + nx, 7.2, z + nz), new THREE.Vector3(-nx, 0, -nz), 0, 2);
      assert.ok(ray.intersectObjects(metal, false).length, `${lod}: visual barrier at t=${t}`);
      assert.ok(ray.intersectObject(wall, false).length, `${lod}: missing camera wall at t=${t}`);
    }
  }
  geo.dispose();
  wall.material.dispose();
});
