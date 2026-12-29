import fs from 'node:fs';
import {createHash} from 'node:crypto';
import * as THREE from 'three';
import {expect,it} from 'vitest';
// @ts-expect-error offline source builder
import {buildParodies} from '../../scripts/signs/parody.mjs';
// @ts-expect-error offline SVG mesh compiler
import {compileParodySvg,buildParodyGeometry,PARODY_CAPS} from '../../scripts/signs/parody-mesh.mjs';
import {isParody,makeParodyMeshGeometry,parodySolid,validParody} from '../../src/signs/parodyGeometry.ts';
import {createSignsLayerFromParts,parseSignsAsset} from '../../src/signs/signsLayer.ts';
import {createGame,heights} from '../integration/realWorld.ts';
import {isPoseClear} from '../../src/physics/index.ts';

const raw=JSON.parse(fs.readFileSync('assets/world/signs/signs.json','utf8')),records=parseSignsAsset(raw).signs.filter(isParody);
const config=JSON.parse(fs.readFileSync('data/signs/parody/placements.json','utf8'));
it('all six exact approved SVGs produce deterministic budgeted geometry, only two active',()=>{
 expect(records.map(r=>r.id)).toEqual(['parody-hdm-lawn','parody-hlrs']);
 expect(buildParodies(process.cwd())).toEqual(records);
 for(const p of config.entries){
  const source=fs.readFileSync('data/signs/parody/'+p.id+'.svg');
  expect(createHash('sha256').update(source).digest('hex')).toBe(p.svgSha256);
  const c=compileParodySvg(p.id,source.toString('utf8'));expect(compileParodySvg(p.id,source.toString('utf8'))).toEqual(c);
  const near=buildParodyGeometry(c,p),far=buildParodyGeometry(c,{...p,lod:'far'});
  expect(near.position.length/9).toBe(PARODY_CAPS[p.id]);expect([0,12]).toContain(far.position.length/9);
  expect(near.position.every(Number.isFinite)&&near.color.every(Number.isFinite)).toBe(true);
  for(let i=0;i<near.normal.length;i+=3)expect(Math.hypot(...near.normal.slice(i,i+3))).toBeCloseTo(1,5);
  expect(()=>compileParodySvg(p.id,source.toString('utf8').replace(/L(?=[\s-]*\d)/,'C'))).toThrow();
 }
});
it('approved post bases, actual terrain, solid footprint and car approach agree',()=>{
 const {world}=createGame();
 for(const s of records){
  expect(validParody(s,heights)).toBe(true);
  const pose={x:s.x,z:s.z,heading:s.yaw};
  expect(isPoseClear(world,pose,2.4)).toBe(true);
  const {colliders,footprints}=parodySolid(s);expect(colliders.length).toBe(4);expect(footprints.length).toBe(1);
  world.add(colliders);world.addFootprints(footprints);
  expect(isPoseClear(world,pose,2.4)).toBe(false);
  const g=makeParodyMeshGeometry(s,'near');
  expect(g.boundingBox!.min.y).toBeLessThanOrEqual(heights.heightAt(s.x,s.z)!+.03);
  g.dispose();
 }
});
it('actual layer untextured, nonemissive, one active LOD, distant loose sign hidden; missing optional assets contribute no solid geometry',()=>{
 const normalMaterial=new THREE.MeshStandardMaterial();
 const layer=createSignsLayerFromParts([],normalMaterial,0,110,records,'mobile');
 expect(layer.staticColliders?.length).toBe(8);expect(layer.staticFootprints?.length).toBe(2);
 const parodyMaterial=layer.warmupMaterials[1].material as THREE.MeshStandardMaterial;
 expect(parodyMaterial.map).toBeNull();expect(parodyMaterial.emissive.getHex()).toBe(0);
 for(const s of records){
  const root=layer.mount({id:s.id,originX:Math.floor(s.x/250)*250,originZ:Math.floor(s.z/250)*250,size:250,stride:1})!;
  const near=root.getObjectByName(s.id+':near')!,far=root.getObjectByName(s.id+':far');
  layer.update(s.x,s.z,1);expect(near.visible).toBe(true);if(far)expect(far.visible).toBe(false);
  layer.update(s.x+80,s.z,1);expect(near.visible).toBe(false);if(far)expect(far.visible).toBe(true);
  layer.update(s.x+150,s.z,1);if(far)expect(far.visible).toBe(false);
  layer.unmount(s.id);
 }
 layer.dispose();
 const missing=createSignsLayerFromParts([],new THREE.MeshStandardMaterial(),0,110,[],'mobile');
 expect(missing.staticColliders).toEqual([]);expect(missing.staticFootprints).toEqual([]);missing.dispose();
});
