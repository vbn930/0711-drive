import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {generate} from './model.mjs';import {sourceId,chunk,position,rotationDeg,width,length,top,low,bottom,footprint,bays,plinth} from './site.mjs';
import {loadConfig,REPO} from '../../../tools/building-kit/lib/config.mjs';import {readGlb,parseGlb} from '../../../tools/building-kit/lib/glb.mjs';import {meshChecks,worldChecks,presentationChecks} from '../../../tools/building-kit/lib/verify.mjs';import {triangles,flatten,firstHit} from '../../../tools/building-kit/lib/geometry.mjs';import {turn} from '../../../tools/building-kit/lib/views.js';
const config=loadConfig('east-b008-hft');const near=readGlb(config.files.near),far=readGlb(config.files.far),materials=Object.keys(JSON.parse(fs.readFileSync(REPO+'/experiments/v04-buildings/materials/library.json')).materials);const pass=checks=>assert.deepEqual(checks.filter(c=>c.result!=='pass'),[]);
test('B008 exact source address, corner correspondence and measured height; 10/2 not replaced',()=>{
 const raw=JSON.parse(fs.readFileSync(`${REPO}/assets/world/campus/chunks/${chunk}/buildings.json`));const source=raw.buildings.find(b=>b.id===sourceId);assert(source);assert.deepEqual(source.addresses,['Pfaffenwaldring 10A']);assert.equal(source.baseY,12.32);assert.equal(source.measuredHeight,8.928);assert.deepEqual(config.lod2,[sourceId]);assert.deepEqual(config.position,position);assert.equal(config.rotationDeg,rotationDeg);assert.equal(config.axesDeg,rotationDeg);assert.deepEqual(config.ground.points,footprint);
 const corners=[];for(let i=0;i<source.vertices.length;i+=3)if(source.vertices[i+1]===source.baseY)corners.push([source.vertices[i]+250,source.vertices[i+2]-750]);
 for(const [x,z] of footprint){const [a,,b]=turn([x,0,z],rotationDeg);assert(Math.min(...corners.map(([q,r])=>Math.hypot(a+position[0]-q,b+position[2]-r)))<.02);}
});
for(const [lod,model] of [['near',near],['far',far]]){
 test(`B008 ${lod} bytes reproducible and exact mesh limits`,()=>{assert.deepEqual(generate(lod),fs.readFileSync(config.files[lod]));assert.deepEqual(generate(lod),generate(lod));pass(meshChecks(model,config.limits[lod],{...config,materials},lod));assert(!model.images&&!model.textures);assert(model.parts.every(p=>p.color.filter((_,i)=>i%4===3).every(a=>a===1)));assert.deepEqual(parseGlb(generate(lod,{grey:true})).parts.map(p=>Array.from(p.position)),model.parts.map(p=>Array.from(p.position)));});
 test(`B008 ${lod} physically sloped four roof bays, north-only curtain glazing; continuous solid walls`,()=>{
 const list=triangles(model).list,f=flatten(list),ray=(p,d)=>firstHit(f,p,d);const y=z=>{let h=ray([width/2,top+3,z],[0,-1,0]);assert(h);return top+3-h.distance;};
 for(let i=0;i<bays;i++){const z0=i*length/bays,z1=(i+1)*length/bays,high=y(z0+.10),lo=y(z1-.10);assert(Math.abs(high-(top-.85*.10/(z1-z0)))<.015);assert(Math.abs(lo-(low+.85*.10/(z1-z0)))<.015);assert(high-lo>.8);}
 const glass=list.filter(t=>t.material==='glass');assert(glass.length>0);assert(glass.every(t=>t.v.every(q=>q[2]<.02&&q[2]>=-.06)));
 // Four outer low-height ray intersections. No windows/holes admitting traffic.
 for(const [p,d,want] of [[[width/2,1,-2],[0,0,1],2],[[width+2,1,length/2],[-1,0,0],2],[[width/2,1,length+2],[0,0,-1],2],[[-2,1,length/2],[1,0,0],2]]){const h=ray(p,d);assert(h&&Math.abs(h.distance-want)<.16,JSON.stringify({p,h}));}
 });
}
test('B008 exact model footprint/height/foundation, near/far visual parity and zero new glow',()=>{pass(worldChecks(config,near,far).checks);pass(presentationChecks(config,near,far));});
test('B008 all photographs use four or more distinct fit/check marks, disjoint image points',()=>{const doc=JSON.parse(fs.readFileSync(new URL('../photo-marks.json',import.meta.url)));assert(doc.observedBeforeModelNumbers);for(const [id,p] of Object.entries(doc.photos)){assert.deepEqual(p.fit,config.photos[id].points);assert(p.fit.length>=4&&p.checks.length>=4);const fit=new Set(p.fit.map(x=>JSON.stringify(x[2]))),checks=new Set(p.checks.map(x=>JSON.stringify(x.pixel)));assert.equal(fit.size,p.fit.length);assert.equal(checks.size,p.checks.length);assert([...checks].every(x=>!fit.has(x)));}});
