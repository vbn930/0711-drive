import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateCard, unwrapCard} from '../src/validator.js';
import {mergeCardData} from '../src/presets.js';
import {generateBuilding} from '../src/generator.js';
import {loadCard,syntheticFixture,allIds} from './fixtures.mjs';
const load=id=>id?loadCard(id):syntheticFixture();
const lod={outerRing:[[-12,-8],[-12,8],[12,8],[12,-8]],baseY:0,topY:13.456};
function reject(mutate,pattern,id){const c=load(id);mutate(c);const v=validateCard(c);assert.equal(v.valid,false);assert.ok(v.errors.some(e=>pattern.test(e)),v.errors.join('; '));}
test('required geometry cannot be null, optional explicit absence stays valid',()=>{reject(c=>c.storeys.heights={value:null,status:'not_found'},/storeys\.heights\.value/);reject(c=>{c.faces.north.bays.value=null;c.faces.north.bayWidth.value=null},/faces\.north/);for(const id of allIds) assert.equal(validateCard(load(id)).valid,true,id);});
test('metadata wrappers unwrap and inherit atomically',()=>{const c=load();c.wall.colour.source='https://example.com';assert.equal(validateCard(c).valid,true);assert.equal(unwrapCard(c).wall.colour,'#d9c8ae');assert.doesNotThrow(()=>generateBuilding(c,lod));assert.deepEqual(mergeCardData({value:'old',status:'estimated',reason:'old reason'},{value:'new',status:'confirmed',source:'new'}),{value:'new',status:'confirmed',source:'new'});});
test('malformed nested objects are validation errors, not validator crashes',()=>{reject(c=>c.faces.south.exceptions=[{windowType:'punched',status:'estimated'}],/exceptions\[0\]\.bays/);reject(c=>c.faces.south.exceptions=[{bays:[3,3],windowType:'punched',storeys:{},status:'estimated'}],/exceptions\[0\]\.storeys/);reject(c=>{c.volumes=[{id:'xx',status:'estimated',outline:[[-5,-5],[-5,5],[5,5],[5,-5]],bottomY:'ground',topY:'lod2Top',storeys:{heights:[]},faces:{north:null},wall:null,roof:null}]},/volumes\[0\]\.wall/);});
test('raw override and exception fields obey schema bounds',()=>{reject(c=>c.faces.north.storeyOverrides=[{storey:0,head:99,status:'estimated'}],/storeyOverrides\[0\]\.head/);reject(c=>c.faces.north.exceptions=[{bays:[1,2],divisions:0,status:'estimated'}],/exceptions\[0\]\.divisions/);reject(c=>c.faces.north.storeyOverrides=[{storey:0,sill:2,head:1,status:'estimated'}],/head must be greater/);});
test('raw volume overrides reject invalid palette values and incomplete patterns',()=>{reject(c=>c.volumes[0].wall.colour='badcolour',/volumes\[0\]\.wall\.colour/,'overhang-test');reject(c=>c.volumes[0].roof.colour='badcolour',/volumes\[0\]\.roof\.colour/,'overhang-test');reject(c=>c.volumes[0].faces.default.bayWidth=0,/volumes\[0\]\.faces\.default\.bayWidth/,'overhang-test');reject(c=>c.volumes[0].faces.default.pattern={},/volumes\[0\]\.faces\.default\.pattern/,'overhang-test');});
