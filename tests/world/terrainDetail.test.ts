import {expect,it} from 'vitest';
import {buildTerrainGeometry,sampleTerrainHeight,terrainDetailGrid} from '../../src/world3d/terrain.ts';
import {TerrainHeightSampler} from '../../src/world3d/heightSampler.ts';
import {RoadDrapeSampler,drapeRoadPatchSteps,type DrapeAccumulator} from '../../src/layers/roadDrape.ts';

it('replaces only aligned near terrain cells and uses the same refined surface for wheels and road drape',()=>{
  const base=new Float32Array(25), values=new Array<number>(25).fill(0);
  values[2*5+2]=600;
  const meta={x:2.5,z:2.5,spacing:.625,width:5,height:5,heightsMm:values};
  const detail=terrainDetailGrid(meta)!;
  const tile={id:'fixture',originX:0,originZ:0,width:5,height:5,spacing:2.5,heights:base,detail};
  const sampler=new TerrainHeightSampler({chunkSize:10,tiles:[tile]});
  expect(sampler.heightAt(3.75,3.75)).toBeCloseTo(.6);
  expect(sampleTerrainHeight(base,5,5,2.5,3.75,3.75)).toBe(0);
  for(const [x,z] of [[2.5,3.75],[5,4.375],[4.375,2.5],[3.75,5]])expect(sampler.heightAt(x,z)).toBe(0);
  const near=buildTerrainGeometry(base,5,5,2.5,1,10,0,detail),far=buildTerrainGeometry(base,5,5,2.5,4,10,0,detail);
  expect(near.index!.count/3).toBe(62);
  expect(far.index!.count/3).toBe(2);
  const v=near.getAttribute('position'),idx=near.index!;
  let area=0;
  for(let i=0;i<idx.count;i+=3){
    const pts=[0,1,2].map(j=>{const k=idx.getX(i+j);return [v.getX(k),v.getY(k),v.getZ(k)];});
    area+=Math.abs((pts[1][0]-pts[0][0])*(pts[2][2]-pts[0][2])-(pts[1][2]-pts[0][2])*(pts[2][0]-pts[0][0]))/2;
    const c=pts.reduce((a,p)=>a.map((x,j)=>x+p[j]/3),[0,0,0]);
    expect(sampler.heightAt(c[0],c[2])).toBeCloseTo(c[1],5);
  }
  expect(area).toBeCloseTo(100,8);
  const acc:DrapeAccumulator={positions:[],normals:[],uvs:[],indices:[]};
  const y=(x:number,z:number)=>sampler.heightAt(x,z)!+.04;
  const points:[[number,number,number],[number,number,number],[number,number,number],[number,number,number]]=[[1,y(1,3),3],[1,y(1,4.5),4.5],[7,y(7,3),3],[7,y(7,4.5),4.5]];
  for(const _ of drapeRoadPatchSteps(acc,{p:points,u0:0,u1:1,v0:0,v1:1},new RoadDrapeSampler(sampler),{id:'fixture',originX:0,originZ:0,size:10,stride:1,terrainDetail:meta})){}
  let roadArea=0;
  for(let i=0;i<acc.indices.length;i+=3){
    const p=[0,1,2].map(j=>acc.positions.slice(3*acc.indices[i+j],3*acc.indices[i+j]+3));
    roadArea+=Math.abs((p[1][0]-p[0][0])*(p[2][2]-p[0][2])-(p[1][2]-p[0][2])*(p[2][0]-p[0][0]))/2;
    const c=p.reduce((a,v)=>a.map((x,j)=>x+v[j]/3),[0,0,0]);expect(c[1]-sampler.heightAt(c[0],c[2])!).toBeCloseTo(.04,5);
  }
  expect(roadArea).toBeCloseTo(9,6);
  near.dispose();far.dispose();
});
