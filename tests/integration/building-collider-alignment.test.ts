import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {it,expect} from 'vitest';
import {buildings,heights} from './realWorld.ts';
import {toWorldXZ,mergeBuildingColliders} from '../../src/buildings3d/data.ts';
import {createCollisionWorld,isPoseClear,resolveBody} from '../../src/physics/index.ts';
const cases = [
 {id:'nwz1',x0:-8,x1:90,z0:-137,z1:15,farSafe:true},
 {id:'library',x0:-8,x1:61,z0:-76,z1:8,farSafe:false},
 {id:'iz',x0:-35,x1:17,z0:-58,z1:61,farSafe:false},
 {id:'zve',x0:-35,x1:36,z0:-30,z1:34,farSafe:false},
] as const;
type Lod='near'|'far';
async function loadMeshes(entry:typeof buildings.buildings[number],lod:Lod):Promise<THREE.Mesh[]>{
 const file=lod==='near'?entry.detailedGlb:entry.distantGlb;
 const blob=fs.readFileSync(path.resolve('assets/world/buildings',file));
 const bytes=await new Response(new Blob([new Uint8Array(blob)]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
 const {scene}=await new GLTFLoader().parseAsync(bytes,'');
 scene.position.set(...entry.worldPosition);scene.rotation.y=entry.rotationYRad;scene.updateMatrixWorld(true);
 const meshes:THREE.Mesh[]=[];scene.traverse(o=>{if(o instanceof THREE.Mesh)meshes.push(o);});return meshes;
}
  /** Shortest distance on the map from a point to what the near model has between two heights. */
  function modelDistance(meshes:THREE.Mesh[]) {
    const cell = 4;
    const grid = new Map<string, number[][][]>();
    for (const mesh of meshes) {
      const p = mesh.geometry.getAttribute('position');
      const index = mesh.geometry.getIndex()!;
      for (let i = 0; i < index.count; i += 3) {
        const tri = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(p, index.getX(i + k)).applyMatrix4(mesh.matrixWorld).toArray());
        if (Math.min(...tri.map((q) => q[1])) > 12) continue;
        const [x0, x1] = [Math.min(...tri.map((q) => q[0])), Math.max(...tri.map((q) => q[0]))];
        const [z0, z1] = [Math.min(...tri.map((q) => q[2])), Math.max(...tri.map((q) => q[2]))];
        for (let x = Math.floor(x0 / cell); x <= Math.floor(x1 / cell); x++) {
          for (let z = Math.floor(z0 / cell); z <= Math.floor(z1 / cell); z++) {
            const key = `${x},${z}`;
            if (!grid.has(key)) grid.set(key, []);
            grid.get(key)!.push(tri);
          }
        }
      }
    }
    const cut = (poly: number[][], y: number, sign: number) => poly.flatMap((q, i) => {
      const r = poly[(i + 1) % poly.length];
      const [d, e] = [(q[1] - y) * sign, (r[1] - y) * sign];
      const out = d >= 0 ? [q] : [];
      if (d * e < 0) out.push(q.map((v, k) => v + ((r[k] - v) * d) / (d - e)));
      return out;
    });
    return (x: number, z: number, low: number, high: number) => {
      let best = Infinity;
      for (let i = Math.floor(x / cell) - 1; i <= Math.floor(x / cell) + 1; i++) {
        for (let j = Math.floor(z / cell) - 1; j <= Math.floor(z / cell) + 1; j++) {
          for (const tri of grid.get(`${i},${j}`) ?? []) {
            const poly = cut(cut(tri, low, 1), high, -1);
            let sides = 0;
            poly.forEach((q, k) => {
              const r = poly[(k + 1) % poly.length];
              const [dx, dz] = [r[0] - q[0], r[2] - q[2]];
              const t = Math.max(0, Math.min(1, ((x - q[0]) * dx + (z - q[2]) * dz) / (dx * dx + dz * dz || 1)));
              best = Math.min(best, Math.hypot(x - q[0] - dx * t, z - q[2] - dz * t));
              sides += Math.sign(dx * (z - q[2]) - dz * (x - q[0]));
            });
            if (poly.length > 2 && Math.abs(sides) === poly.length) best = 0;
          }
        }
      }
      return best;
    };
  }


function insideRing(ring:readonly (readonly [number,number])[],x:number,z:number){let inside=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const [xi,zi]=ring[i],[xj,zj]=ring[j];if(zi>z!==zj>z&&x<xi+(xj-xi)*(z-zi)/(zj-zi))inside=!inside;}return inside;}
for(const cse of cases) it(`${cse.id}: near/far actual model and physics agreement`,async()=>{
 const entry=buildings.buildings.find(b=>b.id===cse.id)!;
 const world=createCollisionWorld(heights);const c=mergeBuildingColliders({colliders:[],footprints:[]},[entry]);world.add(c.colliders);world.addFootprints(c.footprints);
 for(const lod of ['near','far'] as const){
  let free=0,blocked=0,inside=0;const wrong:unknown[]=[];const dist=modelDistance(await loadMeshes(entry,lod));
  for(let x=cse.x0;x<=cse.x1;x++)for(let z=cse.z0;z<=cse.z1;z++){
   const [wx,wz]=toWorldXZ(entry,x,z),y=heights.heightAt(wx,wz);if(y===null)continue;
   const d=dist(wx,wz,y+.3,y+1.7);
   const solid=entry.colliders.outlines.some(r=>insideRing(r,x,z))||(entry.colliders.volumes??[]).some(v=>y+1.7>=v.minY&&y+.3<=v.maxY&&insideRing(v.outline,x,z));
   if(world.isClear(wx,wz,1)){free++;if(d<.85)wrong.push({x,z,d,issue:'model_near_free'});}
   else if(!solid){blocked++;if(d>1.15)wrong.push({x,z,d,issue:'blocked_invisible'});}else inside++;
  }
  expect(free+blocked+inside).toBe((cse.x1-cse.x0+1)*(cse.z1-cse.z0+1));
  console.log('BUILDING_COLLIDER_AUDIT',cse.id,lod,{free,blocked,inside,mismatches:wrong.length,examples:wrong.slice(0,8)});
  if(lod==='near'||cse.farSafe)expect(wrong).toEqual([]);
  else {
    // Must remain explicitly unsafe while this authored far model omits
    // near-car obstacles. This is a declared incompatibility, not a PASS of
    // far geometry alignment. The runtime retains the LoD2 fallback in range.
    expect(entry.farCollisionSafe).toBe(false);
    expect(wrong.length).toBeGreaterThan(0);
  }
 }
},30000);
it('IZ real spur clears a three-disc car in both directions under the bridge',()=>{
 const entry=buildings.buildings.find(b=>b.id==='iz')!;
 const world=createCollisionWorld(heights);const c=mergeBuildingColliders({colliders:[],footprints:[]},[entry]);world.add(c.colliders);world.addFootprints(c.footprints);
 const a=[-477.04,-80.58],b=[-524.39,-78.54],delta=[b[0]-a[0],b[1]-a[1]];
 const heading=Math.atan2(delta[0],delta[1]),n=Math.ceil(Math.hypot(...delta)/.25);
 for(const rev of [false,true]){
  let previous:{x:number,z:number,heading:number}|undefined;
  for(let i=0;i<=n;i++){
   const t=(rev?n-i:i)/n;const x=a[0]+delta[0]*t,z=a[1]+delta[1]*t;
   const pose={x,z,heading:heading+(rev?Math.PI:0)};
   expect(isPoseClear(world,pose,2.29)).toBe(true);
   if(previous){
    const moving={...pose,vLong:10,vLat:0};
    expect(resolveBody(world,previous,moving,2.29,.025)).toBeNull();
    expect([moving.x,moving.z]).toEqual([x,z]);
   }
   previous=pose;
  }
 }
});
