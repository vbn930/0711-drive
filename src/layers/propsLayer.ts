import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type {
  HeightSampler,
  SegmentCollider,
  StaticCollider,
} from '../contracts/world.ts';
import type {
  ChunkContext,
  ChunkLayer,
  CreatePropsLayer,
  RoadEdgeBarrier,
  RoadGuardRail,
  VegetationBundle,
} from '../contracts/app.ts';
import type {
  BranchClosureData,
  CampusMapData,
} from '../types/map.ts';

function pointInChunk(x: number, z: number, chunk: ChunkContext): boolean {
  return (
    x >= chunk.originX &&
    x < chunk.originX + chunk.size &&
    z >= chunk.originZ &&
    z < chunk.originZ + chunk.size
  );
}

function makeCanvasTexture(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  draw(ctx);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeStripeTexture(): THREE.CanvasTexture | null {
  return makeCanvasTexture(256, 64, (ctx) => {
    for (let i = 0; i < 8; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#dc2626' : '#f8fafc';
      ctx.fillRect(i * 32, 0, 32, 64);
    }
  });
}

function appendBoxWithColor(
  width: number,
  height: number,
  depth: number,
  tx: number,
  ty: number,
  tz: number,
  colorHex: number,
  positions: number[],
  normals: number[],
  colors: number[],
): void {
  const box = new THREE.BoxGeometry(width, height, depth);
  box.translate(tx, ty, tz);
  const nonIndexed = box.index ? box.toNonIndexed() : box;
  const pos = nonIndexed.getAttribute('position');
  const norm = nonIndexed.getAttribute('normal');
  const c = new THREE.Color(colorHex);
  for (let i = 0; i < pos.count; i++) {
    positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
    normals.push(norm.getX(i), norm.getY(i), norm.getZ(i));
    colors.push(c.r, c.g, c.b);
  }
  if (nonIndexed !== box) nonIndexed.dispose();
  box.dispose();
}

/**
 * Unit-width (local X in [-0.5, +0.5]) red-white road-end guardrail + posts with
 * vertex colors so all barriers in a chunk render in a single InstancedMesh draw call.
 */
export function createEdgeBarrierGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];

  // Two steel posts (extend 0.12 m below y=0 so sloped terrain never exposes gaps)
  for (const px of [-0.43, 0.43]) {
    appendBoxWithColor(0.045, 1.24, 0.16, px, 0.5, 0, 0x334155, positions, normals, colors);
  }

  // Six alternating red/white upper guardrail segments spanning [-0.5, +0.5]
  const stripeCount = 6;
  const segW = 1 / stripeCount;
  for (let i = 0; i < stripeCount; i++) {
    const cx = -0.5 + (i + 0.5) * segW;
    const hex = i % 2 === 0 ? 0xdc2626 : 0xf8fafc;
    appendBoxWithColor(segW, 0.28, 0.12, cx, 0.98, 0, hex, positions, normals, colors);
  }

  // Lower horizontal rail
  appendBoxWithColor(0.9, 0.1, 0.08, 0, 0.48, 0, 0xcbd5e1, positions, normals, colors);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeBoundingSphere();
  return geo;
}

interface MountedPropsChunk {
  group: THREE.Group;
  geometries: THREE.BufferGeometry[];
  instancedMeshes: THREE.InstancedMesh[];
}

export interface PropsWarmupSpec {
  material: THREE.Material;
  instanced?: boolean;
  receiveShadow?: boolean;
  castShadow?: boolean;
}

export interface PropsLayerBundle extends VegetationBundle {
  warmupMaterials: readonly PropsWarmupSpec[];
}

/**
 * Allmandring gate and instanced world-edge
 * road barriers from the world-frame map and optional `edgeBarriers` list.
 * Bus stops and S-Bahn exits belong to the station layer.
 * `map.signs` (v0.1 placeholders) is not drawn: the campus signs layer shows the real signs.
 * Exposed as a ChunkLayer + static colliders (finite solid gates and barriers).
 */
export const createPropsLayer = (
  map: CampusMapData,
  heights: HeightSampler,
  edgeBarriers: readonly RoadEdgeBarrier[] = [],
  guardRails: readonly RoadGuardRail[] = [],
): PropsLayerBundle => {
  // Only the physical Allmandring gate is kept (branch-closure boundaries are removed in v0.2)
  const gates: BranchClosureData[] = map.branchClosures.filter((bc) => bc.kind === 'gate');
  const validEdgeBarriers = edgeBarriers.filter(
    (b) =>
      Number.isFinite(b.x) &&
      Number.isFinite(b.z) &&
      Number.isFinite(b.nx) &&
      Number.isFinite(b.nz) &&
      Number.isFinite(b.width) &&
      b.width > 0,
  );
  const validGuardRails = guardRails
    .map((rail) => ({
      points: rail.points.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])),
    }))
    .filter((rail) => rail.points.length >= 2);

  // Build static colliders at boot
  const colliders: StaticCollider[] = [];

  for (const gate of gates) {
    const [gx, gz] = gate.position;
    const [nx, nz] = gate.normal;
    // Perpendicular to gate normal along the beam
    const len = Math.hypot(nx, nz) || 1;
    const ux = -nz / len;
    const uz = nx / len;
    const halfW = gate.width * 0.5;
    const seg: SegmentCollider = {
      shape: 'segment',
      kind: 'prop',
      sourceId: `gate:${gate.id}`,
      ax: gx - ux * halfW,
      az: gz - uz * halfW,
      bx: gx + ux * halfW,
      bz: gz + uz * halfW,
    };
    colliders.push(seg);
  }

  for (let i = 0; i < validEdgeBarriers.length; i++) {
    const b = validEdgeBarriers[i];
    const len = Math.hypot(b.nx, b.nz) || 1;
    const ux = -b.nz / len;
    const uz = b.nx / len;
    const halfW = b.width * 0.5;
    const seg: SegmentCollider = {
      shape: 'segment',
      kind: 'prop',
      sourceId: `edge-barrier:${i}`,
      ax: b.x - ux * halfW,
      az: b.z - uz * halfW,
      bx: b.x + ux * halfW,
      bz: b.z + uz * halfW,
    };
    colliders.push(seg);
  }

  // Border guard rails are visual; the collision perimeter and road-end
  // barriers remain the authoritative blockers at the world edge.

  // Shared materials
  const metalMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.5 });
  const stripeTex = makeStripeTexture();
  const barrierBeamMat = new THREE.MeshStandardMaterial(
    stripeTex ? { map: stripeTex, roughness: 0.45 } : { color: 0xdc2626, roughness: 0.45 },
  );
  const edgeBarrierMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.45,
    metalness: 0.12,
    flatShading: true,
  });
  const guardRailMat = new THREE.MeshStandardMaterial({
    color: 0x9aa3a7,
    roughness: 0.5,
    metalness: 0.45,
    flatShading: true,
  });

  // Shared reusable geometries
  const gatePostGeo = new THREE.BoxGeometry(0.24, 1.3, 0.28);
  const edgeBarrierGeo = createEdgeBarrierGeometry();

  const sharedGeometries: THREE.BufferGeometry[] = [
    gatePostGeo,
    edgeBarrierGeo,
  ];
  const sharedMaterials: THREE.Material[] = [
    metalMat,
    barrierBeamMat,
    edgeBarrierMat,
    guardRailMat,
  ];

  const mounted = new Map<string, MountedPropsChunk>();
  const dummy = new THREE.Object3D();

  function buildGate(
    gate: BranchClosureData,
    y: number,
    entryGeometries: THREE.BufferGeometry[],
  ): THREE.Group {
    const g = new THREE.Group();
    g.position.set(gate.position[0], y, gate.position[1]);
    g.rotation.y = Math.atan2(gate.normal[0], gate.normal[1]);

    const beamGeo = new THREE.BoxGeometry(gate.width, 0.36, 0.24);
    entryGeometries.push(beamGeo);
    const beam = new THREE.Mesh(beamGeo, barrierBeamMat);
    beam.position.y = 1.05;
    g.add(beam);

    for (const px of [-gate.width * 0.44, gate.width * 0.44]) {
      const post = new THREE.Mesh(gatePostGeo, metalMat);
      post.position.set(px, 0.65, 0);
      g.add(post);
    }

    return g;
  }

  function buildEdgeBarriersMesh(
    chunkId: string,
    barriers: readonly RoadEdgeBarrier[],
  ): THREE.InstancedMesh | null {
    const seated: Array<{ barrier: RoadEdgeBarrier; y: number }> = [];
    for (const b of barriers) {
      const y = heights.heightAt(b.x, b.z);
      if (y === null || !Number.isFinite(y)) continue;
      seated.push({ barrier: b, y });
    }
    if (seated.length === 0) return null;

    const inst = new THREE.InstancedMesh(edgeBarrierGeo, edgeBarrierMat, seated.length);
    inst.name = `edge-barriers:${chunkId}`;
    for (let i = 0; i < seated.length; i++) {
      const { barrier, y } = seated[i];
      dummy.position.set(barrier.x, y, barrier.z);
      dummy.rotation.set(0, Math.atan2(barrier.nx, barrier.nz), 0);
      dummy.scale.set(barrier.width, 1, 1);
      if (barrier.kind === 'unmodeled-tunnel') {
        // Seat both ends on exact shared terrain, not a floating flat beam.
        const n = Math.hypot(barrier.nx, barrier.nz);
        const dx = barrier.nz / n * barrier.width / 2;
        const dz = -barrier.nx / n * barrier.width / 2;
        const left = heights.heightAt(barrier.x-dx, barrier.z-dz);
        const right = heights.heightAt(barrier.x+dx, barrier.z+dz);
        if (left !== null && right !== null) {
          dummy.position.y = (left+right)/2;
          const rise = right-left;
          dummy.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),Math.atan2(rise,barrier.width)));
          dummy.scale.x = Math.hypot(barrier.width,rise);
        }
      }
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    return inst;
  }

  function clipSegmentToChunk(
    ax: number,
    az: number,
    bx: number,
    bz: number,
    chunk: ChunkContext,
  ): [number, number, number, number] | null {
    const dx = bx - ax;
    const dz = bz - az;
    let t0 = 0;
    let t1 = 1;
    const edges: Array<[number, number]> = [
      [-dx, ax - chunk.originX],
      [dx, chunk.originX + chunk.size - ax],
      [-dz, az - chunk.originZ],
      [dz, chunk.originZ + chunk.size - az],
    ];
    for (const [p, q] of edges) {
      if (Math.abs(p) < 1e-9) {
        if (q < 0) return null;
        continue;
      }
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
    return [ax + dx * t0, az + dz * t0, ax + dx * t1, az + dz * t1];
  }

  function buildGuardRailMesh(
    chunk: ChunkContext,
    rails: readonly RoadGuardRail[],
  ): THREE.Mesh | null {
    const parts: THREE.BufferGeometry[] = [];
    const forward = new THREE.Vector3(0, 0, 1);
    const dir = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const addPost = (x: number, y: number, z: number) => {
      // Same 0.10 m depth as the W-beam so the visible inner face is the stop plane.
      const post = new THREE.BoxGeometry(0.10, 1.05, 0.16);
      post.translate(x, y + 0.42, z); // extends 0.10 m below terrain
      parts.push(post);
    };
    const addBeam = (
      ax: number,
      ay: number,
      az: number,
      bx: number,
      by: number,
      bz: number,
      height: number,
      thickness: number,
      lift: number,
    ) => {
      dir.set(bx - ax, by - ay, bz - az);
      const length = dir.length();
      if (length < 0.05) return;
      const beam = new THREE.BoxGeometry(thickness, height, length);
      quat.setFromUnitVectors(forward, dir.normalize());
      beam.applyQuaternion(quat);
      beam.translate((ax + bx) / 2, (ay + by) / 2 + lift, (az + bz) / 2);
      parts.push(beam);
    };
    for (const rail of rails) {
      for (let s = 1; s < rail.points.length; s++) {
        const clipped = clipSegmentToChunk(
          rail.points[s - 1][0],
          rail.points[s - 1][1],
          rail.points[s][0],
          rail.points[s][1],
          chunk,
        );
        if (!clipped) continue;
        const [ax, az, bx, bz] = clipped;
        const length = Math.hypot(bx - ax, bz - az);
        if (length < 0.05) continue;
        const steps = Math.max(1, Math.ceil(length / 4));
        const stations: Array<{ x: number; y: number; z: number }> = [];
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          const x = ax + (bx - ax) * t;
          const z = az + (bz - az) * t;
          const y = heights.heightAt(x, z);
          if (y === null || !Number.isFinite(y)) continue;
          stations.push({ x, y, z });
        }
        for (let k = 0; k < stations.length; k++) {
          addPost(stations[k].x, stations[k].y, stations[k].z);
          if (k === 0) continue;
          const a = stations[k - 1];
          const b = stations[k];
          addBeam(a.x, a.y, a.z, b.x, b.y, b.z, 0.30, 0.10, 0.68); // W-beam
          addBeam(a.x, a.y, a.z, b.x, b.y, b.z, 0.10, 0.07, 0.42); // lower rail
        }
      }
    }
    if (parts.length === 0) return null;
    const merged = mergeGeometries(parts);
    for (const part of parts) part.dispose();
    if (!merged) return null;
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, guardRailMat);
    mesh.name = `guard-rails:${chunk.id}`;
    return mesh;
  }

  const layer: ChunkLayer = {
    id: 'props',

    mount(chunk: ChunkContext): THREE.Object3D | null {
      const chunkGates = gates.filter((g) => pointInChunk(g.position[0], g.position[1], chunk));
      const chunkBarriers = validEdgeBarriers.filter((b) => pointInChunk(b.x, b.z, chunk));
      const chunkRails = validGuardRails.filter((rail) =>
        rail.points.some(([px, pz], i) => {
          if (pointInChunk(px, pz, chunk)) return true;
          if (i === 0) return false;
          return clipSegmentToChunk(rail.points[i - 1][0], rail.points[i - 1][1], px, pz, chunk) !== null;
        }),
      );

      if (
        chunkGates.length === 0 &&
        chunkBarriers.length === 0 &&
        chunkRails.length === 0
      ) {
        return null;
      }

      if (mounted.has(chunk.id)) {
        this.unmount(chunk.id);
      }

      const group = new THREE.Group();
      group.name = `props:${chunk.id}`;
      const geometries: THREE.BufferGeometry[] = [];
      const instancedMeshes: THREE.InstancedMesh[] = [];

      for (const g of chunkGates) {
        const y = heights.heightAt(g.position[0], g.position[1]);
        if (y !== null) group.add(buildGate(g, y, geometries));
      }
      if (chunkBarriers.length > 0) {
        const inst = buildEdgeBarriersMesh(chunk.id, chunkBarriers);
        if (inst) {
          group.add(inst);
          instancedMeshes.push(inst);
        }
      }
      if (chunkRails.length > 0) {
        const rails = buildGuardRailMesh(chunk, chunkRails);
        if (rails) {
          group.add(rails);
          geometries.push(rails.geometry);
        }
      }

      if (group.children.length === 0) return null;

      mounted.set(chunk.id, { group, geometries, instancedMeshes });
      return group;
    },

    setStride(_chunk: ChunkContext): void {
      // Props stay visible on loaded chunks
    },

    unmount(chunkId: string): void {
      const entry = mounted.get(chunkId);
      if (!entry) return;
      for (const inst of entry.instancedMeshes) inst.dispose();
      for (const geo of entry.geometries) geo.dispose();
      entry.group.clear();
      mounted.delete(chunkId);
    },

    dispose(): void {
      for (const chunkId of [...mounted.keys()]) {
        this.unmount(chunkId);
      }
      for (const geo of sharedGeometries) geo.dispose();
      for (const mat of sharedMaterials) mat.dispose();
      stripeTex?.dispose();
    },
  };

  const warmupMaterials: PropsWarmupSpec[] = [
    { material: metalMat },
    { material: barrierBeamMat },
    { material: edgeBarrierMat, instanced: true },
    { material: guardRailMat },
  ];

  return { layer, colliders, warmupMaterials };
};
createPropsLayer satisfies CreatePropsLayer;
