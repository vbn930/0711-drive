import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {generate,lod2Id,origin,bottom,foundation,groundAt,main,wing,rows,wingRows,entrance,tower,middle,middleFascia,gapPoint,colorAt,accents,louverSpan,louverProfile,towerReturnRadius} from './model.mjs';
import {loadConfig} from '../../../tools/building-kit/lib/config.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {meshChecks,worldChecks} from '../../../tools/building-kit/lib/verify.mjs';
import {triangles} from '../../../tools/building-kit/lib/geometry.mjs';
import {SHARED_MATERIALS} from '../../../tools/building-kit/parts/shared-palette.js';
const config=loadConfig('zve');
const models=Object.fromEntries(['near','far'].map(l=>[l,parseGlb(Buffer.from(generate(l)))]));
const tris=Object.fromEntries(['near','far'].map(l=>[l,triangles(models[l]).list]));
const sub=(a,b)=>a.map((v,i)=>v-b[i]),cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
function rays(list,start,dir,max=Infinity){
 const hits=[];
 for(const t of list){
  const [a,b,c]=t.v,e1=sub(b,a),e2=sub(c,a),h=cross(dir,e2),det=dot(e1,h);
  if(Math.abs(det)<1e-9)continue;
  const s=sub(start,a),u=dot(s,h)/det;if(u<0||u>1)continue;
  const q=cross(s,e1),v=dot(dir,q)/det;if(v<0||u+v>1)continue;
  const d=dot(e2,q)/det;if(d>1e-5&&d<=max)hits.push({d,t});
 }
 return hits.sort((a,b)=>a.d-b.d);
}
function wall(l,a,b,t,y){
 const L=Math.hypot(b[0]-a[0],b[2]-a[2]),nx=-(b[2]-a[2])/L,nz=(b[0]-a[0])/L,x=a[0]+(b[0]-a[0])*t,z=a[2]+(b[2]-a[2])*t;
 return rays(tris[l],[x+nx*1.6,y,z+nz*1.6],[-nx,0,-nz],2)[0];
}
test('byte-identical deterministic GLB, budget, 0 images and 0 textures',()=>{
 for(const l of ['near','far']){
  const one=Buffer.from(generate(l));
  assert.deepEqual(one,Buffer.from(generate(l)));assert.deepEqual(one,fs.readFileSync(config.files[l]));
  assert.equal(models[l].images,0);assert.equal(models[l].textures,0);
  assert.ok(models[l].parts.every(p=>Object.hasOwn(SHARED_MATERIALS,p.material)));
  assert.ok(models[l].triangles<=config.limits[l].triangles);assert.ok(models[l].drawCalls<=config.limits[l].drawCalls);assert.ok(models[l].bytes<=config.limits[l].bytes);
 }
});
test('strict kit mesh and LoD2 checks pass without waivers',()=>{
 for(const l of ['near','far'])assert.deepEqual(meshChecks(models[l],config.limits[l],{...config,materials:Object.keys(SHARED_MATERIALS)},l).filter(x=>x.result!=='pass'),[],l);
 assert.deepEqual(worldChecks(config,models.near,models.far).checks.filter(x=>x.result!=='pass'),[]);
 assert.deepEqual(config.accepted,{});assert.deepEqual(config.lod2,[lod2Id]);assert.deepEqual(config.position,origin);
});
test('all sampled outer foundation is buried in actual terrain',()=>{
 let min=Infinity,n=0;
 for(let i=0;i<foundation.length;i++){
  const a=foundation[i],b=foundation[(i+1)%foundation.length],steps=Math.ceil(Math.hypot(...sub(b,a))/.5);
  for(let j=0;j<=steps;j++){let p=a.map((v,k)=>v+(b[k]-v)*j/steps),depth=groundAt(...p)-bottom;assert.ok(depth>.12,p.join(','));min=Math.min(min,depth);n++;}
 }
 console.log(n+' ground samples, minimum '+min.toFixed(3)+'m');
});
test('actual exports have central flat roof and folded peripheral envelope, same high crest',()=>{
 const cx=main.reduce((a,b)=>a+b[0],0)/main.length,cz=main.reduce((a,b)=>a+b[2],0)/main.length;
 for(const l of ['near','far']){
  for(const [x,z] of [[cx,cz],[cx+1,cz],[cx,cz+1],[cx-1,cz-1]]){
   const h=rays(tris[l],[x,30,z],[0,-1,0])[0];
   assert.ok(h);assert.ok(Math.abs(30-h.d-20.1)<.01,l+' flat roof');
  }
  assert.ok(Math.max(...tris[l].flatMap(t=>t.v.map(p=>p[1])))>=21.98);
  assert.ok(tris[l].filter(t=>t.n[1]>.6&&t.n[1]<.99).length>5,'folded cap');
 }
});
test('actual glass picks preserve four curved main bands and wing windows in both LODs',()=>{
 assert.equal(rows.length,4);assert.equal(wingRows.length,2);
 for(const l of ['near','far']){
  const glass=l==='near'?'glass':'far_windows';
  for(let r=0;r<4;r++){
   const [lo,hi]=rows[r];let hits=0;
   for(let i=0;i<main.length-1;i++){
    const a=main[i],b=main[i+1],y=(lo+hi)/2;
    for(const t of [.18,.37,.52,.71,.87])if(wall(l,a,b,t,y)?.t.material===glass)hits++;
   }
   assert.ok(hits>=12,l+' row '+r+' only '+hits);
  }
  let lower=0,upper=0;
  for(let i=0;i<wing.length-1;i++){
   for(const t of [.22,.5,.75]){
    if(wall(l,wing[i],wing[i+1],t,3.8)?.t.material===glass)lower++;
    if(wall(l,wing[i],wing[i+1],t,6.6)?.t.material===glass)upper++;
   }
  }
  assert.ok(lower>3&&upper>3,l+' low wing '+lower+'/'+upper);
 }
 const angled=tris.near.filter(t=>t.material==='glass'&&Math.abs(t.n[1])<.001);
 assert.ok(angled.length>150);
 const p=models.near.parts.find(p=>p.material==='window_frame');
 const colors=new Set();for(let i=0;i<p.color.length;i+=p.color.length/(p.position.length/3))colors.add(p.color.slice(i,i+3).join(','));
 assert.ok(colors.size>=5,'mixed façade palette');
 assert.ok(entrance&&entrance.L>5);
});
test('actual intermediate and low wing roof planes are level in near and far',()=>{
 for(const l of ['near','far']){
  for(const [h,minArea] of [[17.1,50],[9.1,100]]){
   const area=tris[l].filter(t=>t.n[1]>.999&&t.v.every(p=>Math.abs(p[1]-h)<.01)).reduce((sum,t)=>sum+Math.hypot(...cross(sub(t.v[1],t.v[0]),sub(t.v[2],t.v[0])))/2,0);
   assert.ok(area>minArea,l+' roof at '+h+' area '+area);
  }
 }
});
test('near approach ramp reaches the actual curved glazing and descends continuously to grade',()=>{
 const {f,u,landing}=entrance;
 const at=d=>[f.ox+f.tx*u+f.nx*d,f.oz+f.tz*u+f.nz*d];
 const read=d=>{const [x,z]=at(d),hit=rays(tris.near,[x,landing+1,z],[0,-1,0])[0];assert.ok(hit,'approach missing at '+d);assert.equal(hit.t.material,'concrete_precast');return landing+1-hit.d;};
 // From the outer door face to the landing, then a continuous descending
 // path along the ramp centreline. This is geometry, not accessibility certification.
 const [x,z]=at(1.35),door=rays(tris.near,[x+f.tx*.24,landing+1.35,z+f.tz*.24],[-f.nx,0,-f.nz],.55)[0];
 assert.ok(door&&door.t.material==='glass'&&door.d<.4,'curved door front missing');
 assert.ok(Math.abs(read(1.20)-landing)<.01);
 let last=landing;
 for(let d=1.52;d<4.49;d+=.18){let y=read(d);assert.ok(y<=last+.002&&last-y<.12);last=y;}
 const [ex,ez]=at(4.49);assert.ok(Math.abs(read(4.49)-groundAt(ex,ez))<.06);
});
test('non-lamp window_frame and metal_panel vertices all have alpha 1 in actual exported GLBs',()=>{
 for(const lod of ['near','far']){
  const parts=models[lod].parts.filter(p=>['window_frame','metal_panel'].includes(p.material));
  assert.ok(parts.some(p=>p.material==='window_frame'));
  for(const p of parts){
   const count=p.position.length/3,channels=p.color.length/count;
   assert.equal(channels,4,p.material+' must carry vertex alpha');
   for(let i=3;i<p.color.length;i+=4)assert.equal(p.color[i],1,lod+' '+p.material+' non-lamp alpha');
  }
 }
});
test('three distinct physical volumes: near/far gap roof and vertical rounded tower end',()=>{
 for(const l of ['near','far']){
  const topAt=(x,z)=>{let hit=rays(tris[l],[x,30,z],[0,-1,0])[0];assert.ok(hit);return 30-hit.d;};
  assert.ok(Math.abs(topAt(gapPoint[0],gapPoint[2])-9.1)<.015,l+' gap is open above low wing roof');
  const cx=middle.reduce((s,p)=>s+p[0],0)/middle.length,cz=middle.reduce((s,p)=>s+p[2],0)/middle.length;
  assert.ok(Math.abs(topAt(cx,cz)-17.1)<.015,l+' middle block roof');
  const a=tower.at(-5),b=tower.at(-4);
  const a14=wall(l,a,b,.5,14),a195=wall(l,a,b,.5,19.5);
  assert.ok(a14&&a195&&a14.t.material==='window_frame'&&a195.t.material==='window_frame',l+' vertical tower face');
  assert.ok(Math.abs(a14.d-a195.d)<.015,l+' facade is vertical, not a ramp');
 }
});
test('grouped color runs and far shell tint match near',()=>{
 // Real exported near/far shells use the SAME material, and white vertex
 // RGB values on the central roof are identical.
 const rgb=(p,i)=>p.color.slice(i*4,i*4+3).join(',');
 const cols=l=>{
  const p=models[l].parts.find(p=>p.material==='window_frame');
  return new Set(Array.from({length:p.position.length/3},(_,i)=>rgb(p,i)));
 };
 const n=cols('near'),f=cols('far');assert.ok([...f].every(c=>n.has(c)),'far shell/accents share exact near palette');
 for(const r of [1,3])assert.ok([11,12,13,14,15,16].every(i=>colorAt(r,i)===accents[2]),'amber run');
 assert.ok([13,14,15,16].every(i=>colorAt(2,i)===accents[0]),'blue run');
 assert.ok([0,5,10].every(i=>[0,1,2,3].every(r=>colorAt(r,i)===accents[1])),'neutral west/north');
});
test('broad entrance ribbon reaches ground and joins the horizontal parapet',()=>{
 const y0=entrance.landing+.035,h=9.1-.14;
 // Points along the centre of the broad diagonal and into the contiguous
 // horizontal part. Both LODs must retain an actual solid white band.
 for(const l of ['near','far'])for(const [t,y] of [[.54,y0+.3],[.66,y0+(h-y0)*.5],[.79,h-.78],[.92,h-.50]]){
  const hit=wall(l,entrance.a,entrance.b,t,y);
  assert.ok(hit&&hit.t.material==='window_frame'&&hit.d<1.38,l+' missing broad fascia at '+t+','+y);
 }
});
test('dark louver screen is physically recessed into the open gap',()=>{
 const [a,b]=louverSpan,L=Math.hypot(b[0]-a[0],b[2]-a[2]),nx=-(b[2]-a[2])/L,nz=(b[0]-a[0])/L,x=a[0]+(b[0]-a[0])*.36,z=a[2]+(b[2]-a[2])*.36;
 for(const l of ['near','far']){
  const hit=rays(tris[l],[x+nx*1.6,13.0,z+nz*1.6],[-nx,0,-nz],3)[0];
  assert.ok(hit&&[l==='near'?'glass':'far_windows','metal_panel'].includes(hit.t.material),l+' dark screen missing');
  assert.ok(hit.d>2.12&&hit.d<2.58,l+' louver screen should be recessed, not stuck to wall');
 }
});

test('louver aperture is wide at the top with a tower-side apex and rising middle front fascia',()=>{
 const [a,b]=louverSpan,L=Math.hypot(b[0]-a[0],b[2]-a[2]),nx=-(b[2]-a[2])/L,nz=(b[0]-a[0])/L;
 const hit=(l,u,y)=>rays(tris[l],[a[0]+(b[0]-a[0])*u+nx*1.6,y,a[2]+(b[2]-a[2])*u+nz*1.6],[-nx,0,-nz],3)[0];
 const louverMat=l=>l==='near'?'glass':'far_windows';
 const span=(l,y)=>{const out=[];for(let i=0;i<=50;i++){const u=i/50,h=hit(l,u,y);if(h&&[louverMat(l),'metal_panel'].includes(h.t.material))out.push(u);}return out;};
 for(const l of ['near','far']){
  const top=span(l,15.8),mid=span(l,13.0),low=span(l,10.6);
  assert.ok(top.length>=15&&mid.length>=8&&low.length>=2,l+' louver spans missing');
  const width=s=>s.at(-1)-s[0],center=s=>(s[0]+s.at(-1))/2;
  assert.ok(width(top)>2.5*width(low),l+' louver must widen toward the top');
  assert.ok(center(low)<center(top)-.15,l+' louver apex must sit toward the tower end');
  assert.ok(top[0]>.25&&top[0]<.5,l+' upper louver left edge inset from tower');
  assert.ok(top.at(-1)>.8&&mid.at(-1)>low.at(-1)&&mid.at(-1)<top.at(-1)-.15,l+' slanted right edge');
  // The slanted white middle-block front fascia is a solid in front of the
  // recessed screen, rising from the louver apex toward the middle-block crest.
  const fascia=hit(l,.85,11.2),above=hit(l,.97,16.6);
  assert.ok(fascia&&fascia.t.material==='window_frame'&&fascia.d>2.27&&fascia.d<2.42,l+' rising front fascia missing');
  assert.ok(above&&above.t.material==='window_frame',l+' fascia crest missing');
 }
 assert.equal(louverProfile.apex<louverProfile.topStart&&louverProfile.topStart<louverProfile.topEnd,true);
 assert.ok(louverProfile.topEnd-louverProfile.apex>.8,'wide top fraction');
 const yTop=Math.max(...middleFascia.map(p=>p[1])),yLow=Math.min(...middleFascia.map(p=>p[1]));
 assert.ok(yTop-yLow>6,'middle-block front edge must rise sharply');
 assert.ok(Math.max(...middleFascia.map(p=>p[0]))>L,'fascia joins the middle block');
});

test('louver screen and rising fascia close the under-louver sky sightline',()=>{
 const [a,b]=louverSpan,L=Math.hypot(b[0]-a[0],b[2]-a[2]),nx=-(b[2]-a[2])/L,nz=(b[0]-a[0])/L;
 const cameras=[[-16,8,40],[10,8,42],[20,6,44],[-18,9,46],[30,12,36],[0,4,45]];
 const unit=v=>{const l=Math.hypot(...v);return v.map(x=>x/l);};
 for(const l of ['near','far'])for(const eye of cameras)for(let i=0;i<=24;i++)for(let j=0;j<=6;j++){
  const u=i/24*1.08,y=9.12+j/6*.48;
  const p=[a[0]+(b[0]-a[0])*u+nx*.05,y,a[2]+(b[2]-a[2])*u+nz*.05];
  const h=rays(tris[l],eye,unit(sub(p,eye)))[0];
  assert.ok(h,`${l} sky slit at eye ${eye.join(',')} u ${u.toFixed(2)} y ${y.toFixed(2)}`);
 }
 assert.ok(louverProfile.low<=9.1,'louver/fascia bottom must reach the low-wing roof plateau');
});

test('east tower return rounds the south-east corner into the convex east arc',()=>{
 assert.ok(towerReturnRadius>=2.5&&towerReturnRadius<=4,'estimated return radius documented');
 const ring=tower.slice(16).map(p=>[p[0],p[2]]);
 assert.ok(ring.length>=12,'rounded return sampled on the actual mesh');
 // Circumradius of the first three corner samples on the inset mesh: the old
 // cubic had an effective ~1.4 m corner; the rounded return is ~3 m.
 const [p0,p1,p2]=ring;
 const d01=Math.hypot(p1[0]-p0[0],p1[1]-p0[1]),d12=Math.hypot(p2[0]-p1[0],p2[1]-p1[1]),d20=Math.hypot(p0[0]-p2[0],p0[1]-p2[1]);
 const area=Math.abs((p1[0]-p0[0])*(p2[1]-p0[1])-(p1[1]-p0[1])*(p2[0]-p0[0]))/2;
 const radius=d01*d12*d20/(4*area);
 assert.ok(radius>2.2&&radius<4.2,'rounded return radius, got '+radius.toFixed(2));
 const turn=(p,q,r)=>{const u=[q[0]-p[0],q[1]-p[1]],v=[r[0]-q[0],r[1]-q[1]];const lu=Math.hypot(...u),lv=Math.hypot(...v);return Math.acos(Math.max(-1,Math.min(1,(u[0]*v[0]+u[1]*v[1])/(lu*lv))))*180/Math.PI;};
 let maxTurn=0,total=0;
 for(let i=1;i<ring.length-1;i++){
  const p=ring[i-1],q=ring[i],r=ring[i+1],ang=turn(p,q,r);
  maxTurn=Math.max(maxTurn,ang);total+=ang;
 }
 const endAng=turn(ring.at(-2),ring.at(-1),[main[0][0],main[0][2]]);
 assert.ok(maxTurn<50&&endAng<55,'return should not have a sharp box corner, max turn '+Math.max(maxTurn,endAng).toFixed(1));
 assert.ok(total>70,'return must sweep around the east corner');
});
