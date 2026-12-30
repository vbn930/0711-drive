import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {generate} from './model.mjs';
import {origin,lod2,dgm,roof,tiers,footprint,footprintWorld,bottom,terrainAt} from './site.mjs';
import {audit} from './audit.mjs';
import {chosen,drafts} from './marks.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {triangles,wrongNormals,zeroArea,bounds} from '../../../tools/building-kit/lib/geometry.mjs';
const lib=JSON.parse(fs.readFileSync(new URL('../../v04-buildings/materials/library.json',import.meta.url)));
const collider=JSON.parse(fs.readFileSync(new URL('../colliders.json',import.meta.url)));
const models={};for(const l of ['near','far'])models[l]=parseGlb(fs.readFileSync(new URL('../glb/'+(l==='near'?'rennteam.glb':'rennteam-far.glb'),import.meta.url)));
const tris=Object.fromEntries(Object.entries(models).map(([k,v])=>[k,triangles(v)]));
const ringArea=r=>Math.abs(r.reduce((s,p,i)=>s+p[0]*r[(i+1)%r.length][1]-p[1]*r[(i+1)%r.length][0],0)/2);
test('source identity, provided eight-point footprint and roof source values',()=>{
 assert.equal(lod2.id,'DEBW_522JR00002E');assert.equal(lod2.baseNHN,460.515);assert.equal(lod2.measuredHeight,8.703);
 assert.equal(footprintWorld.length,8);assert.equal(footprint.length,8);assert.equal(lod2.surfaces.find(s=>s.kind==='GroundSurface').ring.length,6);
 assert.equal(lod2.surfaces.filter(s=>s.kind==='RoofSurface').length,3);assert.equal(roof.low,3.527);assert.equal(roof.west,5.91);assert.equal(roof.high,6.996);assert.equal(roof.crest,8.703);
 assert.ok(Math.abs(tiers.reduce((a,t)=>a+ringArea(t.ring),0)-ringArea(footprint))<1e-7);
});
test('source-ground foundation is below the local terrain; no runtime-map alteration',()=>{
 assert.equal(dgm.spacing,1);assert.equal(dgm.relativeHeightsMm.length,65);
 for(const p of footprint)assert.ok(terrainAt(...p)>bottom+.35);
 assert.deepEqual(collider.origin,origin);assert.deepEqual(collider.ground.outlines[0],footprint);
 const runtime=JSON.parse(fs.readFileSync(new URL('../../../assets/world/buildings/buildings.json',import.meta.url)));
 assert.ok(runtime.buildings.every(b=>b.id!=='rennteam'));
});
function pointTri(p,t){
 const v=t.v.map(([x,,z])=>[x,z]);const cross=(a,b)=>(b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]);
 const d=[cross(v[0],v[1]),cross(v[1],v[2]),cross(v[2],v[0])];
 return d.every(x=>x>=-1e-6)||d.every(x=>x<=1e-6);
}
for(const lod of ['near','far']){
 const m=models[lod],t=tris[lod];
 test(lod+': deterministic source bytes, index validity, normals and finite triangles',()=>{
  const raw=fs.readFileSync(new URL('../glb/'+(lod==='near'?'rennteam.glb':'rennteam-far.glb'),import.meta.url));
  assert.deepEqual(Buffer.from(generate(lod).glb),raw);
  assert.equal(t.broken.length,0);assert.equal(zeroArea(t.list).length,0);assert.equal(wrongNormals(m,t.list,true).length,0);assert.equal(m.moved.length,0);
 });
 test(lod+': strict triangle/draw/shared texture limits and no embedded image',()=>{
  assert.ok(m.triangles<=(lod==='near'?15000:700));assert.ok(m.drawCalls<=5);
  assert.equal(m.images,0);assert.equal(m.textures,0);
  for(const p of m.parts)assert.ok(lib.materials[p.material].size<=256);
 });
 test(lod+': roof cap coverage at each LoD2-derived tier, chimney crest',()=>{
  for(const tier of tiers){
   const cap=t.list.filter(q=>q.n[1]>.99&&q.v.every(p=>Math.abs(p[1]-tier.height)<1e-4));
   const center=tier.ring.reduce((s,p)=>[s[0]+p[0]/tier.ring.length,s[1]+p[1]/tier.ring.length],[0,0]);
   assert.ok(cap.some(q=>pointTri(center,q)),tier.id+' center not covered');
   assert.ok(Math.abs(cap.reduce((s,t)=>s+t.area,0)-ringArea(tier.ring))<.025,tier.id+' area');
  }
  assert.ok(Math.abs(bounds(t.list).max[1]-roof.crest)<1e-6);
 });
 test(lod+': horizontal corrugation UV orientation, no new material or texture',()=>{
  const mat=m.parts.find(p=>p.material==='metal_corrugated');assert.ok(mat);
  let vertical=0;
  for(let i=0;i<mat.index.length;i+=3)for(let k=0;k<3;k++){
   const a=mat.index[i+k],b=mat.index[i+(k+1)%3],dy=mat.position[b*3+1]-mat.position[a*3+1];
   if(Math.abs(dy)>.5){assert.ok(Math.abs(Math.abs(mat.uv[b*2]-mat.uv[a*2])-.5*Math.abs(dy))<1e-4);vertical++;}
  }assert.ok(vertical>0);
 });
 test(lod+': all low triangle interiors certified within 0.40 m of real proposed collider union',()=>{
  const result=audit(m,collider.ground.outlines);console.log('AUDIT',lod,result.checks,'checked',result.subdivisions,'subdivisions',result.provenBound,'bound',result.violations.length,'violations');
  assert.ok(result.checks>50);assert.equal(result.violations.length,0,JSON.stringify(result.violations.slice(0,8)));
 });
 test(lod+': windows glow, all non-window vertex alpha exactly 1',()=>{
  let panes=0,area=0;
  for(const p of m.parts)for(let k=3;k<p.color.length;k+=4){
   if(p.material==='glass'){assert.ok(p.color[k]>0);panes++;}
   else assert.equal(p.color[k],1);
  }
  for(const q of t.list)if(q.material==='glass')area+=q.area;
  assert.ok(panes>=40);assert.ok(area>=30&&area<=80,'glass area '+area);
 });
}
test('same collision proposal near/far with separate all required visible components',()=>{
 const a=generate('near').colliders,b=generate('far').colliders;assert.deepEqual(a,b);assert.deepEqual(a.map(c=>c.ring),collider.ground.outlines);
 for(const id of ['building','grating-entry-ramp','pale-container','parked-van','beach-flag-a','beach-flag-b','two-post-wayfinding','bicycle-stand','mesh-fence'])assert.ok(a.some(c=>c.id===id),id);
 assert.equal(new Set(a.map(c=>c.id)).size,a.length);
});
test('three original parody candidates per team and unrelated source logos not embedded',()=>{
 assert.equal(drafts.racing.length,3);assert.equal(drafts.electric.length,3);
 for(const d of [chosen.racing,chosen.electric])assert.ok(!['RENNTEAM','GREENTEAM'].includes(d.name));
});
test('collision test detects removed visible fence, not merely metadata',()=>{
 const i=collider.components.findIndex(c=>c.id==='mesh-fence');
 const rings=collider.ground.outlines.filter((_,k)=>k!==i);
 assert.ok(audit(models.near,rings).violations.length>0);
});
test('both roof step risers are exterior-facing, not open/backfacing seams',()=>{
 for(const lod of ['near','far']){
  const t=tris[lod].list.filter(q=>q.material==='metal_corrugated');
  for(const [low,hi,dir] of [[roof.west,roof.high,-1],[roof.low,roof.high,1]]){
   const wall=t.filter(q=>Math.min(...q.v.map(p=>p[1]))>low-1e-4&&Math.min(...q.v.map(p=>p[1]))<low+1e-4&&Math.max(...q.v.map(p=>p[1]))>hi-1e-4);
   assert.ok(wall.length>=2);assert.ok(wall.every(q=>q.n[0]*dir>.99));
  }
 }
});
