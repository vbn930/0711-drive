import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {generate,generateAnnex,colliderSource} from './model.mjs';
import {origin,rotationDeg,pyramid,pyrRing,bodies,canopy,annexCanopy,duct,entrance} from './site.mjs';
import {readGlb,parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {loadConfig,REPO} from '../../../tools/building-kit/lib/config.mjs';
import {meshChecks,worldChecks,presentationChecks} from '../../../tools/building-kit/lib/verify.mjs';
const config=loadConfig('sportzentrum'),near=readGlb(config.files.near),far=readGlb(config.files.far),materials=Object.keys(JSON.parse(fs.readFileSync(REPO+'/experiments/v04-buildings/materials/library.json')).materials);
const pass=checks=>assert.deepEqual(checks.filter(c=>c.result==='fail'),[]);
const inside=(p,x,z)=>p.reduce((odd,[a,b],i)=>{const [c,d]=p[(i+1)%p.length];return odd!==((b>z)!==(d>z)&&x<(c-a)*(z-b)/(d-b)+a)},false);
const names=[['all','sportzentrum'],['institution','sportzentrum-institute'],['hall','sportzentrum-hall']];
for(const [kind,name] of names)test(name+' reproducible exact GLBs',()=>{for(const isFar of [false,true]){const data=Buffer.from(generate(kind,isFar)),file=new URL('../glb/'+name+(isFar?'-far':'')+'.glb',import.meta.url);assert.deepEqual(data,fs.readFileSync(file));const m=parseGlb(data);assert.equal(m.images,0);assert.equal(m.textures,0);assert(m.parts.every(p=>materials.includes(p.material)));}});
for(const [lod,model] of [['near',near],['far',far]])test(lod+' unchanged mesh checks',()=>pass(meshChecks(model,config.limits[lod],{...config,materials},lod)));
test('world source IDs and placement envelope, far presentation',()=>{assert.deepEqual(config.position,origin);assert.equal(config.rotationDeg,rotationDeg);assert.deepEqual(config.lod2,bodies.map(b=>b.id));pass(worldChecks(config,near,far).checks);pass(presentationChecks(config,near,far))});
test('two chunk entries obey combined runtime budgets',()=>{for(const f of [false,true]){const a=parseGlb(Buffer.from(generate('institution',f))),b=parseGlb(Buffer.from(generate('hall',f)));assert(a.triangles+b.triangles<=(f?1500:30000));assert(a.drawCalls+b.drawCalls<=(f?2:8));assert(a.bytes+b.bytes<=2*1024*1024);}});
// Independent OSM plan evidence is frozen from the pinned OSM XML snapshot,
// not derived from the generator's chosen rotation or generated GLB.
const osm=JSON.parse(fs.readFileSync(new URL('../source/joint-topview.json',import.meta.url))).osm.ways;
const osmPyr=osm.find(w=>w.id==='1541449106').localPointsM.slice(0,-1),osmCanopy=osm.find(w=>w.id==='1541449105').localPointsM.slice(0,-1);
const nearCorners=(actual,expected,tol)=>expected.every(q=>actual.some(p=>Math.hypot(p[0]-q[0],p[1]-q[1])<=tol));
function assertPyramidPlan(p){assert.equal(p.length,4);assert(nearCorners(p,osmPyr,.08),'pyramid corners differ from rotated pinned OSM plan');}
function assertPyramidClear(p,hall){
 const minX=Math.min(...p.map(q=>q[0])),maxX=Math.max(...p.map(q=>q[0])),minZ=Math.min(...p.map(q=>q[1])),maxZ=Math.max(...p.map(q=>q[1]));let checks=0;
 for(let x=minX+.02;x<maxX;x+=.05)for(let z=minZ+.02;z<maxZ;z+=.05)if(inside(p,x,z)){
  checks++;assert(!hall.footprint.some(f=>inside(f.ring,x,z)&&!f.holes.some(q=>inside(q,x,z))),'pyramid overlaps hall mass');
 }
 assert(checks>1000,'non-vacuous full rotated footprint sampling');
}
function hasVertex(m,p,tol=.005){return m.parts.some(part=>{for(let i=0;i<part.position.length;i+=3)if(Math.hypot(part.position[i]-p[0],part.position[i+1]-p[1],part.position[i+2]-p[2])<tol)return true;return false;});}
test('OSM rotated pyramid and skew canopy align in near and far actual vertices',()=>{
 const p=pyrRing();assertPyramidPlan(p);assert(nearCorners(canopy.ring,osmCanopy,.01));
 for(const m of [near,far]){
  for(const [x,z] of p)for(const y of [pyramid.floor,pyramid.eave])assert(hasVertex(m,[x,y,z]),'glass box must be present at exact rotated corners');
  for(const [x,z] of canopy.ring)assert(hasVertex(m,[x,canopy.y,z]),'skew canopy cap matches OSM corners');
 }
 assert(Math.abs((pyramid.apex-pyramid.eave)/(pyramid.eave-pyramid.floor)-.75)<.02);
});
test('mutation proof: axis-aligned pyramid is rejected by independent plan check',()=>{
 const [x,z]=pyramid.center,h=pyramid.half,p=[[x-h,z-h],[x+h,z-h],[x+h,z+h],[x-h,z+h]];
 assert.throws(()=>assertPyramidPlan(p),/rotated pinned OSM plan/);
});
test('mutation proof: rotated pyramid inside the hall is rejected by independent clearance check',()=>{
 const hall=bodies.find(b=>b.address==='28B'),p=pyrRing();assertPyramidClear(p,hall);
 const shifted=p.map(([x,z])=>[x-12,z+12]);assert.throws(()=>assertPyramidClear(shifted,hall),/overlaps hall mass/);
});
test('free-ground notch and new closed wall/collider, solid pad and posts, traversable canopy',()=>{
 const p=pyrRing(),hall=bodies.find(b=>b.address==='28B');assertPyramidClear(p,hall);assert(entrance.left<Math.min(...p.map(q=>q[0])));
 const c=colliderSource('hall').ground;assert(c.outlines.some(q=>inside(q,...pyramid.center)));
 // OSM eastward notch: sample independent open ground on left/front and
 // interior on the other side of the mapped x~7.94 wall.
 for(const point of [[8.35,2.7],[10.75,-1.2],[11.99,-.75],[15.4,3.8],[6.35,-8.4]])assert(!c.outlines.some(q=>inside(q,...point)),`free ground ${point} blocked`);
 for(const point of [[7.5,2.7],[7.5,6.7],[7.7,.3],[10.0,12.0]])assert(c.outlines.some(q=>inside(q,...point)),`interior ${point} unblocked`);
 for(const [x,z] of [...canopy.post,...annexCanopy.post])assert(c.outlines.some(q=>inside(q,x,z)));
 assert.equal(c.circles.length,2);for(const d of duct)assert(c.circles.some(q=>q[0]===d.u&&q[1]===d.v&&q[2]===d.r));assert.equal(c.volumes.filter(v=>v.minY>7).length,2);assert.equal(c.volumes.filter(v=>v.maxY<7).length,1);assert(c.surfaces.length>0&&c.surfaces.every(t=>t.every(p=>p[1]<7)));
});
test('frozen real-photo marks independent of calibration points',()=>{let raw=fs.readFileSync(new URL('../source/photo-marks.json',import.meta.url));assert.equal(createHash('sha256').update(raw).digest('hex'),'aae9e93f8fa75e0768086c8ef9443d5181c9fb2a7e9316fb058322e675935a44');for(const p of JSON.parse(raw).photos){assert(p.fit.length>=4&&p.checks.length>=4);assert(p.checks.every(c=>!p.fit.some(f=>f.id===c.id)));}});

// Regression oracle independent of the generator's fixedUV switch: read the
// actual solid-glass GLB triangles and assign them to the nearest frozen
// exterior source wall. The twelve wall segments below all had solid glass
// at the exact SPORTZ3 head; a disappearing glass surface cannot pass.
const oldSolidWalls=new Set(['11.06,29.34:11.05,37.11','10.1,9.09:16.73,15.28','7.94,7.08:10.1,9.09','7.93,-1.11:7.94,7.08','3.27,-0.96:7.93,-1.11','1.8,-0.91:3.27,-0.96','1.8,-2.7:1.8,-0.91','1.8,37.98:1.79,42.63','-14.79,-5.22:-6.09,-5.21','-22.67,-5.24:-14.79,-5.22','-34.88,-5.27:-22.67,-5.24','-42.03,-5.28:-34.88,-5.27']);
const walls=bodies.filter(b=>b.address!=='28').flatMap(b=>b.walls.filter(w=>w.outer).map(w=>({addr:b.address,w})));
const distToWall=(p,w)=>{const d=w.b.map((x,i)=>x-w.a[i]),len=d[0]**2+d[1]**2,t=Math.max(0,Math.min(1,((p[0]-w.a[0])*d[0]+(p[1]-w.a[1])*d[1])/len));return Math.hypot(p[0]-w.a[0]-d[0]*t,p[1]-w.a[1]-d[1]*t);};
function observed28BGlass(part){
 const got=new Set(),triangles=[];
 for(let k=0;k<part.index.length;k+=3){
  const ids=Array.from(part.index.slice(k,k+3)),v=ids.map(i=>Array.from(part.position.slice(i*3,i*3+3))),c=v[0].map((x,i)=>(x+v[1][i]+v[2][i])/3),closest=walls.map(w=>[distToWall([c[0],c[2]],w.w),w]).sort((a,b)=>a[0]-b[0])[0];
  if(closest[1].addr!=='28B')continue;
  assert(closest[0]<.16,'28B solid glass has drifted off known wall plane');
  const key=closest[1].w.a.join(',')+':'+closest[1].w.b.join(',');got.add(key);triangles.push(ids);
 }
 assert.deepEqual(got,oldSolidWalls);assert(triangles.length>=88,'actual glass coverage cannot disappear');return triangles;
}
function assertNoRipple(part){const tris=observed28BGlass(part);for(const ids of tris)for(const i of ids)assert(Math.abs(part.uv[i*2]-.5)<1e-6&&Math.abs(part.uv[i*2+1]-.5)<1e-6,'28B solid glass exposes periodic louvre texture / ripple UV');return tris;}
test('28B actual solid glass fronts have fixed texel UV, old louvre tiling mutation fails',()=>{
 const m=readGlb(new URL('../glb/sportzentrum-hall.glb',import.meta.url)),part=m.parts.find(p=>p.material==='glass');assert(part);
 const tris=assertNoRipple(part),uv=Float64Array.from(part.uv);
 // Reintroduce SPORTZ3's metre-based varying UV on one actual solid pane.
 for(const i of tris[0]){uv[i*2]=part.position[i*3+2]/2;uv[i*2+1]=-part.position[i*3+1]/2;}
 assert.throws(()=>assertNoRipple({...part,uv}),/louvre texture \/ ripple UV/);
 // The shared louvred texture remains in use with varying UVs on 28F.
 assert(part.uv.some(v=>Math.abs(v-.5)>1));
});
test('28F isolated shell and canopy exactly preserve SPORTZ3 bytes',()=>{
 const hashes=['9c79f0eb0f0a8d511f6f73b14041a59ecfa32205dfd9d0ca850013066ecaa823','0813cf84b197a9d2139dc77c61b4f57624fc5ee7a3c25639ab372094aa6549b8'];
 for(const [i,far] of [false,true].entries())assert.equal(createHash('sha256').update(generateAnnex(far)).digest('hex'),hashes[i]);
});
