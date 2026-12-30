import {describe,it,expect,vi} from 'vitest';
import {createCollisionWorld} from '../../src/physics/collisionWorld.ts';
import type {HeightSampler, SurfaceCollider, StaticCollider} from '../../src/contracts/world.ts';
import rawBuildings from '../../assets/world/buildings/buildings.json';
import {parseBuildingsData,mergeBuildingColliders} from '../../src/buildings3d/data.ts';
import {createSharedMaterials} from '../../src/buildings3d/materials.ts';
import {createRoadLayer} from '../../src/layers/roadLayer.ts';
import {stationColliders} from '../../src/station3d/data.ts';
import {parsed, buildings, station, vegetation, props,heights} from '../integration/realWorld.ts';
import {LIGHT} from '../../src/app/timeOfDay.ts';
import {createFlatHeightSampler} from '../helpers/fakeWorld.ts';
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

describe('round 2 final material composition',()=>{
  it('warmup terrain and station/building hard paving already have the lamp shader; real made ground keeps both patches',()=>{
    const lamps=createGroundHeadlights();
    const materials=createSharedMaterials({data:parseBuildingsData(rawBuildings),dataUrl:'http://test/buildings.json',profile:'desktop',maxAnisotropy:1,decorateGroundMaterial:lamps.decorate});
    function compiled(m:THREE.Material){
      const s={uniforms:{},vertexShader:'#include <common>\n#include <begin_vertex>\n#include <worldpos_vertex>',fragmentShader:'#include <common>\n#include <map_fragment>\n#include <roughnessmap_fragment>\n#include <opaque_fragment>'};
      m.onBeforeCompile(s as any,{} as any);return s;
    }
    try{
      const actual=new THREE.MeshStandardMaterial({map:new THREE.Texture()});
      materials.addGround(actual,new THREE.Texture(),250);lamps.decorate(actual);
      const warm=materials.warmup.find(m=>m.material.customProgramCacheKey().includes('made-ground'))!.material;
      expect(warm.customProgramCacheKey()).toBe(actual.customProgramCacheKey());
      for(const m of [warm,actual]){const s=compiled(m);expect(s.fragmentShader).toContain('uGroundReady');expect(s.fragmentShader).toContain('groundLampCuts[sector]');expect(s.vertexShader).toContain('vGround =');expect(s.vertexShader).toContain('vGroundLampPosition=');}
      for(const name of ['asphalt','paving']){const m=materials.get(name);expect(compiled(m).fragmentShader).toContain('groundLampCuts[sector]');expect(materials.warmup.some(spec=>spec.material===m&&spec.receiveShadow)).toBe(true);}
      expect(compiled(materials.get('grass')).fragmentShader).not.toContain('groundLampCuts');
    }finally{materials.dispose();}
  });
  it('decorates actual road marking material and retains darkening through a time change while wet',()=>{
    const lamps=createGroundHeadlights(),layer=createRoadLayer([{points:[[0,0],[0,30]],halfWidth:4,closed:false,name:'test'}],createFlatHeightSampler(),undefined,lamps.decorate);
    try{
      const chunk=layer.mount({id:'test',originX:-125,originZ:-125,size:250,stride:1})!;
      const marking=(chunk.children.find(m=>m.name.startsWith('road-markings:')) as THREE.Mesh<THREE.BufferGeometry,THREE.MeshBasicMaterial>).material;
      const shader={uniforms:{},vertexShader:'#include <common>\n#include <worldpos_vertex>',fragmentShader:'#include <common>\n#include <opaque_fragment>'};
      marking.onBeforeCompile(shader as any,{} as any);expect(shader.fragmentShader).toContain('groundLampCuts[sector]');
      expect(layer.warmupMaterials.some(s=>s.material===marking)).toBe(true);
      layer.setLight!(LIGHT.day);const day=marking.color.clone();
      layer.setWeatherWetness!(1,0);expect(marking.color.r).toBeCloseTo(day.r*.66,7);
      layer.setLight!(LIGHT.night);expect(marking.color.r).toBeCloseTo(new THREE.Color(LIGHT.night.roadPaint).r*.66,7);
      layer.setWeatherWetness!(0,0);expect(marking.color.equals(new THREE.Color(LIGHT.night.roadPaint))).toBe(true);
    }finally{layer.dispose();}
  });
});

describe('lamp-height cross section',()=>{
  const out=new Float32Array(8);
  const query=(world:ReturnType<typeof createCollisionWorld>,y=.55)=>{world.headlightOcclusion!(0,y,0,0,1,out);return Array.from(out);};
  const triangle=(sourceId:string,vertices:SurfaceCollider['vertices']):SurfaceCollider=>({kind:'building',shape:'surface',sourceId,vertices});
  it('crosses an uphill wall only in the portion at lamp height, not its complete plan footprint',()=>{
    const w=createCollisionWorld({} as HeightSampler);
    w.add([triangle('ascending wall',[[-4,0,10],[-4,3,10],[4,2,10]])]);
    const q=query(w,.8);expect(q[0]).toBe(24);expect(q[3]).toBe(24);expect(q[7]).toBeCloseTo(9.85,4);
    expect(query(w,3.2)).toEqual(Array(8).fill(24));
  });
  it('does not cut the lamp for a wall below the lamp or above the slope',()=>{
    const w=createCollisionWorld({} as HeightSampler);
    w.add([triangle('below',[[-4,-3,8],[-4,.1,8],[4,.1,8]]),triangle('above',[[-4,.8,10],[-4,3,10],[4,.8,10]])]);
    expect(query(w)).toEqual(Array(8).fill(24));
  });
  it('ignores a driveable ramp and the small vertical faces of stairs and kerbs',()=>{
    const w=createCollisionWorld({} as HeightSampler);
    w.add([triangle('ramp',[[-4,0,3],[4,0,3],[4,2,10]]),triangle('riser',[[-4,.4,6],[-4,.6,6],[4,.4,6]]),triangle('kerb',[[-4,.48,5],[4,.48,5],[4,.58,5]])]);
    expect(query(w)).toEqual(Array(8).fill(24));
  });
  it('keeps unobstructed sectors lit beside a building corner and respects the ground base on a slope',()=>{
    const h={heightAt:(_x:number,z:number)=>Math.max(0,z*.2-1.6)} as HeightSampler,w=createCollisionWorld(h);
    w.add([{kind:'building',shape:'segment',sourceId:'wall',ax:-5,az:10,bx:-2,bz:10},{kind:'building',shape:'segment',sourceId:'farther',ax:2,az:14,bx:5,bz:14}]);
    const q=query(w);expect(q[6]).toBeCloseTo(9.85,4);expect(q[0]).toBe(24);expect(q[3]).toBe(24);
  });
});

/** The a052151 sector clip and shapes, independent of production broad phase. */
function oldOcclusion(candidates:readonly StaticCollider[],x:number,y:number,z:number,fx:number,fz:number,out:Float32Array,corrected=false){
  out.fill(24);
  const segment=(ax:number,az:number,bx:number,bz:number)=>{
    const af=(ax-x)*fx+(az-z)*fz,bf=(bx-x)*fx+(bz-z)*fz,ar=-(ax-x)*fz+(az-z)*fx,br=-(bx-x)*fz+(bz-z)*fx;
    if(Math.max(af,bf)<0||Math.min(af,bf)>24)return;
    for(let i=0;i<out.length;i++){
      const lo=-.4+.8*i/out.length,hi=-.4+.8*(i+1)/out.length;let t0=0,t1=1;
      const clip=(a:number,b:number)=>{if(a<0&&b<0)return false;if(a<0)t0=Math.max(t0,a/(a-b));else if(b<0)t1=Math.min(t1,a/(a-b));return t0<=t1;};
      if(!clip(af,bf)||!clip(ar-lo*af,br-lo*bf)||!clip(hi*af-ar,hi*bf-br))continue;
      out[i]=Math.min(out[i],Math.max(0,Math.min(af+(bf-af)*t0,af+(bf-af)*t1)-.15));
    }
  };
  const inOldCells=(a:number,d:number,b:number,e:number)=>Math.floor(a/8)<=Math.floor((x+24)/8)&&Math.floor(b/8)>=Math.floor((x-24)/8)&&Math.floor(d/8)<=Math.floor((z+24)/8)&&Math.floor(e/8)>=Math.floor((z-24)/8);
  for(const c of candidates){
    if(c.shape==='segment'){
      if(!inOldCells(Math.min(c.ax,c.bx),Math.min(c.az,c.bz),Math.max(c.ax,c.bx),Math.max(c.az,c.bz)))continue;
      if(!corrected){segment(c.ax,c.az,c.bx,c.bz);continue;}
      const a=heights.heightAt(c.ax,c.az),b=heights.heightAt(c.bx,c.bz);
      if(a===null||b===null||Math.max(a,b)<=y){segment(c.ax,c.az,c.bx,c.bz);continue;}
      if(Math.min(a,b)>y)continue;
      const t=(y-a)/(b-a),px=c.ax+(c.bx-c.ax)*t,pz=c.az+(c.bz-c.az)*t;
      if(a<=y)segment(c.ax,c.az,px,pz);else segment(px,pz,c.bx,c.bz);
    }else if(c.shape==='circle'){
      const a=c.x-c.radius,b=c.x+c.radius,d=c.z-c.radius,e=c.z+c.radius;
      if(inOldCells(a,d,b,e)){segment(a,d,b,d);segment(b,d,b,e);segment(b,e,a,e);segment(a,e,a,d);}
    }else{
      const xs=c.vertices.map(v=>v[0]),zs=c.vertices.map(v=>v[2]);
      if(!inOldCells(Math.min(...xs),Math.min(...zs),Math.max(...xs),Math.max(...zs)))continue;
      if(!corrected){
        if(c.vertices.every(v=>v[1]>y+.8)||c.vertices.every(v=>v[1]<y-.6))continue;
        for(let i=0;i<3;i++){const a=c.vertices[i],b=c.vertices[(i+1)%3];segment(a[0],a[2],b[0],b[2]);}
        continue;
      }
      const [a,b,d]=c.vertices.map(v=>new THREE.Vector3(...v));
      const n=b.clone().sub(a).cross(d.clone().sub(a));
      if(Math.max(a.y,b.y,d.y)-Math.min(a.y,b.y,d.y)<.3||Math.abs(n.y)*.7>=Math.hypot(n.x,n.z))continue;
      const section:THREE.Vector3[]=[];
      for(const [p,q] of [[a,b],[b,d],[d,a]]){
        if(p.y===y)section.push(p);
        if(Math.min(p.y,q.y)<y&&Math.max(p.y,q.y)>y)section.push(p.clone().lerp(q,(y-p.y)/(q.y-p.y)));
      }
      if(section.length)segment(section[0].x,section[0].z,section.at(-1)!.x,section.at(-1)!.z);
    }
  }
}

describe('allocation-free wedge regression',()=>{
  it('exactly matches the old sector algorithm at 1,000 seeded campus poses when no wall-height correction applies',()=>{
    const all=[...mergeBuildingColliders(parsed,buildings.buildings).colliders,...stationColliders(station).colliders,...vegetation.colliders,...props.colliders].filter(c=>c.shape!=='surface'&&!(c.group??'').startsWith('lod2:'));
    const world=createCollisionWorld({} as HeightSampler);world.add(all);
    const want=new Float32Array(8),actual=new Float32Array(8);
    let state=0x9f184d2b;const rand=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296);
    for(let i=0;i<1000;i++){
      const local=i<500,x=local?-495+(rand()-.5)*100:-1250+rand()*2450,z=local?-49+(rand()-.5)*100:-1250+rand()*2300,h=rand()*Math.PI*2;
      const fx=Math.sin(h),fz=Math.cos(h);
      oldOcclusion(all,x,.55,z,fx,fz,want);world.headlightOcclusion!(x,.55,z,fx,fz,actual);
      expect([...actual],`pose ${i} (${x},${z},${h})`).toEqual([...want]);
    }
  },10000);
  it('1,000 seeded real DGM poses: every old/new difference is explained by the independent height-plane rule',()=>{
    const all=[...mergeBuildingColliders(parsed,buildings.buildings).colliders,...stationColliders(station).colliders,...vegetation.colliders,...props.colliders].filter(c=>!(c.group??'').startsWith('lod2:'));
    const world=createCollisionWorld(heights);world.add(all);
    const old=new Float32Array(8),actual=new Float32Array(8),want=new Float32Array(8);
    let state=0x9f184d2b,changed=0,samples=0;const rand=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296);
    while(samples<1000){
      const local=samples<500,x=local?-495+(rand()-.5)*100:-1250+rand()*2450,z=local?-49+(rand()-.5)*100:-1250+rand()*2300,h=rand()*Math.PI*2;
      const ground=heights.heightAt(x,z);if(ground===null)continue;
      const fx=Math.sin(h),fz=Math.cos(h),y=ground+.55;
      oldOcclusion(all,x,y,z,fx,fz,old);oldOcclusion(all,x,y,z,fx,fz,want,true);world.headlightOcclusion!(x,y,z,fx,fz,actual);
      expect([...actual],`height plane pose ${samples}`).toEqual([...want]);
      if(actual.some((v,i)=>v!==old[i]))changed++;
      samples++;
    }
    console.info(`Lamp parity: ${samples-changed}/${samples} old-exact; ${changed} differ solely by independently checked height rules`);
    expect(changed).toBeGreaterThan(0);
  },10000);
  it('hot query does not invoke array iteration callbacks or Set mutations even beside the IZ surfaces',()=>{
    const world=createCollisionWorld(createFlatHeightSampler());
    const all=mergeBuildingColliders(parsed,buildings.buildings).colliders;world.add(all);
    const out=new Float32Array(8);
    const setAdd=vi.spyOn(Set.prototype,'add'),setClear=vi.spyOn(Set.prototype,'clear'),every=vi.spyOn(Array.prototype,'every');
    let counts:number[]=[];
    const start=[setAdd.mock.calls.length,setClear.mock.calls.length,every.mock.calls.length];
    try{for(let i=0;i<100;i++){const a=i*.06;world.headlightOcclusion!(-495,.55,-49,Math.sin(a),Math.cos(a),out);}counts=[setAdd.mock.calls.length-start[0],setClear.mock.calls.length-start[1],every.mock.calls.length-start[2]];}
    finally{setAdd.mockRestore();setClear.mockRestore();every.mockRestore();}
    expect(counts).toEqual([0,0,0]);
  });
});
