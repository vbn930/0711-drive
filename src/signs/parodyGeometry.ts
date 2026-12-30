/** Offline-built, untextured vertex-color geometry from the approved original SVG paths. */
import * as THREE from 'three';
import type { HeightSampler, StaticCollider, BuildingFootprint } from '../contracts/world.ts';
import type { ParodySignRecord, ParodyGeometry, CampusSignRecord } from './types.ts';
export const isParody = (s: CampusSignRecord): s is ParodySignRecord => s.type === 'parody_mesh';
const CAPS:Record<string,number>={'parody-arena':452,'parody-hdm-strip':231,'parody-hdm-lawn':272,'parody-zve':213,'parody-hlrs':123,'parody-fkfs':148};

export function parodyXZ(sign:ParodySignRecord,x:number,z:number):[number,number]{
 const c=Math.cos(sign.yaw),s=Math.sin(sign.yaw);return [sign.x+c*x+s*z,sign.z-s*x+c*z];
}
function validGeometry(g:ParodyGeometry,cap:number):boolean{
 if(!g||!Array.isArray(g.position)||!Array.isArray(g.normal)||!Array.isArray(g.color))return false;
 const n=g.position.length;if(n%9||n/9>cap||g.normal.length!==n||g.color.length!==n)return false;
 return g.position.every(Number.isFinite)&&g.normal.every(Number.isFinite)&&g.color.every(v=>Number.isFinite(v)&&v>=0&&v<=1);
}
/** Reject a bad optional geometry without removing its original replacement. */
export function validParody(s:ParodySignRecord,heights:HeightSampler,detailedBuildingIds:ReadonlySet<string>=new Set()):boolean{
 const p=s.parody,cap=CAPS[s.id];
 if(!p||!cap||!Array.isArray(p.footprint)||!p.footprint.every(q=>q.length===2&&q.every(Number.isFinite))
   ||!/^([0-9a-f]{64})$/.test(p.sourceSha256)||![s.x,s.z,s.yaw,p.baseY,p.switchDistanceM,p.switchDistanceMobileM].every(Number.isFinite)
   ||p.switchDistanceMobileM<=0||p.switchDistanceMobileM>=p.switchDistanceM||!validGeometry(p.near,cap)||!validGeometry(p.far,12)||!p.near.position.length)return false;
 if(s.mount==='facade'&&((p.lod2HostId!==undefined?(p.hostBuildingId!==undefined||!/^DEBW_[A-Za-z0-9]+$/.test(p.lod2HostId)):!p.hostBuildingId||!detailedBuildingIds.has(p.hostBuildingId))||p.maxWallGapM===undefined||!Number.isFinite(p.maxWallGapM)||p.maxWallGapM<=0||p.maxWallGapM>.15||p.far.position.length||p.footprint.length))return false;
 if(s.mount!=='facade'&&(p.hostBuildingId!==undefined||p.lod2HostId!==undefined||p.maxWallGapM!==undefined))return false;
 if(s.mount==='posts'&&(p.footprint.length<3||heights.heightAt(s.x,s.z)===null))return false;
 const samples=p.footprint.map(q=>{const [x,z]=parodyXZ(s,...q);return heights.heightAt(x,z);});
 if(samples.some(v=>v===null))return false;
 if(s.mount==='posts'){const ys=samples as number[],low=Math.min(...ys),high=Math.max(...ys);if(Math.abs(p.baseY-low)>.08||high-low>.15)return false;}
 return true;
}
export function makeParodyMeshGeometry(s:ParodySignRecord,lod:'near'|'far'):THREE.BufferGeometry{
 const source=s.parody[lod],c=Math.cos(s.yaw),sn=Math.sin(s.yaw),p=new Float32Array(source.position.length),n=new Float32Array(source.normal.length);
 for(let i=0;i<p.length;i+=3){const [x,y,z]=source.position.slice(i,i+3);p[i]=s.x+c*x+sn*z;p[i+1]=s.parody.baseY+y;p[i+2]=s.z-sn*x+c*z;
  const [nx,ny,nz]=source.normal.slice(i,i+3);n[i]=c*nx+sn*nz;n[i+1]=ny;n[i+2]=-sn*nx+c*nz;}
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(p,3));g.setAttribute('normal',new THREE.BufferAttribute(n,3));g.setAttribute('color',new THREE.BufferAttribute(new Float32Array(source.color),3));g.computeBoundingBox();g.computeBoundingSphere();return g;
}
export function parodySolid(s:ParodySignRecord):{colliders:StaticCollider[];footprints:BuildingFootprint[]}{
 const ring=s.parody.footprint.map(q=>parodyXZ(s,...q));if(!ring.length)return {colliders:[],footprints:[]};
 const colliders:StaticCollider[]=ring.map((a,i)=>{const b=ring[(i+1)%ring.length];return{shape:'segment',kind:'prop',sourceId:s.id,ax:a[0],az:a[1],bx:b[0],bz:b[1]};});
 return{colliders,footprints:[{id:s.id,rings:[ring.flat()]}]};
}
