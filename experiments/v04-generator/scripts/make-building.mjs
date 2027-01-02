// Single-card generator entry: validate / exact LoD2 input / build / pack / collision export.
// --check regenerates everything in memory and compares the committed bytes without writing.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import zlib from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { validateCard } from '../src/validator.js';
import { generateBuilding } from '../src/generator.js';
import { packToGlb } from '../src/glb-writer.js';
import {indexExactMesh} from '../src/mesh-builder.js';
import { GEN_ROOT, loadAndResolveCard, getLod2ForCard, checkWatertight } from './pipeline-lib.mjs';

export function makeBuilding(cardPath,{check=false}={}) {
  const started=performance.now();
  const {raw,rawText,card,baseCard}=loadAndResolveCard(cardPath);
  const val=validateCard(raw,{baseCard});
  if (!val.valid) throw Error(`FAIL validation ${card.id}: ${val.errors.join('; ')}`);
  if(!card.evidence) throw Error('Only photo-evidence trial cards are production inputs');
  const {lod2,chunkId}=getLod2ForCard(card);
  const t0=performance.now(), built=generateBuilding(raw,lod2,{baseCard});
  const generationMs=performance.now()-t0;
  if (!built.stats.withinBudget) throw Error(`FAIL budget ${card.id}: ${JSON.stringify(built.stats)}`);
  const watertight=checkWatertight(built);
  if (!watertight.ok) throw Error(`FAIL winding and wall rays ${card.id}: ${JSON.stringify(watertight)}`);
  const near=Buffer.from(packToGlb(card.id,indexExactMesh(built.near))),far=Buffer.from(packToGlb(card.id+'-far',indexExactMesh(built.far)));
  if(near.length>2e6 || far.length>2e6) throw Error('GLB byte cap exceeded');
  const parts=built.colliders.parts;
  const ground={outlines:parts.filter(p=>p.kind==='prism').map(p=>p.footprint),circles:parts.filter(p=>p.kind==='column').map(p=>[p.x,p.z,p.radius])};
  const low=parts.filter(p=>p.kind==='volume').map(p=>({outline:p.footprint,minY:p.minY,maxY:p.maxY}));
  if(low.length) {ground.volumes=low;ground.surfaces=[];}
  const source={id:card.id,lod2Id:lod2.id,chunk:chunkId,worldPosition:built.worldPosition,baseY:lod2.baseY,roofY:lod2.topY,
    ground,bays:built._debug.bays};
  const outputs=[
    [card.id+'.glb',near],[card.id+'-far.glb',far],
    [card.id+'-colliders.json',Buffer.from(JSON.stringify(source,null,2)+'\n')]];
  const outputDir=path.join(GEN_ROOT,'glb');
  if(!check) fs.mkdirSync(outputDir,{recursive:true});
  for(const [name,data] of outputs){
    const dest=path.join(outputDir,name);
    if(check){if(!fs.existsSync(dest)||!fs.readFileSync(dest).equals(data))throw Error(`regeneration differs: ${name}`);}
    else fs.writeFileSync(dest,data);
  }
  return {id:card.id,cardBytes:Buffer.byteLength(rawText),nearBytes:near.length,farBytes:far.length,
    nearGzipBytes:zlib.gzipSync(near,{level:9}).length,farGzipBytes:zlib.gzipSync(far,{level:9}).length,
    ...built.stats,worldPosition:built.worldPosition,baseY:lod2.baseY,roofY:lod2.topY,chunk:chunkId,
    generationMs:+generationMs.toFixed(2),buildMs:+(performance.now()-started).toFixed(2),watertight,
    provenance:val.stats};
}
if(process.argv[1] && path.resolve(process.argv[1])===path.resolve(fileURLToPath(import.meta.url))){
  const args=process.argv.slice(2),cardPath=args.find(a=>!a.startsWith('--'));
  if(!cardPath)throw Error('Usage: make-building.mjs <card.json> [--check] [--report <path>]');
  const summary=makeBuilding(cardPath,{check:args.includes('--check')});
  const report=args.indexOf('--report');
  if(report>=0)fs.writeFileSync(args[report+1],JSON.stringify(summary,null,2)+'\n');
  console.log(JSON.stringify(summary,null,2));
}
