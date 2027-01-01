import fs from 'node:fs';
import {MeshCollector} from '../../../tools/building-kit/parts/mesh-builder.js';
import {box,makeFrame,paint,face,plate,prismAlongD,beam,toXZ} from '../../../tools/building-kit/parts/frame.js';
import {foldedVolume,solidPaint} from '../../../tools/building-kit/parts/folded-volume.js';
import {packToGlb} from '../../../tools/building-kit/parts/glb-writer.js';
import {turn} from '../../../tools/building-kit/lib/views.js';
import {terrainAt} from '../../../tools/building-kit/lib/lod2.mjs';
import {parseChunkBuildings} from '../../../src/world3d/chunkBuildingsCodec.ts';

export const lod2Id='DEBW_522JR00002C',origin=[-11,0,-536],rotationDeg=-3.868;
const source=parseChunkBuildings(fs.readFileSync(new URL('../../../assets/world/campus/chunks/c_2031_21598/buildings.json',import.meta.url),'utf8')).buildings.find(b=>b.id===lod2Id);
if(!source||source.baseY!==7.89||source.surfaces.filter(s=>s.kind==='roof').length!==1)throw Error('ARENA LoD2 source changed');
const chunkOrigin=[-250,0,-750],round=x=>Math.round(x*1e6)/1e6;
const local=(x,y,z)=>turn([x+chunkOrigin[0]-origin[0],y,z+chunkOrigin[2]-origin[2]],-rotationDeg).map(round);
const srcRing=source.surfaces.find(s=>s.kind==='ground').rings[0];
export const sourceRing=Array.from({length:srcRing.length/3},(_,i)=>local(...srcRing.slice(i*3,i*3+3)));
export const groundAt=(x,z)=>{let [wx,,wz]=turn([x,0,z],rotationDeg);return terrainAt(wx+origin[0],wz+origin[2]);};
export const xW=-64.56,xE=64.85,zN=-22.77,zS=23.34,base=7.89,top=24.04;
export const westRecess=1.25,eastRecess=1.65,eastHead=.55;
export const pitch=12.8,rise=3.4,slopeDeg=28,toothCount=7;
export const start=xW+21.3,slopeRun=rise/Math.tan(slopeDeg*Math.PI/180);
export const valley=top-rise;
const F=makeFrame(0,0);
const silver=paint('metal_panel','#bcc3c6'),farSilver=paint('concrete_precast','#bcc3c6');
const foldBright=paint('metal_panel','#c6cbcd'),foldShade=paint('metal_panel','#99a5ad');
const gate=paint('metal_panel','#a1a7aa'),farGate=paint('concrete_precast','#a1a7aa');
const glass=paint('glass','#384c53',.42),farGlass=paint('far_windows','#384c53',.42);
const frame=paint('window_frame','#4c5357',1),darkFrame=paint('window_frame','#30383b',1);
const textile=paint('window_frame','#e1e4e3',1),farTextile=paint('concrete_precast','#e1e4e3');
const roofGreen=paint('roof_green','#717369'),farGreen=paint('concrete_precast','#717369');
const solar=paint('window_frame','#555f66',1),farSolar=paint('concrete_precast','#555f66');
const grey=paint('concrete_precast','#b6b6b6');

export const mainWest=xW+westRecess,mainEast=xE-eastHead,lowerEast=xE-eastRecess;
export const foundation=[[mainWest,zN],[lowerEast,zN],[lowerEast,zS],[mainWest,zS]];
// The published longitudinal section alternates a sloped half-bay and a
// high flat half-bay; seven drops/slopes follow the west flat end roof.
export function roofProfile(){
 const points=[[mainWest,top],[start,top]];
 for(let i=0;i<toothCount;i++){
  const a=start+i*pitch;
  points.push([a,valley],[a+slopeRun,top]);
  if(i<toothCount-1)points.push([a+pitch,top]);
 }
 points.push([xE,top]);
 return points;
}
export function roofSegments(){
 const pts=roofProfile();return pts.slice(0,-1).flatMap((a,i)=>{
  const b=pts[i+1];return b[0]-a[0]>.001?[{a:a[0],b:b[0],ya:a[1],yb:b[1]}]:[];
 });
}
export function roofHeight(x){
 const s=roofSegments().find(q=>x>=q.a&&x<=q.b);
 return s?s.ya+(s.yb-s.ya)*(x-s.a)/(s.b-s.a):top;
}
export const incisionY=z=>12.25+(z-zN)/(zS-zN)*3.65;

function mass(mesh,p){
 // Lower entrance physically recedes beneath the east office head. The
 // narrow roof lip caps the textile screen, but no continuous eaves surround the hall.
 const profile=[[mainWest,base],[lowerEast,base],[lowerEast,12.43],[mainEast,12.43],
  [mainEast,23.84],[xE,23.84],[xE,top],...roofProfile().slice(0,-1).reverse()];
 prismAlongD(mesh,F,p,profile,zN,zS);
 // West-end recessed delivery incision. Separate closed upper metal wedge
 // follows the slanted soffit; 1.5 cm joint prevents duplicate coplanar faces.
 const sections=[zN,zS].map(z=>[[mainWest-.015,z,incisionY(z)],[xW,z,incisionY(z)],
  [xW,z,top],[mainWest-.015,z,top]]);
 foldedVolume(mesh,F,sections,solidPaint(p));
}

// Closed triangular folded-prism skin with height varying along a roof slope.
// Negative x/z plan signed area gives outward-facing top from +Y.
function rib(mesh,f,u0,u1,low,high,far=false){
 const r=[[u0,.018],[(u0+u1)/2,.155],[u1,.018]];
 const bot=r.map(([u,d])=>[u,d,low(u)]),cap=r.map(([u,d])=>[u,d,high(u)]);
 const p=far?farSilver:foldBright,q=far?farGate:foldShade;
 face(mesh,f,p,cap);face(mesh,f,p,[...bot].reverse());
 for(let i=0;i<3;i++){let j=(i+1)%3;face(mesh,f,i===0?q:p,[bot[i],bot[j],cap[j],cap[i]]);}
}
function hallFolds(mesh,f,low,pitchM,far=false){
 // Each rib stops exactly before a roof drop: do not bridge the vertical
 // step with a sloped cap or invent a continuous roofline.
 for(const s of roofSegments()){
  const a=Math.max(s.a,mainWest+.08),b=Math.min(s.b,mainEast-.08);
  if(b-a<.16)continue;
  const n=Math.max(1,Math.round((b-a)/pitchM));
  for(let i=0;i<n;i++){
   const x0=a+(b-a)*i/n+.012,x1=a+(b-a)*(i+1)/n-.012;
   if(x1-x0<.08)continue;
   const us=[(x0-f.ox)/f.tx,(x1-f.ox)/f.tx].sort((a,b)=>a-b);
   const hi=u=>s.ya+(s.yb-s.ya)*(f.ox+f.tx*u-s.a)/(s.b-s.a)-.025;
   rib(mesh,f,us[0],us[1],()=>low,hi,far);
  }
 }
}
function windowRibbon(mesh,f,u0,u1,y0,y1,far,{pitch=2.7,horizontal=false}={}){
 const p=far?farGlass:glass;
 box(mesh,f,p,[u0,u1],[.028,.105],[y0,y1]);
 if(far)return;
 const n=Math.max(1,Math.round((u1-u0)/pitch));
 for(let k=0;k<=n;k++){
  const u=u0+(u1-u0)*k/n;
  box(mesh,f,darkFrame,[u-.035,u+.035],[.125,.19],[y0+.02,y1-.02]);
 }
 for(const y of [y0+.025,y1-.025,...(horizontal?[(y0+y1)/2]:[])])
  box(mesh,f,frame,[u0-.02,u1+.02],[.20,.24],[y-.025,y+.025]);
}
function northSouth(mesh,far){
 const south=makeFrame(mainWest,zS,0),north=makeFrame(mainEast,zN,Math.PI),length=mainEast-mainWest;
 // One continuous south ground ribbon, with physically thin mullions. Both
 // long facades are deliberately type-free: omit the original art lettering.
 windowRibbon(mesh,south,.17,lowerEast-mainWest-.18,8.35,12.43,far,{pitch:2.6});
 const u0=21.4,u1=length-9.2;
 windowRibbon(mesh,north,u0,u1,8.36,11.76,far,{pitch:2.6});
 windowRibbon(mesh,north,u0,u1,13.35,16.0,far,{pitch:2.6});
 if(!far){
  hallFolds(mesh,south,12.55,.65);
  hallFolds(mesh,north,16.12,.65);
  // Silver middle band, plus the blank aluminium at each north end.
  for(const [a,b,y0,y1] of [[u0,u1,11.87,13.24],[mainEast-lowerEast+.18,u0-.06,8.36,16.06],[u1+.06,length-.18,8.36,16.06]]){
   const n=Math.max(1,Math.round((b-a)/.65));
   for(let i=0;i<n;i++){
    const u=a+(b-a)*i/n+.012,v=a+(b-a)*(i+1)/n-.012;
    rib(mesh,north,u,v,()=>y0,()=>y1);
   }
  }
 }else{
  // At distance the material tint and shed silhouette carry the character.
  // Sparse broad folds on the short west face are retained in westEnd().
 }
}
function westEnd(mesh,far){
 const f=makeFrame(xW,zN,Math.PI/2),depth=zS-zN;
 const n=Math.round(depth/(far?3.5:.65));
 for(let i=0;i<n;i++){
  const a=depth*i/n+.025,b=depth*(i+1)/n-.025;
  rib(mesh,f,a,b,u=>incisionY(zN+u)+.09,()=>top-.035,far);
 }
 const recess=makeFrame(mainWest,zN,Math.PI/2),lo=8.32;
 // Closed delivery doors sit behind the slanted overhang, no west windows.
 const g=far?farGate:gate;
 const gateProfile=[[1.4,lo],[depth-1.4,lo],[depth-1.4,incisionY(zS-1.4)-.12],[1.4,incisionY(zN+1.4)-.12]];
 prismAlongD(mesh,recess,g,gateProfile,.022,.072);
 if(!far){
  for(let u=2.1;u<depth-1.7;u+=2.65){
   box(mesh,recess,frame,[u-.016,u+.016],[.076,.096],[lo+.1,incisionY(zN+u)-.21]);
  }
 }
}
export const sailCount=18;
function eastEnd(mesh,far){
 const upper=makeFrame(mainEast,zS,-Math.PI/2),depth=zS-zN;
 windowRibbon(mesh,upper,.30,depth-.30,12.62,23.65,far,{pitch:2.5,horizontal:true});
 const lo=12.70,hi=23.59,n=sailCount,p=far?farTextile:textile;
 // Fixed-angle white textile sails. Gaps reveal a dark glazing layer behind.
 // Thin closed planar panels are an exterior approximation of PTFE fabric;
 // no copied material image, lettering, or trademark graphics.
 for(let i=0;i<n;i++){
  const u0=.45+(depth-.9)*i/n,u1=.45+(depth-.9)*(i+1)/n-.24;
  const d0=.24,d1=.90;
  plate(mesh,upper,p,[[u0,d0],[u1,d1],[u1,d1+.055],[u0,d0+.055]],lo,hi);
  if(!far){
   for(const [u,d] of [[u0,d0],[u1,d1]])box(mesh,upper,frame,[u-.025,u+.025],[d+.067,d+.119],[lo-.03,hi+.03]);
   for(const y of [lo-.045,hi+.045])beam(mesh,upper,frame,[u0,d0+.095,y],[u1,d1+.095,y],.055,.052);
  }
 }
 const lobby=makeFrame(lowerEast,zS,-Math.PI/2);
 // Dark recessed glazing/entry with a deliberately blank northern sign field.
 windowRibbon(mesh,lobby,2.1,30.5,8.35,12.25,far,{pitch:2.45});
 if(!far){
  for(const u of [14.2,17.1])box(mesh,lobby,frame,[u-.035,u+.035],[.25,.31],[8.46,12.19]);
  for(const u of [15.52,15.78])box(mesh,lobby,frame,[u-.035,u+.035],[.32,.37],[9.63,10.30]);
 }
}
function roofDetails(mesh,far){
 // Existing aerial image shows long dark arrays on the flat west roof and
 // vegetated bands on the east head. Simple blocks only; module count and
 // installation details are not measured.
 const first=mainWest+.85,last=start-1.0,solarP=far?farSolar:solar;
 const n=7;
 for(let i=0;i<n;i++){
  const a=first+(last-first)*i/n,b=first+(last-first)*(i+1)/n-.24;
  for(const [z0,z1] of [[zN+1.4,-.40],[.40,zS-1.4]])box(mesh,F,solarP,[a,b],[z0,z1],[top+.025,top+.085]);
 }
 const begin=start+(toothCount-1)*pitch+slopeRun+1.1,end=xE-1.1,g=far?farGreen:roofGreen;
 for(let i=0;i<3;i++){
  const a=begin+(end-begin)*i/3,b=begin+(end-begin)*(i+1)/3-.55;
  box(mesh,F,g,[a,b],[zN+1.1,zS-1.1],[top+.018,top+.048]);
 }
}
export function generate(lod,{clay=false}={}){
 if(!['near','far'].includes(lod))throw Error('unknown LOD');
 const mesh=new MeshCollector(),far=lod==='far';
 mass(mesh,clay?grey:far?farSilver:silver);
 if(!clay){northSouth(mesh,far);westEnd(mesh,far);eastEnd(mesh,far);roofDetails(mesh,far);}
 return packToGlb('Research factory Pfaffenwaldring 19 '+lod,mesh.finalize());
}
