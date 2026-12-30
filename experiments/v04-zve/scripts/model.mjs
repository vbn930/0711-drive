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
// The LoD2 has one continuous sloping proxy on the east. Photos show
// three distinct volumes, so use the source perimeter only, then build
// a tall rounded tower, a genuine open-roof gap, and a separate middle block
// on a flat low wing. All dimensions other than the source outline are estimates.
export const wingPlateau=9.1,middleTop=17.1,towerTop=21.99;
export const towerEnd=2.15,middleStart=6.0,middleEnd=9.75;
export const wing=wingOutline.map(p=>[p[0],wingPlateau,p[2]]);
const round=p=>p.map(x=>+x.toFixed(5));
function crossAt(d){
 const out=[];
 for(let i=0;i<wing.length-1;i++){
  const a=wing[i],b=wing[i+1],da=distance(a),db=distance(b);
  if((d-da)*(d-db)<0){const t=(d-da)/(db-da);out.push(round([a[0]+(b[0]-a[0])*t,wingPlateau,a[2]+(b[2]-a[2])*t]));}
 }
 if(out.length!==2)throw Error('ZVE partition no longer intersects two sides');
 return out;
}
const [southTower,northTower]=crossAt(towerEnd),[southMiddleA,northMiddleA]=crossAt(middleStart),[southMiddleB,northMiddleB]=crossAt(middleEnd);
const outward=[(seamA[2]-seamB[2])/seamL,(seamB[0]-seamA[0])/seamL];
// Rounded east end: follow a convex arc beyond the chord, almost vertical
// sides from the low roof to the upper parapet. The arc is wholly within
// the source polygon, no continuous shed roof down to the wing.
// Cubic east arc joins the observed source perimeter tangents, without
// a 90° corner at the south tower end. Sampled closed polygon (not a curve texture).
const tangent=(a,b)=>{const l=dist(a,b);return [(b[0]-a[0])/l,(b[2]-a[2])/l];};
const st=tangent(main.at(-2),last),nt=tangent(main[1],first);
const cp1=[last[0]+st[0]*5.6,last[2]+st[1]*5.6],cp2=[first[0]+nt[0]*5.6,first[2]+nt[1]*5.6];
const eastArc=[.025,.075,.19,.32,.5,.68,.81,.925,.975].map(t=>{
 const q=1-t;
 return round([q**3*last[0]+3*q*q*t*cp1[0]+3*q*t*t*cp2[0]+t**3*first[0],towerTop,q**3*last[2]+3*q*q*t*cp1[1]+3*q*t*t*cp2[1]+t**3*first[2]]);
});
const towerOutline=[...main,...eastArc];
const middleOutline=[southMiddleA,southMiddleB,northMiddleB,...wing.filter(p=>distance(p)>middleStart&&distance(p)<middleEnd&&p[2]<0),northMiddleA].map(([x,,z])=>[x,middleTop,z]);
// The high and middle components overlap the low shell by 0.13m, but their
// outward walls are slightly inset so no coplanar exterior wall seam. Their
// closed bottoms are fully buried inside the low body.
const inset=(poly,amount)=>{
 const cx=poly.reduce((n,p)=>n+p[0],0)/poly.length,cz=poly.reduce((n,p)=>n+p[2],0)/poly.length;
 return poly.map(([x,y,z])=>{const d=Math.hypot(x-cx,z-cz);return round([x+(cx-x)*amount/d,y,z+(cz-z)*amount/d]);});
};
const seamAxis=[(seamB[0]-seamA[0])/seamL,(seamB[2]-seamA[2])/seamL];
const shortMiddle=middleOutline.map(([x,y,z])=>{
 const along=(x-southMiddleA[0])*seamAxis[0]+(z-southMiddleA[2])*seamAxis[1];
 return [x-along*.28*seamAxis[0],y,z-along*.28*seamAxis[1]];
});
export const tower=inset(towerOutline,.055),middle=inset(shortMiddle,.18);
export const middleRoof=middle.map((p,i)=>i===0?round([p[0]+(middle[1][0]-p[0])*.42,p[1],p[2]+(middle[1][2]-p[2])*.42]):p);
export const gapPoint=round([(southTower[0]+northTower[0])/2+outward[0]*2.8,wingPlateau,(southTower[2]+northTower[2])/2+outward[1]*2.8]);
export const rows=[[2.45,4.70],[6.35,8.48],[10.23,12.38],[14.12,16.33]];
export const wingRows=[[2.42,4.45],[5.72,7.88]];
const white=paint('window_frame','#e6e7e4',1),whiteFar=white;
const dark=paint('glass','#536b75',.20),darkFar=paint('far_windows','#536b75',.20);
const metal=paint('metal_panel','#a6a9a7'),trim=paint('window_frame','#9ca3a2',1);
const concrete=paint('concrete_precast','#a5a39b'),grey=paint('concrete_precast','#b6b6b6');
export const accents=['#57a8bb','#a6a9a7','#c3a45e'];
// South visible long runs; west neutral. North unobserved, deliberately
// neutral. No per-pane hash or random color scatter.
export function colorAt(row,edge){
 const southern=edge>=11;
 if(!southern)return accents[1];
 if(row===1||row===3)return accents[2];
 if(row===2&&edge>=13)return accents[0];
 return accents[1];
}
const nearAccent=(row,i)=>paint('window_frame',colorAt(row,i),1);
const farAccent=nearAccent;
const mainRoof=main,wingRoof=wing,ring=[...mainRoof,...wingRoof.slice(1,-1)];
if(signedAreaXZ(ring.map(plan))>=0)throw Error('ring orientation changed');

function cap(mesh,p,poly,up,height){
 const t=triangulatePolygonXZ(poly.map(plan)),ys=new Map(poly.map(v=>[key(v),height(v)]));
 for(let i=0;i<t.indices.length;i+=3){
  let q=t.indices.slice(i,i+3).map(k=>{const [x,z]=t.vertices[k];return [x,z,ys.get([x,z].join(','))];});
  if(!up)q.reverse();face(mesh,F,p,q);
 }
}
function closedVolume(mesh,p,poly,base,roof){
 cap(mesh,p,poly,false,()=>base);
 roof();
 for(let i=0;i<poly.length;i++){
  const a=poly[i],b=poly[(i+1)%poly.length];
  face(mesh,F,p,[[a[0],a[2],base],[b[0],b[2],base],[b[0],b[2],b[1]],[a[0],a[2],a[1]]]);
 }
}
function core(mesh,p){
 const baseRing=ring.map(([x,,z])=>[x,wingPlateau,z]);
 closedVolume(mesh,p,baseRing,bottom,()=>cap(mesh,p,baseRing,true,v=>v[1]));
 // Almost vertical rounded tower: the original curved west façade keeps
 // the source perimeter heights; the new east face rises steeply to crest.
 closedVolume(mesh,p,tower,wingPlateau-.13,()=>{
  const cx=tower.reduce((a,b)=>a+b[0],0)/tower.length,cz=tower.reduce((a,b)=>a+b[2],0)/tower.length;
  const inner=tower.map(([x,y,z])=>[cx+(x-cx)*.58,20.1,cz+(z-cz)*.58]);
  for(let i=0;i<tower.length;i++){
   const j=(i+1)%tower.length,a=tower[i],b=tower[j],c=inner[j],d=inner[i];
   const q=[a,b,c,d].map(([x,y,z])=>[x,z,y]);
   face(mesh,F,p,q.slice(0,3));face(mesh,F,p,[q[0],q[2],q[3]]);
  }
  cap(mesh,p,inner,true,v=>v[1]);
 });
 cap(mesh,p,middle,false,()=>wingPlateau-.13);
 cap(mesh,p,middleRoof,true,v=>v[1]);
 for(let i=0;i<middle.length;i++){
  const j=(i+1)%middle.length,a=middle[i],b=middle[j],c=middleRoof[j],d=middleRoof[i],q=[[a[0],a[2],wingPlateau-.13],[b[0],b[2],wingPlateau-.13],[c[0],c[2],c[1]],[d[0],d[2],d[1]]];
  face(mesh,F,p,q.slice(0,3));face(mesh,F,p,[q[0],q[2],q[3]]);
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
// Panels are shallow closed sawtooth wedges; coloured side returns group
// in long runs on visible south floors, not randomly. White slabs project past
// the tilted panes and retain the curved ribbon silhouette.
function mainFacade(mesh,far){
 for(let i=0;i<main.length-1;i++){
  const a=main[i],b=main[i+1],{f,L}=edge(a,b);
  const ge= Math.max(groundAt(a[0],a[2]),groundAt(b[0],b[2]));
  for(let r=0;r<rows.length;r++){
   const [lo,hi]=rows[r];const low=Math.max(lo,ge+.66);
   if(hi-low<.26||L<.17)continue;
   const gap=.035;
   // Last south-east edge: glass ribbon narrows before curving into the
   // blank east end, rather than wrapping around the high tower.
   const taper=i===main.length-2,end=taper?L*.77:L;
   if(end<.17)continue;
   if(far){
    // One closed glass band per curved segment; a coloured return on longer
    // modules keeps the characteristic mixed palette at distant LOD.
    const yBottom=u=>low+(taper?(hi-low)*.44*(u/end):0),yTop=u=>hi-(taper?(hi-low)*.43*(u/end):0);
    if(taper)prismAlongD(mesh,f,darkFar,[[gap,yBottom(gap)],[end-gap,yBottom(end-gap)],[end-gap,yTop(end-gap)],[gap,yTop(gap)]],.018,.067);
    else box(mesh,f,darkFar,[gap,end-gap],[.018,.067],[low,hi]);
    if(!taper&&end>1.3&&colorAt(r,i)!==accents[1]){
     const a=end*.68,b=end-gap;
     if(taper)prismAlongD(mesh,f,farAccent(r,i),[[a,yBottom(a)],[b,yBottom(b)],[b,yTop(b)],[a,yTop(a)]],.08,.12);
     else box(mesh,f,farAccent(r,i),[a,b],[.08,.12],[low,hi]);
    }
    continue;
   }
   const n=Math.max(1,Math.round(end/1.48));
   for(let k=0;k<n;k++){
    const u=end*k/n+gap,v=end*(k+1)/n-gap;if(v-u<.085)continue;
    const lead=.038,tip=.28,t=(u+v)/(2*end),loY=low+(taper?(hi-low)*.44*t:0),hiY=hi-(taper?(hi-low)*.43*t:0);
    plate(mesh,f,dark,[[u,lead],[v,tip],[v,tip+.045],[u,lead+.045]],loY,hiY);
    // Inclined deep vertical panel ending at the next pane; deliberately
    // leave a joint so closed solids never have duplicate coincident faces.
    if(v-u>.22)box(mesh,f,nearAccent(r,i,k),[v-Math.min(.42,(v-u)*.32),v-.012],[tip+.055,.54],[loY+.018,hiY-.018]);
    box(mesh,f,trim,[u-.018,u+.021],[lead+.06,lead+.12],[loY+.025,hiY-.025]);
   }
   if(!taper)for(const y of [low-.16,hi+.15])box(mesh,f,white,[gap,end-gap],[.012,.61],[y-.09,y+.09]);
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
   // One broad contiguous shape: rises diagonally from just above local
   // ground, then turns into the horizontal white parapet of the wing.
   const h=wingPlateau-.14,y0=entryY+.035;
   const band=[[L*.44,y0],[L*.64,y0],[L*.86,h-1.10],[L-.035,h-1.10],[L-.035,h],[L*.75,h],[L*.44,y0+1.24]];
   prismAlongD(mesh,f,white,band,.23,.69);
   // Continuous canopy / top reveal, joining the same fascia with a narrow
   // construction joint rather than a disconnected thin brace.
   if(!far)box(mesh,f,white,[.075,L*.73],[.10,1.12],[h-.98,h-.055]);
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
function middleFacade(mesh,far){
 // Middle tier gets an upper dark ribbon at its exposed rounded-short faces.
 // No long glass curtain guessed on the unseen side.
 for(const i of [0,1]){
  const a=middle[i],b=middle[(i+1)%middle.length],{f,L}=edge(a,b);
  if(L<1)continue;
  const end=i===1?Math.min(7.5,L*.68):L;
  const start=i===0?.42*L*(15.92-(wingPlateau-.13))/(middleTop-(wingPlateau-.13))+.08:.08;
  box(mesh,f,far?darkFar:dark,[start,end-.08],[.02,.08],[14.12,15.92]);
  if(!far)for(let u=start+1.02;u<end-.3;u+=1.3)box(mesh,f,trim,[u-.032,u+.032],[.10,.15],[14.14,15.90]);
 }
}
export const louverSpan=[southTower,southMiddleA];
function louvers(mesh,far){
 // A real recess: screen at the south gap, 0.85 m inside the exterior
 // line between tower and middle block, not pasted on a solid white ramp.
 const a=southTower,b=southMiddleA,{f,L}=edge(a,b),y=wingPlateau+.55,high=middleTop-.35;
 const p=far?darkFar:dark,tip=L-.15,lo=.16;
 prismAlongD(mesh,f,p,[[tip,y],[tip,high],[lo,high]],-.93,-.75);
 if(!far)for(let h=y+.27;h<high-.15;h+=.46){
  const u=tip-(tip-lo)*(h-y)/(high-y);
  if(tip-u>.26)box(mesh,f,metal,[u+.06,tip-.04],[-.72,-.56],[h,h+.06]);
 }
}
function liftedShell(mesh){
 // South end low white shell folds up over the existing grassy slope:
 // a shallow wedge with sloping top edge, not extra terrain.
 const a=main[main.length-2],b=main.at(-1),{f,L}=edge(a,b);
 const y0=Math.max(groundAt(a[0],a[2]),groundAt(b[0],b[2]))+.3;
 if(L>2)prismAlongD(mesh,f,white,[[.15,y0],[L-.15,y0],[L-.15,y0+3.0],[.15,y0+.65]],.68,.93);
}
export function generate(lod,{clay=false}={}){
 if(!['near','far'].includes(lod))throw Error('unknown LOD');
 const mesh=new MeshCollector(),far=lod==='far';
 core(mesh,clay?grey:far?whiteFar:white);
 if(!clay){if(!far)plinth(mesh);mainFacade(mesh,far);wingFacade(mesh,far);middleFacade(mesh,far);louvers(mesh,far);if(!far){approach(mesh);liftedShell(mesh);}}
 return packToGlb('Virtual engineering research building '+lod,mesh.finalize());
}
