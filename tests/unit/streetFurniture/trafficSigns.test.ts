import {describe,expect,it} from 'vitest';
import * as THREE from 'three';
import {makeSignGeometry,SIGN_KINDS,type SignKind} from '../../../src/streetFurniture/trafficSigns.ts';

const size: Record<SignKind,[number,number]> = {
  '205':[.9,.7794], '206':[.9,.9], '240':[.6,.6], '260':[.6,.6],
  '239':[.42,.42], '250':[.6,.6], '274.1':[.84,1.26], '301':[.9,.7794], '314':[.42,.42],
};

describe('procedural traffic signs',()=>{
  it.each(SIGN_KINDS)('%s stays within geometry budgets and actual representative dimensions',(kind)=>{
    const [width,height]=size[kind];
    const n=makeSignGeometry(kind,'near'), f=makeSignGeometry(kind,'far');
    for(const [g,budget] of [[n,80],[f,20]] as const){
      expect(g.index).toBeNull();
      const p=g.getAttribute('position'), normal=g.getAttribute('normal'), color=g.getAttribute('color');
      expect(p.count%3).toBe(0);expect(p.count/3).toBeGreaterThan(0);expect(p.count/3).toBeLessThanOrEqual(budget);
      for(const a of [p,normal,color]){
        expect(a.array).toBeInstanceOf(Float32Array);expect(a.itemSize).toBe(3);expect(a.count).toBe(p.count);
        expect(Array.from(a.array).every(Number.isFinite)).toBe(true);
      }
      const box=g.boundingBox!;expect(box.min.y).toBeCloseTo(0,6);expect(box.max.y).toBeCloseTo(2+height,5);
      expect(box.max.x-box.min.x).toBeCloseTo(width,5);expect(box.min.x+box.max.x).toBeCloseTo(0,5);
      const groundVertices=Array.from({length:p.count},(_,i)=>i).filter(i=>p.getY(i)===0);
      expect(groundVertices.length).toBeGreaterThan(0);
      for(const i of groundVertices)expect(Math.hypot(p.getX(i),p.getZ(i))).toBeCloseTo(.03,5);
      // All front/back and side triangles are finite with geometric (winding-aligned) unit normals.
      let front=false,back=false;
      for(let i=0;i<p.count;i+=3){
        const a=new THREE.Vector3().fromBufferAttribute(p,i),b=new THREE.Vector3().fromBufferAttribute(p,i+1),c=new THREE.Vector3().fromBufferAttribute(p,i+2);
        const cross=b.sub(a).cross(c.sub(a));expect(cross.length()).toBeGreaterThan(1e-10);cross.normalize();
        for(let j=0;j<3;j++){
          const nn=new THREE.Vector3().fromBufferAttribute(normal,i+j);
          expect(nn.length()).toBeCloseTo(1,5);expect(nn.dot(cross)).toBeGreaterThan(.9999);
        }
        if(a.y>=2-1e-5 && a.z>=.032-1e-6 && cross.z>.999)front=true;
        if(a.y>=2-1e-5 && Math.abs(a.z-.03)<1e-6 && cross.z<-.999)back=true;
      }
      expect(front).toBe(true);expect(back).toBe(true);
      expect(Array.from(color.array).every(v=>v>=0&&v<=1)).toBe(true);
      g.dispose();
    }
  });
  it.each(SIGN_KINDS)('%s is deterministic at both LODs',(kind)=>{
    for(const lod of ['near','far'] as const){
      const a=makeSignGeometry(kind,lod),b=makeSignGeometry(kind,lod);
      for(const name of ['position','normal','color'])expect(a.getAttribute(name).array).toEqual(b.getAttribute(name).array);
      a.dispose();b.dispose();
    }
  });
});
