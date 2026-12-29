import {MeshCollector} from '../../../tools/building-kit/parts/mesh-builder.js';
import {box,makeFrame,paint,face,plate,prismAlongD,beam} from '../../../tools/building-kit/parts/frame.js';
import {slabEdge} from '../../../tools/building-kit/parts/index.js';
import {packToGlb} from '../../../tools/building-kit/parts/glb-writer.js';

export const origin=[-216.07,0,-330.78], rotationDeg=-3.868;
export const lod2Ids=['DEBW_5221000Qxic','DEBW_5221000Qxtn','DEBW_5221000QyCg','DEBW_5221000QyM7','DEBW_5221000Qybu'];
// Rectangular footprint components derived by rounding the cadastral ground rings
// to decimetres and simplifying the shallow stair projections. Flat roof heights
// are estimates: LoD2 generalizes them as sloping planes.
export const rectangles=[
  // name, x0, x1, z0, z1, roof Y (metres)
  ['north annex',-33.3,25.8,-51.4,-28.3,14.45],
  ['middle spine',-4.6,11.1,-28.3,27.9,29.8],
  ['north stair',-3.8,11.1,-28.3,-22.6,31.19],
  ['middle west wing',-33.3,-4.6,-1,22.3,24.7],
  ['middle west stair',-38.1,-33.3,7,28,25.2],
  ['middle east wing',11.1,32.8,-22.6,-6.5,24.9],
  ['middle east stair',32.8,37.6,-21.8,-7.2,25.0],
  ['middle east projection',37.6,38.65,-15.3,-11.3,24.5],
  ['south spine',-5,11.2,27.9,72.4,27.4],
  ['south upper east wing',11.2,32.8,27.9,43.6,22.37],
  ['south west wing',-33.4,-5,56.6,72.5,22.37],
  ['south west stair',-38.15,-33.4,57.3,71.1,26.1],
  ['south end tower backing',-4,11.35,72.4,75.2,30.7],
  ['south low east',23.9,32.8,43.6,51,8.9],
  ['south low link',11.2,24.0,56.7,65.3,8.9],
  ['south low east block',24.0,37.3,51,65.3,8.9],
  ['south low edge',24.0,33.0,65.3,66.4,8.9],
];
// Far LOD uses fewer shared footprint cuts, retaining the silhouette.
export const farRectangles=[
 ['north annex',-33.3,25.8,-51.4,-28.3,14.45],
 ['middle spine',-5,11.2,-28.3,27.9,29.8],
 ['north stair',-5,11.2,-28.3,-22.6,31.19],
 ['middle west wing',-33.3,-5,-1,22.3,24.7],
 ['middle west tower',-38.15,-33.3,7,27.9,24.7],
 ['middle east wing',11.2,32.8,-22.6,-6.5,24.9],
 ['middle east tower',32.8,38.65,-22.6,-6.5,24.9],
 ['south spine',-5,11.2,27.9,72.4,27.4],
 ['south east wing',11.2,32.8,27.9,43.6,22.37],
 ['south west wing',-33.3,-5,56.7,72.4,22.37],
 ['south west tower',-38.15,-33.3,56.7,71.1,25.0],
 ['south end tower backing',-5,11.2,72.4,75.2,30.7],
 ['south low east',24,32.8,43.6,51,8.9],
 ['south low link',11.2,24,56.7,66.4,8.9],
 ['south low east block',24,38.65,51,66.4,8.9],
];
export const hallOutline=[[-25.79,32.64],[-33.6,32.67],[-39.33,38.27],[-39.35,46.32],[-33.76,52.13],[-26.36,52.01],[-26.29,56.65],[-17.43,56.65],[-17.49,47.51],[-14.52,47.25],[-14.5,42.36],[-17.22,41.92],[-19.98,42.14],[-19.97,38.41]];
// Southern P1 view: western chamfered glazed stair turret and eastern concrete panels.
// The west turret uses QyCg's actual lower stair projection; individual fin shapes/gaps
// are visual estimates, not measured architectural dimensions.
export const glazedStairOutline=[[-38.1,71.14],[-34.40,71.14],[-34.48,77.39],[-35.32,78.18],[-37.24,78.02],[-38.1,77.26]];
export const towerFinOutlines=[[-3.92,.26],[1.70,5.66],[7.12,11.28]].map(([a,b])=>[[a,75.15],[b,75.15],[b,76.94],[b-.36,77.3],[a+.36,77.3],[a,76.94]]);
export const specialOutlines=[glazedStairOutline,...towerFinOutlines];
export const bottom=1.35;
const F=makeFrame(0,0,0);
const wall=paint('concrete_precast','#b9b5ad'), roof=paint('concrete_precast','#79756d'), grey=paint('concrete_precast','#b6b6b6');
const glass=paint('glass','#3d4442',.66), frame=paint('window_frame','#a5abb0'), slab=paint('concrete','#b2aea6'), farGlass=paint('far_windows','#454c49',.48), blind=paint('window_frame','#77746d',.25), darkRibbon=paint('concrete_precast','#687b7e');

const coords=(rects,a,b)=>[...new Set(rects.flatMap(r=>[r[a],r[b]]))].sort((a,b)=>a-b);
export function coreGrid(rects=rectangles){
 const xs=coords(rects,1,2),zs=coords(rects,3,4),ys=[bottom,...new Set(rects.map(r=>r[5]))].sort((a,b)=>a-b);
 const nx=xs.length-1,nz=zs.length-1,H=new Float64Array(nx*nz);
 for(let j=0;j<nz;j++)for(let i=0;i<nx;i++){
  const x=(xs[i]+xs[i+1])/2,z=(zs[j]+zs[j+1])/2;
  for(const [,a,b,c,d,h] of rects)if(x>a&&x<b&&z>c&&z<d)H[j*nx+i]=Math.max(H[j*nx+i],h);
 }
 const height=(i,j)=>i>=0&&i<nx&&j>=0&&j<nz?H[j*nx+i]:0;
 return {xs,zs,ys,nx,nz,H,height};
}
function core(mesh,rects,clay=false,paintFar=false){
 const g=coreGrid(rects),{xs,zs,ys,nx,nz,height}=g,faces=[];
 for(let iz=0;iz<nz;iz++) for(let ix=0;ix<nx;ix++){
  const h=height(ix,iz);if(!h)continue;
  const x0=xs[ix],x1=xs[ix+1],z0=zs[iz],z1=zs[iz+1];
  face(mesh,F,clay?grey:roof,[[x0,z0,h],[x0,z1,h],[x1,z1,h],[x1,z0,h]]);
  face(mesh,F,clay?grey:wall,[[x0,z0,bottom],[x1,z0,bottom],[x1,z1,bottom],[x0,z1,bottom]]);
  // CCW faces in the wall frame; each vertical face subdivides at every
  // roof level shared by its adjoining faces, guaranteeing matching edges.
  for(const [a,b,k,l] of [
   [[x0,z0],[x1,z0],ix,iz-1],
   [[x1,z0],[x1,z1],ix+1,iz],
   [[x1,z1],[x0,z1],ix,iz+1],
   [[x0,z1],[x0,z0],ix-1,iz],
  ]){
   const other=height(k,l)||bottom;if(other>=h)continue;
   const cuts=[other,...ys.filter(y=>y>other&&y<h),h];
   for(let q=0;!paintFar&&q<cuts.length-1;q++)face(mesh,F,clay?grey:wall,[[a[0],a[1],cuts[q]],[a[0],a[1],cuts[q+1]],[b[0],b[1],cuts[q+1]],[b[0],b[1],cuts[q]]]);
   faces.push({a,b,base:other,roof:h});
  }
 }
 if(paintFar)paintFarWalls(mesh,faces,g);
 return faces;
}
function hall(mesh,clay){
 // Its low, largely windowless institutional mass is visible in the verified
 // plan; architectural window design is not inferred.
 plate(mesh,F,clay?grey:wall,hallOutline,4.35,11.17);
}
// Consecutive exterior face cells merge into whole façade spans. This affects
// only attached façade details, not the watertight core grid.
export function facadeSpans(faces){
 const groups=new Map();
 for(const f of faces){
  const [a,b]=[f.a,f.b], axis=a[0]===b[0]?1:0, direction=Math.sign(b[axis]-a[axis]), line=a[1-axis];
  const key=[axis,direction,line,f.base,f.roof].join('/');
  if(!groups.has(key))groups.set(key,{axis,direction,line,base:f.base,roof:f.roof,segments:[]});
  groups.get(key).segments.push([Math.min(a[axis],b[axis]),Math.max(a[axis],b[axis])]);
 }
 const out=[];
 for(const g of groups.values()){
  const segments=g.segments.sort((a,b)=>a[0]-b[0]);let current=segments[0].slice();
  const emit=([lo,hi])=>{
   const point=t=>g.axis===0?[t,g.line]:[g.line,t];
   const a=point(g.direction>0?lo:hi),b=point(g.direction>0?hi:lo);
   out.push({a,b,length:hi-lo,base:g.base,roof:g.roof,axis:g.axis,line:g.line});
  };
  for(const [lo,hi] of segments.slice(1)){if(Math.abs(lo-current[1])<1e-8)current[1]=hi;else{emit(current);current=[lo,hi];}}
  emit(current);
 }
 return out;
}
const outwardFrame=(s)=>makeFrame(s.b[0],s.b[1],Math.atan2(s.a[1]-s.b[1],s.a[0]-s.b[0]));
const grade=5.30;
function floorLevels(s){
 const total=s.roof-grade;
 if(total<4)return [];
 const floors=s.roof>=24?5:s.roof>=19?4:s.roof>=13?2:1, step=total/floors;
 return Array.from({length:floors},(_,i)=>[grade+i*step,grade+(i+1)*step]).filter(([a,b])=>a>=s.base+.1&&b-a>=2.1);
}
// Closed glass panels and mullion solids rather than double-sided open planes.
function windowStrip(mesh,f,u0,u1,y0,y1,{pitch=2.15,material=glass,mullions=true,blinds=false}={}){
 const width=u1-u0;if(width<.5||y1-y0<.5)return;
 const n=Math.max(1,Math.round(width/pitch)),gap=mullions?.11:.045;
 for(let i=0;i<n;i++){
  const a=u0+width*i/n,b=u0+width*(i+1)/n;
  const code=(i*17+Math.round(y0*13))%13, shade=.70+code*.02;
  const base=blinds&&code%3===0?blind:material;
  const p={material:base.material,color:[...base.color.slice(0,3).map(v=>v*shade),base.color[3]*(.55+(i%4)*.1)]};
  box(mesh,f,p,[a+gap*.5,b-gap*.5],[.015,.075],[y0,y1]);
  if(mullions&&i>0)box(mesh,f,frame,[a-gap*.42,a+gap*.42],[.035,.13],[y0+.02,y1-.02]);
 }
}
function towerGlass(mesh,s,f){
 const W=s.length*.26,u=(s.length-W)/2,y0=Math.max(grade+.3,s.base+.15),y1=s.roof-1.6;
 const n=Math.max(1,Math.round((y1-y0)/2.3)),step=(y1-y0)/n;
 for(let i=0;i<n;i++){
  const y=y0+i*step;
  windowStrip(mesh,f,u,u+W,y+.1,y+step-.1,{pitch:W/2});
  if(i)box(mesh,f,frame,[u,u+W],[.085,.15],[y-.04,y+.04]);
 }
 for(const x of [u-.06,u+W+.06])box(mesh,f,frame,[x-.06,x+.06],[.06,.14],[y0,y1]);
}
const outerStair=s=>s.roof>=24 && s.axis===1 && Math.abs(s.line)>=37.55 && s.length>=6 && s.length<=23;
// Slim, deliberately unobtrusive guardrails in the confirmed southern view.
// Separate depth from concrete slab, small gaps at post junctions avoid coplanar faces.
function southernBalcony(mesh,f,length,y,margin){
 const front=1.07,postWidth=.035,railPaint=paint('metal_panel','#777a77');
 const count=Math.max(2,Math.round((length-2*margin)/2.8));
 for(let k=0;k<=count;k++){
  const u=margin+(length-2*margin)*k/count;
  box(mesh,f,railPaint,[u-postWidth/2,u+postWidth/2],[front-.025,front+.025],[y+.21,y+.88]);
 }
 for(const level of [.41,.83])box(mesh,f,railPaint,[margin,length-margin],[front+.04,front+.07],[y+level,y+level+.035]);
}
function southernPipes(mesh,f,length,y0,y1){
 const p=paint('metal_panel','#8c8f89');
 const n=Math.max(2,Math.round(length/7));
 for(let k=1;k<n;k++){
  const u=k*length/n;
  for(const off of [-.11,.11]){
   beam(mesh,f,p,[u+off,1.18,y0],[u+off,1.18,y1],.046);
   beam(mesh,f,p,[u+off,1.18,y0+.11],[u+off,.8,y0-.34],.034);
  }
 }
}
function nearFacade(mesh,faces){

 for(const s of facadeSpans(faces)){
  if(s.length<5.2||s.roof<13||s.roof-s.base<3.0)continue;
  const f=outwardFrame(s);
  if(s.roof>=30.0 && s.line>=75.19 && s.axis===0)continue;
  // Tall end stair/service towers carry only their vertical field; remaining
  // tower faces are kept as board-toned concrete, not invented ribbon windows.
  if(outerStair(s)){
   // The official oblique shows a concrete tower around a 26%-wide glazed strip.
   // Its precise compass direction is not registered, so only exterior stair ends get this motif.
   towerGlass(mesh,s,f); continue;
  }
  if(s.roof>=30.0&&s.length<20){
   if(s.axis===0&&(s.line>=77||s.line<=-28))towerGlass(mesh,s,f);
   continue;
  }
  // Narrow stair/service ends keep their concrete mass simple.
  if(s.length<7.0)continue;
  const levels=floorLevels(s),margin=Math.min(.45,s.length*.07);
  const confirmedSouth=s.axis===0 && Math.abs(s.line-72.5)<.2 && s.length>12;
  for(const [a,b] of levels){
   const h=b-a,low=a+h*.19,high=b-h*.12;
   windowStrip(mesh,f,margin,s.length-margin,low,high,{blinds:confirmedSouth,pitch:confirmedSouth?2.45:2.35});
   if(a>grade+.1){slabEdge(mesh,f,{u0:margin*.38,u1:s.length-margin*.38,d0:.02,d1:confirmedSouth?1.12:.52,top:a+.18,thickness:confirmedSouth?.37:.27,paint:slab});if(confirmedSouth)southernBalcony(mesh,f,s.length,a,margin);}
  }
  if(confirmedSouth)southernPipes(mesh,f,s.length,grade+2,s.roof-.5);
 }
 // South public entrance block and small gabled white projection (documented,
 // dimensions estimated); closed visually, not a walkable interior.
 const f=makeFrame(-33.4,72.5,0);
 const door=paint('glass','#303b37',.60);
 const white=paint('concrete_precast','#cfcdc5');
 // Recess expressed relative to the projecting slabs/outer gable, not
 // a walkable interior cut in the solid core.
 box(mesh,f,door,[12.0,17.4],[.16,.22],[5.35,8.35]);
 box(mesh,f,frame,[14.63,14.70],[.23,.29],[5.40,8.30]);
 for(const x of [11.94,17.42])box(mesh,f,frame,[x,x+.07],[.177,.30],[5.35,8.40]);
 prismAlongD(mesh,f,white,[[17.85,8.0],[20.75,8.0],[19.3,9.12]],.19,1.08);
 for(const u of [17.90,20.56])box(mesh,f,white,[u,u+.13],[.93,1.08],[5.30,7.99]);
 // West entry is documented; exact horizontal placement remains an estimate.
 const west=makeFrame(-5,27.9,Math.PI/2);
 box(mesh,west,door,[1.2,4.2],[.16,.25],[5.35,8.1]);
 box(mesh,west,frame,[2.66,2.73],[.24,.30],[5.4,8.05]);
}
/** Paint distant ribbons into the closed core's own faces rather than
 * add a box per band. Joined perimeter vertices include all neighboring
 * band/roof endpoints; no T-junctions or extra material slots. */
function paintFarWalls(mesh,faces,g){
 // Reference the *unchanged* near facade's classification and floor datum.
 // The simplified east tower and wing share a far side plane: split at the
 // existing core grid seam, so its concrete shoulder cannot inherit ribbons.
 const nearSpans=facadeSpans(core(new MeshCollector(),rectangles,true,false));
 const farSpans=facadeSpans(faces);
 const spans=farSpans.flatMap(s=>{
  if(s.axis!==0||Math.abs(s.line+22.6)>.01&&Math.abs(s.line+6.5)>.01||Math.min(s.a[0],s.b[0])>=32.8||Math.max(s.a[0],s.b[0])<=32.8||s.roof!==24.9)return [s];
  const mid=[32.8,s.line];
  return [{...s,b:mid,length:Math.abs(s.a[0]-32.8)},{...s,a:mid,length:Math.abs(s.b[0]-32.8)}];
 });
 const direction=s=>Math.sign(s.b[s.axis]-s.a[s.axis]);
 const extent=s=>[Math.min(s.a[s.axis],s.b[s.axis]),Math.max(s.a[s.axis],s.b[s.axis])];
 const classify=s=>{
  if(s.length<5.2||s.roof<13||s.roof-s.base<3||s.roof>=30&&s.line>=75.19&&s.axis===0)return 'plain';
  if(outerStair(s))return 'tower';
  if(s.roof>=30&&s.length<20)return s.axis===0&&(s.line>=77||s.line<=-28)?'tower':'plain';
  return s.length<7?'plain':'ribbon';
 };
 const match=s=>{
  const [lo,hi]=extent(s);
  return nearSpans.map(n=>{
   const [a,b]=extent(n),overlap=Math.max(0,Math.min(hi,b)-Math.max(lo,a));
   const compatible=s.axis===n.axis&&direction(s)===direction(n)&&Math.abs(s.line-n.line)<=1.1&&Math.abs(s.roof-n.roof)<=1.2&&Math.abs(s.base-n.base)<.2;
   return {n,score:compatible?overlap-Math.abs(s.roof-n.roof)*.1-Math.abs(s.line-n.line)*.1:-Infinity,overlap};
  }).filter(x=>x.overlap>1&&x.score>0).sort((a,b)=>b.score-a.score)[0]?.n;
 };
 const pointKey=p=>p.join(',');
 const endpointCuts=new Map();
 for(const s of spans){
  const n=match(s),kind=n?classify(n):'plain';
  const bands=kind==='ribbon'?floorLevels(n).map(([a,b])=>[a+(b-a)*.19,b-(b-a)*.12]).filter(([a,b])=>a>s.base&&b<s.roof):[];
  // A single closed vertical strip in the second shared material, with
  // near-matching span and height. No stripes on the tower's concrete walls.
  if(kind==='tower'){
   const [a,b]=extent(n),width=(b-a)*.26,mid=(a+b)/2;
   const f=outwardFrame(s),u0=(mid-width/2-s.b[s.axis])*-direction(s),u1=(mid+width/2-s.b[s.axis])*-direction(s);
   const lo=Math.max(.025,Math.min(u0,u1)),hi=Math.min(s.length-.025,Math.max(u0,u1));
   const y0=Math.max(grade+.3,s.base+.15,n.base+.15),y1=Math.min(s.roof-.2,n.roof-1.6);
   if(hi-lo>.2&&y1-y0>.5)box(mesh,f,farGlass,[lo,hi],[.016,.055],[y0,y1]);
  }
  s.bands=bands;s.cuts=[s.base,...bands.flat(),s.roof].sort((a,b)=>a-b);
  for(const p of [s.a,s.b]){
   const k=pointKey(p);if(!endpointCuts.has(k))endpointCuts.set(k,new Set());
   for(const y of s.cuts)endpointCuts.get(k).add(y);
  }
 }
 for(const s of spans){
  const cuts=s.cuts, axis=s.axis, grid=axis===0?g.xs:g.zs;
  const t0=s.a[axis],t1=s.b[axis],between=(v,a,b)=>v>Math.min(a,b)+1e-8&&v<Math.max(a,b)-1e-8;
  const cells=grid.filter(v=>between(v,t0,t1)).sort((a,b)=>(a-b)*Math.sign(t1-t0));
  const xy=t=>axis===0?[t,s.line]:[s.line,t];
  const side=(p,a,b)=>[...(endpointCuts.get(pointKey(p))??[])].filter(y=>between(y,a,b)).sort((x,y)=>(x-y)*Math.sign(b-a));
  for(let i=0;i<cuts.length-1;i++){
   const low=cuts[i],high=cuts[i+1];if(high-low<1e-8)continue;
   const shade=s.bands.some(([a,b])=>(low+high)/2>a&&(low+high)/2<b)?darkRibbon:wall;
   const A=s.a,B=s.b,corner=(p,y)=>[p[0],p[1],y];
   const loop=[corner(A,low),...side(A,low,high).map(y=>corner(A,y)),corner(A,high),
     ...(i===cuts.length-2?cells.map(t=>corner(xy(t),high)):[]),corner(B,high),
     ...side(B,high,low).map(y=>corner(B,y)),corner(B,low),...(i===0?[...cells].reverse().map(t=>corner(xy(t),low)):[])];
   if(loop.length===4)face(mesh,F,shade,loop);
   else {
    const center=[(A[0]+B[0])/2,(A[1]+B[1])/2,(low+high)/2];
    for(let k=0;k<loop.length;k++)face(mesh,F,shade,[center,loop[k],loop[(k+1)%loop.length]]);
   }
  }
 }
}
const outlineFrame=(a,b)=>makeFrame(b[0],b[1],Math.atan2(a[1]-b[1],a[0]-b[0]));
function specialTowers(mesh,lod,clay){
 const near=lod==='near',G=clay?grey:near?glass:farGlass;
 // Faceted glass stair enclosure. Closed shell, with trim only on visible
 // southern/front and oblique side faces. Roof cap expanded by a few cm.
 const stair=glazedStairOutline,top=22.15;
 plate(mesh,F,G,stair,bottom+.04,top-.18);
 const center=stair.reduce((s,p)=>[s[0]+p[0]/stair.length,s[1]+p[1]/stair.length],[0,0]);
 const cap=stair.map(p=>p.map((v,k)=>center[k]+1.015*(v-center[k])));
 plate(mesh,F,clay?grey:wall,cap,top-.20,top);
 if(near&&!clay){
  for(let i=1;i<stair.length;i++){
   const a=stair[i],b=stair[(i+1)%stair.length],f=outlineFrame(a,b),len=Math.hypot(b[0]-a[0],b[1]-a[1]);
   if(len<.2)continue;
   const n=14,y0=grade-.06,y1=top-.21,h=(y1-y0)/n;
   for(let j=0;j<=n;j++){
    const y=y0+j*h;
    box(mesh,f,frame,[.035,len-.035],[.015,.10],[y-.038,y+.038]);
   }
   for(const u of [.025,len-.025])box(mesh,f,frame,[u-.022,u+.022],[.11,.17],[y0-.01,y1+.01]);
  }
 }
 // Three tall concrete panels with clipped outer corners, gaps, and
 // shallow horizontal construction seams (visual estimates).
 for(const [i,ring] of towerFinOutlines.entries()){
  const y0=bottom+.035+i*.006,top=31.13-i*.10,n=near?6:1;
  for(let k=0;k<n;k++){
   const low=y0+(top-y0)*k/n,high=y0+(top-y0)*(k+1)/n-(k===n-1?0:.008);
   const p=clay?grey:paint('concrete_precast',k%2?'#b8b5ae':'#b0aea8');
   plate(mesh,F,p,ring,low,high);
  }
 }
 const f=makeFrame(-4,75.2,0);
 for(const [a,b] of [[.26,1.70],[5.66,7.12]]){
  const u0=a+4+.05,u1=b+4-.05,y0=grade+.5,y1=30.1;
  if(clay)continue;
  if(near){
   const n=11,h=(y1-y0)/n;
   for(let i=0;i<n;i++)windowStrip(mesh,f,u0,u1,y0+i*h+.035,y0+(i+1)*h-.035,{pitch:u1-u0});
  }else box(mesh,f,farGlass,[u0,u1],[.01,.07],[y0,y1]);
 }
}

export function generate(lod,{clay=false}={}){
 const mesh=new MeshCollector(), faces=core(mesh,lod==='far'?farRectangles:rectangles,clay,lod==='far'&&!clay);
 hall(mesh,clay); specialTowers(mesh,lod,clay);
 if(!clay&&lod==='near')nearFacade(mesh,faces);
 return packToGlb('IWZ I '+lod,mesh.finalize());
}
