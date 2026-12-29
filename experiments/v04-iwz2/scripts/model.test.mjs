import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {generate,coreGrid,bottom,halls,lod2Ids,bands,classification,levels} from './model.mjs';
import {collisionData,canonicalColliderText,inside,coreTileOutlines,modelOutlines,terrainAt,world} from './colliders.mjs';
import {generate as iwz1} from '../../v04-iwz1/scripts/model.mjs';
import {loadConfig} from '../../../tools/building-kit/lib/config.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {meshChecks,worldChecks} from '../../../tools/building-kit/lib/verify.mjs';
import {triangles,zeroArea} from '../../../tools/building-kit/lib/geometry.mjs';
import {SHARED_MATERIALS} from '../../../tools/building-kit/parts/shared-palette.js';
const c=loadConfig('iwz2'),models={near:parseGlb(Buffer.from(generate('near'))),far:parseGlb(Buffer.from(generate('far')))};
test('near/far are deterministic and committed, shared materials only, within size budgets',()=>{
 for(const lod of ['near','far']){
  const one=Buffer.from(generate(lod)),two=Buffer.from(generate(lod));
  assert.deepEqual(one,two);assert.deepEqual(one,fs.readFileSync(c.files[lod]));
  assert.ok(models[lod].triangles<=c.limits[lod].triangles);assert.ok(models[lod].drawCalls<=c.limits[lod].drawCalls);
  assert.ok(models[lod].bytes<=2e6);assert.equal(models[lod].images,0);assert.equal(models[lod].textures,0);
 }
});
test('both meshes satisfy shared watertightness, orientation, normals, degenerate and overlap checks',()=>{
 for(const lod of ['near','far']){
  const m=models[lod],t=triangles(m),set=new Set();assert.equal(t.broken.length,0);assert.equal(zeroArea(t.list).length,0);
  for(const tri of t.list){const key=tri.v.map(p=>p.join(',')).sort().join(';');assert.ok(!set.has(key),'duplicate '+key);set.add(key);}
  const checks=meshChecks(m,c.limits[lod],{...c,materials:Object.keys(SHARED_MATERIALS)},lod);
  assert.deepEqual(checks.filter(x=>x.result!=='pass'),[],lod);
 }
});
test('three LoD2 IDs, no IWZ I or unassigned south wing; model covers source silhouette and terrain',()=>{
 assert.deepEqual(lod2Ids,['DEBW_5221000Qc0B','DEBW_5221000QyZu','DEBW_5221000QyMq']);
 const r=worldChecks(c,models.near,models.far);assert.deepEqual(r.checks.filter(x=>x.result==='fail'),[]);
 assert.ok(r.checks.some(x=>x.name==='LoD2 position'&&x.result==='pass'));
 assert.ok(Math.abs(r.model.max[1]-r.box.max[1])<.02);
});
test('candidate core outline tiles and both hall rings cover the modeled plan without invented door access',()=>{
 const data=collisionData(),rings=modelOutlines(),g=coreGrid();assert.deepEqual(data,JSON.parse(fs.readFileSync(new URL('../colliders.json',import.meta.url))));
 assert.equal(data.fallbackOriginalFootprints.length,9);assert.equal(halls.length,2);
 for(let j=0;j<g.nz;j++)for(let i=0;i<g.nx;i++){const p=[(g.xs[i]+g.xs[i+1])/2,(g.zs[j]+g.zs[j+1])/2];assert.equal(coreTileOutlines().some(r=>inside(p,r)),Boolean(g.H[j*g.nx+i]),p.join(','));}
 assert.ok(data.probes.every(r=>r.qualification.includes('not verified')));
 assert.ok(data.probes[0].modelClearanceM>5);assert.equal(data.probes[1].modelClearanceM,0);
 for(const ring of rings)for(let k=0;k<ring.length;k++){const a=ring[k],b=ring[(k+1)%ring.length],n=Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/.5);for(let t=0;t<=n;t++){const p=a.map((v,j)=>v+(b[j]-v)*t/n),y=terrainAt(...world(...p));assert.ok(Number.isFinite(y)&&y-bottom>.12,p.join(','));}}
});
test('shared floor bands: ribbon four levels, no horizontal bands on stair tower or halls',()=>{
 const ribbon={a:[12.85,-32.06],b:[34.45,-32.06],axis:0,line:-32.06,base:bottom,roof:24.37,length:21.6};
 assert.equal(classification(ribbon),'ribbon');assert.equal(levels(ribbon).length,4);assert.deepEqual(bands(ribbon),levels(ribbon).map(([a,b])=>[a+(b-a)*.19,b-(b-a)*.12]));
 const tower={a:[39.16,-31.21],b:[39.16,-16.68],axis:1,line:39.16,base:bottom,roof:27.55,length:14.53};
 assert.equal(classification(tower),'tower');assert.deepEqual(bands(tower),[]);
 const hall={...ribbon,roof:14.66};assert.equal(classification(hall),'plain');assert.deepEqual(bands(hall),[]);
});
test('IWZ I byte identity after facade helper extraction, including far geometry',()=>{
 for(const lod of ['near','far']){
  const f=new URL('../../v04-iwz1/glb/iwz1'+(lod==='far'?'-far':'')+'.glb',import.meta.url);
  // script directory => experiments/v04-iwz1
  assert.deepEqual(Buffer.from(iwz1(lod)),fs.readFileSync(f));
 }
});
test('silver rods and rails stay clear of car height outside the colliders',()=>{
 const rings=modelOutlines();let count=0,low=[];
 for(const p of models.near.parts){if(p.material!=='metal_panel')continue;for(let i=0;i<p.position.length;i+=3){
  const x=p.position[i],y=p.position[i+1],z=p.position[i+2];if(inside([x,z],rings))continue;count++;
  const ground=terrainAt(...world(x,z));if(y-ground<2.5)low.push([x,y,z,y-ground]);
 }}
 assert.ok(count>0);assert.deepEqual(low.slice(0,5),[]);
});
test('collider regeneration handles CRLF but rejects numeric change',()=>{
 const lf=JSON.stringify(collisionData(),null,2)+'\n';assert.equal(canonicalColliderText(lf.replace(/\n/g,'\r\n')),lf);assert.notEqual(canonicalColliderText(lf.replace('-148','-149')),lf);
});
