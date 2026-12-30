// Photo-supported IWZ metalwork. Geometry remains closed solids, with deliberate
// millimetre-scale penetration at each mechanical joint (no coplanar faces).
import {box,beam,toXZ} from './frame.js';
import {turn} from '../lib/views.js';

// Every DGM triangle in the world AABB is convex and interpolates its grid
// nodes. The maximum over those nodes is a conservative continuous upper
// bound, unlike a sparse sample at arbitrary spacing along the facade.
export function terrainUpperBound(f,length,dmax,origin,rotationDeg,terrainAt){
 const corners=[[0,0],[length,0],[0,dmax],[length,dmax]].map(([u,d])=>{
  const [x,z]=toXZ(f,u,d),[wx,,wz]=turn([x,0,z],rotationDeg);return [wx+origin[0],wz+origin[2]];
 });
 const bounds=[0,1].map(k=>[Math.floor(Math.min(...corners.map(p=>p[k]))/2.5)*2.5,Math.ceil(Math.max(...corners.map(p=>p[k]))/2.5)*2.5]);
 let upper=-Infinity;
 for(let x=bounds[0][0];x<=bounds[0][1];x+=2.5)for(let z=bounds[1][0];z<=bounds[1][1];z+=2.5){
  const y=terrainAt(x,z);if(!Number.isFinite(y))throw Error('Missing DGM support for IWZ metalwork '+[x,z]);upper=Math.max(upper,y);
 }
 return upper;
}

export function attachedBalcony(mesh,f,length,top,margin,depth,p){
 const front=depth-.07,postWidth=.035,lo=margin+.05,hi=length-margin-.05;
 const count=Math.max(2,Math.round((hi-lo)/2.8));
 for(let k=0;k<=count;k++){
  const u=lo+(hi-lo)*k/count;
  // Bury the foot 10 mm into the top surface; rails overlap posts in
  // depth by 7 mm. Their side faces have distinct planes.
  box(mesh,f,p,[u-postWidth/2,u+postWidth/2],[front-.025,front+.025],[top-.01,top+.70]);
 }
 for(const level of [.23,.65])box(mesh,f,p,[lo,hi],[front+.018,front+.048],[top+level,top+level+.035]);
}

export function attachedRods(mesh,f,length,depth,bands,roofTop,roofThickness,ground,margin,p,{count,first,last}){
 // P1 shows the angled feet stop above the entrance; anchor into the
 // lowest fascia whose *entire* return is above car height. Select a
 // higher belt when the DGM rises; no invented ground-reaching rods.
 const firstSafe=bands.find(b=>b.top-b.thickness+.12-.025>=ground+2.55);
 if(!firstSafe)return;
 const foot=firstSafe.top-firstSafe.thickness+.12;
 const y0=foot+.34,y1=roofTop-Math.min(.12,roofThickness/2),front=depth+.01;
 if(y1<=y0+.2)return;
 for(let k=first;k<=last;k++){
  const u=margin+k*(length-2*margin)/count;
  for(const off of [-.11,.11]){
   // Main bars penetrate the fascia edge by 13 mm; angled hooks overlap
   // the bar at their high end and end 8 cm inside the safe fascia.
   beam(mesh,f,p,[u+off,front,y0],[u+off,front,y1],.046);
   beam(mesh,f,p,[u+off,front,y0+.11],[u+off,depth-.08,foot],.034);
  }
 }
}
