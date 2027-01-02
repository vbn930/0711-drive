import {MeshCollector} from '../../../tools/building-kit/parts/mesh-builder.js';
import {packToGlb} from '../../../tools/building-kit/parts/glb-writer.js';
import {face,box,beam,prismAlongU,makeFrame,paint} from '../../../tools/building-kit/parts/frame.js';
import {layout,origin,rotationDeg,bodies,pyramid,pyrRing,pyrPoint,entrance,canopy,annexCanopy,duct,ductBase,doorLandingTriangles,wingPosts,isWingWall,wingV,ground,bottom} from './site.mjs';

const F=makeFrame(0,0), opaque=hex=>paint('window_frame',hex);
const wall=opaque('#b8b6af'), foundation=opaque('#a0a09b'), roof=opaque('#888b87'), greenRoof=opaque('#696c53'), steel=opaque('#b9bcba'), mullion=opaque('#3c716e'), grey=opaque('#a5a5a5'), glass=paint('glass','#789b95',1), glassFar=opaque('#81938c'), filmGlass=paint('glass','#759a68',1), filmFar=opaque('#78986b'), clear=paint('glass_roof','#659c99',1), timber=paint('wood','#926b46'), timberFar=opaque('#9a826a'), metal=paint('metal_polished','#d1d2cd');
// SPORTZ4 local alteration: keep the common louvred texture and shader, but
// 28B samples a single neutral texel everywhere. No UV gradients -> no
// texture-driven stripes, while shared flat reflective normals remain.
const SPORTZ_GLASS_UV=[.5,.5],hallGlass={...glass,fixedUV:SPORTZ_GLASS_UV},hallClear={...clear,fixedUV:SPORTZ_GLASS_UV},hallFrame=opaque('#80bcb6');
const P=(u,y,v)=>[u,v,y]; // face() expects x,z,y
const sub=(a,b)=>a.map((v,i)=>v-b[i]);const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
// Preserve exact source vertices; skip only degenerate zero-area triangles.
function tri(m,p,a,b,c){
 const n=cross(sub(b,a),sub(c,a));if(Math.hypot(...n)<=2e-7)return;
 if(p.fixedUV){const l=Math.hypot(...n);m.addTri(p.material,a,b,c,n.map(v=>v/l),[p.fixedUV,p.fixedUV,p.fixedUV],p.color);}
 else face(m,F,p,[P(...a),P(...b),P(...c)]);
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
const planRight=(a,b)=>{const l=Math.hypot(b[0]-a[0],b[1]-a[1]);return [(b[1]-a[1])/l,-(b[0]-a[0])/l]};
const shift=(a,n,d)=>[a[0]+n[0]*d,a[1]+n[1]*d];
const p3=(p,y)=>[p[0],p[1],y]; // beam's local X,Z,Y convention
function hallRoofEdge(m,a,b,top,far,wing,w){
 const L=Math.hypot(b[0]-a[0],b[1]-a[1]);if(L<.3)return;
 const n=planRight(a,b),depth=wing?.76:.85,A=shift(a,n,depth),B=shift(b,n,depth),y0=top[0],y1=top[1];
 // Actual sloped overhang, closed top/wooden underside and grey edge.
 const R=far?roof:steel,W=far?timberFar:timber;
 quad(m,R,[a[0],y0,a[1]],[b[0],y1,b[1]],[B[0],y1,B[1]],[A[0],y0,A[1]]);
 quad(m,W,[b[0],y1-.18,b[1]],[a[0],y0-.18,a[1]],[A[0],y0-.18,A[1]],[B[0],y1-.18,B[1]]);
 vertical(m,R,A,B,[y0-.18,y1-.18],[y0,y1]);
 vertical(m,R,a,A,[y0-.18,y0-.18],[y0,y0]);vertical(m,R,B,b,[y1-.18,y1-.18],[y1,y1]);
 if(wing)for(const {q:foot,h,n} of wingPosts(w)){
  const g=ground(...foot),tip=shift(foot,n,depth-.315);
  prismBox(m,foundation,foot[0]-.13,foot[0]+.13,foot[1]-.13,foot[1]+.13,g-.08,g+.12);
  beam(m,F,steel,p3(foot,g+.105),p3(foot,h-.52),.095);
  beam(m,F,steel,p3(foot,h-.73),p3(tip,h-.21),.075);
 }
 if(far)return;
 const count=Math.max(1,Math.round(L/(wing?1.35:1.75)));
 for(let k=0;k<count;k++){
  const t=(k+.5)/count,p=interp(a,b,t),q=shift(p,n,depth-.04),h=y0+(y1-y0)*t;
  // tapered light steel strut and narrow timber joist visible from below.
  beam(m,F,timber,p3(p,h-.215),p3(q,h-.215),.11,.12);
  const fr=makeFrame(...p,Math.atan2(b[1]-a[1],b[0]-a[0]));
  // Long full-depth taper: visible below wood soffit to within 15mm of fascia.
  prismAlongU(m,fr,steel,[[-.018,h-.73],[-.018,h-.282],[-depth+.015,h-.282],[-depth+.015,h-.355]],-.045,.045);

 }
}
function entranceFacade(m,b,w,far,shape){
 if(!w.outer||b.address!=='28B'||w.index!==1&&w.index!==4)return false;
 const a=w.a,c=w.b,L=Math.hypot(c[0]-a[0],c[1]-a[1]);
 const wing=isWingWall(w);
 const notch=w.index===1&&a[0]>=7.90&&a[0]<=8.0&&c[1]>a[1]&&c[1]<=9.10;
 const diagonal=w.index===4&&a[0]>=10.08&&a[1]>=9.08&&c[1]<=15.30&&c[1]>a[1];
 if(!wing&&!notch&&!diagonal)return false;
 const lo=Math.max(ground(...a),ground(...c))+.10,hi=Math.min(...w.top)-.22;
 vertical(m,shape?grey:wall,a,c,w.bottom,w.top);if(shape||hi-lo<.9)return true;
 // Narrow panes around the existing three-bay tall corner and along the
 // wing. Far panes keep the prior coarse module count, no new far mullions.
 const zones=diagonal?[[0,.48,true],[.48,1,false]]:[[0,1,true]];
 for(const [z0,z1,tall] of zones){
  const low=tall?lo:hi-.85,span=(z1-z0)*L,oldN=diagonal?(tall?3:4):Math.max(1,Math.round(L/(wing?1.3:2.7))),count=far?oldN:Math.max(1,Math.round(span/(tall?1.0:1.15)));
  let cuts=Array.from({length:count+1},(_,k)=>z0+(z1-z0)*k/count);
  if(wing){for(const x of [entrance.right,entrance.left]){const t=(x-a[0])/(c[0]-a[0]);if(t>z0&&t<z1)cuts.push(t);}cuts.sort((x,y)=>x-y);cuts=cuts.filter((t,i,arr)=>!i||t-arr[i-1]>.005/L);}
  for(let k=0;k<cuts.length-1;k++){
   const t0=cuts[k],t1=cuts[k+1],inset=Math.min(.025/L,(t1-t0)*.20),p=interp(a,c,t0),q=interp(a,c,t1),mid=(p[0]+q[0])/2,door=wing&&mid>entrance.right&&mid<entrance.left;
   // Door occupies its own actual front plane; avoid the redundant panes and
   // bars behind it below the transom. Wing glazing follows local DGM grade.
   const top=hi,lowAt=t=>door?entrance.transom+.04:wing?ground(...interp(a,c,t))+.075:low;
   const tA=t0+inset,tB=t1-inset,lowA=lowAt(tA),lowB=lowAt(tB),minLow=Math.min(lowA,lowB),maxLow=Math.max(lowA,lowB);
   if(top-maxLow<.12)continue;
   vertical(m,far?glassFar:hallGlass,interp(a,c,tA),interp(a,c,tB),[lowA,lowB],[top,top],.045);
   if(!far){
    const ww=Math.min(.045/L,(t1-t0)*.25),tC=t0+ww;
    extrudedVertical(m,hallFrame,p,interp(a,c,tC),[lowAt(t0)+.025,lowAt(tC)+.025],[top-.035,top-.035],.073);
    // Thin perimeter metal, plinth bar conforms to grade (not a tall solid skirt).
    vertical(m,hallFrame,p,q,[lowAt(t0)-.018,lowAt(t1)-.018],[lowAt(t0)+.028,lowAt(t1)+.028],.079);
    frameWall(m,hallFrame,a,c,t0,t1,top-.032,top+.018,.081);
    if(!door){
     const rows=wing?[entrance.floor+1.0,entrance.top,entrance.transom]:tall?[.2,.4,.6,.8].map(t=>low+(top-low)*t):[];
     for(const y of rows)if(y>maxLow+.075&&y<top-.075)frameWall(m,hallFrame,a,c,tC,t1-inset,y-.021,y+.021,.084);
    }
   }
  }
 }
 hallRoofEdge(m,a,c,w.top,far,wing,w);return true;
}
function facade(m,b,w,far,shape){
 if(entranceFacade(m,b,w,far,shape))return;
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
  const mat=ann?(far?filmFar:filmGlass):(far?glassFar:hall?hallGlass:glass),frame=hall?hallFrame:mullion;
  for(let i=0;i<n;i++){
   const off=.09/L,start=.05/L+(1-.1/L)*i/n,end=.05/L+(1-.1/L)*(i+1)/n;
   if(end-start<2*off)continue;
   frameWall(m,mat,a,c,start+off,end-off,lo,hi,.045);
   if(!far){
    extrudedVertical(m,frame,interp(a,c,start),interp(a,c,start+off),[lo+.06,lo+.06],[hi-.06,hi-.06],.075);
    frameWall(m,frame,a,c,start,end,lo-.035,lo+.045,.092);
    frameWall(m,frame,a,c,start,end,hi-.045,hi+.035,.092);
    if(hi-lo>2.65)frameWall(m,frame,a,c,start+off,end-off,lo+(hi-lo)*.62-.025,lo+(hi-lo)*.62+.025,.076);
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
 const ring=pyrRing(),apex=[pyramid.center[0],pyramid.apex,pyramid.center[1]],g=shape?grey:far?glassFar:hallClear,frame=shape?grey:hallFrame,e=pyramid.eave,b=pyramid.floor;
 const cap=[pyramid.center[0],pyramid.center[1]];
 for(let i=0;i<4;i++){
  const a=ring[i],q=ring[(i+1)%4];vertical(m,g,a,q,[b,b],[e,e]);tri(m,g,[q[0],e,q[1]],[a[0],e,a[1]],apex);
  if(!shape){
   const n=planRight(a,q);beam(m,F,far?steel:frame,p3(shift(interp(a,q,.02),n,.028),e-.025),p3(shift(interp(a,q,.98),n,.028),e-.025),.09,.12);
   if(!far){
    const corner=shift(a,[(a[0]-cap[0])/pyramid.half,(a[1]-cap[1])/pyramid.half],.025);beam(m,F,frame,p3(corner,b+.03),p3(corner,e-.09),.07);
    beam(m,F,frame,p3(interp(a,cap,.023),e+.07),p3(interp(a,cap,.955),pyramid.apex-.035),.08);
    for(let k=1;k<=4;k++){
     const x=interp(a,q,k/5),end=interp(x,cap,.89);
     beam(m,F,frame,p3(shift(x,n,.035),b+.025),p3(shift(x,n,.035),e-.095),.045);
     beam(m,F,frame,p3(shift(x,n,.022),e+.055),p3(shift(end,n,.022),e+(pyramid.apex-e)*.89+.025),.047);
    }
    let y=e-(e-b)*.25;beam(m,F,frame,p3(shift(interp(a,q,.02),n,.035),y),p3(shift(interp(a,q,.98),n,.035),y),.06);
   }
  }
 }
 const fr=makeFrame(...pyramid.center,pyramid.rotationDeg*Math.PI/180),hh=pyramid.half;
 box(m,fr,shape?grey:foundation,[-hh,hh],[-hh,hh],[b-.18,b-.025]);
 if(!shape){box(m,fr,far?steel:metal,[-.10,.10],[-.10,.10],[pyramid.apex-.045,pyramid.apex+.12]);}
 if(!shape&&!far){
  box(m,fr,foundation,[-hh+.12,-hh+.37],[-hh+.15,hh-.15],[b-.75,b+.02]);
  for(let i=0;i<7;i++)box(m,fr,foundation,[-.67,.67],[-hh+.23+i*.27,-hh+.23+(i+1)*.27],[b-1.42,b-i*.15-.035]);
  beam(m,fr,steel,[.75,-hh+.28,b+.65],[.75,-hh+2.10,b-.40],.042);
 }
}
function doorMesh(m,far,shape){
 if(shape)return;
 const e=entrance,mat=far?glassFar:hallGlass,wallV=wingV;
 const a=[e.right,wallV(e.right)],b=[e.left,wallV(e.left)],y0=e.floor,y1=e.top,y2=e.transom;
 // Raised double door and wide single transom, external glazing offset from
 // continuous collision wall. Frame is light grey, not turquoise mullion.
 vertical(m,mat,a,b,[y0,y0],[y1,y1],.11);vertical(m,mat,a,b,[y1+.04,y1+.04],[y2,y2],.11);
 const n=planRight(a,b),A=shift(a,n,.16),B=shift(b,n,.16),M=interp(A,B,.5);
 // True horizontal sill landing with terrain-supported side faces. The
 // DGM slope is preserved outside this limited approach; no floating wedge.
 for(const t of doorLandingTriangles())tri(m,foundation,...t);
 if(far)return;
 for(const c of [A,B,M])beam(m,F,steel,p3(c,y0),p3(c,y1),.115);
 for(const y of [y0+.05,y1,y2])beam(m,F,steel,p3(A,y),p3(B,y),.105);
 for(const c of [A,B])beam(m,F,hallFrame,p3(c,y1),p3(c,y2),.075);
 for(const t of [.45,.55]){const p=shift(interp(A,B,t),n,.08);beam(m,F,steel,p3(p,y0+.95),p3(p,y0+1.20),.034);}
}
function skewCanopyMesh(m,C,far,shape){
 const r=C.ring,y=C.y,A=r.map(p=>[p[0],y,p[1]]),B=r.map(p=>[p[0],y-.22,p[1]]);
 quad(m,shape?grey:roof,A[3],A[2],A[1],A[0]);quad(m,shape?grey:far?timberFar:timber,B[0],B[1],B[2],B[3]);
 for(let i=0;i<4;i++)vertical(m,shape?grey:steel,r[i],r[(i+1)%4],[y-.22,y-.22],[y,y]);
 for(const [x,z] of C.post){const g=ground(x,z);prismBox(m,shape?grey:foundation,x-.16,x+.16,z-.16,z+.16,g-.09,g+.15);prismBox(m,shape?grey:steel,x-.09,x+.09,z-.09,z+.09,g+.135,y-.24);}
 if(shape||far)return;
 // Two diagonal-running steel trusses under skew edges, segmented X rods.
 for(const [a,b] of [[r[0],r[1]],[r[3],r[2]]]){
  beam(m,F,steel,p3(a,y-.28),p3(b,y-.28),.13,.14);beam(m,F,steel,p3(a,y-.94),p3(b,y-.94),.13,.12);
  for(let k=0;k<4;k++){
   const p=interp(a,b,k/4),q=interp(a,b,(k+1)/4),n=planRight(a,b);
   beam(m,F,steel,p3(shift(p,n,.027),y-.34),p3(shift(q,n,.027),y-.91),.043);beam(m,F,steel,p3(shift(p,n,-.027),y-.91),p3(shift(q,n,-.027),y-.34),.043);
  }
 }
 for(let k=0;k<10;k++){
  const a=interp(r[0],r[1],(k+.5)/10),b=interp(r[3],r[2],(k+.5)/10);
  beam(m,F,timber,p3(interp(a,b,.012),y-.27),p3(interp(a,b,.988),y-.27),.13,.14);
 }
 for(const [a,b] of [[r[0],r[3]],[r[1],r[2]]])beam(m,F,steel,p3(a,y-.43),p3(b,y-.43),.15,.20);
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
 const n=far?8:24,r=part.r,ux=part.dx,uz=part.dz,pt=(d,y)=>[part.u+ux*d,y,part.v+uz*d],N=far?3:7,bend=part.bend;
 // Circular 90-degree elbow followed by a horizontal terminal run. The
 // bottom flare is integrated into the same manifold tube (no duplicate caps).
 const pts=[pt(0,part.base-.012),pt(0,part.base+.075),pt(0,part.base+.16),...Array.from({length:N+1},(_,i)=>{const a=i/N*Math.PI/2;return pt(bend*(1-Math.cos(a)),part.top-bend+bend*Math.sin(a));}),pt(bend+part.reach,part.top)];
 const paint0=shape?grey:far?steel:metal,rings=[];
 for(let i=0;i<pts.length;i++){
  let p=pts[i],a=pts[Math.max(0,i-1)],b=pts[Math.min(pts.length-1,i+1)],d=(b[0]-a[0])*ux+(b[2]-a[2])*uz,dy=b[1]-a[1],l=Math.hypot(d,dy),nx=dy/l,ny=-d/l;
  const R=i===0?r+.09:i===1?r+.065:r;
  rings.push(Array.from({length:n},(_,j)=>{let t=j*2*Math.PI/n;return [p[0]+R*(nx*ux*Math.cos(t)-uz*Math.sin(t)),p[1]+R*ny*Math.cos(t),p[2]+R*(nx*uz*Math.cos(t)+ux*Math.sin(t))]}));
 }
 for(let i=0;i<rings.length-1;i++)for(let j=0;j<n;j++){
  const k=(j+1)%n;quad(m,paint0,rings[i][k],rings[i][j],rings[i+1][j],rings[i+1][k]);
 }
 const last=pts.at(-1),prev=pts.at(-2),L=Math.hypot(...sub(last,prev)),axis=sub(last,prev).map(x=>x/L),outer=rings.at(-1),lip=outer.map(p=>interp(last,p,.79)),back=lip.map(p=>p.map((x,i)=>x-axis[i]*.18));
 for(let j=0;j<n;j++){let k=(j+1)%n;quad(m,paint0,outer[j],outer[k],lip[k],lip[j]);if(!far){quad(m,paint0,lip[j],lip[k],back[k],back[j]);const deep=last.map((x,i)=>x-axis[i]*.18);tri(m,opaque('#333936'),deep,back[k],back[j]);}else tri(m,opaque('#333936'),last,lip[k],lip[j]);}

}
export function generate(selection='all',far=false,shape=false){
 const m=new MeshCollector(),selected=bodies.filter(b=>selection==='all'||(selection==='institution'?b.address==='28':b.address!=='28'));
 for(const b of selected)shell(m,b,far,shape);
 if(selection!=='institution'){
  pyramidMesh(m,far,shape);doorMesh(m,far,shape);skewCanopyMesh(m,canopy,far,shape);canopyMesh(m,annexCanopy,far,shape,true);
  const fr=makeFrame(...ductBase.center,ductBase.rotationDeg*Math.PI/180);box(m,fr,shape?grey:foundation,[-ductBase.halfLength,ductBase.halfLength],[-ductBase.halfWidth,ductBase.halfWidth],[ductBase.top-ductBase.thickness,ductBase.top]);
  for(const q of duct)tube(m,q,far,shape);
 }
 return packToGlb(selection+(far?'-far':''),m.finalize());
}
// Isolate the unchanged 28F shell and annex canopy for a byte-level
// regression against the exact pre-SPORTZ4 reference (not shipped separately).
export function generateAnnex(far=false){
 const m=new MeshCollector();shell(m,bodies.find(b=>b.address==='28F'),far,false);canopyMesh(m,annexCanopy,far,false,true);return packToGlb('annex'+(far?'-far':''),m.finalize());
}
const rect=(x,z,r)=>[[x-r,z-r],[x+r,z-r],[x+r,z+r],[x-r,z+r]];
export function colliderSource(selection){
 const selected=bodies.filter(b=>selection==='institution'?b.address==='28':b.address!=='28'),outlines=selected.flatMap(b=>b.collisionFootprint??b.footprint.flatMap(f=>f.holes.length?f.triangles:[f.ring]));
 const circles=[],volumes=[];
 if(selection!=='institution'){
  const a=ductBase.rotationDeg*Math.PI/180,c=Math.cos(a),s=Math.sin(a),[x,z]=ductBase.center,pad=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([u,v])=>[x+u*ductBase.halfLength*c-v*ductBase.halfWidth*s,z+u*ductBase.halfLength*s+v*ductBase.halfWidth*c]);
  circles.push(...duct.map(q=>[q.u,q.v,q.r]));
  volumes.push({outline:pad,minY:ductBase.top-ductBase.thickness,maxY:ductBase.top},...[canopy,annexCanopy].map(C=>({outline:C.ring,minY:C.y-(C===canopy?.22:.18),maxY:C.y})));
  outlines.push(pyrRing(),...canopy.post.map(([x,z])=>rect(x,z,.16)),...annexCanopy.post.map(([x,z])=>rect(x,z,.1)),...bodies.find(b=>b.address==='28B').walls.flatMap(w=>wingPosts(w).map(({q})=>rect(...q,.13))));
 }
 return {schema:'0711-sportzentrum-runtime-collision/1',origin,rotationDeg,ground:{outlines,circles,surfaces:[...selected.flatMap(b=>b.lowSurfaces??[]),...(selection==='institution'?[]:doorLandingTriangles())],volumes}};
}
