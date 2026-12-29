import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {generate,coreGrid,rectangles,bottom,hallOutline} from './model.mjs';
import {collisionData,canonicalColliderText,modelOutlines,coreTileOutlines,inside,world,terrainAt} from './colliders.mjs';
import {loadConfig} from '../../../tools/building-kit/lib/config.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {meshChecks,worldChecks} from '../../../tools/building-kit/lib/verify.mjs';
import {triangles,zeroArea} from '../../../tools/building-kit/lib/geometry.mjs';
import {SHARED_MATERIALS} from '../../../tools/building-kit/parts/shared-palette.js';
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
