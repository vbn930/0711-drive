import {expect,it} from 'vitest';
import {buildings,createGame,heights} from './realWorld.ts';
import {mergeBuildingColliders,toWorldXZ} from '../../src/buildings3d/data.ts';
import {createCollisionWorld,isPoseClear} from '../../src/physics/index.ts';
import fixture from '../world/building-acceptance-expectations.json';

it('ILEK source and replacement keep the actual campus approach and distant road poses clear',()=>{
 const poses=[fixture.ilek.browser.desktop.near,fixture.ilek.browser.desktop.far,fixture.ilek.browser.mobile.far];
 for(const models of [true,false]){
  for(const pose of poses){
   const {world}=createGame(pose,models);
   expect(isPoseClear(world,pose,2.29),JSON.stringify({models,pose})).toBe(true);
  }
 }
});

it('ILEK physical collider covers the tent glass, enclosed connector and low guy cables, not the neighbouring grass',()=>{
 const b=buildings.buildings.find(b=>b.id==='ilek')!;
 expect(b.hideLod2Ids).toEqual(['DEBW_5221000R0R4']);
 expect(b.fetchAfterStart).toBe(true);expect(b.farCollisionSafe).toBe(false);
 const world=createCollisionWorld(heights),c=mergeBuildingColliders({colliders:[],footprints:[]},[b]);
 world.add(c.colliders);world.addFootprints(c.footprints);
 const clear=(x:number,z:number,r=.06)=>{const [wx,wz]=toWorldXZ(b,x,z);return world.isClear(wx,wz,r,100);};
 expect(clear(0,0)).toBe(false);
 expect(clear(14,-12)).toBe(false);
 expect(clear(19.9,.85)).toBe(false);
 expect(clear(-19,0)).toBe(true);
 expect(clear(19.5,2.8)).toBe(true);
});
