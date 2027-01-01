import fs from 'node:fs';
import {terrainAt} from '../../../tools/building-kit/lib/lod2.mjs';
export const layout=JSON.parse(fs.readFileSync(new URL('../source/layout.json',import.meta.url)));
export const {origin,rotationDeg,pyramid,bodies}=layout;
const a=rotationDeg*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
export const worldXZ=(u,v)=>[origin[0]+c*u+s*v,origin[2]-s*u+c*v];
export const ground=(u,v)=>terrainAt(...worldXZ(u,v));
export const bottom=1.45;
export const entrance={left:4.6,right:2.15,v:-2.77,floor:5.62,top:7.84,transom:8.53};
export const pyrRing=(h=pyramid.half)=>[
 [pyramid.center[0]-h,pyramid.center[1]-h],
 [pyramid.center[0]+h,pyramid.center[1]-h],
 [pyramid.center[0]+h,pyramid.center[1]+h],
 [pyramid.center[0]-h,pyramid.center[1]+h]];
export const canopy={ring:[[2.0,-11.8],[8.95,-11.8],[8.95,-2.85],[2.0,-2.85]],y:9.16,post:[[2.15,-11.5],[8.8,-11.5],[2.15,-3.15],[8.8,-3.15],[5.2,-3.15]]};
export const annexCanopy={ring:[[16.9,10.45],[25.5,10.45],[25.5,15.10],[16.9,15.10]],y:9.0,post:[[17.1,10.7],[21.2,10.7],[25.3,10.7]]};
export const duct=[{u:17.2,v:6.4,base:5.8,top:9.7,r:.39},{u:17.2,v:8.0,base:5.8,top:8.95,r:.31}];
export const left=entrance.left,right=entrance.right;
const [cx,cz]=pyramid.center,hh=pyramid.half,front=cz-hh;
export const marks={
 'pyr-front-left-eave':[cx+hh,pyramid.eave,front],
 'pyr-front-right-eave':[cx-hh,pyramid.eave,front],
 'pyr-front-left-base':[cx+hh,pyramid.floor,front],
 'pyr-front-right-base':[cx-hh,pyramid.floor,front],
 'pyr-apex':[cx,pyramid.apex,cz],
 'pyr-front-first-mullion-eave':[cx+hh-.2*2*hh,pyramid.eave,front],
 'pyr-front-center-mullion-eave':[cx+hh-.4*2*hh,pyramid.eave,front],
 'pyr-front-third-mullion-eave':[cx+hh-.6*2*hh,pyramid.eave,front],
 'pyr-front-first-mullion-base':[cx+hh-.2*2*hh,pyramid.floor,front],
 'pyr-front-center-mullion-base':[cx+hh-.4*2*hh,pyramid.floor,front],
 'hall-roof-ne-corner':[16.73,12.09,4.17],
 'hall-tall-duct-outlet':[17.68,9.7,6.4],
 'door-left-top':[left,entrance.top,entrance.v],
 'door-right-top':[right,entrance.top,entrance.v],
 'door-left-bottom':[left,entrance.floor,entrance.v],
 'door-right-bottom':[right,entrance.floor,entrance.v],
 'door-center-top':[(left+right)/2,entrance.top,entrance.v],
 'door-center-bottom':[(left+right)/2,entrance.floor,entrance.v],
 'door-transom-left-top':[left,entrance.transom,entrance.v],
 'door-transom-right-top':[right,entrance.transom,entrance.v],
 'entry-left-column-foot':[5.2,ground(5.2,-3.15),-3.15],
};
