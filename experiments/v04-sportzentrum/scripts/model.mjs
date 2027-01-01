import {MeshCollector} from '../../../tools/building-kit/parts/mesh-builder.js';
import {packToGlb} from '../../../tools/building-kit/parts/glb-writer.js';
import {face,box,beam,makeFrame,paint} from '../../../tools/building-kit/parts/frame.js';
import {layout,origin,rotationDeg,bodies,pyramid,pyrRing,entrance,canopy,annexCanopy,duct,ground,bottom} from './site.mjs';

const F=makeFrame(0,0), opaque=hex=>paint('window_frame',hex);
const wall=opaque('#b8b6af'), foundation=opaque('#a0a09b'), roof=opaque('#888b87'), greenRoof=opaque('#696c53'), steel=opaque('#b9bcba'), mullion=opaque('#3c716e'), grey=opaque('#a5a5a5'), glass=paint('glass','#789b95',1), glassFar=opaque('#81938c'), filmGlass=paint('glass','#759a68',1), filmFar=opaque('#78986b'), clear=paint('glass_roof','#659c99',1), timber=paint('wood','#926b46'), timberFar=opaque('#9a826a'), metal=paint('metal_polished','#d1d2cd');
const P=(u,y,v)=>[u,v,y]; // face() expects x,z,y
const sub=(a,b)=>a.map((v,i)=>v-b[i]);const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
// Preserve exact source vertices; skip only degenerate zero-area triangles.
function tri(m,p,a,b,c){
 const n=cross(sub(b,a),sub(c,a));if(Math.hypot(...n)<=2e-7)return;
 face(m,F,p,[P(...a),P(...b),P(...c)]);
}
function quad(m,p,a,b,c,d){tri(m,p,a,b,c);tri(m,p,a,c,d);}
const interp=(a,b,t)=>a.map((x,i)=>x+(b[i]-x)*t);
const elev=(pl,[x,z])=>pl[0]*x+pl[1]*z+pl[2];
function planar(m,p,ring,plane,up=true){
 const pts=ring.map(q=>[q[0],elev(plane,q),q[1]]);
 if(up)pts.reverse(); // positive xz winding has downward normal
 tri(m,p,...pts);
}
function vertical(m,p,a,b,y0,y1,offset=0){
 const L=Math.hypot(b[0]-a[0],b[1]-a[1]);if(L<.008)return;
 const nx=(b[1]-a[1])/L,nz=-(b[0]-a[0])/L;
 const A=[a[0]+nx*offset,y0[0],a[1]+nz*offset],B=[b[0]+nx*offset,y0[1],b[1]+nz*offset],
 C=[b[0]+nx*offset,y1[1],b[1]+nz*offset],D=[a[0]+nx*offset,y1[0],a[1]+nz*offset];
 quad(m,p,B,A,D,C); // outward = right of directed xz edge
}
function extrudedVertical(m,p,a,b,y0,y1,offset){
 const L=Math.hypot(b[0]-a[0],b[1]-a[1]);if(L<.008)return;
 const nx=(b[1]-a[1])/L,nz=-(b[0]-a[0])/L;
 const A=[a[0]+nx*offset,y0[0],a[1]+nz*offset],B=[b[0]+nx*offset,y0[1],b[1]+nz*offset],C=[b[0]+nx*offset,y1[1],b[1]+nz*offset],D=[a[0]+nx*offset,y1[0],a[1]+nz*offset];
 const inner=P=>[P[0]-nx*(offset-.003),P[1],P[2]-nz*(offset-.003)];const [a0,b0,c0,d0]=[A,B,C,D].map(inner);
 quad(m,p,B,A,D,C);quad(m,p,A,a0,d0,D);quad(m,p,b0,B,C,c0);quad(m,p,C,D,d0,c0);quad(m,p,a0,A,B,b0);quad(m,p,a0,b0,c0,d0);
}
function frameWall(m,p,a,b,u0,u1,y0,y1,offset){vertical(m,p,interp(a,b,u0),interp(a,b,u1),[y0,y0],[y1,y1],offset);}
function facade(m,b,w,far,shape){
 const {a,c}= {a:w.a,c:w.b},L=Math.hypot(c[0]-a[0],c[1]-a[1]);
 const wc=w.outer?wall:roof;
 vertical(m,shape?grey:wc,a,c,w.bottom,w.top);
 if(shape||!w.outer||L<1.6)return;
 const nx=(c[1]-a[1])/L,nz=-(c[0]-a[0])/L;
 let groundY=Math.max(ground(...a),ground(...c)),h=Math.min(...w.top);
 if(!Number.isFinite(groundY)||h-groundY<1.5)return;
 // Only documented glazed facades and observed north/east hall clerestories
 // get regular bands; unobserved facades remain plain concrete.
 const institute=b.address==='28', ann=b.address==='28F',hall=b.address==='28B',
 north=nz<-.65,east=nx>.65,south=nz>.65;
 let glazing=ann||(institute&&(south||east))||(hall&&(north||east));
 if(hall && w.index===4 && east && Math.min(a[1],c[1])<16)glazing=false;
 let lo=groundY+.24,hi=h-.43;
 if(hall&&!glazing&&east&&h-groundY>4){glazing=true;lo=h-1.6;hi=h-.42;}
 if(glazing&&hi-lo>1.0){
  const n=far?1:Math.max(1,Math.round((L-.20)/(ann?1.7:1.75)));
  const mat=ann?(far?filmFar:filmGlass):(far?glassFar:glass);
  for(let i=0;i<n;i++){
   const off=.09/L,start=.05/L+(1-.1/L)*i/n,end=.05/L+(1-.1/L)*(i+1)/n;
   if(end-start<2*off)continue;
   frameWall(m,mat,a,c,start+off,end-off,lo,hi,.045);
   if(!far){
    extrudedVertical(m,mullion,interp(a,c,start),interp(a,c,start+off),[lo+.06,lo+.06],[hi-.06,hi-.06],.075);
    frameWall(m,mullion,a,c,start,end,lo-.035,lo+.045,.092);
    frameWall(m,mullion,a,c,start,end,hi-.045,hi+.035,.092);
    if(hi-lo>2.65)frameWall(m,mullion,a,c,start+off,end-off,lo+(hi-lo)*.62-.025,lo+(hi-lo)*.62+.025,.076);
   }
  }
 }
 if(!far&&((hall&&(north||east))||(institute&&south))){
  // thin real eaves/trim at visible facades. No enlarged roof volume.
  // Single facade strip with outward offset avoids coplanar fight with shell.
  extrudedVertical(m,steel,a,c,w.top.map(y=>y-.13),w.top.map(y=>y-.018),.11);
  extrudedVertical(m,timber,a,c,w.top.map(y=>y-.35),w.top.map(y=>y-.15),.105);
 }
}
function shell(m,b,far,shape){
 for(const cell of b.cells)for(const t of cell.triangles)planar(m,shape?grey:b.address==='28F'?greenRoof:roof,t,cell.plane,true);
 for(const f of b.footprint)for(const t of f.triangles)planar(m,shape?grey:foundation,t,[0,0,bottom],false);
 for(const w of b.walls)facade(m,b,w,far,shape);
}
function prismBox(m,p,u0,u1,v0,v1,y0,y1,mask=63){box(m,F,p,[u0,u1],[v0,v1],[y0,y1],mask);}
function pyramidMesh(m,far,shape){
 const ring=pyrRing(),apex=[pyramid.center[0],pyramid.apex,pyramid.center[1]];
 const g=shape?grey:far?glassFar:clear, frame=shape?grey:mullion,e=pyramid.eave,b=pyramid.floor;
 // Glass box and triangular roof, with no solid hall roof inside this ring.
 // Avoid transparent backside duplicates: glass_roof already two-sided.
 for(let i=0;i<4;i++){
  const a=ring[i],q=ring[(i+1)%4];
  vertical(m,g,a,q,[b,b],[e,e]);
  tri(m,g,[q[0],e,q[1]],[a[0],e,a[1]],apex);
  if(!shape&&!far){
   beam(m,F,frame,[a[0],a[1],b+.06],[a[0],a[1],e-.06],.075);
   beam(m,F,frame,[...interp(a,q,.02),e],[...interp(a,q,.98),e],.09);
   beam(m,F,frame,[...interp(a,[apex[0],apex[2]],.025),e+(apex[1]-e)*.025],[...interp(a,[apex[0],apex[2]],.975),e+(apex[1]-e)*.975],.085);
   if(!far){
    for(let k=1;k<5;k++){
     const x=interp(a,q,k/5);
     beam(m,F,frame,[x[0],x[1],b+.06],[x[0],x[1],e-.10],.055);
     const f=interp(x,[apex[0],apex[2]],.78);
     beam(m,F,frame,[x[0],x[1],e+.05],[f[0],f[1],e+(apex[1]-e)*.78],.055);
    }
    beam(m,F,frame,[a[0],a[1],b+1.40],[q[0],q[1],b+1.40],.065);
   }
  }
 }
 const [cx,cz]=pyramid.center,hh=pyramid.half;
 // Low base lip and schematic descending stair, not a model of internal layout.
 prismBox(m,shape?grey:foundation,cx-hh,cx+hh,cz-hh,cz+hh,b-.16,b-.025);
 if(!shape&&!far){
  prismBox(m,foundation,cx-hh+.15,cx-hh+.48,cz-hh+.16,cz+hh-.16,b-.8,b+.02);
  for(let i=0;i<7;i++)prismBox(m,foundation,cx-.72,cx+.72,cz-hh+.27+i*.32,cz-hh+.27+(i+1)*.32,b-1.65,b-i*.17-.05);
  beam(m,F,steel,[cx+.8,cz-hh+.28,b+.7],[cx+.8,cz-hh+2.55,b-.5],.045);
 }
}
function doorMesh(m,far,shape){
 if(shape)return;
 const e=entrance,mat=far?glassFar:glass;
 // The north double door is west of the stair box, and is distinct from it.
 const a=[e.right,e.v],b=[e.left,e.v];
 vertical(m,mat,a,b,[e.floor,e.floor],[e.top,e.top],.018);
 vertical(m,mat,a,b,[e.top+.04,e.top+.04],[e.transom,e.transom],.021);
 if(far)return;
 const half=(e.left+e.right)/2;
 for(const x of [e.left,e.right,half])prismBox(m,steel,x-.038,x+.038,e.v-.057,e.v+.018,e.floor,e.top);
 prismBox(m,steel,e.right+.04,e.left-.04,e.v-.059,e.v+.016,e.top-.035,e.top+.035);
 prismBox(m,steel,e.right+.04,e.left-.04,e.v-.059,e.v+.016,e.floor-.03,e.floor+.035);
 for(const x of [e.left,e.right,half])prismBox(m,mullion,x-.032,x+.032,e.v-.056,e.v+.012,e.top+.065,e.transom-.045);
 prismBox(m,mullion,e.right+.04,e.left-.04,e.v-.058,e.v+.012,e.transom-.03,e.transom+.03);
 if(!far)for(const x of [half-.095,half+.095])prismBox(m,steel,x-.025,x+.025,e.v-.135,e.v-.065,e.floor+.91,e.floor+1.25);
}
function canopyMesh(m,C,far,shape,closed=false){
 const u=C.ring.map(p=>p[0]),v=C.ring.map(p=>p[1]),a=Math.min(...u),b=Math.max(...u),d=Math.min(...v),e=Math.max(...v),y=C.y;
 prismBox(m,shape?grey:roof,a,b,d,e,y-.18,y);
 for(const [x,z] of C.post){
  const base=ground(x,z)-.06;
  prismBox(m,shape?grey:steel,x-.10,x+.10,z-.10,z+.10,base,y-.19);
 }
 if(shape||far||closed)return;
 for(let z=d+.35;z<e-.2;z+=.75){
  prismBox(m,timber,a+.08,b-.08,z-.06,z+.06,y-.32,y-.205);
 }
 // Outer steel beams, X braces visible below roof; centre remains open.
 beam(m,F,steel,[a+.27,d+.30,y-.48],[a+.27,e-.30,y-.48],.12,.18);
 beam(m,F,steel,[b-.27,d+.30,y-.48],[b-.27,e-.30,y-.48],.12,.18);
 for(const x of [a+.27,b-.27]){
  beam(m,F,steel,[x,d+.30,y-.92],[x,e-.30,y-.92],.12,.14);
  const mid=(d+e)/2;
  for(const [j,k] of [[d+.18,mid],[mid,e-.18]]){
   beam(m,F,steel,[x-.025,j+.055,y-.46],[x-.025,k-.055,y-.92],.045);
   beam(m,F,steel,[x+.026,j+.055,y-.92],[x+.026,k-.055,y-.46],.045);
  }
 }
}
function tube(m,part,far,shape){
 const n=far?8:16,r=part.r,pts=[[part.u,part.base,part.v],[part.u,part.top-.65,part.v],[part.u+.19,part.top-.21,part.v],[part.u+.48,part.top,part.v]];
 const paint0=shape?grey:far?steel:metal,rings=[];
 for(let i=0;i<pts.length;i++){
  let p=pts[i],a=pts[Math.max(0,i-1)],b=pts[Math.min(pts.length-1,i+1)],dx=b[0]-a[0],dy=b[1]-a[1],l=Math.hypot(dx,dy),nx=dy/l,ny=-dx/l;
  rings.push(Array.from({length:n},(_,j)=>{let t=j*2*Math.PI/n;return [p[0]+r*nx*Math.cos(t),p[1]+r*ny*Math.cos(t),p[2]+r*Math.sin(t)]}));
 }
 for(let i=0;i<rings.length-1;i++)for(let j=0;j<n;j++){
  const k=(j+1)%n;quad(m,paint0,rings[i][k],rings[i][j],rings[i+1][j],rings[i+1][k]);
 }
 for(let j=0;j<n;j++){let k=(j+1)%n;tri(m,paint0,pts[0],rings[0][j],rings[0][k]);tri(m,shape?grey:far?steel:opaque('#333936'),pts.at(-1),rings.at(-1)[k],rings.at(-1)[j]);}
}
export function generate(selection='all',far=false,shape=false){
 const m=new MeshCollector(),selected=bodies.filter(b=>selection==='all'||(selection==='institution'?b.address==='28':b.address!=='28'));
 for(const b of selected)shell(m,b,far,shape);
 if(selection!=='institution'){
  pyramidMesh(m,far,shape);doorMesh(m,far,shape);canopyMesh(m,canopy,far,shape);canopyMesh(m,annexCanopy,far,shape,true);
  for(const q of duct)tube(m,q,far,shape);
 }
 return packToGlb(selection+(far?'-far':''),m.finalize());
}
const rect=(x,z,r)=>[[x-r,z-r],[x+r,z-r],[x+r,z+r],[x-r,z+r]];
export function colliderSource(selection){
 const selected=bodies.filter(b=>selection==='institution'?b.address==='28':b.address!=='28'),outlines=selected.flatMap(b=>b.collisionFootprint??b.footprint.flatMap(f=>f.holes.length?f.triangles:[f.ring]));
 if(selection!=='institution'){
  outlines.push(pyrRing(),...canopy.post.map(([x,z])=>rect(x,z,.1)),...annexCanopy.post.map(([x,z])=>rect(x,z,.1)),...duct.map(q=>rect(q.u,q.v,q.r)));
 }
 return {schema:'0711-sportzentrum-runtime-collision/1',origin,rotationDeg,ground:{outlines,circles:[],surfaces:selected.flatMap(b=>b.lowSurfaces??[]),volumes:selection==='institution'?[]:[canopy,annexCanopy].map(C=>({outline:C.ring,minY:C.y-.18,maxY:C.y}))}};
}
