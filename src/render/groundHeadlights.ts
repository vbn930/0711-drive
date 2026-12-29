import * as THREE from 'three';
import type { CollisionWorld } from '../contracts/world.ts';
import type { Pose2D, VehicleGroundState } from '../contracts/drive.ts';

/** Ground-only analytic beam. Eight conservative angular cutoffs from existing
 * collision geometry prevent the footprint crossing walls; no lights, shadow
 * maps, additional draws or shader variants on toggling time/weather. */
export function createGroundHeadlights() {
  const pose = {value:new THREE.Vector4()};
  const strength = {value:0};
  const cuts = {value:new Float32Array(8).fill(24)};
  const decorated = new WeakSet<THREE.Material>();
  function decorate(material: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial) {
    if (decorated.has(material)) return;
    decorated.add(material);
    const previous = material.onBeforeCompile;
    const cacheKey = material.customProgramCacheKey();
    material.onBeforeCompile = function(shader,renderer) {
      previous.call(this,shader,renderer);
      Object.assign(shader.uniforms,{groundLampPose:pose,groundLampStrength:strength,groundLampCuts:cuts});
      shader.vertexShader=shader.vertexShader
        .replace('#include <common>','#include <common>\nvarying vec3 vGroundLampPosition;')
        .replace('#include <worldpos_vertex>','#include <worldpos_vertex>\nvGroundLampPosition=(modelMatrix*vec4(transformed,1.0)).xyz;');
      shader.fragmentShader=shader.fragmentShader
        .replace('#include <common>',`#include <common>
          varying vec3 vGroundLampPosition;
          uniform vec4 groundLampPose;
          uniform float groundLampStrength;
          uniform float groundLampCuts[8];`)
        .replace('#include <opaque_fragment>',`
          if (groundLampStrength>.001) {
            vec2 d=vGroundLampPosition.xz-groundLampPose.xy;
            float f=dot(d,groundLampPose.zw);
            float slope=dot(d,vec2(-groundLampPose.w,groundLampPose.z))/max(.01,f);
            if(f>0. && f<24. && abs(slope)<.4) {
              int sector=int(clamp(floor((slope+.4)*10.),0.,7.));
              float limit=groundLampCuts[sector];
              float beam=smoothstep(.15,2.0,f)*(1.-smoothstep(17.,24.,f))*
                (1.-smoothstep(.20,.40,abs(slope)))*(1.-smoothstep(max(0.,limit-1.),limit+.001,f));
              outgoingLight+=diffuseColor.rgb*vec3(1.,.79,.48)*(1.65*beam*groundLampStrength);
            }
          }
          #include <opaque_fragment>`);
    };
    material.customProgramCacheKey=()=>cacheKey+'|ground-headlights-v1';
  }
  function update(car:Pose2D & VehicleGroundState,halfLength:number,amount:number,world:CollisionWorld) {
    strength.value=amount;
    if(amount<=.001)return;
    const fx=Math.sin(car.heading),fz=Math.cos(car.heading);
    const x=car.x+fx*halfLength,z=car.z+fz*halfLength;
    pose.value.set(x,z,fx,fz);
    cuts.value.fill(24);
    world.headlightOcclusion?.(x,car.y+.55*Math.cos(car.groundPitch)+halfLength*Math.sin(car.groundPitch),z,fx,fz,cuts.value);
  }
  return {decorate,update};
}
