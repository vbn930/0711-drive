import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {generate,coreGrid,bottom,halls,lod2Ids,bands,classification,levels,visualSpans,observedMetal,facadeSide,beltParams} from './model.mjs';
import {collisionData,canonicalColliderText,inside,coreTileOutlines,modelOutlines,terrainAt,world} from './colliders.mjs';
import {generate as iwz1} from '../../v04-iwz1/scripts/model.mjs';
import {loadConfig} from '../../../tools/building-kit/lib/config.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {meshChecks,worldChecks} from '../../../tools/building-kit/lib/verify.mjs';
import {triangles,zeroArea} from '../../../tools/building-kit/lib/geometry.mjs';
import {SHARED_MATERIALS,hexToLinearRgb} from '../../../tools/building-kit/parts/shared-palette.js';
import {clearanceAudit,contactAudit} from '../../../tools/building-kit/lib/iwz-audit.mjs';
import {clearance} from '../../v04-iwz1/scripts/colliders.mjs';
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

// Baseline ea5b0e8, canonical decoded component arrays. Appearance revision
// may tint existing far tower windows, but must not alter or add their
// faces, and must preserve every existing near glass/blind/frame element
// (including its night alpha). Metal and concrete alpha remain opaque.
const componentDigest=(p,keys)=>{
 const h=createHash('sha256');for(const k of keys)h.update(Buffer.from(p[k].buffer,p[k].byteOffset,p[k].byteLength));return h.digest('hex');
};
test('window/blind geometry and near night alpha unchanged; far glow faces and alpha unchanged',()=>{
 const keys=['position','normal','uv','color','index'];
 const near=models.near.parts,far=models.far.parts;
 assert.equal(componentDigest(near.find(p=>p.material==='glass'),keys),'299e70e771a0193ef932c4057d7a4f1b9031df69ca0d6e2bcc0e35808423e2b9');
 // The only allowed near colour delta is the explicit ribbon blind/slat
 // palette. Invert that small RGB mapping, then require the ORIGINAL full
 // component digest (positions, normals, UVs, per-vertex alpha, indices and
 // every other RGB). No geometry/alpha assertion or historic hash removed.
 const frame=near.find(p=>p.material==='window_frame'),color=frame.color.slice();
 const warmToOld={'55,49,44':[46,49,46],'37,33,29':[31,33,32],'64,57,52':[54,57,54],'62,55,50':[52,55,52],'71,64,57':[59,64,59],'68,61,55':[57,61,57],'77,70,63':[65,70,65],'57,51,46':[48,51,48],'75,68,61':[63,68,63]};
 let warmVertices=0;
 for(let i=0;i<color.length;i+=4){const rgb=Array.from(color.slice(i,i+3)).map(v=>Math.round(v*255)),old=warmToOld[rgb.join(',')];if(old){assert.ok(rgb[0]>rgb[1]&&rgb[1]>rgb[2]);warmVertices++;color.set(old.map(v=>v/255),i);}}
 assert.equal(warmVertices,24768,'only ribbon blind/slat vertices recoloured');
 assert.equal(componentDigest({...frame,color},keys),'c196fed45941fabfd02743029e671590f1c1c08294f8f5d8ae8d8145377fa949');
 const distant=far.find(p=>p.material==='far_windows');
 assert.equal(componentDigest(distant,['position','normal','uv','index']),'048f4057a63086dcd85f63de5e7727f1badb8306ce2059e76a4757abade37975');
 const alpha=Float64Array.from(distant.color.filter((_,i)=>i%4===3));
 assert.equal(createHash('sha256').update(Buffer.from(alpha.buffer)).digest('hex'),'a07b9dac9b52f505fda216b65a52933e4ed6378ac72f6fa162799061796aae0f');
 for(const p of [...near,...far].filter(p=>!['glass','window_frame','far_windows'].includes(p.material)))
  assert.ok(p.color.every((v,i)=>i%4!==3||v===1));
});
test('photo-supported metal only on both P2 long court faces; all slab front faces in both LODs have equal actual depth and thickness',()=>{
 const spans=visualSpans(),observed=spans.filter(observedMetal);
 assert.deepEqual(observed.map(s=>[facadeSide(s),s.line,s.length]),[['south',-16.21,21.6],['east',12.85,28.76]]);
 const metal=models.near.parts.find(p=>p.material==='metal_panel');
 // Every rod/rail vertex must actually lie outward of one of the
 // documented long court faces (not merely follow a metadata flag).
 for(let i=0;i<metal.position.length;i+=3){
  const [x,,z]=metal.position.slice(i,i+3);
  assert.ok((x>=12.84&&x<=34.46&&z>=-15.56&&z<=-14.83)||(z>=-16.22&&z<=12.56&&x>=13.50&&x<=14.23),[x,z].join(','));
 }
 for(const s of spans.filter(s=>classification(s)==='ribbon')){
  const tops=levels(s).filter(([a,b])=>a>6.1&&bands(s).some(p=>p[0]===a+(b-a)*.19&&p[1]===b-(b-a)*.12)).map(([a])=>a+.18);
  if(s.roof-s.base>4)tops.push(s.roof-.02);
  const c=s.axis===0?2:0,sign=facadeSide(s)==='south'||facadeSide(s)==='east'?1:-1;
  const depth=s.line+sign*(s.length>=10?beltParams.longDepth:beltParams.shortDepth),eps=.0001;
  const axis=s.axis===0?0:2,lo=Math.min(s.a[s.axis],s.b[s.axis]),hi=Math.max(s.a[s.axis],s.b[s.axis]),margin=Math.min(.40,s.length*.07);
  for(const top of tops){
   const signatures=[];
   for(const lod of ['near','far']){
    let found=0,paint=new Set();
    const p=models[lod].parts.find(p=>p.material==='concrete_precast');
    for(let i=0;i<p.index.length;i+=3){
     const idx=[p.index[i],p.index[i+1],p.index[i+2]],vs=idx.map(j=>p.position.slice(j*3,j*3+3));
     if(!vs.every(v=>Math.abs(v[c]-depth)<eps&&v[1]>=top-beltParams.thickness-eps&&v[1]<=top+eps&&v[axis]>=lo+margin-eps&&v[axis]<=hi-margin+eps))continue;
     found++;for(const j of idx)paint.add(Array.from(p.color.slice(j*4,j*4+4)).join(','));
    }
    assert.equal(found,2,`${lod} ${facadeSide(s)} ${s.line} top ${top}`);assert.equal(paint.size,1);signatures.push([...paint][0]);
   }
   assert.equal(signatures[0],signatures[1],'band paint identical');
   // The actual exported fascia tint (not only a named palette constant)
   // is warm neutral rather than green-biased, at both LODs.
   const rgb=signatures[0].split(',').map(Number).slice(0,3).map((v,i)=>v*hexToLinearRgb(SHARED_MATERIALS.concrete_precast.meanColour)[i]);
   assert.ok(rgb[0]>rgb[1]*1.18&&rgb[1]>rgb[2]&&rgb[0]<rgb[2]*1.75,'warm grey fascia '+rgb);

  }
 }
});

test('all near and far visible parts in the real 0–2.5m height band are within 0.40m of colliders',()=>{
 const rings=collisionData().colliders.outlines;
 const side=vs=>{const [x,,z]=vs[0].map((_,k)=>vs.reduce((s,p)=>s+p[k]/3,0));return z>-16&&z<-14.7&&x>=12.84?'south':'east';};
 for(const lod of ['near','far']){
  const a=clearanceAudit(models[lod],{terrainAt,world,rings,clearance,side});
  assert.ok(a.checked>200);assert.deepEqual(a.failures.slice(0,4),[],lod);
  if(lod==='near')assert.ok(Object.values(a.metalMin).every(p=>p.height>=2.5));
 }
});
test('all individual rods, feet, rails and posts have actual solid contact',()=>{
 const a=contactAudit(models.near);
 assert.equal(a.parts.length,105);assert.deepEqual(a.failures.slice(0,4),[]);
 assert.deepEqual([...new Set(a.parts.map(p=>p.kind))].sort(),['hook','post','rail','rod']);
});
