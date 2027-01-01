import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import {createHash} from 'node:crypto';
import {loadConfig,REPO} from '../../../tools/building-kit/lib/config.mjs';
import {readGlb,parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {checkSceneBuilding,loadGameScene} from '../../../tools/building-kit/lib/scene.mjs';
import {origin,rotationDeg,bodies,bottom} from './site.mjs';
import {colliderSource} from './model.mjs';
const config=loadConfig('sportzentrum'),scene=loadGameScene(),data=JSON.parse(fs.readFileSync(REPO+'/assets/world/buildings/buildings.json','utf8'));
for(const [id,kind,chunk] of [['sportzentrum-institute','institution','c_2027_21595'],['sportzentrum-hall','hall','c_2027_21594']]){
 test(id+' registered exact GLBs, source IDs, transform and late-fetch collision',()=>{
  const entry=scene.buildings.buildings.find(b=>b.id===id);assert(entry);const selected=bodies.filter(x=>x.chunk===chunk);assert.equal(entry.chunk,chunk);assert.deepEqual(entry.hideLod2Ids,selected.map(x=>x.id));assert.deepEqual(entry.worldPosition,origin);assert.equal(entry.rotationYRad,rotationDeg*Math.PI/180);assert.equal(entry.fetchAfterStart,true);assert.equal(entry.farCollisionSafe,true);assert.deepEqual(entry.colliders,colliderSource(kind).ground);
  for(const [key,lod] of [['detailedGlb',''],['distantGlb','-far']]){const raw=fs.readFileSync(new URL('../glb/'+id+lod+'.glb',import.meta.url)),file=entry[key],packed=fs.readFileSync(REPO+'/assets/world/buildings/'+file);const actual=parseGlb(zlib.gunzipSync(packed)),expected=parseGlb(raw);assert.deepEqual(actual.parts,expected.parts);assert.equal(actual.images,expected.images);assert.equal(actual.textures,expected.textures);const record=data.files.find(r=>r.file===file);assert(record);assert.equal(record.sha256,createHash('sha256').update(packed).digest('hex'));}
 });
 test(id+' unchanged road passage, walls/colliders and terrain support checks',()=>{
  const entry=scene.buildings.buildings.find(b=>b.id===id),selected=bodies.filter(x=>x.chunk===chunk),near=readGlb(REPO+'/experiments/v04-sportzentrum/glb/'+id+'.glb'),far=readGlb(REPO+'/experiments/v04-sportzentrum/glb/'+id+'-far.glb');const r=checkSceneBuilding(id,{scene,config:{...config,lod2:entry.hideLod2Ids,ground:{bottom,rings:selected.flatMap(b=>b.footprint.map(f=>f.ring))}},entry,nearModel:near,farModel:far});console.log(id,JSON.stringify(r.checks));assert.deepEqual(r.checks.filter(c=>c.result!=='pass'),[]);
 });
}
