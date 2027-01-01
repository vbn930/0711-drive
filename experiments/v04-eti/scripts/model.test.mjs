import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {generate,rings,origin,rotationDeg,top,bottom,sourceBottom,lod2Id,excludedId,decorSpans,bands,groundAt,carColliders,eti2Entrance} from './model.mjs';
import {loadConfig} from '../../../tools/building-kit/lib/config.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {meshChecks,worldChecks} from '../../../tools/building-kit/lib/verify.mjs';
import {triangles,bounds} from '../../../tools/building-kit/lib/geometry.mjs';
import {lod2Surfaces,heightMap} from '../../../tools/building-kit/lib/lod2.mjs';
import {turn} from '../../../tools/building-kit/lib/views.js';
import {toXZ} from '../../../tools/building-kit/parts/frame.js';
import {SHARED_MATERIALS} from '../../../tools/building-kit/parts/shared-palette.js';
const c=loadConfig('eti');
const models=Object.fromEntries(['near','far'].map(lod=>[lod,parseGlb(Buffer.from(generate(lod)))]));
const tris=Object.fromEntries(['near','far'].map(lod=>[lod,triangles(models[lod]).list]));
const local=p=>turn(p.map((v,k)=>v-origin[k]),-rotationDeg);
const distance=(p,r)=>Math.min(...r.map((a,i)=>{
 const b=r[(i+1)%r.length],dx=b[0]-a[0],dz=b[1]-a[1],t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dz)/(dx*dx+dz*dz)));
 return Math.hypot(p[0]-a[0]-dx*t,p[1]-a[1]-dz*t);
}));
const inside=(p,r)=>r.reduce((hit,a,i)=>{
 const b=r[(i+1)%r.length];return ((a[1]>p[1])!==(b[1]>p[1])&&p[0]<a[0]+(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1]))?!hit:hit;
},false);
const sub=(a,b)=>a.map((v,i)=>v-b[i]),cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
function rays(list,start,dir,max=Infinity){
 let hits=[];
 for(const t of list){
  const [a,b,c]=t.v,e1=sub(b,a),e2=sub(c,a),h=cross(dir,e2),det=dot(e1,h);
  if(Math.abs(det)<1e-9)continue;
  const s=sub(start,a),u=dot(s,h)/det;
  if(u<0||u>1)continue;
  const q=cross(s,e1),v=dot(dir,q)/det;
  if(v<0||u+v>1)continue;
  const d=dot(e2,q)/det;
  if(d>1e-5&&d<=max)hits.push({d,t});
 }
 return hits.sort((a,b)=>a.d-b.d);
}
function wallRay(s,u,y,lod,d=1.6){
 const [x,z]=toXZ(s.f,u,d);
 return rays(tris[lod],[x,y,z],[-s.f.nx,0,-s.f.nz],d+.25)[0];
}
test('byte-identical generator output, budgets, shared materials, zero embedded pictures',()=>{
 for(const lod of ['near','far']){
  const one=Buffer.from(generate(lod)),two=Buffer.from(generate(lod));
  assert.deepEqual(one,two);assert.deepEqual(one,fs.readFileSync(c.files[lod]));
  const m=models[lod];assert.ok(m.triangles<=c.limits[lod].triangles);assert.ok(m.drawCalls<=c.limits[lod].drawCalls);
  assert.ok(m.bytes<=c.limits[lod].bytes);assert.equal(m.images,0);assert.equal(m.textures,0);
  assert.ok(m.parts.every(p=>Object.hasOwn(SHARED_MATERIALS,p.material)));
 }
});
test('both actual GLBs meet all mesh checks without waivers',()=>{
 for(const lod of ['near','far']){
  const checks=meshChecks(models[lod],c.limits[lod],{...c,materials:Object.keys(SHARED_MATERIALS)},lod);
  assert.deepEqual(checks.filter(x=>x.result!=='pass'),[],lod);
 }
});
test('exact source outer + hole and LoD2 alignment, foundation extends only 0.33m',()=>{
 assert.deepEqual(c.lod2,[lod2Id]);assert.notEqual(lod2Id,excludedId);assert.deepEqual(c.accepted,{});
 const ground=lod2Surfaces([lod2Id]).find(s=>s.kind==='ground').rings.map(r=>r.map(p=>{const [x,,z]=local(p);return [x,z];}));
 assert.deepEqual(rings.map(r=>r.length),ground.map(r=>r.length));
 for(let ri=0;ri<rings.length;ri++)for(let i=0;i<rings[ri].length;i++)assert.ok(Math.hypot(...sub(rings[ri][i],ground[ri][i]))<1e-6);
 assert.ok(Math.abs((sourceBottom-bottom)-.33)<1e-8);
 assert.deepEqual(worldChecks(c,models.near,models.far).checks.filter(x=>x.result!=='pass'),[]);
 for(const ring of rings)for(let i=0;i<ring.length;i++){
  const a=ring[i],b=ring[(i+1)%ring.length],n=Math.ceil(Math.hypot(...sub(b,a))/.5);
  for(let j=0;j<=n;j++){const p=a.map((v,k)=>v+(b[k]-v)*j/n);assert.ok(groundAt(...p)-bottom>.12,p.join(','));}
 }
});
test('courtyard and separate lecture halls remain open and excluded in both actual meshes',()=>{
 const box=bounds(tris.near), grid={x0:Math.floor(box.min[0])-20,z0:Math.floor(box.min[2])-20,nx:Math.ceil(box.max[0]-box.min[0])+40,nz:Math.ceil(box.max[2]-box.min[2])+60,step:1};
 const halls=heightMap(lod2Surfaces([excludedId]).filter(s=>s.kind==='roof').map(s=>s.rings.map(r=>r.map(local))),grid);
 for(const lod of ['near','far']){
  const model=heightMap(tris[lod].map(t=>[t.v]),grid);
  let court=0, hall=0;
  for(let iz=0;iz<grid.nz;iz++)for(let ix=0;ix<grid.nx;ix++){
   const p=[grid.x0+ix+.5,grid.z0+iz+.5],i=iz*grid.nx+ix;
   if(inside(p,rings[1])&&distance(p,rings[1])>.5){court++;assert.ok(!Number.isFinite(model[i]),lod+' courtyard '+p);}
   if(Number.isFinite(halls[i])&&!inside(p,rings[0])&&distance(p,rings[0])>1.5){hall++;assert.ok(!Number.isFinite(model[i]),lod+' lecture hall '+p);}
  }
  assert.ok(court>900);assert.ok(hall>100);
  console.log(lod+': '+court+' open courtyard cells; '+hall+' untouched separate lecture-hall cells');
 }
});
test('three shared storey bands, projecting ETI I balcony slabs, silver ETI II and blank L core',()=>{
 const forecourt=decorSpans().find(s=>s.ri===0&&s.i===52),metal=decorSpans().find(s=>s.ri===0&&s.i===2);
 const core=decorSpans().find(s=>s.ri===0&&s.i===39);
 for(const lod of ['near','far']){
  for(const [lo,hi] of bands){
   const y=(lo+hi)/2;
   for(const s of [forecourt,metal]){
    // Scan several non-mullion positions; a true ribbon must occupy most of the run.
    const hits=Array.from({length:31},(_,i)=>wallRay(s,.8+(s.length-1.6)*(i+.41)/31,y,lod));
    assert.ok(hits.filter(h=>['glass','far_windows','window_frame'].includes(h?.t.material)).length>=23,lod+' missing ribbon '+s.i);
   }
   assert.equal(wallRay(core,core.length*.5,y,lod).t.material,'concrete_precast');
  }
  for(const y of [6.65,10.75,14.85]){
   const h=wallRay(forecourt,forecourt.length*.5,y,lod);
   assert.equal(h.t.material,'concrete_precast');assert.ok(h.d<.85,lod+' missing slab');
  }
 }
 assert.ok(models.near.parts.some(p=>p.material==='metal_corrugated'));
});
test('ETI II side galleries, white inserts, recessed east entrance and rib UV rotation',()=>{
  const span6=decorSpans().find(s=>s.ri===0&&s.i===6);
  const east=decorSpans().find(s=>s.ri===0&&s.i===3);
  const north=decorSpans().find(s=>s.ri===0&&s.i===2);
  for(const slab of [6.78,10.88,14.98]){
    const u=span6.length*.4,d=.5;
    const [dx,dz]=toXZ(span6.f,u,d);
    const deck=rays(tris.near,[dx,slab+.4,dz],[0,-1,0],.8)[0];
    assert.equal(deck?.t.material,'metal_panel','missing gallery deck at '+slab);
    const [rx,rz]=toXZ(span6.f,u,1.8);
    const rail=rays(tris.near,[rx,slab+.925,rz],[-span6.f.nx,0,-span6.f.nz],1.4)[0];
    assert.equal(rail?.t.material,'metal_panel','missing gallery guardrail at '+slab);
    const [ex,ez]=toXZ(span6.f,span6.length+1.0,d);
    const returned=rays(tris.near,[ex,slab+.925,ez],[-span6.f.tx,0,-span6.f.tz],2.0)[0];
    assert.equal(returned?.t.material,'metal_panel','missing returned gallery rail at '+slab);
  }
  const countWhite=(s)=>{
    let hits=0;
    for(let k=1;k<40;k++){
      const u=s.length*.04+(s.length*.92)*k/40;
      const h=wallRay(s,u,bands[0][0]+(bands[0][1]-bands[0][0])*.3,'near',1.6);
      if(h?.t.material==='window_frame'&&h.d>1.49&&h.d<1.52)hits++;
    }
    return hits;
  };
  assert.ok(countWhite(east)>3,'east long wall misses opaque white inserts');
  assert.equal(countWhite(north),0,'unphotographed north wall must keep its continuous ribbon');
  const e=eti2Entrance;
  const u=e.u0+.28+(e.u1-e.u0-.56)*(2.5/6);
  const [ox,oz]=toXZ(e.s.f,u,2.0);
  const entryNear=rays(tris.near,[ox,3.0,oz],[-e.s.f.nx,0,-e.s.f.nz],4.0)[0];
  assert.equal(entryNear?.t.material,'glass','recessed east entrance glazing');
  assert.ok(entryNear.d>2.2&&entryNear.d<2.45,'entrance glazing is recessed inside the wall');
  const entryFar=rays(tris.far,[ox,3.0,oz],[-e.s.f.nx,0,-e.s.f.nz],3.0)[0];
  assert.equal(entryFar?.t.material,'concrete_precast','far LOD keeps the flat envelope wall');
  const sheet=models.near.parts.find(p=>p.material==='metal_corrugated');
  assert.ok(sheet&&sheet.uv&&sheet.uv.length===2*sheet.position.length/3);
  let vertical=0;
  for(let i=0;i<sheet.position.length/3;i++){
    if(Math.abs(sheet.normal[3*i+1])>=.5)continue;
    vertical++;
    assert.ok(Math.abs(sheet.uv[2*i]+sheet.position[3*i+1]/2)<1e-4,'ETI II corrugated UVs are rotated horizontally');
  }
  assert.ok(vertical>100,'corrugated vertical faces present');
  const col=carColliders(tris.near);
  assert.equal(col.outlines.length,14,'ETI collider outline count must stay unchanged');
  assert.equal(col.holes.length,1);
  assert.equal(col.circles.length,14);
});
test('ETI II east lower window strip is a clean rectangle right of the entrance with no left sliver',()=>{
  const span=decorSpans().find(s=>s.ri===0&&s.i===3), e=eti2Entrance;
  const toU=p=>{const dx=p[0]-span.f.ox,dz=p[2]-span.f.oz;return dx*span.f.tx+dz*span.f.tz;};
  const strip=tris.near.filter(t=>t.material==='glass'&&
    t.v.every(p=>p[0]>43.6&&p[1]>3.2&&p[1]<4.95&&p[2]>-52&&p[2]<-5));
  assert.ok(strip.length>=12,'east lower window strip glass present');
  for(const t of strip){
    assert.ok(Math.min(...t.v.map(toU))>e.u1-.02,'no lower-strip glass left of or inside the entrance bay');
    for(const p of t.v){
      assert.ok(Math.abs(p[1]-3.3)<.03||Math.abs(p[1]-4.9)<.03,
        'east lower strip keeps crisp horizontal top/bottom edges, got y '+p[1]);
    }
  }
  const uB=span.length*.86;
  for(let k=0;k<24;k++){
    const u=e.u1+2.8+(uB-e.u1-3.5)*k/23;
    for(const y of [3.35,4.85]){
      const h=wallRay(span,u,y,'near',1.1);
      assert.equal(h?.t.material,'glass','east lower strip covers y='+y+' at u='+u.toFixed(2));
    }
    assert.notEqual(wallRay(span,u,3.15,'near',1.1)?.t.material,'glass','east lower strip stops at 3.3 m');
  }
});
test('east-wing covered passage is clear up to 4 m in both actual meshes',()=>{
 const route=JSON.parse(fs.readFileSync(new URL('../../../assets/world/campus/route.json',import.meta.url),'utf8'));
 const pass=route.passThrough.find(p=>p.buildingId===lod2Id);
 assert.ok(pass,'route passage');
 assert.equal(pass.corridorHalfWidthM,3.5);
 const centre=pass.centerline.map(([wx,wz])=>{const [x,,z]=local([wx,0,wz]);return [x,z];});
 const hw=pass.corridorHalfWidthM;
 const xs=centre.map(p=>p[0]),zs=centre.map(p=>p[1]);
 const box={x0:Math.min(...xs)-hw,x1:Math.max(...xs)+hw,z0:Math.min(...zs),z1:Math.max(...zs)};
 let gmin=Infinity,gmax=-Infinity;
 for(let t=0;t<=1;t+=.05)for(let off=-hw;off<=hw;off+=.5){
  const cx=centre[0][0]+(centre[centre.length-1][0]-centre[0][0])*t,cz=centre[0][1]+(centre[centre.length-1][1]-centre[0][1])*t;
  const g=groundAt(cx+off,cz);gmin=Math.min(gmin,g);gmax=Math.max(gmax,g);
 }
 const y0=gmin,y1=gmax+4.0;
 const clip=(poly,axis,value,sign)=>{
  const out=[];
  for(let i=0;i<poly.length;i++){
   const p=poly[i],q=poly[(i+1)%poly.length],pin=sign*(p[axis]-value)>=-1e-9,qin=sign*(q[axis]-value)>=-1e-9;
   if(pin)out.push(p);
   if(pin!==qin){const k=(value-p[axis])/(q[axis]-p[axis]);out.push(p.map((v,j)=>v+(q[j]-v)*k));}
  }
  return out;
 };
 const intersects=(tri)=>{
  let poly=tri.map(p=>p.slice());
  for(const [axis,value,sign] of [[0,box.x0,1],[0,box.x1,-1],[1,y0,1],[1,y1,-1],[2,box.z0,1],[2,box.z1,-1]])poly=clip(poly,axis,value,sign);
  let area=0;
  for(let i=1;i+1<poly.length;i++)area+=Math.hypot(...cross(sub(poly[i],poly[0]),sub(poly[i+1],poly[0])))/2;
  return area>1e-6;
 };
 const a=centre[0],b=centre[centre.length-1],dx=b[0]-a[0],dz=b[1]-a[1],len=Math.hypot(dx,dz),ux=dx/len,uz=dz/len,px=-uz,pz=ux;
 for(const lod of ['near','far']){
  const inside=tris[lod].filter(t=>intersects(t.v));
  assert.equal(inside.length,0,lod+': '+inside.length+' triangles inside the east-wing passage clearance');
  for(const off of [-2.5,0,2.5])for(const h of [0.6,1.2,1.8,3.5]){
   const sx=a[0]+px*off-ux*2,sz=a[1]+pz*off-uz*2,sy=groundAt(sx,sz)+h;
   assert.deepEqual(rays(tris[lod],[sx,sy,sz],[ux,0,uz],len+4),[],lod+' forward ray '+off+'/'+h);
   const ex=b[0]+px*off+ux*2,ez=b[1]+pz*off+uz*2,ey=groundAt(ex,ez)+h;
   assert.deepEqual(rays(tris[lod],[ex,ey,ez],[-ux,0,-uz],len+4),[],lod+' reverse ray '+off+'/'+h);
  }
 }
});

test('near forecourt entrance and pergola retain a clear pedestrian bay below beams',()=>{
 const s=decorSpans().find(s=>s.ri===0&&s.i===52),f=s.f,L=s.length,u0=2.2,u1=L-1.6;
 const grade=groundAt(...toXZ(f,(u0+u1)/2,3.45));
 const [x,z]=toXZ(f,(u0+u1)*.5,4.0);
 const glazing=rays(tris.near,[x,grade+1.1,z],[-f.nx,0,-f.nz],1.2);
 assert.ok(glazing.some(h=>h.t.material==='glass_roof'));
 const bytes=Buffer.from(generate('near')),json=JSON.parse(bytes.subarray(20,20+bytes.readUInt32LE(12)));
 const roof=json.materials.find(m=>m.name==='glass_roof');
 assert.equal(roof.alphaMode,'BLEND');assert.equal(roof.pbrMetallicRoughness.baseColorFactor[3],.5);
 const u=u0-.45+(u1-u0+.9)/8;
 const [wx,wz]=toXZ(f,u,7.9);
 const clear=rays(tris.near,[wx,grade+1.6,wz],[-f.nx,0,-f.nz],3.7);
 assert.deepEqual(clear,[],'pergola walkway must not be obstructed by a wall');
 const [bx,bz]=toXZ(f,u0-.45,5.7);
 const overhead=rays(tris.near,[bx,grade+.2,bz],[0,1,0],4.0);
 assert.ok(overhead.length&&overhead[0].d>3.1&&overhead[0].t.material==='concrete_precast');
 assert.equal(top,18.87);
});
