import {describe,expect,it} from 'vitest';
import * as THREE from 'three';
import {makeSculptureGeometry,SCULPTURE_KINDS,SCULPTURE_SIZE,sculptureFootprint} from '../../../src/sculptures/models.ts';

const lods=['near','far'] as const;
describe('original campus sculpture geometry',()=>{
  it.each(SCULPTURE_KINDS)('%s is deterministic, finite, texture-free and remains within the authored base footprint',kind=>{
    const size=SCULPTURE_SIZE[kind];
    for(const lod of lods){
      const g=makeSculptureGeometry(kind,lod),copy=makeSculptureGeometry(kind,lod);
      try{
        expect(g.index).toBeNull();
        expect(Object.keys(g.attributes).sort()).toEqual(['color','emissiveMask','normal','position']);
        for(const [k,a] of Object.entries(g.attributes)){
          expect(Array.from(a.array).every(Number.isFinite)).toBe(true);
          expect(a.array).toEqual(copy.getAttribute(k).array);
          expect(a.count).toBe(g.getAttribute('position').count);
        }
        const p=g.getAttribute('position'),n=g.getAttribute('normal'),em=g.getAttribute('emissiveMask');
        expect(p.count%3).toBe(0);
        const box=g.boundingBox!;
        expect(box.min.x).toBeGreaterThanOrEqual(-size.width/2-1e-5);
        expect(box.max.x).toBeLessThanOrEqual(size.width/2+1e-5);
        expect(box.min.z).toBeGreaterThanOrEqual(-size.depth/2-1e-5);
        expect(box.max.z).toBeLessThanOrEqual(size.depth/2+1e-5);
        expect(box.min.y).toBeCloseTo(size.bottom,4);
        expect(box.max.y).toBeCloseTo(size.height,1);
        expect(Array.from(em.array).every(x=>x===0)).toBe(true);
        let volume=0;
        for(let i=0;i<p.count;i+=3){
          const a=new THREE.Vector3().fromBufferAttribute(p,i),b=new THREE.Vector3().fromBufferAttribute(p,i+1),c=new THREE.Vector3().fromBufferAttribute(p,i+2);
          const normal=b.clone().sub(a).cross(c.clone().sub(a));
          expect(normal.lengthSq()).toBeGreaterThan(1e-14);normal.normalize();
          expect(new THREE.Vector3().fromBufferAttribute(n,i).dot(normal)).toBeGreaterThan(.9999);
          volume+=a.dot(b.clone().cross(c))/6;
          if(kind==='sculptureSpire')for(const v of [a,b,c])expect(Math.hypot(v.x,v.z)).toBeLessThanOrEqual(size.width/2+1e-5);
        }
        expect(volume).toBeGreaterThan(0);
        expect(sculptureFootprint(kind).length).toBeGreaterThanOrEqual(4);
      }finally{g.dispose();copy.dispose();}
    }
  });
  it('combined five original forms meet the requested total near/far triangle limits',()=>{
    const counts=lods.map(lod=>SCULPTURE_KINDS.reduce((s,k)=>{const g=makeSculptureGeometry(k,lod);const count=g.getAttribute('position').count/3;g.dispose();return s+count;},0));
    expect(counts[0]).toBeLessThanOrEqual(6000);expect(counts[1]).toBeLessThanOrEqual(300);
    expect(counts[0]).toBeGreaterThan(counts[1]);
  });
});
