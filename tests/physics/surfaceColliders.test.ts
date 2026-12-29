import {describe,it,expect} from 'vitest';
import {createCollisionWorld} from '../../src/physics/index.ts';
import {createFlatHeightSampler} from '../helpers/fakeWorld.ts';
import type {SurfaceCollider} from '../../src/contracts/world.ts';
const surface=(vertices:SurfaceCollider['vertices']):SurfaceCollider=>({shape:'surface',kind:'building',sourceId:'iz-test',group:'model:iz-test',vertices});
describe('height-aware building surfaces',()=>{
 it('passes under a high deck but blocks the same deck if the terrain lifts the car into it',()=>{
  const slab=[surface([[-5,4,-5],[5,4,-5],[5,4,5]]),surface([[-5,4,-5],[5,4,5],[-5,4,5]])];
  const low=createCollisionWorld(createFlatHeightSampler()),high=createCollisionWorld(createFlatHeightSampler({y:3}));
  low.add(slab);high.add(slab);
  expect(low.isClear(0,0,1.02)).toBe(true);expect(low.resolveCircle(0,-6,0,6,1.02)).toBeNull();
  expect(high.isClear(0,0,1.02)).toBe(false);
  high.setGroupEnabled('model:iz-test',false);expect(high.isClear(0,0,1.02)).toBe(true);
 });
 it('stops a swept circle crossing a vertical triangle wall',()=>{
  const world=createCollisionWorld(createFlatHeightSampler());
  world.add([surface([[-5,0,2],[5,0,2],[5,3,2]]),surface([[-5,0,2],[5,3,2],[-5,3,2]])]);
  const hit=world.resolveCircle(0,0,0,6,1.02);
  expect(hit?.blocker).toBe('building:iz-test');expect(hit?.z).toBeCloseTo(.98,6);
 });
 it('excludes a spawn inside a solid only when its height interval intersects the car body',()=>{
  const footprint={id:'volume',rings:[[-4,-4,4,-4,4,4,-4,4]],minY:4,maxY:6};
  const low=createCollisionWorld(createFlatHeightSampler()),high=createCollisionWorld(createFlatHeightSampler({y:3}));
  low.addFootprints([footprint]);high.addFootprints([footprint]);
  expect(low.isClear(0,0,1)).toBe(true);expect(high.isClear(0,0,1)).toBe(false);
 });
});
