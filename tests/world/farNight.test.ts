import {describe,it,expect} from 'vitest';
import * as THREE from 'three';
import fs from 'node:fs';
import {unpack} from '../../src/buildings3d/layer.ts';
import rawBuildings from '../../assets/world/buildings/buildings.json';
import {parseBuildingsData} from '../../src/buildings3d/data.ts';
import {createSharedMaterials} from '../../src/buildings3d/materials.ts';
import {parseFarNight,emptyFarNight} from '../../src/buildings3d/farNight.ts';
import {LIGHT} from '../../src/app/timeOfDay.ts';

const shader=()=>({uniforms:{},vertexShader:'#include <common>\n#include <begin_vertex>',fragmentShader:'#include <common>\n#include <emissivemap_fragment>\n#include <lights_fragment_begin>'});
describe('far replacement night projection',()=>{
 it('reads fixed packed data from every actual delivered far model; malformed data cannot enter uniforms',async()=>{
  const data=parseBuildingsData(rawBuildings);
  for(const entry of data.buildings){
   const glb=await unpack(new Response(new Uint8Array(fs.readFileSync(`assets/world/buildings/${entry.distantGlb}`))));
   const json=JSON.parse(new TextDecoder().decode(new Uint8Array(glb,20,new DataView(glb).getUint32(12,true))));
   expect(parseFarNight(json.extras.farNight),entry.id).not.toBeNull();
   const mode=entry.id==='iwz1'||entry.id==='iwz2'?2:['eti','nwz1','arena2036','rennteam'].includes(entry.id)?1:0;
   expect(json.extras.farNight.receiver,entry.id+' physical receiver').toBe(mode);
   expect(json.images,entry.id+' no downloaded embedded texture').toBeUndefined();
   expect(json.textures,entry.id+' no added texture').toBeUndefined();
  }
  expect(parseFarNight({...emptyFarNight,cells:[0]})).toBeNull();
  expect(parseFarNight({...emptyFarNight,cells:Array(512).fill(-1)})).toBeNull();
  expect(parseFarNight({...emptyFarNight,box:[0,0,0,0,1,1]})).toBeNull();
  expect(parseFarNight({...emptyFarNight,palette:Array.from({length:16},()=>[1,0,0])})).toBeNull();
 });
 it('prewarms the same program, shares existing texture, uses packed uniforms and day strength zero',()=>{
  const data=parseBuildingsData(rawBuildings),set=createSharedMaterials({data,dataUrl:'http://test/buildings.json',profile:'mobile',maxAnisotropy:1});
  try{
   const shared=set.get('far_windows'),far=set.farNightVariant(shared,emptyFarNight,false),key=far.customProgramCacheKey();
   expect(far.map).toBe(shared.map);expect(far.emissiveMap).toBe(shared.emissiveMap);
   expect(set.warmup.some(p=>p.material.customProgramCacheKey()===key)).toBe(true);
   const s=shader();far.onBeforeCompile(s as any,{} as THREE.WebGLRenderer);
   const u=s.uniforms as any;expect(u.uFarNightCells.value).toBeInstanceOf(Uint32Array);expect(u.uFarNightCells.value.length).toBe(512);expect(u.uFarNightDepth.value.length).toBe(128);
   expect(s.fragmentShader).toContain('uFarNightCells[128]');expect(s.fragmentShader).toContain('uFarNightDepth[32]');expect(s.fragmentShader).toContain('lightCode == 0u');expect(s.fragmentShader).toContain('depthCode == 0u');
   expect(s.fragmentShader).toContain('totalEmissiveRadiance = farNightEmission');
   set.setLight(LIGHT.day);expect(u.uFarNightStrength.value).toBe(0);set.setLight(LIGHT.night);expect(u.uFarNightStrength.value).toBe(.75);set.setLight(LIGHT.day);expect(u.uFarNightStrength.value).toBe(0);expect(far.customProgramCacheKey()).toBe(key);
   far.dispose();
   const ribbon=set.farNightVariant(set.get('concrete_precast'),{...emptyFarNight,receiver:2},false),r=shader();
   ribbon.onBeforeCompile(r as any,{} as THREE.WebGLRenderer);
   expect(r.fragmentShader).toContain('uFarNightReceiver == 2 && max(vColor.r, max(vColor.g, vColor.b)) <= 0.45');
   expect((r.uniforms as any).uFarNightReceiver.value).toBe(2);ribbon.dispose();
  }finally{set.dispose();}
 });
});
