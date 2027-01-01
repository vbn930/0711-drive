import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {generate,lod2Id,sourceRing,foundation,groundAt,base,top,xW,xE,zN,zS,mainWest,mainEast,lowerEast,start,pitch,rise,slopeDeg,slopeRun,toothCount,sailCount,incisionY} from './model.mjs';
import {loadConfig} from '../../../tools/building-kit/lib/config.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {meshChecks,worldChecks} from '../../../tools/building-kit/lib/verify.mjs';
import {triangles} from '../../../tools/building-kit/lib/geometry.mjs';
import {SHARED_MATERIALS} from '../../../tools/building-kit/parts/shared-palette.js';
const config=loadConfig('arena2036');
const models=Object.fromEntries(['near','far'].map(lod=>[lod,parseGlb(Buffer.from(generate(lod)))]));
const tris=Object.fromEntries(['near','far'].map(lod=>[lod,triangles(models[lod]).list]));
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
function roofAt(lod,x,z=0){
 const h=rays(tris[lod],[x,30,z],[0,-1,0])[0];
 assert.ok(h,'roof missing at '+x+','+z);return 30-h.d;
}
function rayWall(lod,side,u,y){
 const p=side==='south'?[u,y,zS+2]:side==='north'?[u,y,zN-2]:side==='east'?[xE+2,y,u]:[xW-2,y,u];
 const d=side==='south'?[0,0,-1]:side==='north'?[0,0,1]:side==='east'?[-1,0,0]:[1,0,0];
 return rays(tris[lod],p,d,5)[0];
}
const isGlass=(h,lod)=>h&&(lod==='near'?['glass','window_frame'].includes(h.t.material):h.t.material==='far_windows');
test('deterministic near/far GLB bytes, no embedded images and budgets; shared materials only',()=>{
 for(const lod of ['near','far']){
  const one=Buffer.from(generate(lod));assert.deepEqual(one,Buffer.from(generate(lod)));assert.deepEqual(one,fs.readFileSync(config.files[lod]));
  const m=models[lod];assert.ok(m.triangles<=config.limits[lod].triangles);assert.ok(m.drawCalls<=config.limits[lod].drawCalls);assert.ok(m.bytes<=config.limits[lod].bytes);assert.equal(m.images,0);assert.equal(m.textures,0);
  assert.ok(m.parts.every(p=>Object.hasOwn(SHARED_MATERIALS,p.material)));
  const json=JSON.parse(one.subarray(20,20+one.readUInt32LE(12))),names=[...json.nodes.map(n=>n.name),...json.meshes.map(n=>n.name),...json.scenes.map(n=>n.name)];
  assert.ok(names.every(n=>!/arena2036|mehr|licht/i.test(n)),'no trademark or artwork wording in scene geometry');
 }
});
test('all strict mesh and LoD2 world checks pass with zero waivers',()=>{
 for(const lod of ['near','far'])assert.deepEqual(meshChecks(models[lod],config.limits[lod],{...config,materials:Object.keys(SHARED_MATERIALS)},lod).filter(x=>x.result!=='pass'),[],lod);
 assert.deepEqual(worldChecks(config,models.near,models.far).checks.filter(x=>x.result!=='pass'),[]);
 assert.deepEqual(config.accepted,{});assert.deepEqual(config.lod2,[lod2Id]);
 assert.ok(Math.abs((xE-xW)-(Math.max(...sourceRing.map(v=>v[0]))-Math.min(...sourceRing.map(v=>v[0]))))<.06);
 assert.ok(Math.abs((zS-zN)-(Math.max(...sourceRing.map(v=>v[2]))-Math.min(...sourceRing.map(v=>v[2]))))<.08);
});
test('actual exports preserve exactly seven 12.8m-pitch sawtooth slopes and two flat ends',()=>{
 assert.equal(toothCount,7);assert.equal(pitch,12.8);assert.equal(rise,3.4);
 for(const lod of ['near','far']){
  for(const z of [-18,0,18]){
   for(let i=0;i<7;i++){
    const a=start+i*pitch,p0=a+.4,p1=a+slopeRun-.4;
    const h0=roofAt(lod,p0,z),h1=roofAt(lod,p1,z);
    assert.ok(Math.abs(h0-(top-rise+rise*.4/slopeRun))<.025,lod+' incorrect valley '+i);
    assert.ok(Math.abs(Math.atan2(h1-h0,p1-p0)*180/Math.PI-slopeDeg)<.12,lod+' slope '+i);
    assert.ok(Math.abs(roofAt(lod,a+slopeRun+.7,z)-top)<.02,lod+' missing crest '+i);
    assert.ok(Math.abs(roofAt(lod,a-.2,z)-top)<.02,lod+' missing steep drop '+i);
   }
   for(const x of [xW+5,xW+12,xE-5,xE-12])assert.ok(Math.abs(roofAt(lod,x,z)-top)<.12,lod+' flat end '+x);
  }
  console.log(lod+': 21 slope profiles verified at three depths; roof end heights within 0.12m');
 }
});
test('foundation of actual recessed lower mass remains below terrain',()=>{
 let min=Infinity,n=0;
 for(let i=0;i<foundation.length;i++){
  const a=foundation[i],b=foundation[(i+1)%foundation.length],steps=Math.ceil(Math.hypot(...sub(b,a))/.5);
  for(let j=0;j<=steps;j++){let p=a.map((v,k)=>v+(b[k]-v)*j/steps),depth=groundAt(...p)-base;assert.ok(depth>.12,p.join(','));min=Math.min(min,depth);n++;}
 }
 console.log(n+' foundation samples; minimum '+min.toFixed(3)+'m');
});
test('one continuous south glass ribbon, two north ribbons separated by silver band',()=>{
 for(const lod of ['near','far']){
  for(let i=0;i<40;i++){
   const x=mainWest+.6+(lowerEast-mainWest-1.2)*(i+.5)/40;
   assert.ok(isGlass(rayWall(lod,'south',x,10.15),lod),lod+' south ribbon '+i);
  }
  for(let i=0;i<30;i++){
   const x=mainWest+10+(mainEast-mainWest-32)*(i+.5)/30;
   assert.ok(isGlass(rayWall(lod,'north',x,10.1),lod),lod+' north lower '+i);
   assert.ok(isGlass(rayWall(lod,'north',x,14.65),lod),lod+' north upper '+i);
   const h=rayWall(lod,'north',x,12.55);
   assert.equal(h.t.material,lod==='near'?'metal_panel':'concrete_precast',lod+' north silver band');
  }
 }
 const faceted=tris.near.filter(t=>t.material==='metal_panel'&&Math.abs(t.n[2])>.25&&Math.abs(t.n[0])>.15&&Math.abs(t.n[1])<.05);
 assert.ok(faceted.length>300,'actual folded vertical faces, not a painted line');
});
test('eighteen white textile sails, clear gaps over glazing, recessed east lobby and blank sign field',()=>{
 const depth=zS-zN;
 for(const lod of ['near','far']){
  for(let i=0;i<sailCount;i++){
   const u0=.45+(depth-.9)*i/sailCount,u1=.45+(depth-.9)*(i+1)/sailCount-.24,z=zS-(u0+u1)/2;
   const panel=rayWall(lod,'east',z,18.3);
   assert.equal(panel.t.material,lod==='near'?'window_frame':'concrete_precast',lod+' sail '+i);
   if(i<sailCount-1){const gap=rayWall(lod,'east',zS-u1-.12,18.3);assert.ok(isGlass(gap,lod),lod+' glazing gap '+i);}
  }
  const lobby=rayWall(lod,'east',zS-7.3,10.3);assert.ok(isGlass(lobby,lod));assert.ok(lobby.d>3.4,'east lobby must recess under upper screen');
  const sign=rayWall(lod,'east',zS-37.0,10.3);assert.equal(sign.t.material,lod==='near'?'metal_panel':'concrete_precast');
 }
});
test('short west delivery soffit is diagonal, physically recessed and windowless',()=>{
 for(const lod of ['near','far']){
  const north=zN+5.0,south=zS-5.0,y=(incisionY(north)+incisionY(south))/2;
  const upper=rayWall(lod,'west',north,y),lower=rayWall(lod,'west',south,y);
  assert.ok(upper.d<2.1,lod+' projecting upper wedge absent');
  assert.ok(lower.d>3.05,lod+' recessed face absent');
  assert.ok(lower.d-upper.d>.9,lod+' incision not physical');
  for(const z of [zN+4,0,zS-4])for(const y of [10.0,17.1,22.0]){
   const h=rayWall(lod,'west',z,y);assert.ok(h);
   assert.equal(h.t.material,lod==='near'?'metal_panel':'concrete_precast',lod+' west end must not have glazing');
  }
 }
});

test('exported alpha: only real north/south/east window glazing may glow; sails, solar panels and frames are opaque',()=>{
 // This asset contains no authored lamps. The only allowed sub-unit alpha
 // parts are windowRibbon panes: north lower/upper, south ground and east lobby.
 const allowed={near:'glass',far:'far_windows'};
 for(const lod of ['near','far']){
  const g=parseGlb(fs.readFileSync(config.files[lod]));
  const glowing=new Set();
  for(const p of g.parts){
   assert.equal(p.color.length/(p.position.length/3),4);
   for(let i=3;i<p.color.length;i+=4){
    const alpha=p.color[i];
    if(alpha<1){glowing.add(p.material);assert.equal(p.material,allowed[lod],lod+' unexpected glowing part: '+p.material);assert.equal(alpha,Math.round(.42*255)/255);}
    else assert.equal(alpha,1,lod+' opaque non-lamp alpha');
   }
  }
  assert.deepEqual([...glowing],[allowed[lod]],lod+' only named actual glazing');
 }
});
