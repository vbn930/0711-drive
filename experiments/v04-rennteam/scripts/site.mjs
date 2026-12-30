import fs from 'node:fs';
import {makeFrame,toXZ} from '../../../tools/building-kit/parts/frame.js';

export const lod2=JSON.parse(fs.readFileSync(new URL('../source/lod2-extract.json',import.meta.url)));
export const dgm=JSON.parse(fs.readFileSync(new URL('../source/dgm1-extract.json',import.meta.url)));
export const origin=[290,10.515,-639];
export const footprintWorld=[[273.34,-633.96],[273.77,-642.01],[277.13,-641.98],[277.32,-645.57],[294.67,-644.95],[294.58,-642.98],[308.57,-642.66],[308.34,-632.68]];
export const footprint=footprintWorld.map(([x,z])=>[+(x-origin[0]).toFixed(4),+(z-origin[2]).toFixed(4)]);
const [a,b,c,d,e,f,g,h]=footprint;
const southAt=x=>[x,a[1]+(h[1]-a[1])*(x-a[0])/(h[0]-a[0])];
export const qWest=southAt(c[0]);
// DOP20 roof seam measured on the licensed annotated crop: x~=528.5 px,
// relative to x=331.5 (273.34m) and x=683.5 (308.34m). Rounded to 0.1m.
export const splitX=2.9; // local X = world X 292.9
const along=(a,b,x)=>[x,a[1]+(b[1]-a[1])*(x-a[0])/(b[0]-a[0])];
export const northCut=along(d,e,splitX),qEast=southAt(splitX);
const base=lod2.baseNHN-450;
const roofVertices=lod2.surfaces.filter(s=>s.kind==='RoofSurface').flatMap(s=>s.ring);
const relative=points=>points.reduce((s,p)=>s+p[1],0)/points.length-base;
// The city model approximates a sloping roof: west eaves 466.419/466.431,
// main notch 467.510/467.511, east eaves 464.041--464.043, crest 469.218.
// P5 high/low facade heights 269/160 px => high 5.93m at low 3.527m.
// R3/R4 show a continuous level roof, so use the west source eave for both.
export const sourceRoof={low:+relative(roofVertices.filter(p=>p[0]>300)).toFixed(3),west:+relative(roofVertices.filter(p=>p[0]<275)).toFixed(3),notch:+relative(roofVertices.filter(p=>p[0]>277.4&&p[0]<277.6)).toFixed(3),crest:lod2.measuredHeight};
export const roof={low:sourceRoof.low,west:sourceRoof.west,high:sourceRoof.west,crest:sourceRoof.crest};
export const tiers=[
 {id:'continuous-west',ring:[a,b,c,d,northCut,qEast],height:roof.high,green:true},
 {id:'east-low',ring:[northCut,e,f,g,h,qEast],height:roof.low,green:false}
];
export const gridOrigin=[dgm.firstWorldXZ[0]-origin[0],dgm.firstWorldXZ[1]-origin[2]];
export const sample=(i,j)=>{
  if(i<0||j<0||i>=dgm.width||j>=dgm.height)throw Error('outside pinned DGM1 patch: '+i+','+j);
  return dgm.relativeHeightsMm[j][i]/1000;
};
export function terrainAt(x,z){
  const u=x-gridOrigin[0],v=z-gridOrigin[1],i=Math.floor(u),j=Math.floor(v),s=u-i,t=v-j;
  const nw=sample(i,j),ne=sample(i+1,j),sw=sample(i,j+1),se=sample(i+1,j+1);
  return s+t<=1?nw+s*(ne-nw)+t*(sw-nw):se+(1-s)*(sw-se)+(1-t)*(ne-se);
}
export const bottom=-1.05; // below all supplied footprint terrain; check independently.
export const frameOf=(a,b)=>{const dx=a[0]-b[0],dz=a[1]-b[1];return {f:makeFrame(b[0],b[1],Math.atan2(dz,dx)),L:Math.hypot(dx,dz)};};
export const edge=(i)=>frameOf(footprint[i],footprint[(i+1)%footprint.length]);
export const ground=(f,u,d)=>terrainAt(...toXZ(f,u,d));
export const rect=(f,u0,u1,d0,d1)=>[[u0,d0],[u1,d0],[u1,d1],[u0,d1]].map(([u,d])=>toXZ(f,u,d));
