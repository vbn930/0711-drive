import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {generate,zones,origin,rotationDeg,lod2Ids,excludedIds,groundedZones,groundAt,passageWorld,passageHalfWidth,soffit} from './model.mjs';
import {loadConfig} from '../../../tools/building-kit/lib/config.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {meshChecks,worldChecks} from '../../../tools/building-kit/lib/verify.mjs';
import {triangles,bounds} from '../../../tools/building-kit/lib/geometry.mjs';
import {lod2Surfaces,heightMap,terrainAt} from '../../../tools/building-kit/lib/lod2.mjs';
import {turn} from '../../../tools/building-kit/lib/views.js';
import {makeFrame,toXZ} from '../../../tools/building-kit/parts/frame.js';
import {signedAreaXZ} from '../../../tools/building-kit/parts/mesh-builder.js';
import {SHARED_MATERIALS,hexToLinearRgb} from '../../../tools/building-kit/parts/shared-palette.js';
const c=loadConfig('hdm');
const models=Object.fromEntries(['near','far'].map(lod=>[lod,parseGlb(Buffer.from(generate(lod)))]));
const tris=Object.fromEntries(['near','far'].map(lod=>[lod,triangles(models[lod]).list]));
const local=p=>turn(p.map((v,k)=>v-origin[k]),-rotationDeg);
const sub=(a,b)=>a.map((v,i)=>v-b[i]),cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
function rays(list,start,dir,max=Infinity){
 let hits=[];
 for(const t of list){
  const [a,b,c]=t.v,e1=sub(b,a),e2=sub(c,a),h=cross(dir,e2),det=dot(e1,h);
  if(Math.abs(det)<1e-9)continue;
  const s=sub(start,a),u=dot(s,h)/det;if(u<0||u>1)continue;
  const q=cross(s,e1),v=dot(dir,q)/det;if(v<0||u+v>1)continue;
  const d=dot(e2,q)/det;if(d>1e-5&&d<=max)hits.push({d,t});
 }
 return hits.sort((a,b)=>a.d-b.d);
}
function wallRay(s,u,y,lod,d=1.5){
 const [x,z]=toXZ(s.f,u,d);
 return rays(tris[lod],[x,y,z],[-s.f.nx,0,-s.f.nz],d+.25)[0];
}
function spans(r){
 const ring=signedAreaXZ(r.map(([x,,z])=>[x,z]))>0?r:[...r].reverse();
 return ring.map((a,i)=>{const b=ring[(i+1)%ring.length];return {length:Math.hypot(b[0]-a[0],b[2]-a[2]),f:makeFrame(b[0],b[2],Math.atan2(a[2]-b[2],a[0]-b[0]))};});
}
test('both generated GLBs reproduce committed bytes, allowed materials, no embedded images and budgets',()=>{
 for(const lod of ['near','far']){
  const one=Buffer.from(generate(lod));assert.deepEqual(one,Buffer.from(generate(lod)));assert.deepEqual(one,fs.readFileSync(c.files[lod]));
  const m=models[lod];assert.ok(m.triangles<=c.limits[lod].triangles);assert.ok(m.drawCalls<=c.limits[lod].drawCalls);assert.ok(m.bytes<=c.limits[lod].bytes);assert.equal(m.images,0);assert.equal(m.textures,0);
  assert.ok(m.parts.every(p=>Object.hasOwn(SHARED_MATERIALS,p.material)));
 }
});
test('all near/far mesh and LoD2 kit checks pass with zero waivers',()=>{
 for(const lod of ['near','far'])assert.deepEqual(meshChecks(models[lod],c.limits[lod],{...c,materials:Object.keys(SHARED_MATERIALS)},lod).filter(x=>x.result!=='pass'),[],lod);
 assert.deepEqual(worldChecks(c,models.near,models.far).checks.filter(x=>x.result!=='pass'),[]);
 assert.deepEqual(c.accepted,{});assert.deepEqual(c.lod2,lod2Ids);assert.equal(zones.length,29);
});
test('grounded mass paths stay embedded in the committed DGM',()=>{
 let min=Infinity,checked=0;
 for(const {ring,base} of groundedZones)for(let i=0;i<ring.length;i++){
  const a=ring[i],b=ring[(i+1)%ring.length],n=Math.ceil(Math.hypot(a[0]-b[0],a[2]-b[2])/.5);
  for(let j=0;j<=n;j++){
   const x=a[0]+(b[0]-a[0])*j/n,z=a[2]+(b[2]-a[2])*j/n,h=groundAt(x,z);
   // Source DGM can have a grid-boundary floating-point artifact; sample a
   // tiny offset inside the same raster cell, never skip an invalid height.
   const y=Number.isFinite(h)?h:groundAt(x+.00001,z+.00001);
   assert.ok(Number.isFinite(y),x+','+z);min=Math.min(min,y-base);checked++;
   assert.ok(y-base>.12,x+','+z+' depth '+(y-base));
  }
 }
 console.log('foundation:',checked,'samples minimum',min.toFixed(3),'m');
});
test('actual GLB preserves the entire mapped 4.5m north underpass strip with >=4.5m vertical clearance',()=>{
 const roads=JSON.parse(fs.readFileSync(new URL('../../../assets/world/roads.json',import.meta.url),'utf8')).roads;
 assert.ok(roads.some(r=>r.halfWidth===passageHalfWidth&&JSON.stringify(r.points)===JSON.stringify(passageWorld)));
 const [a,b]=passageWorld,dx=b[0]-a[0],dz=b[1]-a[1],len=Math.hypot(dx,dz),nx=-dz/len,nz=dx/len;
 for(const lod of ['near','far']){
  let min=Infinity,roofHits=0,samples=0;
  for(let i=0;i<=Math.ceil(len/.25);i++)for(let j=0;j<=18;j++){
   const t=i/Math.ceil(len/.25),d=-passageHalfWidth+j*passageHalfWidth/9,wx=a[0]+t*dx+d*nx,wz=a[1]+t*dz+d*nz;
   const h=terrainAt(wx,wz),[x,,z]=local([wx,0,wz]);
   assert.ok(Number.isFinite(h));
   const hit=rays(tris[lod],[x,h+.01,z],[0,1,0])[0];
   samples++;
   if(hit){const clearance=hit.d+.01;roofHits++;min=Math.min(min,clearance);assert.ok(clearance>=4.5,lod+' blocked '+wx+','+wz+' clearance='+clearance);}
  }
  assert.ok(roofHits>=samples*.8,lod+' missing overhead bridge');
  console.log(lod+': '+samples+' sampled road-strip cells, '+roofHits+' roof hits, minimum clearance '+min.toFixed(3)+'m');
 }
});
test('N8, N10a and Qwnz remain outside the candidate except any shared source boundaries',()=>{
 const b=bounds(tris.near), grid={x0:Math.floor(b.min[0])-55,z0:Math.floor(b.min[2])-25,nx:Math.ceil(b.max[0]-b.min[0])+160,nz:Math.ceil(b.max[2]-b.min[2])+90,step:1};
 const target=heightMap(lod2Surfaces(lod2Ids).filter(s=>s.kind==='roof').map(s=>s.rings.map(r=>r.map(local))),grid);
 for(const id of excludedIds){
  const excluded=heightMap(lod2Surfaces([id]).filter(s=>s.kind==='roof').map(s=>s.rings.map(r=>r.map(local))),grid);
  for(const lod of ['near','far']){
   const model=heightMap(tris[lod].map(t=>[t.v]),grid);let count=0;
   for(let z=2;z<grid.nz-2;z++)for(let x=2;x<grid.nx-2;x++){
    const i=z*grid.nx+x;if(!Number.isFinite(excluded[i]))continue;
    let nearTarget=false;
    for(let dz=-2;dz<=2;dz++)for(let dx=-2;dx<=2;dx++)nearTarget||=Number.isFinite(target[(z+dz)*grid.nx+x+dx]);
    if(nearTarget)continue;
    count++;assert.ok(!Number.isFinite(model[i]),lod+' overlaps '+id+' at '+x+','+z);
   }
   assert.ok(count>100,id+' coverage missing');console.log(lod,id,count,'excluded cells');
  }
 }
});
test('south cantilever end glazing and translucent roof disc remain in the actual assets',()=>{
 const z=zones.find(z=>z.body==='spine'&&z.id===161),s=spans(z.ring).filter(s=>s.f.nz>.65).sort((a,b)=>b.length-a.length)[0];
 assert.ok(s.length>8);
 for(const lod of ['near','far']){
  const hits=Array.from({length:11},(_,i)=>wallRay(s,s.length*(i+.5)/11,soffit(z)+1.55,lod));
  assert.ok(hits.filter(h=>['glass','far_windows','window_frame'].includes(h?.t.material)).length>=8,lod+' terminal glazing absent');
  const discHits=rays(tris[lod],[38,30,-39.5],[0,-1,0]);
  assert.ok(discHits[0].d<3.2);
  assert.equal(discHits[0].t.material,lod==='near'?'glass_roof':'concrete_precast');
 }
 const bytes=Buffer.from(generate('near')),json=JSON.parse(bytes.subarray(20,20+bytes.readUInt32LE(12))),glass=json.materials.find(m=>m.name==='glass_roof');
 assert.equal(glass.alphaMode,'BLEND');assert.equal(glass.pbrMetallicRoughness.baseColorFactor[3],.5);
});
test('north round aperture is physically cut and backed with glazing, not a pasted image',()=>{
 const f=makeFrame(31.3,-86.5,Math.PI/2),y=8.85+1.55;
 for(const lod of ['near','far']){
  const [x,z]=toXZ(f,1.4,.55);
  const hole=rays(tris[lod],[x,y,z],[-f.nx,0,-f.nz],1)[0];
  assert.ok(hole&&hole.d>.5);assert.equal(hole.t.material,lod==='near'?'glass':'far_windows');
  const [wx,wz]=toXZ(f,.4,.55);
  const wall=rays(tris[lod],[wx,y,wz],[-f.nx,0,-f.nz],1)[0];
  assert.ok(wall&&wall.d<.4);assert.equal(wall.t.material,lod==='near'?'window_frame':'concrete_precast');
 }
});

function shellChroma(model){
 const sum=[0,0,0];let area=0;
 const toSrgb=c=>c<=.0031308?12.92*c:1.055*c**(1/2.4)-.055;
 for(const t of triangles(model).list){
  if(!['concrete_precast','metal_panel'].includes(t.material)||Math.abs(t.n[1])>=.2)continue;
  const p=model.parts[t.part],mean=hexToLinearRgb(SHARED_MATERIALS[t.material].meanColour),stride=p.color.length/(p.position.length/3);
  assert.ok(stride===3||stride===4);
  for(let i=0;i<3;i++){const tint=t.id.reduce((s,j)=>s+p.color[j*stride+i],0)/3;sum[i]+=toSrgb(mean[i]*tint)*t.area;}
  area+=t.area;
 }
 assert.ok(area>20000,'actual vertical shell coverage');const rgb=sum.map(v=>v/area),avg=rgb.reduce((a,b)=>a+b,0)/3;
 return rgb.map(v=>v-avg);
}
test('exported near and far preserve vertical shell chroma within 0.020',()=>{
 const near=shellChroma(parseGlb(fs.readFileSync(c.files.near))),far=shellChroma(parseGlb(fs.readFileSync(c.files.far)));
 const delta=Math.hypot(...near.map((v,i)=>v-far[i]));console.log('HdM shell chroma delta',delta.toFixed(6));assert.ok(delta<=.020,'visible shell tint shifts across LOD: '+delta);
});

test('actual exports preserve car height across the full original 7m passage capsule and endcaps',()=>{
 const route=JSON.parse(fs.readFileSync(new URL('../../../assets/world/campus/route.json',import.meta.url),'utf8')).passThrough.find(p=>p.buildingId==='DEBW_5221000QulG');
 assert.equal(route.corridorHalfWidthM,3.5);assert.equal(route.centerline.length,2);
 const [a,b]=route.centerline,dx=b[0]-a[0],dz=b[1]-a[1],len=Math.hypot(dx,dz),r=route.corridorHalfWidthM;
 // Filter only by the actual capsule's world-axis bounds, to speed up rays.
 const corners=[...route.centerline.flatMap(([x,z])=>[local([x-r,0,z-r]),local([x-r,0,z+r]),local([x+r,0,z-r]),local([x+r,0,z+r])])];
 const x0=Math.min(...corners.map(p=>p[0])),x1=Math.max(...corners.map(p=>p[0])),z0=Math.min(...corners.map(p=>p[2])),z1=Math.max(...corners.map(p=>p[2]));
 for(const lod of ['near','far']){
  const target=tris[lod].filter(t=>Math.max(...t.v.map(p=>p[0]))>=x0&&Math.min(...t.v.map(p=>p[0]))<=x1&&Math.max(...t.v.map(p=>p[2]))>=z0&&Math.min(...t.v.map(p=>p[2]))<=z1);
  let min=Infinity,covered=0,checked=0;
  for(let s=-r;s<=len+r;s+=.25)for(let q=-r;q<=r;q+=.25){
   if(Math.hypot(Math.max(-s,0,s-len),q)>r)continue;
   const wx=a[0]+(s*dx+q*dz)/len,wz=a[1]+(s*dz-q*dx)/len,h=terrainAt(wx,wz),[x,,z]=local([wx,0,wz]);
   assert.ok(Number.isFinite(h));checked++;
   const hit=rays(target,[x,h+.01,z],[0,1,0])[0];
   if(hit){covered++;min=Math.min(min,hit.d+.01);assert.ok(hit.d+.01>=1.7,lod+' car-height obstruction '+wx+','+wz);}
  }
  assert.ok(checked>3000&&covered>2000);console.log(lod+' full passage capsule:',checked,'samples',covered,'roof hits, minimum clearance',min.toFixed(3),'m');
 }
});
