import {expect,it} from 'vitest';
import routeJson from '../../assets/world/campus/route.json';
import {buildings,createGame} from './realWorld.ts';
import {toWorldXZ} from '../../src/buildings3d/data.ts';
import {isPoseClear,resolveBody} from '../../src/physics/index.ts';

it('HdM: actual mapped under-wing road clears a three-disc car in both directions in model and original LoD2',()=>{
 const a=[-551.6,175.7],b=[-551,185.6],dx=b[0]-a[0],dz=b[1]-a[1],length=Math.hypot(dx,dz),heading=Math.atan2(dx,dz),n=Math.ceil(length/.1);
 for(const models of [true,false]){
  const {world}=createGame(undefined,models);
  for(const reversed of [false,true]){
   let previous:{x:number,z:number,heading:number}|undefined;
   for(let i=0;i<=n;i++){
    const t=(reversed?n-i:i)/n;
    const pose={x:a[0]+t*dx,z:a[1]+t*dz,heading:heading+(reversed?Math.PI:0)};
    expect(isPoseClear(world,pose,2.29)).toBe(true);
    if(previous){
     const moving={...pose,vLong:4,vLat:0};
     expect(resolveBody(world,previous,moving,2.29,.025)).toBeNull();
     expect([moving.x,moving.z]).toEqual([pose.x,pose.z]);
    }
    previous=pose;
   }
  }
 }
});
it('HdM: all thirteen aligned supports are solid at vehicle height',()=>{
 const entry=buildings.buildings.find(b=>b.id==='hdm')!;
 expect(entry.farCollisionSafe).toBe(true);
 expect(entry.colliders.circles).toHaveLength(13);
 const {world}=createGame();
 for(const [x,z] of entry.colliders.circles){
  const [wx,wz]=toWorldXZ(entry,x,z);
  expect(isPoseClear(world,{x:wx,z:wz,heading:0},2.29)).toBe(false);
 }
});
it('HdM: full original 22m campus passage and both endpoints stay clear, not just mapped road',()=>{
 // Existing route.json passThrough for DEBW_5221000QulG, independent of the model.
 const spec=routeJson.passThrough.find(s=>s.buildingId==='DEBW_5221000QulG')!;
 expect(spec.corridorHalfWidthM).toBe(3.5);expect(spec.centerline).toHaveLength(2);
 const [a,b]=spec.centerline,dx=b[0]-a[0],dz=b[1]-a[1],length=Math.hypot(dx,dz),heading=Math.atan2(dx,dz),n=Math.ceil(length/.1);
 for(const models of [true,false]){
  const {world}=createGame(undefined,models);
  for(const off of [-2.2,-1.65,-1.1,-.55,0,.55,1.1,1.65,2.2]) for(const reversed of [false,true]){
   let previous:{x:number,z:number,heading:number}|undefined;
   for(let i=0;i<=n;i++){
    const t=(reversed?n-i:i)/n;
    const pose={x:a[0]+t*dx+off*dz/length,z:a[1]+t*dz-off*dx/length,heading:heading+(reversed?Math.PI:0)};
    expect(isPoseClear(world,pose,2.4)).toBe(true);
    if(previous){
     const moving={...pose,vLong:4,vLat:0};
     expect(resolveBody(world,previous,moving,2.4,.025)).toBeNull();
    }
    previous=pose;
   }
  }
 }
});
