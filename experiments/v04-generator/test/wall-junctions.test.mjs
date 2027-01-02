import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {MeshCollector} from '../src/mesh-builder.js';
import {findWallTJunctions,conformWallTJunctions} from '../src/wall-junctions.js';

test('coplanar wall partition with a T-junction is detected, split at the exact adjacent point, and preserves area and winding',()=>{
 const m=new MeshCollector(),n=[0,0,1],c=[.3,.5,.7,1];
 const q=(x0,x1,y0,y1)=>m.addQuad('concrete',[x0,y0,0],[x1,y0,0],[x1,y1,0],[x0,y1,0],n,[[x0,y0],[x1,y0],[x1,y1],[x0,y1]],c);
 q(0,3,0,1);q(0,1,1,2);q(1,3,1,2);
 const before=m.finalize(),f=findWallTJunctions(before);
 assert.equal(f.count,1);assert.deepEqual(f.records[0].point,[1,1,0]);
 const after=conformWallTJunctions(before);
 assert.equal(findWallTJunctions(after).count,0);assert.equal(after.triangles,before.triangles+1);
 const area=mesh=>mesh.parts.flatMap(p=>Array.from({length:p.index.length/3},(_,i)=>{
  const [a,b,c]=Array.from(p.index.subarray(i*3,i*3+3),j=>Array.from(p.position.subarray(j*3,j*3+3)));
  const signed=(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  assert.ok(signed>0);return signed/2;
 })).reduce((a,b)=>a+b,0);
 assert.equal(area(before),area(after));assert.equal(after.drawCalls,before.drawCalls);
 const p=after.parts[0];for(let i=0;i<p.position.length/3;i++){
  assert.equal(p.uv[i*2],p.position[i*3]);assert.equal(p.uv[i*2+1],p.position[i*3+1]);
 }
});
test('a point/edge on a separate recessed or overlaid panel is not misidentified as a coplanar opposite-side seam',()=>{
 const m=new MeshCollector(),c=[1,1,1,1],uv=[[0,0],[1,0],[1,1],[0,1]];
 m.addQuad('concrete',[0,0,0],[3,0,0],[3,1,0],[0,1,0],[0,0,1],uv,c);
 m.addQuad('concrete',[0,1,.005],[1,1,.005],[1,2,.005],[0,2,.005],[0,0,1],uv,c);
 m.addQuad('concrete',[1,0,0],[2,0,0],[2,.5,0],[1,.5,0],[0,0,1],uv,c);
 assert.equal(findWallTJunctions(m.finalize()).count,0);
});
test('a vertical corner with different edge partitioning is a crease T-junction and becomes conforming',()=>{
 const m=new MeshCollector(),c=[1,1,1,1],uv=[[0,0],[1,0],[1,1],[0,1]];
 m.addQuad('concrete',[0,0,0],[2,0,0],[2,2,0],[0,2,0],[0,0,1],uv,c);
 m.addQuad('concrete',[0,0,1],[0,0,0],[0,1,0],[0,1,1],[-1,0,0],uv,c);
 m.addQuad('concrete',[0,1,1],[0,1,0],[0,2,0],[0,2,1],[-1,0,0],uv,c);
 const original=m.finalize();
 assert.equal(findWallTJunctions(original).count,1);
 const fixed=conformWallTJunctions(original);
 assert.equal(findWallTJunctions(fixed).count,0);
 assert.equal(fixed.triangles,original.triangles+1);
});
for(const id of ['ifsw-43','allmandring-10a','luftfahrt-2']){
 test(id+' delivered source GLBs have no wall/crease T-junction and all actual glass samples the fixed center texel',()=>{
  let glassVertices=0;
  for(const level of ['', '-far']){
   const source=readGlb(new URL('../glb/'+id+level+'.glb',import.meta.url));
   const f=findWallTJunctions(source);
   assert.equal(f.count,0,id+level+' has wall/crease T-junctions');
   for(const p of source.parts.filter(p=>p.material==='glass'||p.material==='glass_roof')){
    glassVertices+=p.position.length/3;
    assert.ok(p.uv.every(v=>v===.5),id+level+' has tiled glass UV');
   }
  }
  assert.ok(glassVertices>0,'glass must not disappear to satisfy the gate');
 });
}
