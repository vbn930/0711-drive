import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {generate,coreGrid,rectangles,bottom,hallOutline,photoWing,photoSlabSize} from './model.mjs';
import {collisionData,canonicalColliderText,modelOutlines,coreTileOutlines,inside,world,terrainAt,entryPostColliders,clearance} from './colliders.mjs';
import {loadConfig} from '../../../tools/building-kit/lib/config.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {meshChecks,worldChecks} from '../../../tools/building-kit/lib/verify.mjs';
import {triangles,zeroArea,bounds} from '../../../tools/building-kit/lib/geometry.mjs';
import {SHARED_MATERIALS} from '../../../tools/building-kit/parts/shared-palette.js';
import {clearanceAudit,contactAudit} from '../../../tools/building-kit/lib/iwz-audit.mjs';
const c=loadConfig('iwz1'), models={near:parseGlb(Buffer.from(generate('near'))),far:parseGlb(Buffer.from(generate('far')))};
test('near and far deterministic shared-material GLBs equal committed files',()=>{
 for(const lod of ['near','far']){
  const one=Buffer.from(generate(lod)),two=Buffer.from(generate(lod));
  assert.deepEqual(one,two);assert.deepEqual(one,fs.readFileSync(c.files[lod]));
  assert.ok(models[lod].triangles<=c.limits[lod].triangles);
  assert.ok(models[lod].drawCalls<=c.limits[lod].drawCalls);
  assert.ok(models[lod].bytes<=2e6);assert.equal(models[lod].images,0);assert.equal(models[lod].textures,0);
 }
});
test('both meshes: no exact duplicates/degenerate or invalid index; common kit rules hold',()=>{
 for(const lod of ['near','far']){
  const m=models[lod],t=triangles(m),set=new Set();
  assert.equal(t.broken.length,0);assert.equal(zeroArea(t.list).length,0);
  for(const tri of t.list){const key=tri.v.map(p=>p.join(',')).sort().join(';');assert.ok(!set.has(key),'duplicate '+key);set.add(key);}
  const checks=meshChecks(m,c.limits[lod],{...c,materials:Object.keys(SHARED_MATERIALS)},lod);
  assert.deepEqual(checks.filter(x=>x.result!=='pass'),[],lod);
 }
});
test('five-ID LoD2 comparison, world bounds and near/far center consistent',()=>{
 const r=worldChecks(c,models.near,models.far);
 assert.deepEqual(r.checks.filter(x=>x.result==='fail'),[]);
 assert.ok(r.checks.some(x=>x.name==='LoD2 position'&&x.result==='pass'));
 assert.ok(Math.abs(r.model.max[1]-r.box.max[1])<.02);
 assert.ok(Math.abs(r.model.min[0]-r.box.min[0])<.55);
});
test('collision outlines exactly cover core grid cells; preserve candidate open paths',()=>{
 const data=collisionData(),rings=modelOutlines(),g=coreGrid(rectangles);
 assert.deepEqual(data,JSON.parse(fs.readFileSync(new URL('../colliders.json',import.meta.url))));
 assert.equal(data.fallbackOriginalFootprints.length,14);
 for(let j=0;j<g.nz;j++)for(let i=0;i<g.nx;i++){
  const p=[(g.xs[i]+g.xs[i+1])/2,(g.zs[j]+g.zs[j+1])/2];
  assert.equal(coreTileOutlines().some(r=>inside(p,r)),Boolean(g.H[j*g.nx+i]),p.join(','));
 }
 assert.ok(data.routes.every(r=>r.probe.radius1_02MPlanarOnly));
 assert.ok(data.routes[1].probe.nearClearanceM>2.2);assert.ok(data.routes[1].status.includes('NO claim'));
});
test('all modeled ground footprint tile edge samples are buried >12cm in game terrain',()=>{
 const rings=modelOutlines();
 for(let i=0;i<rings.length;i++)for(let k=0;k<rings[i].length;k++){
  const a=rings[i][k],b=rings[i][(k+1)%rings[i].length],n=Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/.5),y0=i===rings.length-1?4.35:i>=coreTileOutlines().length?bottom+.05:bottom;
  for(let t=0;t<=n;t++){const p=a.map((v,j)=>v+(b[j]-v)*t/n),y=terrainAt(...world(...p));assert.ok(Number.isFinite(y)&&y-y0>.12,p.join(','));}
 }
});

test('collider regeneration tolerates CRLF, but not changed numeric values',()=>{
 const lf=JSON.stringify(collisionData(),null,2)+'\n';
 assert.equal(canonicalColliderText(lf.replace(/\n/g,'\r\n')),lf);
 assert.notEqual(canonicalColliderText(lf.replace('216.07','216.08')),lf);
});

// The visual revision does not alter glazing geometry, existing blind pattern,
// alpha/night coverage, or the exterior bounds of either original model.
const stableHash=(arrays)=>createHash('sha256').update(JSON.stringify(arrays.map(a=>Array.from(a)))).digest('hex');
test('IWZ1 glazed and blind faces retain their original decoded geometry and colours',()=>{
 for(const [name,sha] of [['glass','a8388d3c84e76914b2013717a7e603f2ad7f27bc44fbe4ebfc5f609348db3a3c'],['window_frame','fd4dfe567b592cd3fc1d4a8850c35e5841dad7b3bb5c1d27714bc650f72f64c7']]){
  const p=models.near.parts.find(x=>x.material===name);
  assert.equal(stableHash([p.position,p.normal,p.uv,p.index,p.color]),sha,name);
 }
 const f=models.far.parts.find(x=>x.material==='far_windows');
 // The old far east pane was floating 1.05m off the actual stair wall.
 // Move exactly those 24 vertices (x only); preserve all other positions,
 // normals, UVs (night window hash), triangle indices and every alpha/color value. Same dimensions
 // preserve its area (Float32 metre rounding only).
 assert.equal(stableHash([f.position.filter((_,i)=>f.position[Math.floor(i/3)*3]<35)]),'507fc49feeea3e3882b82676f0d5b047ec855a07a629a6b69d866c741dd15948');
 assert.equal(stableHash([f.normal]),'dbbd81636d467c2ded3b58f505eb418cbf89b0a0fc56919144bbee317c8f98c0');
 assert.equal(stableHash([f.index]),'871fc90c4f4e2087ed622fa1c6ab5f4d88a1ac5758d979da5e990e91aed850c7');
 assert.equal(stableHash([f.uv]),'db9316b8d118e77ab699fab2d9f9853a8b9eb806271169eee85db752c3331b70');
 assert.equal(stableHash([f.color]),'55362bada1effe36b8a8f67100ec3d4a66681d58ace6df36c5bde599a54d775d');
 const moved=Array.from(f.position).filter((v,i)=>i%3===0&&v>35);
 assert.equal(moved.length,24);assert.ok(Math.abs(Math.max(...moved)-37.655)<1e-5&&Math.abs(Math.min(...moved)-37.616)<1e-5);
 const glowArea=triangles(models.far).list.filter(t=>t.material==='far_windows').reduce((n,t)=>n+t.area,0);
 assert.ok(Math.abs(glowArea-1119.7470381323105)<.001);
 // Added rail/rod geometry is fully opaque alpha, so its shared lamp shader
 // multiplier (1 - alpha) is exactly zero in all newly introduced faces.
 const m=models.near.parts.find(x=>x.material==='metal_panel');
 assert.ok(m.index.length/3>612);
 assert.ok(m.color.filter((_,i)=>i%4===3).every(a=>a===1));
 assert.equal(models.far.drawCalls,2);
});
test('photo-evidenced wing selection and measured slab proportions remain local',()=>{
 const south={axis:0,line:72.5,a:[-5,72.5],b:[-33.4,72.5],length:28.4};
 assert.equal(photoWing(south),'P1 south');
 for(const [a,b] of [[43.6,56.7],[56.7,65.3],[65.3,72.4]]){
  assert.equal(photoWing({axis:1,line:11.2,a:[11.2,a],b:[11.2,b],length:b-a}),'P4 east court');
 }
 for(const [a,b] of [[11.2,23.9],[23.9,32.8]])assert.equal(photoWing({axis:0,line:43.6,a:[b,43.6],b:[a,43.6],length:b-a}),'P4 cross wing');
 assert.equal(photoWing({axis:0,line:-51.4,a:[-33.3,-51.4],b:[25.8,-51.4],length:59.1}),null);
 assert.equal(photoWing({axis:1,line:-5,a:[-5,56.6],b:[-5,27.9],length:28.7}),null);
 assert.equal(photoWing({axis:1,line:11.1,a:[11.1,-6.5],b:[11.1,27.9],length:34.4}),null);
 assert.deepEqual(photoSlabSize(5.3,9.5675),{depth:1.28,thickness:.57});
 assert.deepEqual(photoSlabSize(5.3,9.72),{depth:1.33,thickness:.57});
 // Every drawn rail/rod triangle lies only on these source-confirmed outer
 // ribbon spans, within the accepted 1.5m balcony zone. No decoration on
 // an unphotographed north/west facade.
 const metals=triangles(models.near).list.filter(t=>t.material==='metal_panel');
 for(const t of metals){
  const [x,,z]=t.v[0].map((_,i)=>t.v.reduce((s,p)=>s+p[i]/3,0));
  const ok=x>=-33.4&&x<=-5&&z>=72.5+.7&&z<=74.0
       || x>=11.2+.65&&x<=12.7&&z>=43.6&&z<=72.4
       || z>=43.6+.7&&z<=45.1&&x>=11.2&&x<=32.8;
  assert.ok(ok, 'unobserved rail/rod '+[x,z]);
 }
});
test('exact original local envelope and collision bytes remain intact',()=>{
 const expected={
  near:{min:[-39.349998474121094,1.350000023841858,-51.91999816894531],max:[38.650001525878906,31.190000534057617,78.34916687011719]},
  far:{min:[-39.349998474121094,1.350000023841858,-51.400001525878906],max:[38.70500183105469,31.190000534057617,78.2198715209961]}
 };
 for(const lod of ['near','far'])assert.deepEqual(bounds(triangles(models[lod]).list),expected[lod]);
 const collision=JSON.parse(fs.readFileSync(new URL('../colliders.json',import.meta.url),'utf8'));
 const registry=JSON.parse(fs.readFileSync(new URL('../../../assets/world/buildings/buildings.json',import.meta.url),'utf8')).buildings.find(b=>b.id==='iwz1');
 assert.deepEqual(registry.colliders,collision.colliders);
 assert.deepEqual(collision.colliders.outlines.splice(-2),entryPostColliders);
 // The sole addition is one small footprint per visible support post; the
 // open 2.53 m gap between them stays clear. This verifies every original byte.
 assert.equal(createHash('sha256').update(JSON.stringify(collision,null,2)+'\n').digest('hex'),'dfe4b05ac4fe6b66093eef9ea5471b02f16a3367ae099cef31086f923541f52e');
});

// Independent continuous triangle/collider audit of delivered geometry, including
// the far simplification and the pre-existing entrance. Runtime DGM exactly.
// It rejects old 6abf441 model geometry without changing any wall outline.
test('all near and far visible parts in the real car-height (0–1.7 m) band are within 0.40m of colliders',()=>{
 const rings=collisionData().colliders.outlines;
 const side=vs=>{const [x,,z]=vs[0].map((_,k)=>vs.reduce((s,p)=>s+p[k]/3,0));return z>43&&z<73&&x>11.8&&x<12.8?'east':'south';};
 for(const lod of ['near','far']){
  // The entrance canopy roof is 2.28–2.32 m above terrain, clear of the
  // 1.7 m vehicle envelope; audit the actual car-height band.
  const a=clearanceAudit(models[lod],{terrainAt,world,rings,clearance,side,maxHeight:1.7});
  assert.ok(a.checked>300);assert.deepEqual(a.failures.slice(0,4),[],lod);
  if(lod==='near')assert.ok(Object.values(a.metalMin).every(p=>p.height>=2.5));
 }
});
test('all individual rods, feet, rails and posts have actual solid contact',()=>{
 const a=contactAudit(models.near);
 assert.equal(a.parts.length,182);assert.deepEqual(a.failures.slice(0,4),[]);
 assert.deepEqual([...new Set(a.parts.map(p=>p.kind))].sort(),['hook','post','rail','rod']);
});
