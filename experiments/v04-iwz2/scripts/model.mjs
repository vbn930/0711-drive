import {MeshCollector} from '../../../tools/building-kit/parts/mesh-builder.js';
import {box,beam,makeFrame,paint,face,plate,toXZ} from '../../../tools/building-kit/parts/frame.js';
import {SHARED_MATERIALS,hexToLinearRgb} from '../../../tools/building-kit/parts/shared-palette.js';
import {slabEdge} from '../../../tools/building-kit/parts/index.js';
import {packToGlb} from '../../../tools/building-kit/parts/glb-writer.js';
import {createIwzFacade,floorBands,ribbonBand} from '../../../tools/building-kit/parts/iwz-facade.js';
import {facadeSpans} from '../../v04-iwz1/scripts/model.mjs';
import {terrainAt} from '../../v04-iwz1/scripts/colliders.mjs';
import {turn} from '../../../tools/building-kit/lib/views.js';

// Seven footprint masses of Qc0B, local rotation aligned to the shared PWR 7/9 grid.
// Source roof planes simplified, heights in the existing game datum.
export const origin=[-148,0,-295],rotationDeg=-3.868,bottom=3.40,grade=6.0;
export const lod2Ids=['DEBW_5221000Qc0B','DEBW_5221000QyZu','DEBW_5221000QyMq'];
export const rectangles=[
 ['north core',-2.42,13.13,-36.66,-32.06,16.31],
 ['central spine',-3.0,12.85,-32.06,12.55,28.37],
 ['west wing',-31.75,-3.0,-3.20,12.55,24.37],
 ['west stair core',-37.68,-31.75,-2.36,12.03,27.43],
 ['east wing',12.85,34.45,-32.06,-16.21,24.37],
 ['east stair core',34.45,39.16,-31.21,-16.68,27.55],
 ['south stair core',-2.50,13.00,12.55,17.47,32.44]
];
// Halls retain the observed beveled main bodies and their short annex necks.
// 3cm gap at meeting wall prevents layered shared-plane triangles.
export const halls=[
 {id:'DEBW_5221000QyZu',top:14.20,ring:[[-18.28,-21.51],[-18.27,-17.85],[-13.77,-18.16],[-13.25,-12.61],[-15.95,-12.34],[-15.99,-3.23],[-24.64,-3.23],[-24.62,-7.65],[-31.95,-7.68],[-37.82,-13.35],[-37.69,-21.36],[-31.98,-27.28],[-23.96,-27.29]]},
 {id:'DEBW_5221000QyMq',top:14.66,ring:[[-33.04,34.15],[-33.22,19.77],[-28.22,15.07],[-28.17,12.58],[-15.92,12.58],[-15.94,17.15],[-8.84,24.18],[-8.79,34.26],[-15.83,41.46],[-25.85,41.31]]}
];
const F=makeFrame(0,0,0);
const wall=paint('concrete_precast','#a6a49e'),roof=paint('concrete_precast','#77746c'),grey=paint('concrete_precast','#b6b6b6');
const glass=paint('glass','#343a3b',.66),frame=paint('window_frame','#46494b'),slab=paint('concrete_precast','#b7b2a1'),farGlass=paint('far_windows','#454c49',.48),blind=paint('window_frame','#777c78',.25),darkRibbon=paint('concrete_precast','#65767a');
const {windowStrip,towerGlass,southernBalcony}=createIwzFacade({grade,glass,frame,blind,railColor:'#b9bdc0',pipeColor:'#b0b4b7'});
const coords=(a,b)=>[...new Set(rectangles.flatMap(r=>[r[a],r[b]]))].sort((a,b)=>a-b);
export function coreGrid(){
 const xs=coords(1,2),zs=coords(3,4),ys=[bottom,...new Set(rectangles.map(r=>r[5]))].sort((a,b)=>a-b);
 const nx=xs.length-1,nz=zs.length-1,H=new Float64Array(nx*nz);
 for(let j=0;j<nz;j++)for(let i=0;i<nx;i++){
  const x=(xs[i]+xs[i+1])/2,z=(zs[j]+zs[j+1])/2;
  for(const [,a,b,c,d,h] of rectangles)if(x>a&&x<b&&z>c&&z<d)H[j*nx+i]=Math.max(H[j*nx+i],h);
 }
 const height=(i,j)=>i>=0&&i<nx&&j>=0&&j<nz?H[j*nx+i]:0;
 return {xs,zs,ys,nx,nz,H,height};
}
const outwardFrame=s=>makeFrame(s.b[0],s.b[1],Math.atan2(s.a[1]-s.b[1],s.a[0]-s.b[0]));
export function classification(s){
 if(s.length<2.8||s.roof-s.base<3)return 'plain';
 // Tower ends only; side shoulders and step walls retain plain concrete.
 if(s.roof===27.43||s.roof===27.55)return s.axis===1&&s.length>8?'tower':'plain';
 if(s.roof===32.44)return s.axis===0&&s.length>9?'tower':'plain';
 if(s.roof===16.31)return s.axis===0&&s.length>8?'tower':'plain';
 return s.length>=7&&s.roof>=24?'ribbon':'plain';
}
export const levels=s=>classification(s)==='ribbon'?floorBands(s,grade,4):[];
const hasHall=s=>s.axis===0&&(Math.abs(s.line+3.20)<.001||Math.abs(s.line-12.55)<.001)&&Math.min(s.a[0],s.b[0])< -3.1;
export const bands=s=>levels(s).map(([a,b])=>ribbonBand(a,b)).filter(([lo,hi])=>lo>s.base&&hi<s.roof&&(!hasHall(s)||lo>14.68));
// P1 central fascia front heights / adjacent front-edge pitches at native
// resolution: 35/257, 42/315, 55/393 = .136, .133, .140. On a
// 4.5925m model wing storey this is .61-.64m. The visible underside
// depth is perspective-dependent (~.65-1.29m); keep the long return
// close to the existing 1.24m, at 1.30m. These are photo proportions,
// not surveyed slab dimensions. No structural footprint is moved.
export const beltParams={thickness:.62,longDepth:1.30,shortDepth:1.12};
export function observedMetal(s){
 // P2 shows a deep southeast court: central spine east face (tall south
 // stair core on the left of the photo), east wing south face (east
 // stair core on its right). P1/P3 confirm the hardware motif, not
 // another precise cardinal elevation. North/west and occluded spans
 // remain plain, rather than inventing further pipe/rail positions.
 return s.base===bottom&&((s.axis===0&&s.line===-16.21&&s.roof===24.37)||
                         (s.axis===1&&s.line===12.85&&s.roof===28.37));
}
const spanMargin=s=>Math.min(.40,s.length*.07);
function belt(mesh,s,f,top){
 const margin=spanMargin(s);
 slabEdge(mesh,f,{u0:margin,u1:s.length-margin,d0:.02,d1:s.length>=10?beltParams.longDepth:beltParams.shortDepth,top,thickness:beltParams.thickness,paint:slab});
}
function roofBelt(mesh,s,f){
 if(s.roof-s.base>4)belt(mesh,s,f,s.roof-.02);
}
const q=v=>Math.round(Math.max(0,Math.min(1,v))*255)/255;
export const materialMean=(p)=>hexToLinearRgb(SHARED_MATERIALS[p.material].meanColour).map((v,i)=>v*q(p.color[i]));
function samplePaint(material,mean,alpha=1){
 const base=hexToLinearRgb(SHARED_MATERIALS[material].meanColour);
 return {material,color:[...mean.map((v,i)=>Math.min(1,v/base[i])),alpha]};
}
// Analytic visible-area mean of the same window/blind/frame rectangles
// emitted by the *unchanged* shared near helper, including wall gaps.
// Partition rectangles on their edges (no arbitrary pixel sampling);
// for each cell choose the outermost component, as seen normal to the
// wall. The far non-emissive precast strip matches effective linear
// mean albedo as input, then use measured material response correction
// for the existing lighting/texture shader. No new emitting surface.
function areaMean(draw,u0,u1,y0,y1){
 const rectangles=[];
 const collector={addWallBox(material,ox,oz,tx,tz,nx,nz,a,b,d0,d1,c,d,color){
   const x0=Math.max(a,u0),x1=Math.min(b,u1),z0=Math.max(c,y0),z1=Math.min(d,y1);
   if(x1>x0&&z1>z0)rectangles.push({x0,x1,z0,z1,depth:d1,mean:materialMean({material,color})});
 }};
 draw(collector);
 const xs=[...new Set([u0,u1,...rectangles.flatMap(r=>[r.x0,r.x1])])].sort((a,b)=>a-b);
 const ys=[...new Set([y0,y1,...rectangles.flatMap(r=>[r.z0,r.z1])])].sort((a,b)=>a-b);
 const sum=[0,0,0],total=(u1-u0)*(y1-y0),base=materialMean(wall);
 for(let i=0;i<xs.length-1;i++)for(let j=0;j<ys.length-1;j++){
  const x=(xs[i]+xs[i+1])/2,y=(ys[j]+ys[j+1])/2,area=(xs[i+1]-xs[i])*(ys[j+1]-ys[j]);
  const r=rectangles.filter(r=>x>r.x0&&x<r.x1&&y>r.z0&&y<r.z1).sort((a,b)=>b.depth-a.depth)[0];
  const rgb=r?.mean??base;for(let k=0;k<3;k++)sum[k]+=rgb[k]*area/total;
 }
 return sum;
}
export function facadeSide(s){
 const f=outwardFrame(s);
 return Math.abs(f.nz)>Math.abs(f.nx)?(f.nz>0?'south':'north'):(f.nx>0?'east':'west');
}
// Daylight response correction derived from matched same-camera SwiftShader
// previews using the actual game shared materials. Concrete and glass have
// different environment/specular response (equal texture-mean albedo alone
// made the far bands nearly black). Initial fit ratios are in linear display RGB, then interpolated
// by side between two measured render levels to match actual representative window regions. Keep correction
// here in IWZ II only; no shared default/material changes.
const ribbonResponse={north:[1.87,1.97,2.09],south:[1.85,1.93,2.00],east:[1.66,1.76,1.88],west:[2.05,2.15,2.28]};
const towerResponse={north:[.32,.40,.36],south:[.60,.73,.79],east:[.51,.64,.69],west:[.74,.86,.92]};
const correct=(mean,table,s)=>mean.map((v,i)=>v*table[facadeSide(s)][i]);
export function ribbonPalette(s,lo,hi){
 const margin=spanMargin(s),f=outwardFrame(s);
 const near=areaMean(m=>windowStrip(m,f,margin,s.length-margin,lo,hi,{pitch:2.55,blinds:true,slatted:true}),0,s.length,lo,hi);
 return {near,far:samplePaint('concrete_precast',correct(near,ribbonResponse,s)),before:materialMean(darkRibbon)};
}
export function towerPalette(s){
 const f=outwardFrame(s),width=s.length*.26,u=(s.length-width)/2,y0=Math.max(grade+.3,s.base+.15),y1=s.roof-1.6;
 const near=areaMean(m=>towerGlass(m,s,f),u,u+width,y0,y1);
 return {near,far:samplePaint('far_windows',correct(near,towerResponse,s),farGlass.color[3]),before:materialMean(farGlass),u,width,y0,y1};
}
function observedPipes(mesh,f,s,y0,y1){
 const p=paint('metal_panel','#b0b4b7'),front=1.33;
 // P1 shows paired silver rods near the end and in the central field.
 // P2 corroborates pairs; approximate count/positions, not a survey.
 const n=Math.max(3,Math.round((s.length-1.8)/6.7)+1);
 for(let k=0;k<n;k++){
  const u=.9+(s.length-1.8)*k/(n-1);
  for(const off of [-.11,.11]){
   beam(mesh,f,p,[u+off,front,y0],[u+off,front,y1],.046);
   beam(mesh,f,p,[u+off,front,y0+.11],[u+off,.8,y0-.34],.034);
  }
 }
}

function core(mesh,clay,far){
 const g=coreGrid(),{xs,zs,ys,nx,nz,height}=g,faces=[];
 for(let iz=0;iz<nz;iz++)for(let ix=0;ix<nx;ix++){
  const h=height(ix,iz);if(!h)continue;
  const x0=xs[ix],x1=xs[ix+1],z0=zs[iz],z1=zs[iz+1];
  face(mesh,F,clay?grey:roof,[[x0,z0,h],[x0,z1,h],[x1,z1,h],[x1,z0,h]]);
  face(mesh,F,clay?grey:wall,[[x0,z0,bottom],[x1,z0,bottom],[x1,z1,bottom],[x0,z1,bottom]]);
  for(const [a,b,k,l] of [[[x0,z0],[x1,z0],ix,iz-1],[[x1,z0],[x1,z1],ix+1,iz],[[x1,z1],[x0,z1],ix,iz+1],[[x0,z1],[x0,z0],ix-1,iz]]){
   const other=height(k,l)||bottom;if(other>=h)continue;
   const cuts=[other,...ys.filter(y=>y>other&&y<h),h];
   if(!far||clay)for(let q=0;q<cuts.length-1;q++)face(mesh,F,clay?grey:wall,[[a[0],a[1],cuts[q]],[a[0],a[1],cuts[q+1]],[b[0],b[1],cuts[q+1]],[b[0],b[1],cuts[q]]]);
   faces.push({a,b,base:other,roof:h});
  }
 }
 if(far&&!clay)farWalls(mesh,faces,g);
 return facadeSpans(faces);
}
export const visualSpans=()=>core(new MeshCollector(),false,false);
function nearFacade(mesh,spans){
 for(const s of spans){
  const kind=classification(s),f=outwardFrame(s);
  if(kind==='tower'){towerGlass(mesh,s,f);continue;}
  if(kind!=='ribbon')continue;
  const margin=spanMargin(s);
  const metal=observedMetal(s);
  const facadeBands=bands(s);
  // Photo-derived horizontal rhythm; detailed window pitch/blinds are estimates.
  for(const [a,b] of levels(s)){
   const [lo,hi]=ribbonBand(a,b);
   if(!facadeBands.some(p=>p[0]===lo&&p[1]===hi))continue;
   windowStrip(mesh,f,margin,s.length-margin,lo,hi,{pitch:2.55,blinds:true,slatted:true});
   if(a>grade+.1){belt(mesh,s,f,a+.18);if(metal)southernBalcony(mesh,f,s.length,a,margin);}
  }
  roofBelt(mesh,s,f);
  if(metal && facadeBands.length){
   // Keep the rods and their angled feet at least 2.5 m above the sloped terrain
   // along the whole facade, not at the constant grade datum.
   let ground=-Infinity;
   for(let u=0;u<=s.length;u+=.25)for(let d=.65;d<=1.45;d+=.1){
    const [x,z]=toXZ(f,u,d),[wx,,wz]=turn([x,0,z],rotationDeg),h=terrainAt(wx+origin[0],wz+origin[2]);
    if(Number.isFinite(h))ground=Math.max(ground,h);
   }
   const y0=Math.max(grade+2,facadeBands[0][0],ground+2.5+.34+.05);
   observedPipes(mesh,f,s,y0,s.roof-.5);
  }
 }
 // The documented east automatic glass entry; location along east wing estimated.
 // Outer east stair side, offset from the central glazed strip.
 const east=makeFrame(39.16,-16.68,-Math.PI/2);
 box(mesh,east,glass,[1.45,4.35],[.13,.19],[6.35,9.20]);
 box(mesh,east,frame,[2.86,2.93],[.20,.26],[6.38,9.18]);
 for(const u of [1.38,4.34])box(mesh,east,frame,[u,u+.07],[.20,.28],[6.32,9.25]);
 // Lower south café entry on the southern core: no internal walkable space.
 const south=makeFrame(-2.50,17.47,0);
 box(mesh,south,glass,[1.3,4.6],[.14,.20],[5.00,7.70]);
 box(mesh,south,frame,[2.91,2.98],[.21,.27],[5.04,7.66]);
}
function farWalls(mesh,faces,g){
 const spans=facadeSpans(faces),pointKey=p=>p.join(','),endpointCuts=new Map();
 for(const s of spans){
  const f=outwardFrame(s);
  s.bands=bands(s);s.cuts=[s.base,...s.bands.flat(),s.roof].sort((a,b)=>a-b);
  if(classification(s)==='tower'){
   const {far,u,width,y0,y1}=towerPalette(s);
   if(y1-y0>.5)box(mesh,f,far,[u,u+width],[.016,.055],[y0,y1]);
  }
  if(classification(s)==='ribbon'){
   for(const [a,b] of levels(s)){
    const [lo,hi]=ribbonBand(a,b);
    if(a>grade+.1&&s.bands.some(p=>p[0]===lo&&p[1]===hi))belt(mesh,s,f,a+.18);
   }
   roofBelt(mesh,s,f);
  }
  for(const p of [s.a,s.b]){
   const k=pointKey(p);if(!endpointCuts.has(k))endpointCuts.set(k,new Set());
   for(const y of s.cuts)endpointCuts.get(k).add(y);
  }
 }
 for(const s of spans){
  const cuts=s.cuts,axis=s.axis,grid=axis===0?g.xs:g.zs;
  const t0=s.a[axis],t1=s.b[axis],between=(v,a,b)=>v>Math.min(a,b)+1e-8&&v<Math.max(a,b)-1e-8;
  const cells=grid.filter(v=>between(v,t0,t1)).sort((a,b)=>(a-b)*Math.sign(t1-t0));
  const xy=t=>axis===0?[t,s.line]:[s.line,t];
  const side=(p,a,b)=>[...(endpointCuts.get(pointKey(p))??[])].filter(y=>between(y,a,b)).sort((x,y)=>(x-y)*Math.sign(b-a));
  for(let i=0;i<cuts.length-1;i++){
   const low=cuts[i],high=cuts[i+1];if(high-low<1e-8)continue;
   const band=s.bands.find(([a,b])=>(low+high)/2>a&&(low+high)/2<b);
   const shade=band?ribbonPalette(s,...band).far:wall;
   const A=s.a,B=s.b,corner=(p,y)=>[p[0],p[1],y];
   const loop=[corner(A,low),...side(A,low,high).map(y=>corner(A,y)),corner(A,high),...(i===cuts.length-2?cells.map(t=>corner(xy(t),high)):[]),corner(B,high),...side(B,high,low).map(y=>corner(B,y)),corner(B,low),...(i===0?[...cells].reverse().map(t=>corner(xy(t),low)):[])];
   if(loop.length===4)face(mesh,F,shade,loop);
   else {const center=[(A[0]+B[0])/2,(A[1]+B[1])/2,(low+high)/2];for(let k=0;k<loop.length;k++)face(mesh,F,shade,[center,loop[k],loop[(k+1)%loop.length]]);}
  }
 }
}
function lectureHall(mesh,hall,clay,far){
 if(clay||far){plate(mesh,F,clay?grey:wall,hall.ring,bottom,hall.top,clay?grey:roof);return;}
 // Two slightly differently tinted precast seams. Single structural prism with
 // a narrow band of separate attached solids rather than double surfaces.
 plate(mesh,F,wall,hall.ring,bottom,hall.top,roof);
 const seam=paint('concrete_precast','#8b8b83');
 for(let i=0;i<hall.ring.length;i++){
  const a=hall.ring[i],b=hall.ring[(i+1)%hall.ring.length],len=Math.hypot(a[0]-b[0],a[1]-b[1]);
  if(len<.6||Math.abs(a[1]-b[1])<.001&&(Math.abs(a[1]+3.23)<.01||Math.abs(a[1]-12.58)<.01))continue;
  // ring is CCW in x/z (check before choosing outward direction).
  const area=hall.ring.reduce((v,p,k)=>{const q=hall.ring[(k+1)%hall.ring.length];return v+p[0]*q[1]-q[0]*p[1]},0);
  const f=area>0?makeFrame(b[0],b[1],Math.atan2(a[1]-b[1],a[0]-b[0])):makeFrame(a[0],a[1],Math.atan2(b[1]-a[1],b[0]-a[0]));
  box(mesh,f,seam,[.08,len-.08],[.018,.032],[hall.top-3.15,hall.top-3.09]);
 }
}
export function generate(lod,{clay=false}={}){
 const mesh=new MeshCollector(),far=lod==='far',spans=core(mesh,clay,far);
 for(const hall of halls)lectureHall(mesh,hall,clay,far);
 if(!clay&&!far)nearFacade(mesh,spans);
 return packToGlb('IWZ II '+lod,mesh.finalize());
}
