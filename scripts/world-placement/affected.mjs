import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {loadState} from './overrides.mjs';

// Intentional conservative mapping. Anything unfamiliar (including broad
// shared runtime, package/config or combined generated binary changes) runs all.
const related = [
  {pattern:/^(assets\/world\/buildings\/|src\/buildings3d\/|experiments\/v04-buildings\/|experiments\/nwz-sculta\/|scripts\/buildings\/)/,
    tests:['tests/world/buildingLayer.test.ts','tests/world/buildingLoader.test.ts','tests/world/buildingsData.test.ts','tests/world/buildings.test.ts','tests/world/colliders.test.ts','tests/integration/drive.test.ts','tests/world/buildingAcceptanceGeometry.test.ts','tests/world/buildingAcceptanceLifecycle.test.ts','tests/integration/building-collider-alignment.test.ts','tests/integration/buildings.test.ts','tests/integration/eti.test.ts','tests/integration/mensa.test.ts','tests/world/buildingAcceptancePoses.test.ts','tests/physics/surfaceColliders.test.ts']},
  {pattern:/^(assets\/world\/signs\/|src\/signs\/|scripts\/signs\/|scripts\/build-signs\.mjs$)/,
    tests:['tests/signs/signs.test.ts','tests/signs/generator.test.ts','tests/signs/parody.test.ts']},
  {pattern:/^(assets\/world\/street-furniture\.json$|scripts\/build-street-furniture\.mjs$|src\/streetFurniture\/|tests\/unit\/streetFurniture\/)/,
    tests:['tests/world/worldPlacement.test.ts','tests/unit/streetFurniture/asset.test.ts','tests/unit/streetFurniture/layer.test.ts','tests/unit/streetFurniture/runtimeLod.test.ts','tests/unit/streetFurniture/batching.test.ts','tests/unit/streetFurniture/objects.test.ts','tests/unit/streetFurniture/trafficSigns.test.ts']},
  {pattern:/^(scripts\/world-placement\/|data\/world-placement-overrides\.json$|tests\/world\/worldPlacement\.test\.ts$)/,
    tests:['tests/world/worldPlacement.test.ts','tests/world/buildingsData.test.ts','tests/world/buildingLayer.test.ts','tests/signs/signs.test.ts','tests/unit/streetFurniture/asset.test.ts','tests/unit/streetFurniture/layer.test.ts']},
];
const safe=(p)=>typeof p==='string'&&p.length>0&&!path.isAbsolute(p)&&!path.win32.isAbsolute(p)&&!p.includes(':')&&!p.includes('\\')&&p.split('/').every(n=>n&&n!=='.'&&n!=='..');
export function affectedTests(root, files) {
  if(!files.length)return {all:true,reason:'No explicit changed files; full suite required',files:[]};
  const tests=new Set();
  for(const input of files) {
    const file=typeof input==='string'? input.replaceAll('\\','/') : input;
    if(!safe(file))throw Error('Unsafe changed file path');
    if(file==='data/world-placement-overrides.json'){
      const state=loadState(root), building=Object.keys(state.overrides.building).length>0, sign=Object.keys(state.overrides.sign).length>0, furniture=Object.keys(state.overrides.furniture).length>0;
      if(Object.entries(state.records).some(([type])=>!['building','sign','furniture'].includes(type)&&Object.keys(state.overrides[type]).length))return {all:true,reason:'New adapter impact not mapped; full suite required',files:[]};
      if(!building&&!sign&&!furniture)return {all:true,reason:'Reset/empty override does not identify previously affected types; full suite required',files:[]};
      tests.add('tests/world/worldPlacement.test.ts');
      for(const [enabled,index] of [[building,0],[sign,1],[furniture,2]])if(enabled)for(const t of related[index].tests)if(fs.existsSync(path.resolve(root,t)))tests.add(t);
      continue;
    }
    const matches=related.filter(r=>r.pattern.test(file));
    if(!matches.length)return {all:true,reason:`Unknown/shared impact: ${file}`,files:[]};
    for(const r of matches)for(const t of r.tests)if(fs.existsSync(path.resolve(root,t)))tests.add(t);
  }
  if(!tests.size)return {all:true,reason:'No available related tests; full suite required',files:[]};
  return {all:false,reason:'Focused first pass only; run complete suite before integration',files:[...tests].sort()};
}
export function runAffected(root, files) {
  const plan=affectedTests(root,files);
  const bin=path.resolve(root,'node_modules/vitest/vitest.mjs');
  const result=spawnSync(process.execPath,[bin,'run','--maxWorkers=2','--minWorkers=1',...plan.files],{cwd:root,encoding:'utf8',maxBuffer:32*1024*1024});
  return {...plan,exitCode:result.status??1,stdout:result.stdout??'',stderr:result.stderr??String(result.error??'')};
}
