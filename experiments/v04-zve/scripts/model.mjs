import {MeshCollector,triangulatePolygonXZ,signedAreaXZ} from '../../../tools/building-kit/parts/mesh-builder.js';
import {box,beam,face,makeFrame,paint,plate,prismAlongD,prismAlongU} from '../../../tools/building-kit/parts/frame.js';

import {packToGlb} from '../../../tools/building-kit/parts/glb-writer.js';
import {lod2Surfaces,terrainAt} from '../../../tools/building-kit/lib/lod2.mjs';

export const lod2Id='DEBW_52230000Bkv',origin=[-932,0,420],rotationDeg=0,bottom=-1.35;
const source=lod2Surfaces([lod2Id]);
const local=p=>[+(p[0]-origin[0]).toFixed(4),p[1],+(p[2]-origin[2]).toFixed(4)];
const sourceRoofs=source.filter(s=>s.kind==='roof').map(s=>s.rings[0].map(local));
if(sourceRoofs.length!==2)throw Error('ZVE source changed');
export const groundAt=(x,z)=>terrainAt(x+origin[0],z+origin[2]);
export const foundation=source.find(s=>s.kind==='ground').rings[0].map(local).map(([x,,z])=>[x,z]);
const plan=p=>[p[0],p[2]],dist=(a,b)=>Math.hypot(a[0]-b[0],a[2]-b[2]);
const key=p=>plan(p).join(',');
const F=makeFrame(0,0);
// Keep seam endpoints, curvature, and any abrupt height changes. Tolerance
// is a plan chord error, not a replacement footprint or inferred survey.
function simplify(points,tol=.13,vertical=.35){
 if(points.length<=2)return points;
 const a=points[0],b=points.at(-1),dx=b[0]-a[0],dz=b[2]-a[2],d=dx*dx+dz*dz;
 let worst=1,at=-1;
 for(let i=1;i<points.length-1;i++){
  const p=points[i],t=d?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[2]-a[2])*dz)/d)):0;
  const error=Math.max(Math.hypot(p[0]-a[0]-t*dx,p[2]-a[2]-t*dz)/tol,Math.abs(p[1]-a[1]-t*(b[1]-a[1]))/vertical);
  if(error>worst){worst=error;at=i;}
 }
 return at<0?[a,b]:[...simplify(points.slice(0,at+1),tol,vertical).slice(0,-1),...simplify(points.slice(at),tol,vertical)];
}
const mainRaw=sourceRoofs[0];
// The two LoD2 roof surfaces share the diagonal chord. Preserve the high
// crest and outline while making the main's visible cap a broad folded roof.
const first=mainRaw[0],last=mainRaw.at(-1),wingRaw=sourceRoofs[1];
const j=wingRaw.findIndex(p=>key(p)===key(first));
if(j<0||key(wingRaw[j+1])!==key(last))throw Error('shared roof chord changed');
const outerWing=[...wingRaw.slice(j+1),...wingRaw.slice(0,j+1)];
export const main=simplify(mainRaw,.13,.35);
const wingOutline=simplify(outerWing,.12,.25);
const seamA=wingOutline[0],seamB=wingOutline.at(-1),seamL=dist(seamA,seamB);
const distance=p=>((p[0]-seamA[0])*(seamA[2]-seamB[2])+(p[2]-seamA[2])*(seamB[0]-seamA[0]))/seamL;
export const wingPlateau=9.1,joinDistance=11.2;
const profile=[[0,21.99],[4.3,17.1],[6.5,17.1],[joinDistance,wingPlateau]];
const wingHeight=p=>{
 const d=Math.max(0,distance(p));
 for(let k=1;k<profile.length;k++)if(d<=profile[k][0]){
  const [a,y]=profile[k-1],[b,z]=profile[k];return y+(z-y)*(d-a)/(b-a);
 }
 return wingPlateau;
};
// The published form has a higher flat middle tier and a low flat wing.
// Split each outer edge at these fold lines, with shared cap boundaries.
export const wing=wingOutline.flatMap((p,i)=>{
 const next=wingOutline[i+1],a=distance(p),b=next?distance(next):a;
 const v=[p[0],wingHeight(p),p[2]],cuts=profile.slice(1).filter(([d])=>(a-d)*(b-d)<0).map(([d,y])=>({t:(d-a)/(b-a),y})).sort((a,b)=>a.t-b.t);
 return [v,...cuts.map(({t,y})=>[p[0]+(next[0]-p[0])*t,y,p[2]+(next[2]-p[2])*t])];
});
const wingCaps=[...profile.slice(1).map(([d],i)=>wing.filter(p=>distance(p)>=profile[i][0]-1e-6&&distance(p)<=d+1e-6)),wing.filter(p=>distance(p)>=joinDistance-1e-6)];
export const rows=[[2.45,4.70],[6.35,8.48],[10.23,12.38],[14.12,16.33]];
export const wingRows=[[2.42,4.45],[5.72,7.88]];
const white=paint('window_frame','#e6e7e4',0),whiteFar=paint('concrete_precast','#e6e7e4');
const dark=paint('glass','#536b75',.20),darkFar=paint('far_windows','#536b75',.20);
const metal=paint('metal_panel','#a6a9a7'),trim=paint('window_frame','#9ca3a2',0);
const concrete=paint('concrete_precast','#a5a39b'),grey=paint('concrete_precast','#b6b6b6');
const accents=['#57a8bb','#a6a9a7','#c3a45e'];
const colorAt=(row,edge,k)=>accents[((row*7+edge*3+k*5)%11<4?0:(row+edge+k)%3)];
const nearAccent=(row,i,k)=>paint('window_frame',colorAt(row,i,k),0);
const farAccent=(row,i,k)=>paint('concrete_precast',colorAt(row,i,k));
const mainRoof=main,wingRoof=wing; // exact source-aligned folded upper envelope; not a claim of roof survey.
const ring=[...mainRoof,...wingRoof.slice(1,-1)];
if(signedAreaXZ(ring.map(plan))>=0)throw Error('ring orientation changed');

function cap(mesh,p,poly,up,height){
 const t=triangulatePolygonXZ(poly.map(plan)),ys=new Map(poly.map(v=>[key(v),height(v)]));
 for(let i=0;i<t.indices.length;i+=3){
  let q=t.indices.slice(i,i+3).map(k=>{const [x,z]=t.vertices[k];return [x,z,ys.get([x,z].join(','))];});
  if(!up)q.reverse();face(mesh,F,p,q);
 }
}
function core(mesh,p){
 cap(mesh,p,ring,false,()=>bottom);
 // A flat central roof under the sloped peripheral cap matches the
 // architectural mass more closely than extending the LoD2 plane across it.
 const cx=mainRoof.reduce((a,b)=>a+b[0],0)/mainRoof.length,cz=mainRoof.reduce((a,b)=>a+b[2],0)/mainRoof.length;
 const inner=mainRoof.map(([x,y,z])=>[cx+(x-cx)*.58,20.1,cz+(z-cz)*.58]);
 for(let i=0;i<mainRoof.length;i++){
  const j=(i+1)%mainRoof.length,a=mainRoof[i],b=mainRoof[j],c=inner[j],d=inner[i];
  const q=[a,b,c,d].map(([x,y,z])=>[x,z,y]);
  face(mesh,F,p,q.slice(0,3));face(mesh,F,p,[q[0],q[2],q[3]]);
 }
 cap(mesh,p,inner,true,v=>v[1]);
 for(const r of wingCaps)cap(mesh,p,r,true,v=>v[1]);
 for(let i=0;i<ring.length;i++){
  const a=ring[i],b=ring[(i+1)%ring.length];
  face(mesh,F,p,[[a[0],a[2],bottom],[b[0],b[2],bottom],[b[0],b[2],b[1]],[a[0],a[2],a[1]]]);
 }
}
function edge(a,b){
 return {f:makeFrame(a[0],a[2],Math.atan2(b[2]-a[2],b[0]-a[0])),L:dist(a,b)};
}
function plinth(mesh){
 // Exterior retaining strip follows local grade, clipping its foot below
 // terrain. Mitered continuously around the perimeter; no invented mound mesh.
 const line=[...ring.map(plan),plan(ring[0])],tops=[...ring,ring[0]].map(v=>Math.max(1.05,groundAt(v[0],v[2])+.32));
 for(let i=0;i<ring.length;i++){
  const a=ring[i],b=ring[(i+1)%ring.length],{f,L}=edge(a,b);
  if(L<.10)continue;
  const end=.035;
  prismAlongD(mesh,f,concrete,[[end,bottom+.025],[L-end,bottom+.025],[L-end,Math.min(b[1]-.12,tops[i+1])],[end,Math.min(a[1]-.12,tops[i])]],.012,.075);
 }
}
// Panels are shallow closed sawtooth wedges; coloured side returns alternate
// within every floor, not globally across a storey. White slabs project past
// the tilted panes and retain the curved ribbon silhouette.
function mainFacade(mesh,far){
 for(let i=0;i<main.length-1;i++){
  const a=main[i],b=main[i+1],{f,L}=edge(a,b);
  const ge= Math.max(groundAt(a[0],a[2]),groundAt(b[0],b[2]));
  for(let r=0;r<rows.length;r++){
   const [lo,hi]=rows[r];const low=Math.max(lo,ge+.66);
   if(hi-low<.26||L<.17)continue;
   const gap=.035;
   if(far){
    // One closed glass band per curved segment; a coloured return on longer
    // modules keeps the characteristic mixed palette at distant LOD.
    box(mesh,f,darkFar,[gap,L-gap],[.018,.067],[low,hi]);
    if(L>2.7&&((i+r)%3===0))box(mesh,f,farAccent(r,i,0),[L*.72,L-gap],[.08,.12],[low,hi]);
    continue;
   }
   const n=Math.max(1,Math.round(L/1.48));
   for(let k=0;k<n;k++){
    const u=L*k/n+gap,v=L*(k+1)/n-gap;if(v-u<.085)continue;
    const lead=.038,tip=.28;
    plate(mesh,f,dark,[[u,lead],[v,tip],[v,tip+.045],[u,lead+.045]],low,hi);
    // Inclined deep vertical panel ending at the next pane; deliberately
    // leave a joint so closed solids never have duplicate coincident faces.
    if(v-u>.22)box(mesh,f,nearAccent(r,i,k),[v-Math.min(.25,(v-u)*.25),v-.012],[tip+.055,.54],[low+.018,hi-.018]);
    box(mesh,f,trim,[u-.018,u+.021],[lead+.06,lead+.12],[low+.025,hi-.025]);
   }
   for(const y of [low-.16,hi+.15])box(mesh,f,white,[gap,L-gap],[.012,.61],[y-.09,y+.09]);
  }
 }
}
function wingFacade(mesh,far){
 for(let i=0;i<wing.length-1;i++){
  const a=wing[i],b=wing[i+1],{f,L}=edge(a,b);
  if(L<.14)continue;
  const ymin=Math.max(groundAt(a[0],a[2]),groundAt(b[0],b[2]))+.55;
  const capY=Math.min(a[1],b[1])-.35;
  const tall=entrance&&a===entrance.a;
  const entryY=tall?entrance.landing:ymin;
  const list=tall?[[entryY,Math.min(capY,entryY+4.5)]]:wingRows;
  for(let r=0;r<list.length;r++){
   const lo=tall?entryY:Math.max(ymin,list[r][0]),hi=Math.min(capY,list[r][1]);
   if(hi-lo<.25)continue;
   const gap=.04;
   if(far){box(mesh,f,darkFar,[gap,L-gap],[.015,.075],[lo,hi]);continue;}
   const n=Math.max(1,Math.round(L/1.45));
   for(let k=0;k<n;k++){
    const u=L*k/n+gap,v=L*(k+1)/n-gap;if(v-u<.08)continue;
    box(mesh,f,dark,[u,v],[.016,.082],[lo,hi]);
    if(v-u>.25)box(mesh,f,trim,[u-.023,u+.016],[.11,.16],[lo+.025,hi-.025]);
   }
   if(L>.28)box(mesh,f,white,[.14,L-.14],[.10,.38],[hi+.025,hi+.24]);
  }
  if(tall&&capY>entryY+2.8){
   // Folded white diagonal shell alongside recessed foyer glazing.
   const h=Math.min(capY,entryY+4.5),w=Math.min(1.1,L*.17);
   prismAlongD(mesh,f,far?whiteFar:white,[[L*.49,entryY+.08],[L*.49+w,entryY+.08],[L-.06,h],[L-w-.06,h]],.22,.58);
   if(!far)box(mesh,f,white,[.10,L-.10],[.10,1.12],[h+.25,h+.46]);
  }
 }
}
// The central indentation, not the outer east end, is the estimated
// entrance zone (confirmed form in the federal building photo, not surveyed).
export const entrance=wing.slice(0,-1).map((a,i)=>({a,b:wing[i+1],...edge(a,wing[i+1])})).filter(q=>q.f.nx>.65&&q.L>5).sort((a,b)=>Math.hypot((a.a[0]+a.b[0])/2-13,(a.a[2]+a.b[2])/2-5)-Math.hypot((b.a[0]+b.b[0])/2-13,(b.a[2]+b.b[2])/2-5))[0];
entrance.u=entrance.L*.31;
const entryAt=d=>[entrance.f.ox+entrance.f.tx*entrance.u+entrance.f.nx*d,entrance.f.oz+entrance.f.tz*entrance.u+entrance.f.nz*d];
entrance.landing=groundAt(...entryAt(.3))+.42;
function approach(mesh){
 const {f,u,landing}=entrance,start=groundAt(...entryAt(4.5))+.035;
 // Recessed, curved revolving-door envelope. This is exterior geometry,
 // not an operable door or a reconstructed interior.
 const r=.94,doorH=2.85,arc=Array.from({length:11},(_,k)=>[u-r*Math.cos(k*Math.PI/10),.12+r*Math.sin(k*Math.PI/10)]);
 plate(mesh,f,dark,arc,landing+.015,landing+doorH);
 plate(mesh,f,trim,arc.map(([x,d])=>[u+(x-u)*1.025,.12+(d-.12)*1.025]),landing+doorH+.015,landing+doorH+.105);
 for(let i=1;i<arc.length-1;i++){
  const [a,d]=arc[i];beam(mesh,f,trim,[a,d+.027,landing+.03],[a,d+.027,landing+doorH-.02],.047);
 }
 // Continuous covered landing reaches the glass cylinder; ramp begins on
 // an adjacent connected strip in the indentation and ends at local terrain.
 box(mesh,f,concrete,[u-1.10,u+1.10],[.001,1.48],[landing-.13,landing]);
 prismAlongU(mesh,f,concrete,[[1.48,landing-.13],[1.48,landing],[4.5,start],[4.5,start-.13]],u-.95,u+.95);
 for(let i=0;i<3;i++){const a=1.48+i*.34,h=landing+(start-landing)*(i+1)/3;box(mesh,f,concrete,[u+1.15,u+2.55],[a,a+.32],[h-.10,h]);}
 box(mesh,f,concrete,[u+1.13,u+2.56],[.72,1.48],[landing-.125,landing]);
 for(const side of [-1.03,1.03]){
  const a=[u+side,1.40,landing+.93],b=[u+side,4.48,start+.93];
  beam(mesh,f,metal,a,b,.035);
  for(const [d,h] of [[1.50,landing],[3.00,(landing+start)/2],[4.47,start]])beam(mesh,f,metal,[u+side,d,h],[u+side,d,h+.91],.044);
 }
}
function louvers(mesh,far){
 // Dark triangular louver panel inset visually behind white folded flanks
 // of the middle-height mass. Exact louver number and depth are estimates.
 const i=wing.findIndex((a,k)=>k<wing.length-1&&a[1]>16&&a[1]<18&&wing[k+1][1]<10&&a[2]>0);
 if(i<0)return;
 const a=wing[i],b=wing[i+1],{f,L}=edge(a,b),y=10.05,high=a[1]-.35,tip=L*(a[1]-y)/(a[1]-b[1])-.15;
 const p=far?darkFar:dark;
 prismAlongD(mesh,f,p,[[.16,y],[tip,y],[.16,high]],.015,.095);
 if(!far)for(let h=y+.27;h<high-.10;h+=.46){
  const u=tip+( .16-tip)*(h-y)/(high-y);
  if(u>.39)box(mesh,f,metal,[.20,u-.06],[.12,.24],[h,h+.06]);
 }
}
export function generate(lod,{clay=false}={}){
 if(!['near','far'].includes(lod))throw Error('unknown LOD');
 const mesh=new MeshCollector(),far=lod==='far';
 core(mesh,clay?grey:far?whiteFar:white);
 if(!clay){if(!far)plinth(mesh);mainFacade(mesh,far);wingFacade(mesh,far);louvers(mesh,far);if(!far)approach(mesh);}
 return packToGlb('Virtual engineering research building '+lod,mesh.finalize());
}
