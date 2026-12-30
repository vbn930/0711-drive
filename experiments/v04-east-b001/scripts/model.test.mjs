import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {generate} from './model.mjs';
import {inspectBraceConnections} from './brace-connections.mjs';
import {position,rotationDeg,sourceId,outline,colliderRings,roofSpine,main,lower} from './site.mjs';
import {loadConfig,REPO} from '../../../tools/building-kit/lib/config.mjs';
import {readGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {meshChecks,worldChecks,presentationChecks} from '../../../tools/building-kit/lib/verify.mjs';
import {checkSceneBuilding,loadGameScene} from '../../../tools/building-kit/lib/scene.mjs';
const config=loadConfig('east-b001');
const near=readGlb(config.files.near),far=readGlb(config.files.far),materials=Object.keys(JSON.parse(fs.readFileSync(REPO+'/experiments/v04-buildings/materials/library.json')).materials);
const pass=checks=>assert.deepEqual(checks.filter(c=>c.result!=='pass'),[]);
test('near and far byte-exact generator; grey shares original geometry',()=>{
 for(const lod of ['near','far']){assert.deepEqual(generate(lod),fs.readFileSync(config.files[lod]));assert.deepEqual(generate(lod),generate(lod));assert.notDeepEqual(generate(lod,{grey:true}),generate(lod));}
});
for(const [lod,model] of [['near',near],['far',far]])test(lod+' exact geometry, closed components and unchanged kit limits',()=>{
 assert.deepEqual(new Set(model.parts.map(p=>p.material)),new Set(['concrete','metal_corrugated']));
 pass(meshChecks(model,config.limits[lod],{...config,materials},lod));
 assert(model.parts.every(p=>p.color.filter((_,i)=>i%4===3).every(a=>a===1)));
});
test('source identity and LoD2 envelope with roof step, same local coordinate axes',()=>{
 assert.equal(sourceId,'DEBW_5221000QlGh');assert.deepEqual(config.position,position);assert.equal(config.rotationDeg,rotationDeg);assert.equal(config.axesDeg,rotationDeg);assert.deepEqual(config.ground.points,outline);assert.equal(main.length,8);assert.equal(lower.length,4);assert.equal(roofSpine.length,4);
 pass(worldChecks(config,near,far).checks);
});
test('near/far colour parity, no invented glow, no hidden far coplanar faces',()=>pass(presentationChecks(config,near,far)));
test('runtime registration matches model and separate ground-level supports, late fetch',()=>{
 const scene=loadGameScene(),e=scene.buildings.buildings.find(b=>b.id==='east-b001');
 assert(e);assert.equal(e.chunk,'c_2033_21593');assert.deepEqual(e.hideLod2Ids,[sourceId]);assert.deepEqual(e.worldPosition,position);assert.equal(e.rotationYRad,rotationDeg*Math.PI/180);assert.deepEqual(e.colliders.outlines,JSON.parse(JSON.stringify(colliderRings)));assert.equal(e.fetchAfterStart,true);assert.equal(e.farCollisionSafe,true);
 const checks=checkSceneBuilding('east-b001',{scene}).checks;pass(checks);assert.match(checks.find(c=>c.name==='passage').detail,/10 crossing segment\(s\) clear/);
 // Negative control: restoring the old complete perimeter collider must block the source roads.
 const bad={...e,colliders:{outlines:[outline],circles:[]}};
 assert.equal(checkSceneBuilding('east-b001',{entry:bad,scene}).checks.find(c=>c.name==='passage').result,'fail');
});

for(const [lod,model] of [['near',near],['far',far]])test(lod+' each X-brace end cap is embedded in an actual structural GLB shell',()=>{
 const result=inspectBraceConnections(model);
 assert.equal(result.bays.length,13,`${lod}: expected the thirteen original X-braced bays`);
 assert.deepEqual(result.bays.filter(b=>b.braces!==2),[],`${lod}: missing X-brace beam`);
 console.log(`${lod}: ${result.bays.length} X bays, ${result.bays.length*4} brace ends, ${result.unsupported.length} unsupported`);
 assert.deepEqual(result.unsupported,[],`${lod}: floating X-brace ends`);
});
