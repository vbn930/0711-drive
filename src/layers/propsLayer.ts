import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type {
  CircleCollider,
  HeightSampler,
  SegmentCollider,
  StaticCollider,
} from '../contracts/world.ts';
import type {
  ChunkContext,
  ChunkLayer,
  CreatePropsLayer,
  RoadEdgeBarrier,
  VegetationBundle,
} from '../contracts/app.ts';
import type {
  BranchClosureData,
  CampusMapData,
  SignData,
  TransitStopData,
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

function makeSignTexture(
  title: string,
  subtitle: string,
  bg = '#f8fafc',
  fg = '#0f172a',
  accent = '#1d4ed8',
): THREE.CanvasTexture | null {
  return makeCanvasTexture(512, 192, (ctx) => {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 512, 192);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 10;
    ctx.strokeRect(8, 8, 496, 176);
    ctx.fillStyle = accent;
    ctx.fillRect(8, 8, 496, 22);
    ctx.fillStyle = fg;
    ctx.font = 'bold 42px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(title, 256, 86, 460);
    if (subtitle) {
      ctx.fillStyle = '#334155';
      ctx.font = '600 26px "Segoe UI", Arial, sans-serif';
      ctx.fillText(subtitle, 256, 142, 460);
    }
  });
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
  materials: THREE.Material[];
  textures: THREE.Texture[];
  instancedMeshes: THREE.InstancedMesh[];
}

/** A flat roof at `height` standing on posts given as [x, z] (up to the roof) or [x, z, top]. */
function roofOnPosts(
  [width, thickness, length]: [number, number, number],
  height: number,
  posts: [number, number][],
  tall: [number, number, number][] = [],
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [new THREE.BoxGeometry(width, thickness, length).translate(0, height, 0)];
  for (const [x, z, top] of [...posts.map(([x, z]) => [x, z, height]), ...tall]) {
    parts.push(new THREE.BoxGeometry(0.1, top, 0.1).translate(x, top / 2, z));
  }
  const merged = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return merged;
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
 * Signs, bus stops, S-Bahn entrances, Allmandring gate, and instanced world-edge
 * road barriers from the world-frame map and optional `edgeBarriers` list.
 * Exposed as a ChunkLayer + static colliders (finite solid gates/barriers + shelter/pole colliders).
 */
export const createPropsLayer = (
  map: CampusMapData,
  heights: HeightSampler,
  edgeBarriers: readonly RoadEdgeBarrier[] = [],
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

  for (const stop of map.busStops) {
    const col: CircleCollider = {
      shape: 'circle',
      kind: 'prop',
      sourceId: `bus:${stop.id}`,
      x: stop.position[0],
      z: stop.position[1],
      radius: 1.4,
    };
    colliders.push(col);
  }

  for (const ent of map.subwayEntrances) {
    const col: CircleCollider = {
      shape: 'circle',
      kind: 'prop',
      sourceId: `sbahn:${ent.id}`,
      x: ent.position[0],
      z: ent.position[1],
      radius: 2.2,
    };
    colliders.push(col);
  }

  // Shared materials
  const metalMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.5 });
  const shelterGlassMat = new THREE.MeshStandardMaterial({
    color: 0x93c5fd,
    transparent: true,
    opacity: 0.55,
    roughness: 0.15,
  });
  const busYellowMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.45 });
  const sbahnGreenMat = new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.45 });
  const concreteMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.82 });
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

  // Shared reusable geometries
  const poleGeo = new THREE.CylinderGeometry(0.06, 0.06, 2.65, 6);
  const signBoardGeo = new THREE.BoxGeometry(3.2, 1.15, 0.08);
  // Roofs are merged with their posts so nothing floats and no draw call is added.
  const shelterRoofGeo = roofOnPosts([1.8, 0.12, 4.6], 2.55, [[-0.78, -2.1], [-0.78, 2.1], [0.75, -2.15], [0.75, 2.15]], [
    [-0.5, 2.5, 3.0], // carries the H disc
  ]);
  const shelterGlassGeo = new THREE.BoxGeometry(0.1, 2.2, 4.2);
  const hDiscGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.08, 10);
  const sbahnWellGeo = new THREE.BoxGeometry(4.4, 0.9, 3.2);
  const sbahnCanopyGeo = roofOnPosts([5.6, 0.22, 4.4], 3.1, [[-2.1, -1.5], [-2.1, 1.5], [2.1, -1.5], [2.1, 1.5]]);
  const gatePostGeo = new THREE.BoxGeometry(0.24, 1.3, 0.28);
  const edgeBarrierGeo = createEdgeBarrierGeometry();

  const sharedGeometries: THREE.BufferGeometry[] = [
    poleGeo,
    signBoardGeo,
    shelterRoofGeo,
    shelterGlassGeo,
    hDiscGeo,
    sbahnWellGeo,
    sbahnCanopyGeo,
    gatePostGeo,
    edgeBarrierGeo,
  ];
  const sharedMaterials: THREE.Material[] = [
    metalMat,
    shelterGlassMat,
    busYellowMat,
    sbahnGreenMat,
    concreteMat,
    barrierBeamMat,
    edgeBarrierMat,
  ];

  const mounted = new Map<string, MountedPropsChunk>();
  const dummy = new THREE.Object3D();

  function buildBusStop(stop: TransitStopData, y: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(stop.position[0], y, stop.position[1]);
    g.rotation.y = map.spawn.heading;

    const roof = new THREE.Mesh(shelterRoofGeo, metalMat);
    g.add(roof);

    const glass = new THREE.Mesh(shelterGlassGeo, shelterGlassMat);
    glass.position.set(0.75, 1.3, 0);
    g.add(glass);

    const hDisc = new THREE.Mesh(hDiscGeo, busYellowMat);
    hDisc.rotation.z = Math.PI / 2;
    hDisc.position.set(-0.5, 3.0, 2.5);
    g.add(hDisc);

    return g;
  }

  function buildSubwayEntrance(ent: TransitStopData, y: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(ent.position[0], y, ent.position[1]);
    g.rotation.y = map.spawn.heading;

    const well = new THREE.Mesh(sbahnWellGeo, concreteMat);
    well.position.set(0, 0.45, 0);
    g.add(well);

    const canopy = new THREE.Mesh(sbahnCanopyGeo, sbahnGreenMat);
    g.add(canopy);

    return g;
  }

  function buildSign(
    s: SignData,
    y: number,
    entryMaterials: THREE.Material[],
    entryTextures: THREE.Texture[],
  ): THREE.Group {
    const g = new THREE.Group();
    g.position.set(s.position[0], y, s.position[1]);
    g.rotation.y = s.facing;

    const pole = new THREE.Mesh(poleGeo, metalMat);
    pole.position.set(0, 1.325, -0.09);
    g.add(pole);

    const tex = makeSignTexture(s.text, s.subtext);
    if (tex) entryTextures.push(tex);
    const mat = new THREE.MeshStandardMaterial(
      tex ? { map: tex, roughness: 0.4 } : { color: 0xf8fafc, roughness: 0.4 },
    );
    entryMaterials.push(mat);

    const board = new THREE.Mesh(signBoardGeo, mat);
    board.position.set(0, 2.95, 0);
    g.add(board);

    return g;
  }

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
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    return inst;
  }

  const layer: ChunkLayer = {
    id: 'props',

    mount(chunk: ChunkContext): THREE.Object3D | null {
      const chunkStops = map.busStops.filter((s) => pointInChunk(s.position[0], s.position[1], chunk));
      const chunkSubs = map.subwayEntrances.filter((s) => pointInChunk(s.position[0], s.position[1], chunk));
      const chunkSigns = map.signs.filter((s) => pointInChunk(s.position[0], s.position[1], chunk));
      const chunkGates = gates.filter((g) => pointInChunk(g.position[0], g.position[1], chunk));
      const chunkBarriers = validEdgeBarriers.filter((b) => pointInChunk(b.x, b.z, chunk));

      if (
        chunkStops.length === 0 &&
        chunkSubs.length === 0 &&
        chunkSigns.length === 0 &&
        chunkGates.length === 0 &&
        chunkBarriers.length === 0
      ) {
        return null;
      }

      if (mounted.has(chunk.id)) {
        this.unmount(chunk.id);
      }

      const group = new THREE.Group();
      group.name = `props:${chunk.id}`;
      const geometries: THREE.BufferGeometry[] = [];
      const materials: THREE.Material[] = [];
      const textures: THREE.Texture[] = [];
      const instancedMeshes: THREE.InstancedMesh[] = [];

      for (const stop of chunkStops) {
        const y = heights.heightAt(stop.position[0], stop.position[1]);
        if (y !== null) group.add(buildBusStop(stop, y));
      }
      for (const ent of chunkSubs) {
        const y = heights.heightAt(ent.position[0], ent.position[1]);
        if (y !== null) group.add(buildSubwayEntrance(ent, y));
      }
      for (const s of chunkSigns) {
        const y = heights.heightAt(s.position[0], s.position[1]);
        if (y !== null) group.add(buildSign(s, y, materials, textures));
      }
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

      if (group.children.length === 0) return null;

      mounted.set(chunk.id, { group, geometries, materials, textures, instancedMeshes });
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
      for (const mat of entry.materials) mat.dispose();
      for (const tex of entry.textures) tex.dispose();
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
    { material: shelterGlassMat },
    { material: busYellowMat },
    { material: sbahnGreenMat },
    { material: concreteMat },
    { material: barrierBeamMat },
    { material: edgeBarrierMat, instanced: true },
  ];

  return { layer, colliders, warmupMaterials };
};
createPropsLayer satisfies CreatePropsLayer;
