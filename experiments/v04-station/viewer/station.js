// The S-Bahn station and its bus stops as a layer for the comparison page: models, instanced repeats, and the real opening
// in the game's ground. Everything is taken from lib/layout.mjs, so the page, the models and the opening test agree.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BARRIER_ORIGIN, COLLIDERS, LOOP_WALL_ORIGIN, OPENINGS, PLACED, PLAZA } from '../lib/layout.mjs';
import { cutOpenings } from '../lib/opening.mjs';
import { fillJoints } from '../lib/road-joints.mjs';

const NAMES = ['plaza', 'plaza-far', 'exit-a', 'exit-b', 'shelter', 'shelter-west', 'stop-post', 'display', 'vitrine', 'bus-marking', 'barrier', 'pavement', 'loop-wall'];
const GROUND = /_terrain$|^road-(gravel|shoulders|asphalt|markings):/;

export async function createStation({ loader, shared, world, roads = [] }) {
  const models = {};
  await Promise.all(NAMES.map(async n => { models[n] = shared.apply((await loader.loadAsync(new URL(`../glb/${n}.glb`, import.meta.url).href)).scene); }));
  const root = new THREE.Group(), near = models.plaza.clone(), far = models['plaza-far'].clone(), rest = new THREE.Group();
  root.name = 'sbahn-station';
  near.position.set(PLAZA.x, 0, PLAZA.z); far.position.copy(near.position);
  root.add(near, far, rest);
  for (const [name, [x, z]] of [['barrier', BARRIER_ORIGIN], ['pavement', BARRIER_ORIGIN], ['loop-wall', LOOP_WALL_ORIGIN]]) { const m = models[name].clone(); m.position.set(x, 0, z); rest.add(m); }
  // Every other object is drawn instanced: one draw call per material, however many stops there are.
  const up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
  for (const name of new Set(PLACED.map(p => p.model))) {
    const places = PLACED.filter(p => p.model === name).map(p => {
      const y = p.y ?? world.heights.heightAt(p.at[0], p.at[1]);
      if (y === null) throw new Error(`${name} stands outside the campus`);
      const turn = new THREE.Quaternion().setFromAxisAngle(up, p.rotation);
      if (name === 'bus-marking') { // paint follows the slope of the road
        const h = (dx, dz) => world.heights.heightAt(p.at[0] + dx, p.at[1] + dz) ?? y;
        turn.premultiply(new THREE.Quaternion().setFromUnitVectors(up, new THREE.Vector3(h(-1.2, 0) - h(1.2, 0), 2.4, h(0, -1.2) - h(0, 1.2)).normalize()));
      }
      return new THREE.Matrix4().compose(new THREE.Vector3(p.at[0], y, p.at[1]), turn, one);
    });
    models[name].updateMatrixWorld(true);
    models[name].traverse(o => {
      if (!o.isMesh) return;
      const mesh = new THREE.InstancedMesh(o.geometry, o.material, places.length);
      places.forEach((m, i) => mesh.setMatrixAt(i, m.clone().multiply(o.matrixWorld)));
      mesh.name = name; mesh.castShadow = o.castShadow; mesh.receiveShadow = o.receiveShadow; mesh.computeBoundingSphere(); rest.add(mesh);
    });
  }
  // Gaps of the game's roads at the bends near the station, filled with the road's own materials.
  const fill = fillJoints(roads, (x, z) => world.heights.heightAt(x, z), PLACED.map(p => p.at), 60);
  for (const [name, points] of [['road-asphalt', fill.asphalt], ['road-shoulders', fill.shoulder]]) {
    if (!points.length) continue;
    let road; world.root.traverse(o => { if (o.name.startsWith(name + ':')) road ??= o; });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(points, 3)); g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(points.length / 3 * 2), 2)); g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, road.material); mesh.name = `joint-${name}`; mesh.receiveShadow = true; rest.add(mesh);
  }
  // Collision lines, drawn as red fences on request.
  const fences = new THREE.Group(), red = new THREE.MeshBasicMaterial({ color: 0xe0202c, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }), parts = [];
  for (const c of COLLIDERS) {
    const g = c.shape === 'segment' ? new THREE.PlaneGeometry(Math.hypot(c.bx - c.ax, c.bz - c.az), 1.4).rotateY(-Math.atan2(c.bz - c.az, c.bx - c.ax)) : new THREE.CylinderGeometry(c.radius, c.radius, 1.4, 16, 1, true);
    const x = c.shape === 'segment' ? (c.ax + c.bx) / 2 : c.x, z = c.shape === 'segment' ? (c.az + c.bz) / 2 : c.z;
    parts.push(g.translate(x, (world.heights.heightAt(x, z) ?? PLAZA.ground) + 0.7, z));
  }
  fences.add(new THREE.Mesh(mergeGeometries(parts.map(g => g.toNonIndexed())), red)); fences.visible = false; root.add(fences);

  const cuts = new Map(); // ground mesh -> { whole, open }; a mesh the streamer rebuilds is a new key
  const report = { milliseconds: 0, meshes: {} };
  return {
    root, models, report,
    set({ lod, openings, colliders }) { near.visible = lod === 'near'; far.visible = lod === 'far'; fences.visible = colliders === 'on'; this.openings = openings; },
    /** Cuts every ground mesh that is new since the last call. Cheap when nothing changed. */
    update() {
      for (const mesh of cuts.keys()) if (!mesh.parent) { cuts.get(mesh).open?.dispose(); cuts.delete(mesh); }
      world.root.traverse(mesh => {
        if (!mesh.isMesh || !GROUND.test(mesh.name)) return;
        let c = cuts.get(mesh);
        if (!c) {
          cuts.set(mesh, c = { whole: mesh.geometry, open: null });
          mesh.updateWorldMatrix(true, false);
          const e = mesh.matrixWorld.elements, box = new THREE.Box3().setFromBufferAttribute(c.whole.attributes.position);
          const rings = OPENINGS.map(o => o.ring.map(([x, z]) => [x - e[12], z - e[14]])).filter(r => r.some(([x, z]) => x > box.min.x && x < box.max.x && z > box.min.z && z < box.max.z));
          if (rings.length) {
            const t = performance.now(), cut = cutOpenings({ attributes: c.whole.attributes, index: c.whole.index?.array ?? Uint32Array.from({ length: c.whole.attributes.position.count }, (_, i) => i) }, rings);
            const ms = performance.now() - t;
            if (cut.trianglesCut) {
              const g = c.open = new THREE.BufferGeometry();
              for (const [n, a] of Object.entries(cut.attributes)) g.setAttribute(n, new THREE.BufferAttribute(a.array, a.itemSize));
              g.setIndex(new THREE.BufferAttribute(cut.index, 1)); g.computeBoundingSphere(); g.computeBoundingBox();
            }
            report.meshes[mesh.name] = { milliseconds: +ms.toFixed(2), trianglesCut: cut.trianglesCut, triangles: cut.index.length / 3, before: (c.whole.index?.count ?? c.whole.attributes.position.count) / 3 };
            report.milliseconds += ms;
          }
        }
        const want = this.openings !== 'off' && c.open ? c.open : c.whole;
        if (mesh.geometry !== want) mesh.geometry = want;
      });
    },
  };
}
