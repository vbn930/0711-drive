import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {validateCard} from '../src/validator.js';
import {resolveCard} from '../src/presets.js';
import {generateBuilding} from '../src/generator.js';
import {packToGlb} from '../src/glb-writer.js';
import {simplifyRing,signedAreaXZ,triangulatePolygonXZ} from '../src/mesh-builder.js';
import {getLod2ForCard,checkWatertight} from '../scripts/pipeline-lib.mjs';
const cli=fileURLToPath(new URL('../scripts/draft-card.mjs',import.meta.url));
function draft(id,preset){return spawnSync(process.execPath,[cli,id,'--preset',preset],{encoding:'utf8'});}
const cases=[['DEBW_522JR00002C','metal_panel','full_height'],['DEBW_52230000Bkv','punched_concrete','punched'],['DEBW_522pp00005r','metal_panel','full_height'],['DEBW_5221000QWZ6','institute_ribbon',null,/multipart footprint/],['DEBW_5221000QfH4','institute_ribbon','band'],['DEBW_522oh00001v','dormitory_plaster','punched'],['DEBW_5221000QyU5','metal_panel',null,/insufficient exposed height/],['DEBW_5221000Qj0N','punched_concrete',null,/insufficient exposed height/],['DEBW_5221000Qyxs','punched_concrete',null,/multipart footprint/],['DEBW_5221000QyG2','punched_concrete','punched']];
for(const [id,preset,type,unsupported] of cases) test('arbitrary LoD2 starter '+id,()=>{
 const run=draft(id,preset);
 if(unsupported){assert.notEqual(run.status,0);assert.match(run.stderr,unsupported);return;}
 assert.equal(run.status,0,run.stderr);const raw=JSON.parse(run.stdout);const v=validateCard(raw);assert.equal(v.valid,true,v.errors.join('; '));
 assert.equal(resolveCard(raw).faces.north.pattern.windowType.value,type);
 assert.equal(raw.storeys.count.status,'estimated');assert.equal(raw.id,id.toLowerCase());
 const {lod2}=getLod2ForCard(resolveCard(raw));const built=generateBuilding(raw,lod2);
 const water=checkWatertight(built);assert.ok(water.totalRays>0);assert.equal(water.ok,true,JSON.stringify(water));assert.ok(built.stats.withinBudget);
 for(const level of ['near','far'])assert.ok(packToGlb(raw.id,built[level]).byteLength>20);
 console.log(id,JSON.stringify(built.stats),JSON.stringify(water));
});
test('curved courtyard ring stays within tolerance and roof has correct upward area',()=>{
 const {lod2}=getLod2ForCard({id:'hdm-courtyard',lod2Ids:{value:['DEBW_522pp00005r']}});
 const outer=simplifyRing(lod2.outerRing),holes=lod2.holes.map(h=>simplifyRing(h));
 const area=Math.abs(signedAreaXZ(lod2.outerRing));assert.ok(Math.abs(Math.abs(signedAreaXZ(outer))-area)/area<=.02);
 const expected=Math.abs(signedAreaXZ(outer))-holes.reduce((s,h)=>s+Math.abs(signedAreaXZ(h)),0);
 const tr=triangulatePolygonXZ(outer,holes);let sum=0;for(let i=0;i<tr.indices.length;i+=3){let a=signedAreaXZ(tr.indices.slice(i,i+3).map(j=>tr.vertices[j]));assert.ok(a<0,'roof winding');sum-=a;}assert.ok(Math.abs(sum-expected)<1e-4);
 assert.throws(()=>triangulatePolygonXZ([[0,0],[0,2],[2,2],[2,0]],[[[5,5],[6,5],[6,6],[5,6]]]),/hole lies outside/);
});
test('same address never reuses starter card ID',()=>{
 const a=draft('DEBW_5221000QyG2','punched_concrete'),b=draft('DEBW_5221000QxmU','punched_concrete');assert.equal(a.status,0,a.stderr);assert.equal(b.status,0,b.stderr);const x=JSON.parse(a.stdout),y=JSON.parse(b.stdout);assert.equal(x.address.value,y.address.value);assert.notEqual(x.id,y.id);
});
test('multi LoD2 IDs and ground surfaces are not silently truncated',()=>{
 assert.throws(()=>getLod2ForCard({id:'multiple',lod2Ids:{value:['DEBW_522JR00002C','DEBW_5221000QfH4']}}),/multiple LoD2 IDs/);
 assert.throws(()=>getLod2ForCard({id:'multipart',lod2Ids:{value:['DEBW_5221000Qyxs']}}),/multipart footprint/);
});
test('short walls receive actual rays, empty test fails',()=>{
 const raw=JSON.parse(draft('DEBW_522oh00001v','dormitory_plaster').stdout);
 raw.storeys={count:{value:1,status:'estimated'},heights:{value:[3],status:'estimated'},plinthHeight:{value:.2,status:'estimated'}};
 const lod2={id:'SYNTH_SMALL',baseY:0,topY:3.25,worldPosition:[0,0,0],outerRing:[[-1,-1],[-1,1],[1,1],[1,-1]],holes:[],groundSamples:null};
 const built=generateBuilding(raw,lod2);const water=checkWatertight(built);assert.ok(water.totalRays>0,JSON.stringify(water));assert.ok(water.ok,JSON.stringify(water));
 assert.equal(checkWatertight({...built,_debug:{...built._debug,outerRing:[]}}).ok,false);
});

// Regression for migration from the old raw int16 height and object-face
// assumptions to the shipping compact LoD2 / gradient-zigzag-split terrain.
test('actual trial paths decode packed LoD2 and terrain with independent known anchors',()=>{
 const defs=[
   {id:'DEBW_5221000Qz2r',base:9.87,top:19.97,anchor:[-244.59,-626.1],height:10.37},
   {id:'DEBW_5221000Qxla',base:-2.74,top:10.41,anchor:[-569.77,-135.99],height:-.38}
 ];
 for(const item of defs){
   const {lod2,building,chunk}=getLod2ForCard({id:item.id,lod2Ids:{value:[item.id]},...(item.id==='DEBW_5221000Qxla'?{volumes:[{}]}:{})});
   assert.equal(building.id,item.id);assert.equal(lod2.baseY,item.base);assert.ok(Math.abs(lod2.topY-item.top)<.01);
   const x=item.anchor[0]-lod2.worldPosition[0],z=item.anchor[1]-lod2.worldPosition[2];
   assert.ok(Math.abs(lod2.groundAt(x,z)-item.height)<.03,'decoded actual terrain anchor '+item.id);
   assert.ok(lod2.groundSamples.heights.every(v=>Number.isFinite(v)&&v>=chunk.terrain.minY-.01&&v<=chunk.terrain.maxY+.01));
 }
});
