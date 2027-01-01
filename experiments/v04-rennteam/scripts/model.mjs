import {MeshCollector,triangulatePolygonXZ} from '../../../tools/building-kit/parts/mesh-builder.js';
import {box,beam,face,makeFrame,paint,prismAlongD,prismAlongU,toXZ} from '../../../tools/building-kit/parts/frame.js';
import {packToGlb} from '../../../tools/building-kit/parts/glb-writer.js';
import {origin,footprint as P,footprintWorld,tiers,roof,bottom,qWest,qEast,northCut,edge,frameOf,terrainAt,ground,rect} from './site.mjs';
import {terrainAt as gameY} from '../../../tools/building-kit/lib/lod2.mjs';
import {hexToLinearRgb} from '../../../tools/building-kit/parts/shared-palette.js';
import {chosen,wordStrokes,wordPolygons,solidIcons} from './marks.mjs';

const silver=paint('metal_corrugated_sharp','#c1c5c8'), dark=paint('window_frame','#33383d'), steel=paint('window_frame','#a5abaf'), light=paint('window_frame','#d8d8d1'), black=paint('window_frame','#292a2b'), pale=paint('window_frame','#d3cfc4'), blue=paint('window_frame','#244271'), purple=paint('window_frame',chosen.racing.color), green=paint('window_frame',chosen.electric.color), white=paint('window_frame','#e3e7e5'), orange=paint('window_frame','#b37432');
const glass=(glow=.52)=>paint('glass','#b1bec3',glow);
const polished=paint('metal_polished','#e1e4e6'), panel=paint('window_frame','#b9c9cc');
const greenRoof=paint('window_frame','#676c48'), gravel=paint('window_frame','#716c62'), rootF=makeFrame(0,0);
const p=(f,u,d,y)=>{const [x,z]=toXZ(f,u,d);return [x,y,z];};
function V(mesh,f,pnt,u0,u1,d,y0,y1){
 // The common glass texture includes louvre lines. These photographed panes
 // are not louvred: sample a narrow neutral strip of that same shared map,
 // retaining the shared reflective shader and per-pane night emission.
 if(pnt.material==='glass'){
  const a=p(f,u0,d,y0),b=p(f,u1,d,y0),c=p(f,u1,d,y1),e=p(f,u0,d,y1);
  mesh.addQuad(pnt.material,a,b,c,e,[f.nx,0,f.nz],[[.281,.10],[.284,.10],[.284,.90],[.281,.90]],pnt.color);
 }else face(mesh,f,pnt,[[u0,d,y0],[u1,d,y0],[u1,d,y1],[u0,d,y1]]);
}
const cap=(mesh,mat,ring,y,up=true)=>{
 const tr=triangulatePolygonXZ(ring);
 for(let i=0;i<tr.indices.length;i+=3){let vv=tr.indices.slice(i,i+3).map(k=>[...tr.vertices[k],y]);
 if(!up)vv=vv.reverse();face(mesh,rootF,mat,vv);}
};
// Horizontal ribbing uses 90-degree UV rotation of existing 256px sheet;
// 142.9mm repeat, sharp bright ribs/dark troughs in shared 256px material; no extra face geometry.
function sheet(mesh,f,L,y0,y1,mat=silver){
 const a=p(f,0,0,y0),b=p(f,L,0,y0),c=p(f,L,0,y1),d=p(f,0,0,y1);
 mesh.addQuad(mat.material,a,b,c,d,[f.nx,0,f.nz],[[y0/2,0],[y0/2,L/2],[y1/2,L/2],[y1/2,0]],mat.color);
}
const W=(mesh,a,b,lo,hi,mat)=>{const {f,L}=frameOf(a,b);sheet(mesh,f,L,lo,hi,mat);};
function shell(mesh,far){
 // One continuous external shell; no buried doubled volume interfaces.
 const [a,b,c,d,e,f,g,h]=P;
 cap(mesh,steel,[a,b,c,d,e,f,g,h],bottom,false);
 for(const t of tiers)cap(mesh,t.green?greenRoof:gravel,t.ring,t.height);
 for(const [v,w,top] of [[a,b,roof.high],[b,c,roof.high],[c,d,roof.high],[d,northCut,roof.high],[northCut,e,roof.low],[e,f,roof.low],[f,g,roof.low],[g,h,roof.low],[h,qEast,roof.low],[qEast,a,roof.high]])W(mesh,v,w,bottom,top,silver);
 // One actual visible roof riser; the west notch no longer has a fictitious lower annex.
 W(mesh,northCut,qEast,roof.low,roof.high,silver);
 // roof-edge coping strips, no high rail above verified crest.
 if(!far)for(const t of tiers)for(let i=0;i<t.ring.length;i++){
   const {f,L}=frameOf(t.ring[i],t.ring[(i+1)%t.ring.length]);if(L>.35)box(mesh,f,steel,[.15,L-.15],[-.12,.025],[t.height-.10,t.height+.025]);
 }
}
function window(mesh,f,u0,u1,y0,y1,near,glow=.52,divider=false){
 if(near){
  box(mesh,f,dark,[u0,u1],[.012,.09],[y0,y1]);
  V(mesh,f,glass(glow),u0+.09,u1-.09,.092,y0+.09,y1-.09);
  if(divider)box(mesh,f,dark,[(u0+u1)/2-.035,(u0+u1)/2+.035],[.092,.12],[y0+.07,y1-.07]);
  box(mesh,f,steel,[u0-.035,u1+.035],[.024,.12],[y0-.025,y0+.015]);
 }else{V(mesh,f,dark,u0,u1,.023,y0,y1);V(mesh,f,glass(glow),u0+.065,u1-.065,.031,y0+.07,y1-.07);if(divider)V(mesh,f,dark,(u0+u1)/2-.035,(u0+u1)/2+.035,.038,y0+.07,y1-.07);}
}
function door(mesh,f,u0,u1,y0,y1,near){
 window(mesh,f,u0,u1,y0,y1,near,.29,true);
 if(near)for(const u of [(u0+u1)/2-.12,(u0+u1)/2+.12])box(mesh,f,steel,[u-.015,u+.015],[.13,.185],[y0+.87,y0+1.15]);
}
// P5 north facade: 10 openings, east to west. E/F is a real plan notch,
// so fit the regular rhythm on its two faces (the first door keeps the exact
// ramp collider and position); identical lintel and width on all ten.
const eNorth=edge(5),wNorth=edge(3),entrySpan=[.52,2.30],entryY=Math.max(ground(eNorth.f,1.3,0)+.07,.42);
const commonLintel=entryY+2.12;
export const northOpenings=Array.from({length:10},(_,i)=>({
 edge:i<4?5:3,center:i<4?1.41+i*3.35:.90+(i-4)*2.91,
 kind:i%3===0?'door':'window',width:1.78,top:commonLintel,
}));
export const ribbon={start:.035,end:frameOf(P[3],northCut).L-.035,bottom:roof.low+.035,top:roof.high-.99,modules:5};
function upper(mesh,near){
 const {f}=frameOf(P[3],northCut),{start,end,bottom:y0,top:y1,modules}=ribbon;
 // A single continuous anthracite frame. Every module has a pale infill,
 // broad reflective clear-looking pane and narrow operable wing, separated
 // by dark mullions. Opaque reflection proxy, no unobserved interiors.
 V(mesh,f,dark,start,end,.025,y0,y1);
 const length=(end-start-.10)/modules;
 for(let i=0;i<modules;i++){
  const a=start+.05+i*length,b=a+length,py=y0+.055,pt=y1-.055;
  V(mesh,f,panel,a+.01,a+length*.28,.039,py,pt);
  V(mesh,f,glass([.57,.18,.70,.25,.48][i]),a+length*.30,a+length*.73,.039,py,pt);
  V(mesh,f,glass([.31,.10,.53,.17,.35][i]),a+length*.76,b-.055,.039,py,pt);
  if(near)box(mesh,f,dark,[a+length*.73,a+length*.76],[.032,.067],[py,pt]);
 }
 // Recessed west entry/balcony visible in R3/R4. No invented rear windows.
 const recess=edge(1);const r=recess.f,rr=recess.L;
 V(mesh,r,dark,.24,rr-.20,.018,.30,ribbon.top+.06);
 window(mesh,r,.56,rr-.58,3.54,4.94,near,.52,true);
 door(mesh,r,.65,rr-.62,.43,commonLintel,near);
}
function lower(mesh,near){
 for(const o of northOpenings){const {f}=edge(o.edge),u0=o.center-o.width/2,u1=o.center+o.width/2;
  const y=Math.min(commonLintel-.8,Math.max(entryY,ground(f,o.center,0)+.04));
  if(o.kind==='door')door(mesh,f,u0,u1,y,o.top,near);
  else window(mesh,f,u0,u1,y+.06,o.top,near,.35+.08*(o.center%2));
 }
}

// The activated east terrain is rendered on a different quantized grid than
// the pinned 1m source crop. Seat separate props on the actual game grid.
const runtimeY=(x,z)=>gameY(origin[0]+x,origin[2]+z)-origin[1];
const runtimeGround=(f,u,d)=>runtimeY(...toXZ(f,u,d));
const colliders=[];
const surfaces=[];
const volumes=[];
const addCollider=(id,ring,kind='solid')=>{if(!colliders.some(c=>c.id===id))colliders.push({id,kind,ring});};
const reg=(id,f,u0,u1,d0,d1,kind)=>addCollider(id,rect(f,u0,u1,d0,d1),kind);
function ramp(mesh,near){
 const f=eNorth.f,u0=entrySpan[0]-.06,u1=entrySpan[1]+.06,d0=.05,d1=2.65;
 const top=entryY+.065,outer=Math.max(runtimeGround(f,u0,d1),runtimeGround(f,u1,d1))+.02;
 prismAlongU(mesh,f,steel,[[d0,entryY-.10],[d1,outer-.055],[d1,outer],[d0,top]],u0,u1);
 reg('grating-entry-ramp',f,u0,u1,d0,d1,'walkable-slope-proposal');
 const a=p(f,u0,d0,top),b=p(f,u1,d0,top),c=p(f,u1,d1,outer),e=p(f,u0,d1,outer);
 surfaces.push([a,c,b],[a,e,c]);
 if(near) for(let d=.17;d<d1-.04;d+=.135){const y=top+(outer-top)*(d-d0)/(d1-d0);beam(mesh,f,dark,[u0+.04,d,y+.003],[u1-.04,d,y+.003],.014,.012);}
}
function rail(mesh,far){
 // Low east roof galvanised rail, all above ground and supported at rim.
 const t=tiers[1];for(let i=0;i<t.ring.length;i++){
  // Boundary with taller main wall needs no duplicate railing.
  if(i===t.ring.length-1)continue;const {f,L}=frameOf(t.ring[i],t.ring[(i+1)%t.ring.length]),hh=t.height;
  const d=-.12,span=[.14,L-.14];
  if(span[1]<=span[0])continue;
  if(far){V(mesh,f,steel,span[0],span[1],d,hh+.90,hh+.95);
   V(mesh,makeFrame(f.ox,f.oz,Math.atan2(-f.tz,-f.tx)),steel,-span[1],-span[0],-d+.01,hh+.90,hh+.95);
   for(const u of [span[0],span[1]-.045])V(mesh,f,steel,u,u+.045,d,hh,hh+.90);
  }else{
   beam(mesh,f,steel,[span[0],d,hh+.94],[span[1],d,hh+.94],.046);
   beam(mesh,f,steel,[span[0],d,hh+.49],[span[1],d,hh+.49],.030);
   const count=Math.ceil(L/1.65);for(let j=0;j<=count;j++){const u=span[0]+(span[1]-span[0])*j/count;beam(mesh,f,steel,[u,d,hh-.04],[u,d,hh+.916],.043);}
  }
 }
}
function cylinder(mesh,mat,cx,cz,y0,y1,r,n){
 for(let i=0;i<n;i++){const a=2*Math.PI*i/n,b=2*Math.PI*(i+1)/n;
  const x=cx+r*Math.cos(a),z=cz+r*Math.sin(a),xx=cx+r*Math.cos(b),zz=cz+r*Math.sin(b);
  face(mesh,rootF,mat,[[xx,zz,y0],[x,z,y0],[x,z,y1],[xx,zz,y1]]);
  face(mesh,rootF,mat,[[cx,cz,y1],[xx,zz,y1],[x,z,y1]]);
  face(mesh,rootF,mat,[[cx,cz,y0],[x,z,y0],[xx,zz,y0]]);
 }
}
// R3 fitted tip ray at the source crest intersects the roof behind the
// visible west return: former placement projected off the top of the photo.
export const chimneyXZ=[-9.32,-1.36];
function chimney(mesh,far){cylinder(mesh,polished,...chimneyXZ,roof.high-.05,roof.crest,.155,far?8:24);}
function balcony(mesh,far){
 const {f,L}=edge(1),u0=.48,u1=L-.45,d0=.02,d1=1.0,top=3.44;
 box(mesh,f,dark,[u0,u1],[d0,d1],[top-.14,top]);
 reg("balcony-low-slab",f,u0,u1,d0,d1,"elevated low slab");
 volumes.push({outline:rect(f,u0,u1,d0,d1),minY:top-.14,maxY:top});
 for(const u of [u0+.08,u1-.08]){
  const y=runtimeGround(f,u,d1-.10);
  if(!far)beam(mesh,f,dark,[u,d1-.10,y-.03],[u,d1-.10,top-.14],.10);
  else V(mesh,f,dark,u-.06,u+.06,d1-.10,y,top-.14);
  reg('balcony-post-'+u.toFixed(2),f,u-.08,u+.08,d1-.18,d1-.02,'post');
 }
 if(far){V(mesh,f,steel,u0,u1,d1,top+.9,top+.95);}
 else{
  for(const u of [u0,u1]){beam(mesh,f,steel,[u,d1,top],[u,d1,top+.9575],.045);beam(mesh,f,steel,[u,d0,top+.98],[u,d1-.023,top+.98],.045);}
  beam(mesh,f,steel,[u0,d1,top+.98],[u1,d1,top+.98],.045);
  for(let i=1;i<8;i++){const u=u0+(u1-u0)*i/8;beam(mesh,f,steel,[u,d1-.03,top+.08],[u,d1-.03,top+.94],.028);}
  for(const u of [u0+.07,u1-.07])beam(mesh,f,dark,[u,d1-.07,top-.12],[u,d0+.08,top-1.10],.09);
 }
}
function stroke(mesh,f,mat,[x0,y0,x1,y1],width,point){
 const dx=x1-x0,dy=y1-y0,len=Math.hypot(dx,dy);if(len<.00001)return;
 const nx=-dy/len*width/2,ny=dx/len*width/2;
 const q=[[x0+nx,y0+ny],[x0-nx,y0-ny],[x1-nx,y1-ny],[x1+nx,y1+ny]];
 face(mesh,f,mat,q.map(([x,y])=>point(x,y)));
}
function word(mesh,f,mat,name,w,h,point,sw=.035){for(const s of wordStrokes(name,w,h))stroke(mesh,f,mat,s,sw,point);}
// Filled original polygons: triangulate the face in the same orientation as
// the existing wall frame; no texture/font assets or actual company logos.
function fill(mesh,f,mat,poly,point){
 const t=triangulatePolygonXZ(poly.map(([u,y])=>[u,-y]));
 for(let i=0;i<t.indices.length;i+=3){const q=t.indices.slice(i,i+3).map(k=>[t.vertices[k][0],-t.vertices[k][1]]);face(mesh,f,mat,q.map(([u,y])=>point(u,y)));}
}
function solidWord(mesh,f,mat,name,w,h,point){for(const [i,poly] of wordPolygons(name,w,h).entries())fill(mesh,f,mat,poly,(x,y)=>{const p=point(x,y);p[1]+=.002*(i%5);return p;});}
function solidIcon(mesh,f,mat,type,w,h,point){for(const [i,poly] of solidIcons[type].entries())fill(mesh,f,mat,poly.map(([u,y])=>[u*w,y*h]),(x,y)=>{const p=point(x,y);p[1]+=.002*i;return p;});}
export const bannerFraction=.40;
export const bannerDoorSpan=(()=>{const L=edge(6).L,right=L-.52-L*bannerFraction-.30;return [right-.85,right];})();
function banner(mesh,far){
 const {f,L}=edge(6),u1=L-.52,u0=u1-L*bannerFraction,y0=1.63,y1=2.75,depth=.082;
 // A dark solid door is to the left of the white cloth, as R1 shows it.
 if(far)V(mesh,f,dark,...bannerDoorSpan,.075,.35,2.47);else box(mesh,f,dark,bannerDoorSpan,[.012,.075],[.35,2.47]);
 const fold=(u,y)=>far?depth:depth+.022*Math.sin(u*8.3)+.018*Math.cos(y*13+u*2.9);
 const point=(u,y,offset=0)=>[u,fold(u,y)+offset,y];
 const n=far?1:5,m=far?1:3;
 for(let i=0;i<n;i++)for(let j=0;j<m;j++){
  const a=u0+(u1-u0)*i/n,b=u0+(u1-u0)*(i+1)/n,c=y0+(y1-y0)*j/m,d=y0+(y1-y0)*(j+1)/m;
  const clothTint=!far&&(i+j)%3===1?paint('window_frame','#f3f0e8'):white;
  face(mesh,f,clothTint,[point(a,c),point(b,c),point(b,d)]);
  face(mesh,f,clothTint,[point(a,c),point(b,d),point(a,d)]);
 }
 // Small offset over the shallow wrinkles keeps all bold lettering legible.
 const mark=(x,y)=>point(u0+.15+x,y0+.20+y,far?.007:.058);
 solidIcon(mesh,f,purple,chosen.racing.symbol,.63,.69,mark);
 solidWord(mesh,f,purple,chosen.racing.name,u1-u0-.99,.70,(x,y)=>point(u0+.85+x,y0+.20+y,far?.007:.058));
}

function fixedBox(mesh,id,f,w,l,h,mat,far){
 const u0=-w/2,u1=w/2,d0=-l/2,d1=l/2;
 const y=Math.min(...rect(f,u0,u1,d0,d1).map(([x,z])=>runtimeY(x,z)))-.03;
 box(mesh,f,mat,[u0,u1],[d0,d1],[y,y+h]);reg(id,f,u0,u1,d0,d1);
 return {y,u0,u1,d0,d1};
}
function container(mesh,far){
 const f=makeFrame(13.5,-8.70,0.035);
 const {y,u0,u1,d0,d1}=fixedBox(mesh,'pale-container',f,5.85,2.42,2.52,pale,far);
 // Vertical corrugations on separate freight container and embossed end doors.
 if(!far){
  for(const u of [u0+.08,u1-.08])for(const d of [d0+.08,d1-.08])box(mesh,f,steel,[u-.04,u+.04],[d-.045,d+.045],[y+.06,y+2.49]);
  for(let u=u0+.12;u<u1-.06;u+=.18)beam(mesh,f,steel,[u,d1+.005,y+.10],[u,d1+.005,y+2.41],.028);
  for(let u=u0+.10;u<u1-.05;u+=.21)beam(mesh,f,steel,[u,d0-.006,y+.10],[u,d0-.006,y+2.42],.028);
 }
}
function van(mesh,far){
 // Generic parked van silhouette: no vehicle brand, plate or proprietary mark.
 const f=makeFrame(10.7,-12.5,.038),u0=-2.56,u1=2.56,d0=-1.05,d1=1.05;
 const y=Math.max(...rect(f,u0,u1,d0,d1).map(([x,z])=>runtimeY(x,z)))+.23;
 reg('parked-van',f,u0-.02,u1+.02,d0-.12,d1+.12,'vehicle');
 const profile=[[u0,y+.02],[u1,y+.02],[u1,y+.82],[1.68,y+1.20],[1.25,y+1.63],[-2.35,y+1.63],[u0,y+1.48]];
 prismAlongD(mesh,f,blue,profile,d0,d1);
 for(const [d,sign] of [[d0,-1],[d1,1]]){
  const ff=sign===1?f:makeFrame(f.ox,f.oz,Math.atan2(-f.tz,-f.tx));
  const dd=sign===1?d:-d; // glass not emissive
  if(sign===1){
   V(mesh,ff,black,.65,1.47,dd+.008,y+.83,y+1.31);
   // Three-step fictional chequer pattern, same scale in both LODs.
   for(let i=0;i<3;i++)for(let j=0;j<2;j++)if((i+j)%2===0)V(mesh,ff,white,u0+.13+i*.36,u0+.43+i*.36,dd+.010,y+.40+j*.32,y+.68+j*.32);
  }
  for(const u of [-1.62,1.51]){
   // Disc tires in van side plane (closed side and barrel), no trademark.
   const n=far?6:14,r=.35,x=sign===1?u:-u,zc=dd+.025,cy=y-.08;
   for(let i=0;i<n;i++){const a=i*2*Math.PI/n,b=(i+1)*2*Math.PI/n;
    const A=[x+r*Math.cos(a),zc,cy+r*Math.sin(a)],B=[x+r*Math.cos(b),zc,cy+r*Math.sin(b)];
    face(mesh,ff,black,[[x,zc,cy],A,B]);}
  }
 }
}
function flag(mesh,far,id,f,mat,selected){
 const y=runtimeGround(f,0,0)-.02,d=0;
 // Broad feather (up to 1.39m), curved leading edge and pointed top.
 // Exact previous collision envelopes stay: cloth slight overhang <0.40m.
 const shape=[[.04,.94],[.04,3.25],[.10,3.62],[.25,3.96],[.51,4.19],[.88,4.31],[1.39,4.42],[1.22,3.98],[1.24,2.81],[1.39,1.40],[1.07,1.29],[.65,1.16],[.27,1.03]];
 const poly=(far?shape.filter((_,i)=>![2,4,7,10].includes(i)):shape).map(([u,h])=>[u,y+h]);
 const fold=(u,h)=>far?0:.008*Math.sin(u*4.5)*Math.sin((h-y)*2.1);
 const pr=(x,h)=>[x,d+fold(x,h),h],tr=triangulatePolygonXZ(poly.map(([x,h])=>[x,-h]));
 for(let i=0;i<tr.indices.length;i+=3){const cs=tr.indices.slice(i,i+3).map(k=>[tr.vertices[k][0],-tr.vertices[k][1]]);face(mesh,f,mat,cs.map(([u,h])=>pr(u,h)));face(mesh,f,mat,cs.slice().reverse().map(([u,h])=>[u,d-.010+fold(u,h),h]));}
 if(far)V(mesh,f,steel,-.023,.023,d,y,y+3.45);else{
  for(let i=0;i<6;i++){const a=i===0?[0,0]:shape[i-1],b=shape[i];beam(mesh,f,steel,[a[0],d,y+a[1]],[b[0],d,y+b[1]],.035);}
 }
 const pose=(x,h)=>[1.13-h,d+(far?.005:.018),y+1.75+x];
 solidWord(mesh,f,white,selected.name,2.18,.80,pose);
 solidIcon(mesh,f,white,selected.symbol,.32,.49,(x,h)=>[1.02-h,d+(far?.006:.019),y+1.35+x]);
 reg(id,f,-.04,1.07,-.04,.04,'thin-flag');
}

const flagsFrame=makeFrame(-10.6,-8.2,Math.PI);
function signage(mesh,far){
 const f=flagsFrame;
 flag(mesh,far,'beach-flag-a',makeFrame(f.ox+1.22,f.oz+.16,Math.PI),green,chosen.electric);
 flag(mesh,far,'beach-flag-b',makeFrame(f.ox,f.oz,Math.PI),purple,chosen.racing);
 const s=makeFrame(-11.45,-9.15,Math.PI),y=runtimeGround(s,0,0);
 if(far){V(mesh,s,blue,-.64,.64,.04,y+.37,y+1.42);for(const u of [-.67,.67])V(mesh,s,steel,u-.035,u+.035,.035,y-.02,y+1.46);}
 else{
  box(mesh,s,blue,[-.64,.64],[-.025,.045],[y+.37,y+1.42]);
  for(const u of [-.67,.67])box(mesh,s,steel,[u-.035,u+.035],[-.05,.05],[y-.04,y+1.46]);
 }
 // Generic wayfinding label (no university logos).
 if(!far){word(mesh,s,white,'10/2',1.18,.31,(x,h)=>[-.59+x,.050,y+1.04+h],.025);
  for(let i=0;i<3;i++)V(mesh,s,white,-.55,.18-.13*i,.050,y+.77-.14*i,y+.80-.14*i);}
 reg('two-post-wayfinding',s,-.71,.71,-.06,.06,'thin-sign');
}
function stand(mesh,far){
 const f=makeFrame(-13.20,-7.9,Math.PI),w=3.2,d0=-.70,d1=.68,y=runtimeGround(f,0,0);
 // Near: six U-form stand bays. Far: readable bars and sparse wheels.
 if(far){
  for(const u of [-1.25,0,1.25]){V(mesh,f,steel,u-.025,u+.025,d0,y,y+.77);V(mesh,f,steel,u-.025,u+.025,d1,y,y+.77);V(mesh,f,steel,u-.025,u+.025,0,y+.05,y+.75);}
 }else for(let i=0;i<6;i++){
  const u=-w/2+.24+i*.54;
  const a=runtimeGround(f,u,d0),b=runtimeGround(f,u,d1);
  beam(mesh,f,steel,[u,d0,a-.03],[u,d0,y+.70],.044);
  beam(mesh,f,steel,[u,d1,b-.03],[u,d1,y+.70],.044);
  beam(mesh,f,steel,[u,d0,y+.70],[u,d1,y+.70],.044);
 }
 // A few generic bicycles make the occupied stand readable without copying a particular make.
 for(let i=0;i<(far?1:4);i++){
  const u=-1.05+i*(far?1.54:.70),pos=toXZ(f,u,0),b=makeFrame(pos[0],pos[1],Math.PI/2),base=runtimeY(...pos),r=.305;
  const frameMat=[dark,orange,black,blue][i],n=far?6:14,centers=[-.50,.50];
  for(const u of centers){
   for(let j=0;j<n;j++){
    const a=2*Math.PI*j/n,c=2*Math.PI*(j+1)/n;
    for(const d of [0,.013]){
     const vv=[[u+r*Math.cos(a),d,base+r+r*Math.sin(a)],[u+(r-.035)*Math.cos(a),d,base+r+(r-.035)*Math.sin(a)],[u+(r-.035)*Math.cos(c),d,base+r+(r-.035)*Math.sin(c)],[u+r*Math.cos(c),d,base+r+r*Math.sin(c)]];
     face(mesh,b,black,d===0?vv:vv.slice().reverse());
     if(!far&&d===0){
       const rear=vv.map(v=>[v[0],.013,v[2]]);
       face(mesh,b,black,[vv[0],rear[0],rear[3],vv[3]]);
       face(mesh,b,black,[vv[2],rear[2],rear[1],vv[1]]);
     }
    }
   }
  }
  const lines=[[[-.50,base+r],[-.12,base+.69]],[[-.12,base+.69],[.19,base+.36]],[[.19,base+.36],[-.50,base+r]],[[-.12,base+.69],[.42,base+.71]],[[.42,base+.71],[.19,base+.36]],[[.42,base+.71],[.50,base+r]]];
  for(const [i,[a,c]] of lines.entries()){const d=far?.058+i*.004:-.05-i*.004;if(far)stroke(mesh,b,frameMat,[...a,...c],.045,(x,y)=>[x,d,y]);else beam(mesh,b,frameMat,[a[0],d,a[1]],[c[0],d,c[1]],.042);}
  if(!far){beam(mesh,b,black,[-.22,0,base+.76],[-.04,0,base+.76],.07);beam(mesh,b,steel,[.43,-.17,base+.83],[.43,.17,base+.83],.04);}
 }
 if(far){
   // A narrow wheel silhouette at the last actual near rack bay, not an
   // invented additional parking position. Two-sided diamond rings.
   const pos=toXZ(f,-1.05+3*.70,0),b=makeFrame(pos[0],pos[1],Math.PI/2),base=runtimeY(...pos),r=.305;
   for(const u of [-.50,.50])for(const d of [0,.013])for(let i=0;i<4;i++){
     const a=i*Math.PI/2,c=(i+1)*Math.PI/2;
     const vv=[[u+r*Math.cos(a),d,base+r+r*Math.sin(a)],[u+(r-.035)*Math.cos(a),d,base+r+(r-.035)*Math.sin(a)],[u+(r-.035)*Math.cos(c),d,base+r+(r-.035)*Math.sin(c)],[u+r*Math.cos(c),d,base+r+r*Math.sin(c)]];
     // Single-sided each opposite surface, 32 triangles would exceed the
     // strict far cap. Use four coarse stroke triangles per side instead.
     const q=[vv[0],vv[2],vv[3]];face(mesh,b,black,d===0?q:q.slice().reverse());
   }
 }
 reg('bicycle-stand',f,-w/2,w/2,d0-.04,d1+.04,'rack');
}
function fence(mesh,far){
 // Near east lawn fence; modeled separately and with only narrow collider.
 const f=makeFrame(21.4,4.0,Math.PI/2),L=5.8,d=0;
 const y=runtimeGround(f,0,0);
 if(far){V(mesh,f,steel,-L/2,L/2,d,y+.93,y+.97);V(mesh,makeFrame(f.ox,f.oz,Math.atan2(-f.tz,-f.tx)),steel,-L/2,L/2,-d+.01,y+.93,y+.97);for(const u of [-L/2,0,L/2])V(mesh,f,steel,u-.035,u+.035,d,y-.10,y+.93);}
 else{
  for(const u of [-L/2,0,L/2]){const g=runtimeGround(f,u,d);beam(mesh,f,steel,[u,d,g-.03],[u,d,g+1.04],.045);}
  for(let u=-L/2+.13;u<L/2-.05;u+=.23)beam(mesh,f,steel,[u,d,runtimeGround(f,u,d)+.04],[u,d,y+1],.012);
  for(let h=.22;h<=1.01;h+=.20)beam(mesh,f,steel,[-L/2,d,y+h],[L/2,d,y+h],.014);
 }
 reg('mesh-fence',f,-L/2-.04,L/2+.04,-.04,.04,'fence');
}
export function generate(lod,{clay=false}={}){
 if(!['near','far'].includes(lod))throw Error('unknown LOD');
 colliders.length=0;surfaces.length=0;volumes.length=0;addCollider('building',P);
 const far=lod==='far',m=new MeshCollector();
 shell(m,far);
 if(!clay){upper(m,!far);lower(m,!far);ramp(m,!far);rail(m,far);chimney(m,far);balcony(m,far);banner(m,far);container(m,far);van(m,far);signage(m,far);stand(m,far);fence(m,far);}
 if(far){
   // Pair the existing glass batch with one opaque shared material. Colour-compensate
   // the frame/roof/prop tints for the darker distant sheet texture.
   const target=m._bucket('metal_corrugated_sharp'),factor=hexToLinearRgb('#e0e2e2').map((v,i)=>v/hexToLinearRgb('#a6a8aa')[i]);
   for(const name of ['window_frame','metal_polished']){
     const b=m.buckets.get(name);if(!b)continue;const base=target.pos.length/3;
     target.pos.push(...b.pos);target.nor.push(...b.nor);
     for(let i=0;i<b.pos.length/3;i++){target.uv.push(b.pos[i*3+1]/2,b.uv[i*2+1]);target.col.push(...b.col.slice(i*4,i*4+3).map((v,k)=>Math.min(1,v*factor[k])),b.col[i*4+3]);}
     target.idx.push(...b.idx.map(i=>i+base));m.buckets.delete(name);
   }
 }
 return {glb:packToGlb('rennteam standalone '+lod,m.finalize()),colliders:structuredClone(colliders),surfaces:structuredClone(surfaces),volumes:structuredClone(volumes)};
}
