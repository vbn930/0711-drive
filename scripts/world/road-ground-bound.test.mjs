import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const root=new URL('../../',import.meta.url);
test('road-ground upper bound passes committed roads and rejects a 50 cm lift',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'road-ground-bound-'));
 try{
  const run=(name,extra=[])=>{
   const r=spawnSync(process.execPath,['scripts/world/check-road-ground.mjs','--check','--out',path.join(dir,name),...extra],{cwd:root,encoding:'utf8',maxBuffer:64*1024*1024});
   let report=null;try{report=JSON.parse(r.stdout);}catch{}
   return {status:r.status,report,stderr:r.stderr};
  };
  const normal=run('normal');
  assert.ok(normal.report,normal.stderr);
  assert.equal(normal.status,0);
  assert.ok(normal.report.maxRoadAboveGroundM<=normal.report.roadAboveGroundLimitM,
   `real ${normal.report.maxRoadAboveGroundM} > limit ${normal.report.roadAboveGroundLimitM}`);
  assert.ok(normal.report.roadAboveGroundLimitM===0.08);

  const lifted=run('lifted',['--diagnostic-lift','0.5']);
  assert.ok(lifted.report,lifted.stderr);
  assert.equal(lifted.status,1);
  assert.ok(lifted.report.maxRoadAboveGroundM>lifted.report.roadAboveGroundLimitM);
  assert.ok(lifted.report.violations>0);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
