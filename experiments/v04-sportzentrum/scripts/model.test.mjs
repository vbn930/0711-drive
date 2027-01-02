import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {generate,colliderSource} from './model.mjs';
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
