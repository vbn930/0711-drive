import fs from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCardLoader } from '../src/card-loader.js';
import {generateBuilding} from '../src/generator.js';
import {loadCard,lodFor} from './fixtures.mjs';
import {packToGlb} from '../src/glb-writer.js';
const base=loadCard('allmandring-10a');
const lod2=lodFor('allmandring-10a');
const child={schema:'building-card/0.1',extends:'./parent.json',id:'sibling-test',name:{value:'sibling',status:'estimated'},lod2Ids:base.lod2Ids,address:base.address};
const files={'parent.json':base,'child.json':child,'nested/child2.json':{extends:'../child.json',id:'sibling-two'},'a.json':{extends:'./b.json'},'b.json':{extends:'./a.json'},'escape.json':{extends:'../outside.json'},'external.json':{extends:'https://example.invalid/x.json'},'missing.json':{extends:'./absent.json'}};
test('resolve nested local inheritance and cache completed parents and build the resolved card without a browser worker', async () => {
  let reads=0;
  const load=createCardLoader(async k=>{reads++;return files[k]});
  const card=await load('nested/child2.json');
  assert.equal(card.id,'sibling-two');assert.equal(card.wall.colour.value,base.wall.colour.value);assert.equal(card.faces.north.bayWidth.value,base.faces.north.bayWidth.value);
  assert.equal((await load('child.json')).id,'sibling-test');assert.equal(reads,3);
  // The old comparison viewer/worker isn't an imported runtime entry.
  // Compare direct generator output for the inherited card and the same
  // resolved configuration with a different identity, not just validation.
  const actual=generateBuilding(card,lod2);
  const expected=generateBuilding({...base,id:'sibling-two'},lod2);
  assert.equal(actual.stats.nearTriangles,expected.stats.nearTriangles);
  for(const level of ['near','far'])assert.deepEqual(packToGlb('same',actual[level]),packToGlb('same',expected[level]));

});
test('reject cycles, escaping and nonlocal parent paths, and missing parents', async () => {
  const load=createCardLoader(async k=>files[k]);
  await assert.rejects(load('a.json'),/extends cycle/);await assert.rejects(load('escape.json'),/escapes cards/);await assert.rejects(load('external.json'),/Invalid local/);await assert.rejects(load('missing.json'),/missing card/);
});
