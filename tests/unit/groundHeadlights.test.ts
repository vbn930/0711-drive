import {describe,it,expect} from 'vitest';
import {createCollisionWorld} from '../../src/physics/collisionWorld.ts';
import type {HeightSampler} from '../../src/contracts/world.ts';
import {createGroundHeadlights} from '../../src/render/groundHeadlights.ts';
import * as THREE from 'three';
describe('ground headlight footprint',()=>{
  it('cuts all angular sectors before a nearby wall, respects active groups and ignores overhead surfaces',()=>{
    const world=createCollisionWorld({} as HeightSampler),out=new Float32Array(8);
    world.add([
      {shape:'segment',kind:'building',sourceId:'wall',group:'wall',ax:-5,az:10,bx:5,bz:10},
      {shape:'surface',kind:'building',sourceId:'roof',vertices:[[-5,5,4],[5,5,4],[0,5,15]]},
    ]);
    world.headlightOcclusion!(0,.55,0,0,1,out);
    for(const n of out)expect(n).toBeCloseTo(9.85,4);
    world.setGroupEnabled('wall',false);
    world.headlightOcclusion!(0,.55,0,0,1,out);
    expect([...out]).toEqual(Array(8).fill(24));
    world.setGroupEnabled('wall',true);
    world.headlightOcclusion!(0,.55,0,0,-1,out);
    expect([...out]).toEqual(Array(8).fill(24));
  });
  it('clips an off-axis partial wall without blacking out clear opposite sectors',()=>{
    const world=createCollisionWorld({} as HeightSampler),out=new Float32Array(8);
    world.add([{shape:'segment',kind:'building',sourceId:'partial',ax:-3,az:10,bx:-2, bz:10}]);
    world.headlightOcclusion!(0,.55,0,0,1,out);
    expect(out[6]).toBeCloseTo(9.85,4);
    expect(out[0]).toBe(24);expect(out[3]).toBe(24);
  });
  it('shares stable uniform references across terrain materials and updates the car pose, not program keys',()=>{
    const lamps=createGroundHeadlights(),m=new THREE.MeshStandardMaterial(),n=new THREE.MeshStandardMaterial();
    lamps.decorate(m);lamps.decorate(n);
    const key=m.customProgramCacheKey();lamps.decorate(m);expect(m.customProgramCacheKey()).toBe(key);
    const shader=()=>({uniforms:{},vertexShader:'#include <common>\n#include <worldpos_vertex>',fragmentShader:'#include <common>\n#include <opaque_fragment>'});
    const a=shader(),b=shader();m.onBeforeCompile(a as any,{} as any);n.onBeforeCompile(b as any,{} as any);
    expect(a.vertexShader).toContain('modelMatrix*vec4(transformed');expect(a.fragmentShader).toContain('groundLampCuts[sector]');
    const world=createCollisionWorld({} as HeightSampler);
    lamps.update({x:1,y:0,z:3,heading:Math.PI/2,groundPitch:0,groundRoll:0},2,0.5,world);
    const u=a.uniforms as any;expect(u.groundLampPose).toBe((b.uniforms as any).groundLampPose);
    expect(u.groundLampPose.value.x).toBeCloseTo(3);expect(u.groundLampPose.value.y).toBeCloseTo(3);
    expect(u.groundLampStrength.value).toBe(.5);expect(m.customProgramCacheKey()).toBe(key);
  });
});
