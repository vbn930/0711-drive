import fs from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCardLoader } from '../src/card-loader.js';
import {generateBuilding} from '../src/generator.js';
const base=JSON.parse(fs.readFileSync(new URL('../cards/allmandring-26e.json', import.meta.url), 'utf8'));
const lod2=JSON.parse(fs.readFileSync(new URL('../glb/lod2-inputs.json', import.meta.url), 'utf8'))['allmandring-26e'];
const child={schema:'building-card/0.1',extends:'./parent.json',id:'sibling-test',name:{value:'sibling',status:'estimated'},lod2Ids:base.lod2Ids,address:base.address};
const files={'parent.json':base,'child.json':child,'nested/child2.json':{extends:'../child.json',id:'sibling-two'},'a.json':{extends:'./b.json'},'b.json':{extends:'./a.json'},'escape.json':{extends:'../outside.json'},'external.json':{extends:'https://example.invalid/x.json'},'missing.json':{extends:'./absent.json'}};
test('resolve nested local inheritance and cache completed parents before actual worker handler', async () => {
  let reads=0;
  const load=createCardLoader(async k=>{reads++;return files[k]});
  const card=await load('nested/child2.json');
  assert.equal(card.id,'sibling-two');assert.equal(card.wall.colour.value,'#d9c8ae');assert.equal(card.faces.north.bays.value,7);
  assert.equal((await load('child.json')).id,'sibling-test');assert.equal(reads,3);
  let response;const old=globalThis.self;
  try {
    globalThis.self={postMessage:(msg,transfer)=>{response={msg,transfer}}};
    await import('../viewer/worker.js');
    self.onmessage({data:{reqId:1,card,lod2}});
    assert.equal(response.msg.ok,true, response.msg.error);assert.equal(response.msg.stats.nearTriangles,generateBuilding(card,lod2).stats.nearTriangles);assert.ok(response.transfer.length>0);
  } finally { if(old===undefined)delete globalThis.self;else globalThis.self=old; }
});
test('reject cycles, escaping and nonlocal parent paths, and missing parents', async () => {
  const load=createCardLoader(async k=>files[k]);
  await assert.rejects(load('a.json'),/extends cycle/);await assert.rejects(load('escape.json'),/escapes cards/);await assert.rejects(load('external.json'),/Invalid local/);await assert.rejects(load('missing.json'),/missing card/);
});
