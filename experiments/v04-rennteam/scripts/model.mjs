import {MeshCollector,triangulatePolygonXZ} from '../../../tools/building-kit/parts/mesh-builder.js';
import {box,beam,face,makeFrame,paint,prismAlongD,prismAlongU,toXZ} from '../../../tools/building-kit/parts/frame.js';
import {packToGlb} from '../../../tools/building-kit/parts/glb-writer.js';
import {origin,footprint as P,footprintWorld,tiers,roof,bottom,qWest,qEast,edge,frameOf,terrainAt,ground,rect} from './site.mjs';
import {chosen,wordStrokes,icons} from './marks.mjs';

const silver=paint('metal_corrugated','#b9bec4'), dark=paint('window_frame','#33383d'), steel=paint('window_frame','#a5abaf'), light=paint('window_frame','#d8d8d1'), black=paint('window_frame','#292a2b'), pale=paint('window_frame','#d3cfc4'), blue=paint('window_frame','#244271'), purple=paint('window_frame','#70569d'), green=paint('window_frame','#4c8a67'), white=paint('window_frame','#e3e7e5'), orange=paint('window_frame','#b37432');
const glass=(glow=.52)=>paint('glass','#4d666b',glow);
const greenRoof=paint('window_frame','#676c48'), gravel=paint('window_frame','#716c62'), rootF=makeFrame(0,0);
const p=(f,u,d,y)=>{const [x,z]=toXZ(f,u,d);return [x,y,z];};
const V=(mesh,f,pnt,u0,u1,d,y0,y1)=>face(mesh,f,pnt,[[u0,d,y0],[u1,d,y0],[u1,d,y1],[u0,d,y1]]);
const cap=(mesh,mat,ring,y,up=true)=>{
 const tr=triangulatePolygonXZ(ring);
 for(let i=0;i<tr.indices.length;i+=3){let vv=tr.indices.slice(i,i+3).map(k=>[...tr.vertices[k],y]);
 if(!up)vv=vv.reverse();face(mesh,rootF,mat,vv);}
};
// Horizontal ribbing uses 90-degree UV rotation of existing 256px sheet;
// 125mm repeat, no extra texture or face geometry.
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
 for(const [v,w,top] of [[a,b,roof.west],[b,c,roof.west],[c,d,roof.high],[d,e,roof.high],[e,f,roof.high],[f,g,roof.low],[g,h,roof.low],[h,qEast,roof.low],[qEast,qWest,roof.high],[qWest,a,roof.west]])W(mesh,v,w,bottom,top,silver);
 // Flat-roof step risers, as dictated by source tiers.
 W(mesh,qWest,c,roof.west,roof.high,silver);
 W(mesh,f,qEast,roof.low,roof.high,silver);
 // roof-edge coping strips, no high rail above verified crest.
 if(!far)for(const t of tiers)for(let i=0;i<t.ring.length;i++){
   const {f,L}=frameOf(t.ring[i],t.ring[(i+1)%t.ring.length]);if(L>.35)box(mesh,f,steel,[.025,L-.025],[-.12,.025],[t.height-.10,t.height+.025]);
 }
}
function window(mesh,f,u0,u1,y0,y1,near,glow=.52,divider=false){
 if(near){
  box(mesh,f,dark,[u0,u1],[.012,.09],[y0,y1]);
  V(mesh,f,glass(glow),u0+.09,u1-.09,.092,y0+.09,y1-.09);
  if(divider)box(mesh,f,dark,[(u0+u1)/2-.035,(u0+u1)/2+.035],[.092,.12],[y0+.07,y1-.07]);
  box(mesh,f,steel,[u0-.035,u1+.035],[.024,.12],[y0-.025,y0+.015]);
 }else{V(mesh,f,dark,u0,u1,.023,y0,y1);V(mesh,f,glass(glow),u0+.065,u1-.065,.031,y0+.07,y1-.07);}
}
function door(mesh,f,u0,u1,y0,y1,near){
 window(mesh,f,u0,u1,y0,y1,near,.29,true);
 if(near)for(const u of [(u0+u1)/2-.12,(u0+u1)/2+.12])box(mesh,f,steel,[u-.015,u+.015],[.13,.185],[y0+.87,y0+1.15]);
}
function upper(mesh,near){
 // North face of two-storey main tier; photo-informed window rhythm.
 const {f,L}=edge(3);const u0=.16,u1=L-.22,y0=3.92,y1=6.22;
 // Same broad band in both LODs, separated glazing strips.
 // Primary authority's frontal winter photo shows alternating silver areas
 // and dark panes; five glazed modules with narrower wing lights.
 for(let i=0;i<5;i++){const a=u0+(u1-u0)*i/5,b=u0+(u1-u0)*(i+1)/5;
   window(mesh,f,a+.22,b-.73,y0,y1,near,[.57,.18,.70,.25,.48][i],true);}
 // Lower floor continuous door/window rhythm seen in the same frontal photo.
 for(let i=0;i<5;i++){const u=.42+i*(L-.84)/5,yy=Math.max(.65,ground(f,u,0)+.03);
  if(i===1||i===4)door(mesh,f,u,u+1.50,yy,yy+2.10,near);
  else window(mesh,f,u,u+1.28,yy+.12,yy+2.03,near,.32+.1*(i%3));}
 // West shoulder recessed north entry and balcony. Dark vertical strip in
 // real plan setback, not a fictional new opening on the unseen side.
 const recess=edge(1);const r=recess.f,rr=recess.L;
 V(mesh,r,dark,.24,rr-.20,.018,.30,roof.west-.31);
 window(mesh,r,.56,rr-.58,3.40,5.55,near,.52,true);
 door(mesh,r,.65,rr-.62,.43,2.65,near);
 // South windows are not directly photographed. Retain compact upper bars
 // on main visible mass, no asserted measured module rhythm.
 const s=frameOf(qEast,qWest);for(let i=0;i<4;i++){const u=(i+.18)/4*s.L;window(mesh,s.f,u,u+s.L*.17,4.0,5.82,near,.26+.12*i);}
}
const eNorth=edge(5),entrySpan=[.52,2.30],entryY=Math.max(ground(eNorth.f,1.3,0)+.07,.42);
function lower(mesh,near){
 const {f,L}=eNorth;
 door(mesh,f,entrySpan[0],entrySpan[1],entryY,entryY+2.12,near);
 for(const u of [3.6,6.1,11.3])if(u+1.17<L-.12)window(mesh,f,u,u+1.17,entryY+.16,entryY+2.06,near,.34+.04*(u%2));
 if(8.7+1.48<L-.12)door(mesh,f,8.7,10.18,entryY,entryY+2.12,near);
}
const colliders=[];
const addCollider=(id,ring,kind='solid')=>{if(!colliders.some(c=>c.id===id))colliders.push({id,kind,ring});};
const reg=(id,f,u0,u1,d0,d1,kind)=>addCollider(id,rect(f,u0,u1,d0,d1),kind);
function ramp(mesh,near){
 const f=eNorth.f,u0=entrySpan[0]-.06,u1=entrySpan[1]+.06,d0=.05,d1=2.65;
 const top=entryY+.065,outer=Math.max(ground(f,u0,d1),ground(f,u1,d1))+.02;
 prismAlongU(mesh,f,steel,[[d0,entryY-.10],[d1,outer-.055],[d1,outer],[d0,top]],u0,u1);
 reg('grating-entry-ramp',f,u0,u1,d0,d1,'walkable-slope-proposal');
 if(near) for(let d=.17;d<d1-.04;d+=.135){const y=top+(outer-top)*(d-d0)/(d1-d0);beam(mesh,f,dark,[u0+.04,d,y+.003],[u1-.04,d,y+.003],.014,.012);}
}
function rail(mesh,far){
 // Low east roof galvanised rail, all above ground and supported at rim.
 const t=tiers[2];for(let i=0;i<t.ring.length;i++){
  // Boundary with taller main wall needs no duplicate railing.
  if(i===0)continue;const {f,L}=frameOf(t.ring[i],t.ring[(i+1)%t.ring.length]),hh=t.height;
  const d=-.12,span=[.14,L-.14];
  if(span[1]<=span[0])continue;
  if(far){V(mesh,f,steel,span[0],span[1],d,hh+.90,hh+.95);
   for(const u of [span[0],span[1]-.045])V(mesh,f,steel,u,u+.045,d,hh,hh+.92);
  }else{
   beam(mesh,f,steel,[span[0],d,hh+.94],[span[1],d,hh+.94],.046);
   beam(mesh,f,steel,[span[0],d,hh+.49],[span[1],d,hh+.49],.030);
   const count=Math.ceil(L/1.65);for(let j=0;j<=count;j++){const u=span[0]+(span[1]-span[0])*j/count;beam(mesh,f,steel,[u,d,hh-.04],[u,d,hh+.94],.043);}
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
function chimney(mesh,far){cylinder(mesh,steel,-10.65,-4.82,roof.high-.05,roof.crest,.115,far?5:12);}
function balcony(mesh,far){
 const {f,L}=edge(1),u0=.48,u1=L-.45,d0=.02,d1=1.0,top=3.44;
 box(mesh,f,dark,[u0,u1],[d0,d1],[top-.14,top]);
 reg("balcony-low-slab",f,u0,u1,d0,d1,"elevated low slab; height-aware integration pending");
 for(const u of [u0+.08,u1-.08]){
  const y=ground(f,u,d1-.10);
  if(!far)beam(mesh,f,dark,[u,d1-.10,y-.03],[u,d1-.10,top],.10);
  else V(mesh,f,dark,u-.06,u+.06,d1-.10,y,top);
  reg('balcony-post-'+u.toFixed(2),f,u-.08,u+.08,d1-.18,d1-.02,'post');
 }
 if(far){V(mesh,f,steel,u0,u1,d1,top+.9,top+.95);}
 else{
  for(const u of [u0,u1]){beam(mesh,f,steel,[u,d1,top],[u,d1,top+.99],.045);beam(mesh,f,steel,[u,d0,top+.98],[u,d1,top+.98],.045);}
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
function icon(mesh,f,mat,type,w,h,point,sw=.045){
 for(const [a,b,c,d] of icons[type])stroke(mesh,f,mat,[a*w,b*h,c*w,d*h],sw,point);
}
function banner(mesh,far){
 const {f,L}=edge(6),u0=1.28,u1=L-1.28,d=.11,y0=1.63,y1=2.75;
 if(far)V(mesh,f,white,u0,u1,d,y0,y1);else box(mesh,f,white,[u0,u1],[.045,d],[y0,y1]);
 const pt=(x,y)=>[u0+.25+x,d+.003,y0+.15+y];
 icon(mesh,f,blue,chosen.racing.symbol,.74,.72,pt,.052);
 word(mesh,f,blue,chosen.racing.name,u1-u0-1.45,.80,(x,y)=>[u0+1.16+x,d+.004,y0+.15+y],.075);
}
function fixedBox(mesh,id,f,w,l,h,mat,far){
 const u0=-w/2,u1=w/2,d0=-l/2,d1=l/2;
 const y=Math.min(...rect(f,u0,u1,d0,d1).map(([x,z])=>terrainAt(x,z)))-.03;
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
 const y=Math.max(...rect(f,u0,u1,d0,d1).map(([x,z])=>terrainAt(x,z)))+.23;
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
 const y=ground(f,0,0)-.02,d=0;
 const poly=far?[[.04,y+1.02],[.04,y+3.72],[.34,y+4.13],[.78,y+4.26],[1.04,y+4.13],[1.04,y+.97],[.48,y+.89]]:[[.04,y+1.02],[.04,y+3.48],[.08,y+3.74],[.18,y+3.94],[.34,y+4.13],[.55,y+4.22],[.78,y+4.26],[.95,y+4.21],[1.04,y+4.13],[1.04,y+.97],[.76,y+.91],[.48,y+.89],[.24,y+.94]];
 const pr=(x,h)=>[x,d,h];
 const tr=triangulatePolygonXZ(poly.map(([x,h])=>[x,-h]));
 for(let i=0;i<tr.indices.length;i+=3){
  const cs=tr.indices.slice(i,i+3).map(k=>[tr.vertices[k][0],-tr.vertices[k][1]]);
  face(mesh,f,mat,cs.map(([u,h])=>pr(u,h)));
  face(mesh,f,mat,cs.slice().reverse().map(([u,h])=>[u,d-.010,h]));
 }
 if(far)V(mesh,f,steel,-.023,.023,d,y,y+3.75);else{
  beam(mesh,f,steel,[0,d,y],[0,d,y+3.74],.036);
  beam(mesh,f,steel,[0,d,y+3.74],[.33,d,y+4.13],.036);
  beam(mesh,f,steel,[.33,d,y+4.13],[.78,d,y+4.26],.035);
 }
 const pose=(x,h)=>[.81-h,d+.005,y+1.22+x]; // rotated letterforms along cloth
 word(mesh,f,white,selected.name,2.20,.50,pose,.038);
 icon(mesh,f,white,selected.symbol,.32,.45,(x,h)=>[.80-h,d+.006,y+3.56+x],.033);
 reg(id,f,-.04,1.07,-.04,.04,'thin-flag');
}
const flagsFrame=makeFrame(-10.6,-8.2,Math.PI);
function signage(mesh,far){
 const f=flagsFrame;
 flag(mesh,far,'beach-flag-a',makeFrame(f.ox+1.22,f.oz+.16,Math.PI),green,chosen.electric);
 flag(mesh,far,'beach-flag-b',makeFrame(f.ox,f.oz,Math.PI),purple,chosen.racing);
 const s=makeFrame(-11.45,-9.15,Math.PI),y=ground(s,0,0);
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
 const f=makeFrame(-13.20,-7.9,Math.PI),w=3.2,d0=-.70,d1=.68,y=ground(f,0,0);
 // Near: six U-form stand bays. Far: readable bars and sparse wheels.
 if(far){
  for(const u of [-1.25,0,1.25]){V(mesh,f,steel,u-.025,u+.025,d0,y,y+.77);V(mesh,f,steel,u-.025,u+.025,d1,y,y+.77);V(mesh,f,steel,u-.025,u+.025,0,y+.05,y+.75);}
 }else for(let i=0;i<6;i++){
  const u=-w/2+.24+i*.54;
  const a=ground(f,u,d0),b=ground(f,u,d1);
  beam(mesh,f,steel,[u,d0,a-.03],[u,d0,y+.70],.044);
  beam(mesh,f,steel,[u,d1,b-.03],[u,d1,y+.70],.044);
  beam(mesh,f,steel,[u,d0,y+.70],[u,d1,y+.70],.044);
 }
 // A few generic bicycles make the occupied stand readable without copying a particular make.
 for(let i=0;i<(far?1:4);i++){
  const u=-1.05+i*(far?1.54:.70),pos=toXZ(f,u,0),b=makeFrame(pos[0],pos[1],Math.PI/2),base=terrainAt(...pos),r=.305;
  const frameMat=[dark,orange,black,blue][i],n=far?6:14,centers=[-.50,.50];
  for(const u of centers){
   for(let j=0;j<n;j++){
    const a=2*Math.PI*j/n,c=2*Math.PI*(j+1)/n;
    for(const d of [0,.013]){
     const vv=[[u+r*Math.cos(a),d,base+r+r*Math.sin(a)],[u+(r-.035)*Math.cos(a),d,base+r+(r-.035)*Math.sin(a)],[u+(r-.035)*Math.cos(c),d,base+r+(r-.035)*Math.sin(c)],[u+r*Math.cos(c),d,base+r+r*Math.sin(c)]];
     face(mesh,b,black,d===0?vv:vv.slice().reverse());
    }
   }
  }
  const lines=[[[-.50,base+r],[-.12,base+.69]],[[-.12,base+.69],[.19,base+.36]],[[.19,base+.36],[-.50,base+r]],[[-.12,base+.69],[.42,base+.71]],[[.42,base+.71],[.19,base+.36]],[[.42,base+.71],[.50,base+r]]];
  for(const [a,c] of lines)if(far)stroke(mesh,b,frameMat,[...a,...c],.045,(x,y)=>[x,.017,y]);else beam(mesh,b,frameMat,[a[0],.017,a[1]],[c[0],.017,c[1]],.042);
  if(!far){beam(mesh,b,black,[-.22,0,base+.76],[-.04,0,base+.76],.07);beam(mesh,b,steel,[.43,-.17,base+.83],[.43,.17,base+.83],.04);}
 }
 reg('bicycle-stand',f,-w/2,w/2,d0-.04,d1+.04,'rack');
}
function fence(mesh,far){
 // Near east lawn fence; modeled separately and with only narrow collider.
 const f=makeFrame(21.4,4.0,Math.PI/2),L=5.8,d=0;
 const y=ground(f,0,0);
 if(far){V(mesh,f,steel,-L/2,L/2,d,y+.93,y+.97);for(const u of [-L/2,0,L/2])V(mesh,f,steel,u-.035,u+.035,d,y-.10,y+.98);}
 else{
  for(const u of [-L/2,0,L/2]){const g=ground(f,u,d);beam(mesh,f,steel,[u,d,g-.03],[u,d,g+1.04],.045);}
  for(let u=-L/2+.13;u<L/2-.05;u+=.23)beam(mesh,f,steel,[u,d,ground(f,u,d)+.04],[u,d,y+1],.012);
  for(let h=.22;h<=1.01;h+=.20)beam(mesh,f,steel,[-L/2,d,y+h],[L/2,d,y+h],.014);
 }
 reg('mesh-fence',f,-L/2-.04,L/2+.04,-.04,.04,'fence');
}
export function generate(lod,{clay=false}={}){
 if(!['near','far'].includes(lod))throw Error('unknown LOD');
 colliders.length=0;addCollider('building',P);
 const far=lod==='far',m=new MeshCollector();
 shell(m,far);
 if(!clay){upper(m,!far);lower(m,!far);ramp(m,!far);rail(m,far);chimney(m,far);balcony(m,far);banner(m,far);container(m,far);van(m,far);signage(m,far);stand(m,far);fence(m,far);}
 return {glb:packToGlb('rennteam standalone '+lod,m.finalize()),colliders:structuredClone(colliders)};
}
