import test from 'node:test';
import assert from 'node:assert/strict';
import {generate,origin,lod2Id,foundationBottom,foundationRing,connectorRing,supportAngles,collision,eave,lower,radial} from './model.mjs';
import {triangulatePolygonXZ} from '../../../tools/building-kit/parts/mesh-builder.js';
import {closedness,triangles} from '../../../tools/building-kit/lib/geometry.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {terrainAt,lod2Surfaces} from '../../../tools/building-kit/lib/lod2.mjs';
test('exact address footprint, same anchor and grounded foundation',()=>{
 assert.equal(lod2Id,'DEBW_5221000R0R4');
 assert.equal(lod2Surfaces([lod2Id]).filter(s=>s.kind==='ground').length,1);
 assert.deepEqual(origin,[292,0,-520]);
 for(const [x,z] of foundationRing) assert.ok(terrainAt(x+origin[0],z+origin[2])-foundationBottom>.12);
 assert.equal(collision.outlines.length,3); assert.deepEqual(collision.outlines[1],connectorRing); assert.ok(collision.outlines[2].length===4);assert.ok(collision.circles.length>=10);
});
test('concave curved roof, 17 m pylon, slanted glazing and distinct supports',()=>{
 for(const a of supportAngles){
   const points=[0,.1,.3,.6,1].map(t=>radial(a,t));
   assert.ok(points[0][1]>23 && points[0][1]<24);
   for(let i=1;i<points.length;i++) assert.ok(points[i][1]<points[i-1][1]);
   assert.ok(points[0][1]-points[1][1]>points[3][1]-points[4][1]);
   const p=eave(a),q=lower(p);
   assert.ok(Math.hypot(p[0]-q[0],p[2]-q[2])>.5 && p[1]-q[1]>2);
 }
});
test('both meshes deterministic and within per-LOD geometry budget, no owned textures',()=>{
 for(const [lod,max,draws] of [['near',30000,8],['far',1500,2]]){
  const a=Buffer.from(generate(lod)), b=Buffer.from(generate(lod));assert.deepEqual(a,b);
  const model=parseGlb(a);assert.ok(model.triangles<=max);assert.ok(model.drawCalls<=draws);assert.ok(a.length<=2e6);
  assert.equal(model.images,0);assert.equal(model.textures,0);
  assert.deepEqual(new Set(model.parts.map(p=>p.material)),new Set(lod==='near'?['roof_gravel','metal_panel','glass']:['roof_gravel','glass']));
 }
});

test('occupied shell and covered link close across shared-material seams',()=>{
 for(const lod of ['near','far']){
  const model=parseGlb(Buffer.from(generate(lod,{details:false}))),{list,broken}=triangles(model);
  assert.deepEqual(broken,[]);
  const shell=closedness(list.map(t=>({...t,part:0})),0);
  assert.equal(shell.open,0);assert.equal(shell.crowded,0);assert.equal(shell.unbalanced,0);
  assert.equal(shell.inward,0);assert.equal(shell.closedComponents,2);
 }
});

test('covered connection shares source workshop boundary without plan penetration',()=>{
 const actual=lod2Surfaces(['DEBW_5221000QzqC']).find(s=>s.kind==='ground').rings[0].map(([x,,z])=>[+(x-origin[0]).toFixed(2),+(z-origin[2]).toFixed(2)]);
 const edge=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
 const area=p=>Math.abs(p.reduce((s,a,i)=>s+a[0]*p[(i+1)%p.length][1]-a[1]*p[(i+1)%p.length][0],0)/2);
 const tris=ring=>{const t=triangulatePolygonXZ(ring),out=[];for(let i=0;i<t.indices.length;i+=3)out.push(t.indices.slice(i,i+3).map(k=>t.vertices[k]));return out;};
 const intersection=(subject,clip)=>{
   let out=subject;
   for(let i=0;i<clip.length;i++){
     const a=clip[i],b=clip[(i+1)%clip.length],sign=Math.sign(edge(a,b,clip[(i+2)%clip.length])),p=out;out=[];
     for(let j=0;j<p.length;j++){
       const v=p[j],w=p[(j+1)%p.length],f=sign*edge(a,b,v),g=sign*edge(a,b,w);
       if(f>=-1e-8)out.push(v);
       if((f>=0)!==(g>=0)){const t=f/(f-g);out.push([v[0]+(w[0]-v[0])*t,v[1]+(w[1]-v[1])*t]);}
     }
   }
   return out;
 };
 let overlap=0;for(const p of tris(connectorRing))for(const q of tris(actual))overlap+=area(intersection(p,q));
 assert.ok(overlap<1e-6);
 for(const p of [[16.93,-8.76],[17.36,-13.28],[24.32,-12.66]]){assert.ok(actual.some(x=>x[0]===p[0]&&x[1]===p[1]));assert.ok(connectorRing.some(x=>x[0]===p[0]&&x[1]===p[1]));}
});

test('lossless indexing keeps every delivered vertex attribute and ordered triangle, saves decoded bytes',()=>{
 let saved=0;
 for(const [lod,oldSha] of [['near','94a5298f7f811a3717d1980df34e67f03deec2249c67dd09f2707ccc36cfcff6'],['far','e3b949383678721cb9c86c73de488847237beecc383effd753f5d02a45c24c3d']]){
  const before=parseGlb(Buffer.from(generate(lod,{indexed:false}))),after=parseGlb(Buffer.from(generate(lod)));
  assert.equal(before.sha256,oldSha,'the unindexed reference is the exact original committed GLB');
  assert.equal(after.triangles,before.triangles);assert.equal(after.drawCalls,before.drawCalls);
  assert.equal(after.parts.length,before.parts.length);
  for(let i=0;i<before.parts.length;i++){
   const a=before.parts[i],b=after.parts[i];
   assert.equal(a.material,b.material);assert.equal(a.mode,b.mode);assert.equal(a.index.length,b.index.length);
   for(const [field,width] of [['position',3],['normal',3],['uv',2],['color',4]]){
    const expanded=p=>Float64Array.from({length:p.index.length*width},(_,j)=>p[field][p.index[Math.floor(j/width)]*width+j%width]);
    assert.deepEqual(expanded(a),expanded(b),`${lod}/${a.material}/${field}`);
   }
  }
  assert.ok(after.bytes<before.bytes);saved+=before.bytes-after.bytes;
 }
 assert.ok(saved>=400000,`decoded GLB bytes saved ${saved}`);
});
