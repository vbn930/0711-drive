import {expect,it} from 'vitest';
import {buildings,createGame,heights} from './realWorld.ts';
import {mergeBuildingColliders,toWorldXZ} from '../../src/buildings3d/data.ts';
import {createCollisionWorld,isPoseClear,resolveBody} from '../../src/physics/index.ts';
import fixture from '../world/building-acceptance-expectations.json';

it('ZVE actual model and LoD2 fallback have a clear approach pose and Nobelstraße route',()=>{
 const near=fixture.zve.browser.desktop.near;
 const a=[-950,467.28],b=[-910,454.53],heading=Math.atan2(b[0]-a[0],b[1]-a[1]);
 for(const models of [true,false]){
  const {world}=createGame(near,models);
  expect(isPoseClear(world,near,2.29),'near pose clear '+models).toBe(true);
  for(const profile of ['desktop','mobile'] as const){
   const far=fixture.zve.browser[profile].far;
   expect(isPoseClear(world,far,2.29),profile+' far pose clear '+models).toBe(true);
  }
  for(const reverse of [false,true]){
   let previous:{x:number,z:number,heading:number}|undefined;
   const n=Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/.25);
   for(let i=0;i<=n;i++){
    const t=(reverse?n-i:i)/n,pose={x:a[0]+(b[0]-a[0])*t,z:a[1]+(b[1]-a[1])*t,heading:heading+(reverse?Math.PI:0)};
    expect(isPoseClear(world,pose,2.29),`${models} ${pose.x},${pose.z}`).toBe(true);
    if(previous){const moving={...pose,vLong:10,vLat:0};expect(resolveBody(world,previous,moving,2.29,.025)).toBeNull();}
    previous=pose;
   }
  }
 }
});
it('ZVE entrance ribbon uses height-aware solids, not a blocking full box',()=>{
 const b=buildings.buildings.find(b=>b.id==='zve')!;
 expect(b.hideLod2Ids).toEqual(['DEBW_52230000Bkv']);expect(b.farCollisionSafe).toBe(false);
 const world=createCollisionWorld(heights),c=mergeBuildingColliders({colliders:[],footprints:[]},[b]);world.add(c.colliders);world.addFootprints(c.footprints);
 const L=8.738403744391764;
 const clear=(u:number,d:number,r=.06)=>{const [x,z]=toWorldXZ(b,10.29+.607662469636736*u+.7941953934611954*d,7.6-.7941953934611954*u+.607662469636736*d);return world.isClear(x,z,r,100);};
 expect(clear(L*.54,.47)).toBe(false); // low actual fascia
 expect(clear(L*.85,.47)).toBe(true); // high fascia above vehicle, no phantom rectangle
 expect(clear(L*.85,1.2)).toBe(true); // clear beyond fascia
 expect(clear(2.70890516,.9)).toBe(false); // revolving glass envelope
 expect(clear(L*.54,2.8)).toBe(true); // beyond actual adjacent steps, not an extended volume
});
