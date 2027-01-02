import fs from 'node:fs';
import {terrainAt} from '../../../tools/building-kit/lib/lod2.mjs';
export const layout=JSON.parse(fs.readFileSync(new URL('../source/layout.json',import.meta.url)));
export const {origin,rotationDeg,pyramid,bodies}=layout;
const a=rotationDeg*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
export const worldXZ=(u,v)=>[origin[0]+c*u+s*v,origin[2]-s*u+c*v];
export const ground=(u,v)=>terrainAt(...worldXZ(u,v));
export const bottom=1.45;
// SPORTZ3 plan: OSM 1541449106 centre and side; dimensions Y are photo
// proportions, not survey. The new door and canopy geometry is schematic.
const angle=pyramid.rotationDeg*Math.PI/180,cp=Math.cos(angle),sp=Math.sin(angle);
export const pyrPoint=(u,v)=>[pyramid.center[0]+cp*u-sp*v,pyramid.center[1]+sp*u+cp*v];
export const pyrRing=(h=pyramid.half)=>[pyrPoint(-h,-h),pyrPoint(h,-h),pyrPoint(h,h),pyrPoint(-h,h)];
export const entrance={left:4.48,right:2.08,v:-.96,floor:5.05,top:7.45,transom:8.60};
// Actual skew quadrilateral from pinned OSM way 1541449105, CCW order.
export const canopy={ring:[[-2.208,-1.426],[5.452,-9.07],[15.614,-8.83],[8.132,-1.539]],y:9.65,post:[[3.9,-7.12],[15.12,-8.48],[7.81,-1.99],[10.61,-3.96]]};
export const annexCanopy={ring:[[16.9,10.45],[25.5,10.45],[25.5,15.10],[16.9,15.10]],y:9.0,post:[[17.1,10.7],[21.2,10.7],[25.3,10.7]]};
// Two open bent stacks on a shared concrete pad, photo-based placement estimates.
export const ductBase={center:[15.18,11.93],rotationDeg:43.1,halfLength:1.55,halfWidth:.63,top:5.94};
const theta=ductBase.rotationDeg*Math.PI/180,dx=Math.cos(theta),dz=Math.sin(theta);
export const duct=[{u:ductBase.center[0]+.62*dx,v:ductBase.center[1]+.62*dz,base:ductBase.top,top:9.08,r:.36,dx:Math.sin(theta),dz:-Math.cos(theta)},{u:ductBase.center[0]-.62*dx,v:ductBase.center[1]-.62*dz,base:ductBase.top,top:8.20,r:.29,dx:Math.sin(theta),dz:-Math.cos(theta)}];
export const isWingWall=w=>w.outer&&w.index===1&&w.a[0]>=1.79&&w.b[0]>w.a[0]&&Math.max(w.a[1],w.b[1])<-.85;
export const wingV=x=>x<=3.27?-.91-(x-1.8)*.05/1.47:-.96-(x-3.27)*.15/4.66;
export const wingPosts=w=>{
 if(!isWingWall(w))return [];const a=w.a,b=w.b,L=Math.hypot(b[0]-a[0],b[1]-a[1]),n=[(b[1]-a[1])/L,-(b[0]-a[0])/L],count=Math.max(1,Math.round(L/1.35)),out=[];
 for(let k=0;k<count;k++){const t=(k+.5)/count,p=a.map((x,i)=>x+(b[i]-x)*t),h=w.top[0]+(w.top[1]-w.top[0])*t,q=p.map((x,i)=>x+n[i]*.3);if(h-ground(...q)>2.3&& !(q[0]>entrance.right-.16&&q[0]<entrance.left+.16))out.push({p,q,h,n});}
 return out;
};
// Actual current geometry coordinates for future independent photo marking;
// SPORTZ2 failed calibration evidence and its original frozen inputs are unchanged.
const [R,L]=pyrRing(),point=(q,y)=>[q[0],y,q[1]],along=t=>L.map((v,i)=>v+(R[i]-v)*t),door=x=>[x,wingV(x)],e=entrance;
export const marks={
 'pyr-front-left-eave':point(L,pyramid.eave),'pyr-front-right-eave':point(R,pyramid.eave),
 'pyr-front-left-base':point(L,pyramid.floor),'pyr-front-right-base':point(R,pyramid.floor),
 'pyr-apex':point(pyramid.center,pyramid.apex),
 ...Object.fromEntries([['first',.2],['center',.4],['third',.6]].flatMap(([id,t])=>[[`pyr-front-${id}-mullion-eave`,point(along(t),pyramid.eave)],[`pyr-front-${id}-mullion-base`,point(along(t),pyramid.floor)]])),
 'hall-roof-ne-corner':[7.94,10.86203,7.08],
 'hall-tall-duct-outlet':[duct[0].u+.55*(1-Math.cos(Math.PI*.42))*duct[0].dx,duct[0].top,duct[0].v+.55*(1-Math.cos(Math.PI*.42))*duct[0].dz],
 ...Object.fromEntries([['left',e.left],['right',e.right],['center',(e.left+e.right)/2]].flatMap(([id,x])=>[[`door-${id}-top`,point(door(x),e.top)],[`door-${id}-bottom`,point(door(x),e.floor)],[`door-transom-${id}-top`,point(door(x),e.transom)]])),
 'entry-left-column-foot':[7.81,ground(7.81,-1.99),-1.99],
};
