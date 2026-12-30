import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {decodeManifestPackRaw} from './heights-pack.mjs';
const root=new URL('../../',import.meta.url);
test('full road-bed gate rejects round one and a new road spike',()=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'road-bed-gate-'));
 try{
  const run=(name,args=[])=>{const out=path.join(folder,name);const r=spawnSync(process.execPath,['scripts/world/check-steep-roads.mjs','--check','--out',out,...args],{cwd:root,encoding:'utf8'});assert.ok(fs.existsSync(out+'.json'),r.stderr);return {status:r.status,...JSON.parse(fs.readFileSync(out+'.json'))};};
  const old=run('before',['--round1']);assert.equal(old.status,1);assert.ok(old.violatingCenterLength>1800);
  const corrected=run('current');assert.equal(corrected.status,0);assert.ok(corrected.violatingCenterLength<=40);assert.equal(corrected.newPlaces.length,0);
  const m=JSON.parse(fs.readFileSync(new URL('assets/world/campus/manifest.json',root))),roads=JSON.parse(fs.readFileSync(new URL('assets/world/roads.json',root)));
  // Use a point on the first long road, far from the named exception; modify
  // a grid corner by 4m. This A/B does not alter a committed data file.
  const [a,b]=roads.roads[0].points;const x=Math.round((a[0]+b[0])/5)*2.5,z=Math.round((a[1]+b[1])/5)*2.5;
  const raw=decodeManifestPackRaw(m,fs.readFileSync(new URL('assets/world/campus/heights.bin',root)));
  let changed=0;
  for(const c of m.chunks){const [ox,,oz]=c.worldPosition,t=c.terrain;if(ox<=x&&x<=ox+250&&oz<=z&&z<=oz+250){const i=Math.round((x-ox)/2.5),j=Math.round((z-oz)/2.5),off=t.byteOffset+2*(j*t.width+i);raw.writeInt16LE(raw.readInt16LE(off)+400,off);changed++;}}
  assert.ok(changed>0);const f=path.join(folder,'spike.bin');fs.writeFileSync(f,raw);
  const bad=run('new-spike',['--pack',f]);assert.equal(bad.status,1);assert.ok(bad.newPlaces.length>0);
 }finally{fs.rmSync(folder,{recursive:true,force:true});}
});
