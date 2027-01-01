/**
 * Campus signs as one chunk layer: every face lives in one atlas built at boot,
 * and the signs of a chunk are one merged mesh sharing one material. Nothing is
 * compiled or uploaded when a sign first comes into view apart from that mesh.
 * Ordinary atlas signs remain visual-only. Approved untextured parody meshes
 * are owned by this same layer with their own solid parts and shared material.
 */
import * as THREE from 'three';
import type { ChunkContext, ChunkLayer, QualityProfile } from '../contracts/app.ts';
import type { HeightSampler } from '../contracts/world.ts';
import { canvasMeasure, drawFace, FONT_FAMILY, packFaces, type Packing, type Region } from './atlas.ts';
import { layoutSign, type SignLayout } from './layout.ts';
import { SIGNS_SCHEMA, type SignRecord, type SignsAsset, type ParodySignRecord, type CampusSignRecord } from './types.ts';
import { isParody, validParody, makeParodyMeshGeometry, parodySolid } from './parodyGeometry.ts';

/** Atlas size and texel density: sharp at a few metres, a plain panel far off through mipmaps. */
export const ATLAS: Record<QualityProfile, { width: number; height: number; pixelsPerMetre: number; rangeM: number }> = {
  desktop: { width: 4096, height: 2048, pixelsPerMetre: 340, rangeM: 170 },
  mobile: { width: 2048, height: 2048, pixelsPerMetre: 240, rangeM: 110 },
};

const THICKNESS = 0.04;

export function parseSignsAsset(data: unknown): SignsAsset {
  const asset = data as Partial<SignsAsset> | null;
  if (asset?.schema !== SIGNS_SCHEMA || !Array.isArray(asset.signs)) throw new Error('Campus sign data has an unsupported schema');
  return asset as SignsAsset;
}

export interface SignGeometry {
  position: number[];
  normal: number[];
  uv: number[];
  color: number[];
}

type Vec3 = [number, number, number];

function quad(out: SignGeometry, corners: [Vec3, Vec3, Vec3, Vec3], normal: Vec3, uv: [number, number, number, number], color: THREE.Color): void {
  const [tl, bl, br, tr] = corners;
  const [u0, v0, u1, v1] = uv;
  const uvs: [number, number][] = [[u0, v1], [u0, v0], [u1, v0], [u1, v1]];
  for (const i of [0, 1, 2, 0, 2, 3]) {
    const p = [tl, bl, br, tr][i];
    out.position.push(p[0], p[1], p[2]);
    out.normal.push(normal[0], normal[1], normal[2]);
    out.uv.push(uvs[i][0], uvs[i][1]);
    out.color.push(color.r, color.g, color.b);
  }
}

const regionUv = (packing: Packing, r: Region): [number, number, number, number] => [
  r.x / packing.width,
  1 - (r.y + r.h) / packing.height,
  (r.x + r.w) / packing.width,
  1 - r.y / packing.height,
];

/** A thin box whose front (and optionally back) shows a face. */
function slab(
  out: SignGeometry,
  centre: Vec3,
  yaw: number,
  width: number,
  height: number,
  depth: number,
  front: [number, number, number, number] | null,
  back: [number, number, number, number] | null,
  plain: [number, number, number, number],
  colour: THREE.Color,
  roll = 0,
): void {
  const n: Vec3 = [Math.sin(yaw), 0, Math.cos(yaw)];
  const flat: Vec3 = [Math.cos(yaw), 0, -Math.sin(yaw)];
  const right: Vec3 = [flat[0] * Math.cos(roll), Math.sin(roll), flat[2] * Math.cos(roll)];
  const up: Vec3 = [-flat[0] * Math.sin(roll), Math.cos(roll), -flat[2] * Math.sin(roll)];
  const at = (x: number, y: number, z: number): Vec3 => [
    centre[0] + right[0] * x + up[0] * y + n[0] * z,
    centre[1] + right[1] * x + up[1] * y + n[1] * z,
    centre[2] + right[2] * x + up[2] * y + n[2] * z,
  ];
  const neg = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
  const w = width / 2;
  const h = height / 2;
  const d = depth / 2;
  const white = new THREE.Color(1, 1, 1);
  quad(out, [at(-w, h, d), at(-w, -h, d), at(w, -h, d), at(w, h, d)], n, front ?? plain, front ? white : colour);
  quad(out, [at(w, h, -d), at(w, -h, -d), at(-w, -h, -d), at(-w, h, -d)], neg(n), back ?? plain, back ? white : colour);
  quad(out, [at(w, h, d), at(w, -h, d), at(w, -h, -d), at(w, h, -d)], right, plain, colour);
  quad(out, [at(-w, h, -d), at(-w, -h, -d), at(-w, -h, d), at(-w, h, d)], neg(right), plain, colour);
  quad(out, [at(-w, h, -d), at(-w, h, d), at(w, h, d), at(w, h, -d)], up, plain, colour);
  quad(out, [at(-w, -h, d), at(-w, -h, -d), at(w, -h, -d), at(w, -h, d)], neg(up), plain, colour);
}

/** World-space triangles of one sign standing on the ground. */
export function buildSignGeometry(
  sign: SignRecord,
  layout: SignLayout,
  faceUv: (panel: number) => [number, number, number, number],
  plain: [number, number, number, number],
  heightAt: (x: number, z: number) => number | null,
): SignGeometry {
  const out: SignGeometry = { position: [], normal: [], uv: [], color: [] };
  const ground = heightAt(sign.x, sign.z) ?? 0;
  const right = (yaw: number): [number, number] => [Math.cos(yaw), -Math.sin(yaw)];
  const normal = (yaw: number): [number, number] => [Math.sin(yaw), Math.cos(yaw)];
  const backColor = new THREE.Color(layout.backColor);
  layout.panels.forEach((panel, i) => {
    const yaw = sign.yaw + panel.yaw;
    const [rx, rz] = right(sign.yaw);
    const uv = faceUv(i);
    slab(out, [sign.x + rx * panel.offset, ground + panel.bottom + panel.face.h / 2, sign.z + rz * panel.offset], yaw,
      panel.face.w, panel.face.h, sign.mount === 'posts' ? THICKNESS : 0.03, uv, panel.twoSided ? uv : null, plain, backColor);
  });
  const postColor = new THREE.Color(layout.postColor);
  const [rx, rz] = right(sign.yaw);
  const [nx, nz] = normal(sign.yaw);
  for (const post of layout.posts) {
    const x = sign.x + rx * post.offset + nx * post.depth;
    const z = sign.z + rz * post.offset + nz * post.depth;
    if (post.lean !== undefined) {
      // A brace: a slanted bar between the legs, below the panel.
      const rise = post.top * Math.abs(Math.cos(post.lean));
      slab(out, [x, ground + rise / 2, z], sign.yaw, post.radius * 2, post.top, post.radius * 2, null, null, plain, postColor, post.lean);
    } else {
      // Sunk a little so a slope never leaves a gap under a leg.
      const foot = Math.min(ground, heightAt(x, z) ?? ground) - 0.2;
      const top = ground + post.top;
      slab(out, [x, (foot + top) / 2, z], sign.yaw, post.radius * 2, top - foot, post.radius * 2, null, null, plain, postColor);
    }
  }
  return out;
}

export interface SignsLayer extends ChunkLayer {
  readonly warmupMaterials: readonly { material: THREE.Material }[];
  /** Bytes of the atlas on the GPU, mipmaps included. */
  readonly textureBytes: number;
  /** Hides the signs of chunks further than the range, scaled by the quality level. */
  update(x: number, z: number, viewDistanceScale: number): void;
}

interface Entry {
  sign: SignRecord;
  geometry: SignGeometry;
}

export function createSignsLayerFromParts(
  entries: readonly Entry[],
  material: THREE.MeshStandardMaterial,
  textureBytes: number,
  rangeM: number,
  parodies: readonly ParodySignRecord[] = [],
  profile: QualityProfile = 'desktop',
  hostLevel: (id:string)=>'near'|'far'|null = ()=>null,
): SignsLayer {
  const parodyMaterial = parodies.length ? new THREE.MeshStandardMaterial({vertexColors:true, roughness:.85, metalness:0}) : null;
  const parodyMounted = new Map<string,{sign:ParodySignRecord,near:THREE.Mesh,far:THREE.Mesh|null}[]>();
  const staticColliders=parodies.flatMap(s=>parodySolid(s).colliders);
  const staticFootprints=parodies.flatMap(s=>parodySolid(s).footprints);
  const mounted = new Map<string, { mesh: THREE.Mesh; box: THREE.Box3 }>();

  const unmount = (chunkId: string) => {
    const entry = mounted.get(chunkId);
    if(entry){entry.mesh.geometry.dispose();entry.mesh.removeFromParent();mounted.delete(chunkId);}
    for(const entry of parodyMounted.get(chunkId)??[]){
      entry.near.geometry.dispose();entry.near.removeFromParent();
      entry.far?.geometry.dispose();entry.far?.removeFromParent();
    }
    parodyMounted.delete(chunkId);
  };

  return {
    id: 'signs',
    warmupMaterials: parodyMaterial ? [{ material },{material:parodyMaterial}] : [{ material }],
    textureBytes,staticColliders,staticFootprints,
    mount(chunk: ChunkContext): THREE.Object3D | null {
      const owns = (sign:{x:number,z:number})=>sign.x >= chunk.originX && sign.x < chunk.originX + chunk.size && sign.z >= chunk.originZ && sign.z < chunk.originZ + chunk.size;
      const here=entries.filter(({sign})=>owns(sign));
      const hereParody=parodies.filter(s=>owns(s)&&(!s.parody.lod2HostId||chunk.keptLod2Ids?.has(s.parody.lod2HostId)));
      if (!here.length&&!hereParody.length) return null;
      unmount(chunk.id);
      const group = hereParody.length?new THREE.Group():null;
      if(group&&parodyMaterial){
        const mountedHere=hereParody.map(sign=>{
          const near=new THREE.Mesh(makeParodyMeshGeometry(sign,'near'),parodyMaterial);near.name=sign.id+':near';
          if(sign.parody.hostBuildingId)near.visible=false;
          const far=sign.parody.far.position.length?new THREE.Mesh(makeParodyMeshGeometry(sign,'far'),parodyMaterial):null;
          if(far){far.name=sign.id+':far';far.visible=false;group.add(far);}
          group.add(near);return{sign,near,far};
        });
        parodyMounted.set(chunk.id,mountedHere);
      }
      if(!here.length)return group;
      const geometry = new THREE.BufferGeometry();
      for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2], ['color', 3]] as const) {
        const data = new Float32Array(here.reduce((sum, e) => sum + e.geometry[name].length, 0));
        let offset = 0;
        for (const e of here) {
          data.set(e.geometry[name], offset);
          offset += e.geometry[name].length;
        }
        geometry.setAttribute(name, new THREE.BufferAttribute(data, size));
      }
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `signs:${chunk.id}`;
      mounted.set(chunk.id, { mesh, box: geometry.boundingBox!.clone() });
      if(group){group.add(mesh);return group;}
      return mesh;
    },
    setStride() {},
    unmount,
    setLight: ({ ownLight }) => void (material.emissiveIntensity = ownLight.signs),
    update(x, z, viewDistanceScale) {
      const range = rangeM * viewDistanceScale;
      for (const { mesh, box } of mounted.values()) {
        const dx = Math.max(box.min.x - x, 0, x - box.max.x);
        const dz = Math.max(box.min.z - z, 0, z - box.max.z);
        mesh.visible = dx * dx + dz * dz < range * range;
      }
      for(const here of parodyMounted.values())for(const {sign,near,far} of here){
        const distance=Math.hypot(sign.x-x,sign.z-z);
        const limit=(profile==='mobile'?sign.parody.switchDistanceMobileM:sign.parody.switchDistanceM)*viewDistanceScale;
        const host=sign.parody.hostBuildingId;
        // Photo-backed facade signs must not remain on a different far/LoD2
        // shell or during asynchronous near mesh loading.
        near.visible=distance<=limit&&(!host||hostLevel(host)==='near');
        if(far)far.visible=!host&&distance>limit&&distance<range;
      }
    },
    dispose() {
      for (const id of new Set([...mounted.keys(),...parodyMounted.keys()])) unmount(id);
      material.map?.dispose();
      material.dispose();
      parodyMaterial?.dispose();
    },
  };
}

async function loadFonts(base: string): Promise<FontFace[]> {
  return Promise.all(([['Regular', 'normal'], ['Bold', 'bold']] as const).map(async ([file, weight]) => {
    const response = await fetch(`${base}SignSans-${file}.ttf`);
    if (!response.ok) throw new Error(`Sign font failed to load (${response.status})`);
    return new FontFace(FONT_FAMILY, await response.arrayBuffer(), { weight }).load();
  }));
}

/** Split committed signs into atlas entries and valid parody meshes; a valid replacement hides its old sign. */
export function partitionCampusSigns(all: readonly CampusSignRecord[], heights: HeightSampler, detailedBuildingIds: ReadonlySet<string> = new Set()): { signs: SignRecord[]; parodies: ParodySignRecord[] } {
  const parodies = all.filter(isParody).filter((s) => validParody(s, heights, detailedBuildingIds));
  const replacements = new Set(parodies.map((s) => s.parody.replaceSignId).filter(Boolean));
  const signs = all.filter((s): s is SignRecord => !isParody(s) && !replacements.has(s.id));
  return { signs, parodies };
}

/** Loads the data and fonts, typesets every sign into the atlas and returns the layer. */
export async function createSignsLayer(
  assetBase: string,
  heights: HeightSampler,
  profile: QualityProfile,
  maxAnisotropy: number,
  hostLevel: (id:string)=>'near'|'far'|null = ()=>null,
  detailedBuildingIds: ReadonlySet<string> = new Set(),
): Promise<SignsLayer> {
  const base = `${assetBase}derived/signs/`;
  const [response, fonts] = await Promise.all([fetch(`${base}signs.json`), loadFonts(base)]);
  if (!response.ok) throw new Error(`Campus sign data failed to load (${response.status})`);
  const { signs:all } = parseSignsAsset(await response.json());
  const { signs, parodies } = partitionCampusSigns(all, heights, detailedBuildingIds);

  const spec = ATLAS[profile];
  const canvas = document.createElement('canvas');
  canvas.width = spec.width;
  canvas.height = spec.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Campus sign atlas has no 2D context');
  const added: FontFace[] = [];
  let layouts: SignLayout[];
  let packing: Packing;
  try {
    for (const font of fonts) {
      document.fonts.add(font);
      added.push(font);
    }
    const measure = canvasMeasure(ctx);
    layouts = signs.map((sign) => layoutSign(sign, measure));
    const faces = layouts.flatMap((layout) => layout.panels.map((p) => p.face));
    packing = packFaces(faces, spec.width, spec.height, spec.pixelsPerMetre);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, packing.white.w + 2 * packing.white.x, packing.white.h + 2 * packing.white.y);
    faces.forEach((face, i) => drawFace(ctx, face, packing.regions[i]));
  } finally {
    // All text is baked into the canvas. Do not retain duplicate FontFaces on
    // restart, on partial loading failure, or after the layer has been disposed.
    for (const font of added) document.fonts.delete(font);
  }

  const uv = regionUv(packing, packing.white);
  // Sample the middle of the white patch only.
  const plain: [number, number, number, number] = [(uv[0] + uv[2]) / 2, (uv[1] + uv[3]) / 2, (uv[0] + uv[2]) / 2, (uv[1] + uv[3]) / 2];
  const heightAt = (x: number, z: number) => heights.heightAt(x, z);
  let first = 0;
  const entries = signs.map((sign, i) => {
    const offset = first;
    first += layouts[i].panels.length;
    return { sign, geometry: buildSignGeometry(sign, layouts[i], (panel) => regionUv(packing, packing.regions[offset + panel]), plain, heightAt) };
  });
  // Allocate the material/texture only after all fallible layout and sampling
  // work, so a failed layer cannot leave unattached render resources.
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(8, maxAnisotropy);
  // Sign sheeting reflects: a little self-light keeps the lettering legible on shaded faces.
  const material = new THREE.MeshStandardMaterial({
    map: texture, vertexColors: true, roughness: 0.75, metalness: 0,
    emissive: new THREE.Color().setScalar(0.16), emissiveMap: texture,
  });
  const bytes = Math.round((spec.width * spec.height * 4 * 4) / 3);
  return createSignsLayerFromParts(entries, material, bytes, spec.rangeM, parodies, profile, hostLevel);
}
