import {ShapeUtils,Vector2} from 'three';
import type { ChunkContext } from '../contracts/app.ts';
import type { HeightSampler, WorldSurfaceSample } from '../contracts/world.ts';

type Vec3 = [number, number, number];
type Corner = { x: number; z: number; lift: number; u: number; v: number };
export interface RoadPatch {
  /** Across left/right of start, across left/right of end. */
  p: [Vec3, Vec3, Vec3, Vec3];
  u0: number; v0: number; u1: number; v1: number;
}
export interface DrapeAccumulator {
  positions: number[]; normals: number[]; uvs: number[]; indices: number[];
}
// Coarse terrain is the committed 2.5 m grid. A deliberate local refinement
// shares its aligned coarse-cell boundaries and is split with the same SW–NE
// diagonal as buildTerrainGeometry.
const GRID = 2.5;
/** One short-lived cache per mounted tile; shared vertices and DGM grid
 * corners are sampled once, not repeatedly for every intersected road face. */
export class RoadDrapeSampler {
  private readonly grid=new Map<number,number|null>();
  private readonly samples=new Map<number,Map<number,WorldSurfaceSample|null>>();
  private readonly heights:HeightSampler;
  constructor(heights:HeightSampler){this.heights=heights;}
  heightAt(x:number,z:number):number|null{return this.heights.heightAt(x,z);}
  gridHeight(x:number,z:number):number|null{
    const key=(x/GRID+32768)*65536+z/GRID+32768;
    if(this.grid.has(key))return this.grid.get(key)!;const v=this.heights.heightAt(x,z);this.grid.set(key,v);return v;
  }
  sample(x:number,z:number):WorldSurfaceSample|null{
    let row=this.samples.get(x);if(!row){row=new Map();this.samples.set(x,row);}const existing=row.get(z);if(existing!==undefined)return existing;const v=this.heights.sample(x,z);row.set(z,v);return v;
  }
}
const EPS = 1e-9;
const cross = (a: Corner, b: Corner, c: Corner) => (b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x);
function mix(a: Corner, b: Corner, t: number): Corner {
  return {x:a.x+(b.x-a.x)*t,z:a.z+(b.z-a.z)*t,lift:a.lift+(b.lift-a.lift)*t,u:a.u+(b.u-a.u)*t,v:a.v+(b.v-a.v)*t};
}
function clip(poly: Corner[], distance: (p: Corner) => number): Corner[] {
  if (!poly.length || poly.every(p=>distance(p)>=0)) return poly;
  const out: Corner[] = [];
  let a=poly[poly.length-1],da=distance(a);
  for(const b of poly){const db=distance(b);
    if((da<0&&db>0)||(da>0&&db<0))out.push(mix(a,b,da/(da-db)));
    if(db>=0)out.push(b);
    a=b;da=db;
  }
  return out;
}
const minZ=(p: Corner[])=>Math.min(...p.map(c=>c.z));
const maxZ=(p: Corner[])=>Math.max(...p.map(c=>c.z));
const minX=(p: Corner[])=>Math.min(...p.map(c=>c.x));
const maxX=(p: Corner[])=>Math.max(...p.map(c=>c.x));
function emit(acc: DrapeAccumulator, poly: Corner[], heights: RoadDrapeSampler, triangulation?:number[][]): void {
  if(poly.length<3)return;
  // Final BufferGeometry stores Float32, so cull only degeneracy in that
  // exact representation. Every shared grid/chunk edge stays at its true x/z.
  const points=poly.map(p=>({...p,x:Math.fround(p.x),z:Math.fround(p.z)}));
  const valid:number[]=[];
  const face=(a:number,b:number,c:number)=>{
    const area=cross(points[a],points[b],points[c]);
    if(Math.abs(area)>1e-8)valid.push(a,...(area<0?[b,c]:[c,b]));
  };
  if(triangulation)for(const [a,b,c] of triangulation)face(a,b,c);
  else for(let i=1;i+1<points.length;i++)face(0,i,i+1);
  if(!valid.length)return;
  const base=acc.positions.length/3;
  const samples=points.map(p=>heights.sample(p.x,p.z));
  if(samples.some(s=>!s))return;
  for(let i=0;i<points.length;i++){
    const p=points[i],s=samples[i]!;
    acc.positions.push(p.x,s.terrainY+p.lift,p.z);acc.normals.push(...s.normal);acc.uvs.push(p.u,p.v);
  }
  for(const i of valid)acc.indices.push(base+i);
}
function clipToChunk(p:Corner[],chunk:ChunkContext):Corner[]{
  const cx=chunk.originX,cz=chunk.originZ;
  return clip(clip(clip(clip(p,c=>c.x-cx),c=>cx+chunk.size-c.x),c=>c.z-cz),c=>cz+chunk.size-c.z);
}
function* terrainPieces(p:Corner[],heights:RoadDrapeSampler,groupPlanes:boolean,chunk:ChunkContext):Generator<{poly:Corner[],key:string}>{
  if(p.length<3)return;
  const detail=chunk.terrainDetail;
  const z0=Math.floor(minZ(p)/GRID)*GRID,z1=maxZ(p);
  for(let z=z0;z<z1-EPS;z+=GRID){
    const row=clip(clip(p,c=>c.z-z),c=>z+GRID-c.z);if(row.length<3)continue;
    const x0=Math.floor(minX(row)/GRID)*GRID,x1=maxX(row);
    for(let x=x0;x<x1-EPS;x+=GRID){
      const cell=clip(clip(row,c=>c.x-x),c=>x+GRID-c.x);if(cell.length<3)continue;
      const refined=detail&&x>=chunk.originX+detail.x&&z>=chunk.originZ+detail.z&&x+GRID<=chunk.originX+detail.x+(detail.width-1)*detail.spacing&&z+GRID<=chunk.originZ+detail.z+(detail.height-1)*detail.spacing;
      const step=refined?detail.spacing:GRID;
      for(let zz=z;zz<z+GRID-EPS;zz+=step)for(let xx=x;xx<x+GRID-EPS;xx+=step){
        const piece=refined?clip(clip(clip(clip(cell,c=>c.x-xx),c=>xx+step-c.x),c=>c.z-zz),c=>zz+step-c.z):cell;
        if(piece.length<3)continue;
        const diagonal=xx+zz+step;
        const nw=heights.gridHeight(xx,zz),ne=heights.gridHeight(xx+step,zz),sw=heights.gridHeight(xx,zz+step),se=heights.gridHeight(xx+step,zz+step);
        const key=(a:number|null,b:number|null,c:number|null,upper:boolean)=>{
          if(!groupPlanes)return '';
          if(a===null||b===null||c===null||[a,b,c].some(h=>Math.abs(h*100-Math.round(h*100))>1e-3))return `${xx},${zz},${upper?'u':'l'}`;
          const A=Math.round(a*100),B=Math.round(b*100),C=Math.round(c*100),dx=upper?A-B:B-A,dz=upper?A-C:C-A;
          return `plane:${step},${dx},${dz},${A-dx*(xx/step+(upper?1:0))-dz*(zz/step+(upper?1:0))}`;
        };
        if(nw!==null&&ne!==null&&sw!==null&&se!==null&&Math.abs(nw+se-ne-sw)<1e-5)yield {poly:piece,key:key(nw,ne,sw,false)};
        else {const lower=clip(piece,c=>diagonal-c.x-c.z),upper=clip(piece,c=>c.x+c.z-diagonal);if(lower.length>=3)yield {poly:lower,key:key(nw,ne,sw,false)};if(upper.length>=3)yield {poly:upper,key:key(se,sw,ne,true)};}
      }
    }
  }
}
export type RoadExclusion={ring:readonly [number,number][],minX:number,maxX:number,minZ:number,maxZ:number};
export function roadExclusion(ring:readonly [number,number][]):RoadExclusion{
 return {ring,minX:Math.min(...ring.map(p=>p[0])),maxX:Math.max(...ring.map(p=>p[0])),minZ:Math.min(...ring.map(p=>p[1])),maxZ:Math.max(...ring.map(p=>p[1]))};
}
/** Subtract a convex lot triangle exactly; retain untouched pieces whole. */
function subtractLot(p:Corner[],ex:RoadExclusion):Corner[][]{
 if(maxX(p)<=ex.minX||minX(p)>=ex.maxX||maxZ(p)<=ex.minZ||minZ(p)>=ex.maxZ)return [p];
 const ring=ex.ring;
 const signed=ring.reduce((s,a,i)=>s+a[0]*ring[(i+1)%ring.length][1]-a[1]*ring[(i+1)%ring.length][0],0),sign=Math.sign(signed);
 let inside=p;const outside:Corner[][]=[];
 for(let i=0;i<ring.length&&inside.length>=3;i++){
  const a=ring[i],b=ring[(i+1)%ring.length],side=(c:Corner)=>sign*((b[0]-a[0])*(c.z-a[1])-(b[1]-a[1])*(c.x-a[0]));
  const away=clip(inside,c=>-side(c));if(away.length>=3&&Math.abs(signedArea(away))>1e-9)outside.push(away);
  inside=clip(inside,side);
 }
 return inside.length>=3&&Math.abs(signedArea(inside))>1e-9?outside:[p];
}
function* drapePolygon(acc:DrapeAccumulator,polygon:Corner[],heights:RoadDrapeSampler,chunk:ChunkContext,collector?:RoadDrapeCollector,exclude:readonly RoadExclusion[]=[]): Generator<void> {
  // Clip ownership to the actual drawn tile, then exact DGM planes. Far tiles
  // draw the orthophoto and no road overlay, including a neighbor's ribbon.
  let patches=[clipToChunk(polygon,chunk)].filter(p=>p.length>=3);
  for(const ring of exclude){patches=patches.flatMap(p=>subtractLot(p,ring));yield;}
  for(const patch of patches)for(const {poly,key} of terrainPieces(patch,heights,!!collector,chunk)){
    if(collector){const list=collector.get(key)??[];list.push(poly);collector.set(key,list);}
    else emit(acc,poly,heights);
    yield; // one independently clipped terrain polygon
  }
}
function corner(p: Vec3,heights:RoadDrapeSampler,u:number,v:number): Corner | null {
  const ground=heights.heightAt(p[0],p[2]);
  return ground===null?null:{x:p[0],z:p[2],lift:p[1]-ground,u,v};
}
/** Drape a convex strip polygon exactly onto the drawn near-ground planes. */
export function* drapeRoadPatchSteps(acc:DrapeAccumulator,patch:RoadPatch,heights:RoadDrapeSampler,chunk:ChunkContext,collector?:RoadDrapeCollector,exclude?:readonly RoadExclusion[]):Generator<void> {
  const {p,u0,v0,u1,v1}=patch;
  const q=[corner(p[0],heights,u0,v0),corner(p[1],heights,u1,v0),corner(p[3],heights,u1,v1),corner(p[2],heights,u0,v1)];
  if(q.some(c=>!c))return;
  const ring=q as Corner[];
  const turns=ring.map((c,i)=>cross(c,ring[(i+1)%4],ring[(i+2)%4]));
  // Convex strips can be intersected without the old (unnecessary) interior
  // ribbon diagonal. At sharply folded/crossed joints retain original faces.
  if(turns.every(a=>a<=EPS)||turns.every(a=>a>=-EPS))yield* drapePolygon(acc,ring,heights,chunk,collector,exclude);
  else {yield* drapePolygon(acc,[ring[0],ring[1],ring[3]],heights,chunk,collector,exclude);yield* drapePolygon(acc,[ring[1],ring[2],ring[3]],heights,chunk,collector,exclude);}
}
export function* drapeRoadTriangleSteps(acc:DrapeAccumulator,p:Vec3[],heights:RoadDrapeSampler,chunk:ChunkContext,exclude?:readonly RoadExclusion[]):Generator<void> {
  const points=p.map(v=>corner(v,heights,0,0));if(points.some(c=>!c))return;
  yield* drapePolygon(acc,points as Corner[],heights,chunk,undefined,exclude);
}
export function patchOverlapsChunk(points:readonly Vec3[],chunk:ChunkContext):boolean{
  const xs=points.map(p=>p[0]),zs=points.map(p=>p[2]);
  return Math.max(...xs)>chunk.originX&&Math.min(...xs)<chunk.originX+chunk.size&&Math.max(...zs)>chunk.originZ&&Math.min(...zs)<chunk.originZ+chunk.size;
}
const same=(a:Vec3,b:Vec3)=>Math.hypot(a[0]-b[0],a[2]-b[2])<1e-7;
function straight(a:Vec3,b:Vec3,c:Vec3):boolean{
  const dx=b[0]-a[0],dz=b[2]-a[2],ex=c[0]-b[0],ez=c[2]-b[2];
  return dx*ex+dz*ez>=0&&Math.abs(dx*ez-dz*ex)<=1e-8*Math.hypot(dx,dz)*Math.hypot(ex,ez);
}
/** Dissolve only redundant collinear station boundaries, retaining all bends,
 * original cross-section width, lot and kerb discontinuities. */
export function mergeRoadPatches(a:RoadPatch,b:RoadPatch):RoadPatch|null {
  if(a.u0!==b.u0||a.u1!==b.u1||!same(a.p[2],b.p[0])||!same(a.p[3],b.p[1])||!straight(a.p[0],a.p[2],b.p[2])||!straight(a.p[1],a.p[3],b.p[3]))return null;
  const p:RoadPatch['p']=[a.p[0],a.p[1],b.p[2],b.p[3]];
  return convexRoadPatch(p)?{...a,p,v1:b.v1}:null;
}

/** True only for simple convex original cross-section strips. */
export function convexRoadPatch(p:RoadPatch['p']):boolean{
 const q=[p[0],p[1],p[3],p[2]];const turns=q.map((a,i)=>{const b=q[(i+1)%4],c=q[(i+2)%4];return (b[0]-a[0])*(c[2]-a[2])-(b[2]-a[2])*(c[0]-a[0]);});
 return turns.every(v=>v<=EPS)||turns.every(v=>v>=-EPS);
}


/** Constant-lift gravel polygons can dissolve internal station/cell edges
 * where actual DGM planes coincide. All original plan area is verified before
 * merging; overlapped, disconnected or ambiguous boundary graphs fall back. */
export type RoadDrapeCollector=Map<string,Corner[][]>;
const pointKey=(p:Corner)=>`${Math.round(p.x*1e7)},${Math.round(p.z*1e7)}`;
const signedArea=(p:Corner[])=>p.reduce((s,a,i)=>s+a.x*p[(i+1)%p.length].z-a.z*p[(i+1)%p.length].x,0)/2;
function* mergePlanarPieces(polys:Corner[][]):Generator<void,Corner[][]|null>{
 const edges=new Map<string,{a:Corner,b:Corner,ak:string,bk:string}>();let inputArea=0;
 for(const source of polys){
  yield;
  const p=source.filter((c,i)=>pointKey(c)!==pointKey(source[(i+source.length-1)%source.length]));if(p.length<3)continue;
  const a=signedArea(p);if(Math.abs(a)<1e-9)continue;inputArea+=Math.abs(a);if(a<0)p.reverse();
  for(let i=0;i<p.length;i++){const a=p[i],b=p[(i+1)%p.length],ak=pointKey(a),bk=pointKey(b),key=ak+'|'+bk,reverse=bk+'|'+ak;if(ak===bk)continue;
   if(edges.has(reverse))edges.delete(reverse);else if(edges.has(key))return null;else edges.set(key,{a,b,ak,bk});
  }
 }
 const outgoing=new Map<string,{a:Corner,b:Corner,ak:string,bk:string}>(),incoming=new Set<string>();
 for(const e of edges.values()){yield;if(outgoing.has(e.ak)||incoming.has(e.bk))return null;outgoing.set(e.ak,e);incoming.add(e.bk);}
 if(outgoing.size!==incoming.size||[...outgoing.keys()].some(k=>!incoming.has(k)))return null;
 const loops:Corner[][]=[];let mergedArea=0;
 while(outgoing.size){const first=outgoing.keys().next().value as string;let key=first;const loop:Corner[]=[];
  do{yield;const e=outgoing.get(key);if(!e)return null;loop.push(e.a);outgoing.delete(key);key=e.bk;}while(key!==first);
  if(loop.length<3)return null;
  // A hole has reversed orientation. Fallback rather than fill it.
  const a=signedArea(loop);if(a<=0)return null;mergedArea+=a;
  const reduced=loop.filter((p,i)=>{const a=loop[(i+loop.length-1)%loop.length],b=loop[(i+1)%loop.length];return Math.abs(cross(a,p,b))>1e-8;});
  loops.push(reduced.length>=3?reduced:loop);
 }
 return Math.abs(mergedArea-inputArea)<Math.max(1e-5,inputArea*1e-8)?loops:null;
}
export function* flushRoadDrapeCollectorSteps(acc:DrapeAccumulator,collector:RoadDrapeCollector,heights:RoadDrapeSampler):Generator<void>{
 for(const polys of collector.values()){
  yield;
  if(polys.length===1){emit(acc,polys[0],heights);continue;}
  const loops=yield* mergePlanarPieces(polys);
  if(!loops){for(const p of polys){emit(acc,p,heights);yield;}continue;}
  const meshes=loops.map(p=>({p,indices:p.every((c,i)=>cross(c,p[(i+1)%p.length],p[(i+2)%p.length])>=-EPS)?Array.from({length:p.length-2},(_,i)=>[0,i+1,i+2]):ShapeUtils.triangulateShape(p.map(c=>new Vector2(c.x,c.z)),[])}));
  if(meshes.some(({p,indices})=>Math.abs(indices.reduce((a,[i,j,k])=>a+Math.abs(cross(p[i],p[j],p[k]))*.5,0)-Math.abs(signedArea(p)))>1e-5)){
    for(const p of polys){emit(acc,p,heights);yield;}continue;
  }
  for(const {p,indices} of meshes){emit(acc,p,heights,indices);yield;}
 }
}
