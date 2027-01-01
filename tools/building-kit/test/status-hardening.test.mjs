import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {REPO,loadConfig} from '../lib/config.mjs';
import {comparePhotos} from '../lib/photos.mjs';
import {rendererChecks} from '../lib/shots.mjs';
const run=(args,env={})=>spawnSync(process.execPath,['tools/building-kit/kit.mjs',...args],{cwd:REPO,encoding:'utf8',env:{...process.env,...env}});
test('reject malformed / irrelevant CLI options and positional arguments',()=>{
  for(const args of [['list','extra'],['list','--out','--grey'],['list','--grey'],['verify','nwz2','extra'],['verify','nwz2','--only','foo'],['shots','nwz2','--only','wow','--only','o']])
    assert.equal(run(args).status,2,args.join(' '));
});
test('requested unknown photo is a failure, never an empty success',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kit-photos-'));
  try{
    const c=loadConfig('iz');
    const page={textContent:async()=>''};
    const r=await comparePhotos({page},c,dir,path.join(dir,'out'),{only:'no-such-photo'});
    assert.equal(r.length,1);assert.equal(r[0].result,'fail');
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('zero render draws and empty whole scene fail even with nonzero isolated triangle count',async()=>{
  let i=0; const page={evaluate:async()=>i++%2===0?{triangles:30,drawCalls:0,ownTextures:0}: {triangles:0,drawCalls:0}};
  const r=await rendererChecks({page},loadConfig('nwz2'));
  assert.equal(r.filter(x=>x.result==='fail').length,4);
});
test('missing branch and aborted browser are not stale success reports',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kit-reports-'));
  try{
    const r=run(['verify','mensa','--out',dir]);
    // The branch can be supplied in another checkout; only assert missing behaviour here.
    const c=loadConfig('mensa');
    if(!fs.existsSync(c.files.near)||!fs.existsSync(c.files.far)){
      assert.equal(r.status,2);
      const data=JSON.parse(fs.readFileSync(path.join(dir,'mensa/report.json'),'utf8'));
      assert.equal(data.verdict,'INCOMPLETE');assert.ok(data.checks.every(c=>c.result==='not checked'));
    }
    const previous=path.join(dir,'nwz2');fs.mkdirSync(previous,{recursive:true});
    fs.writeFileSync(path.join(previous,'report.json'),JSON.stringify({verdict:'PASS'}));
    const aborted=run(['verify','nwz2','--out',dir],{BUILDING_KIT_CHROMIUM:path.join(dir,'nonexistent')});
    assert.equal(aborted.status,2);
    assert.equal(JSON.parse(fs.readFileSync(path.join(previous,'report.json'),'utf8')).verdict,'INCOMPLETE');
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
