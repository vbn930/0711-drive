import fs from 'node:fs';
import {MeshCollector,triangulatePolygonXZ,signedAreaXZ} from '../../../tools/building-kit/parts/mesh-builder.js';
import {box,makeFrame,paint,face,plate,beam,toXZ} from '../../../tools/building-kit/parts/frame.js';
import {columnRow} from '../../../tools/building-kit/parts/columns.js';
import {packToGlb} from '../../../tools/building-kit/parts/glb-writer.js';
import {terrainAt} from '../../../tools/building-kit/lib/lod2.mjs';
import {parseChunkBuildings} from '../../../src/world3d/chunkBuildingsCodec.ts';
import {turn} from '../../../tools/building-kit/lib/views.js';

export const lod2Ids=['DEBW_5221000Qc2p','DEBW_5221000QulG'];
export const excludedIds=['DEBW_522pp00005r','DEBW_522uJ000015','DEBW_5221000Qwnz'];
export const origin=[-580,0,264],rotationDeg=-3.868;
const chunkOrigin=[-750,0,250], source=parseChunkBuildings(fs.readFileSync(new URL('../../../assets/world/campus/chunks/c_2029_21594/buildings.json',import.meta.url),'utf8'));
const round=v=>Math.round(v*1e6)/1e6;
const local=(x,y,z)=>turn([x+chunkOrigin[0]-origin[0],y,z+chunkOrigin[2]-origin[2]],-rotationDeg).map(round);
export const world=(x,z)=>{let [wx,,wz]=turn([x,0,z],rotationDeg);return [wx+origin[0],wz+origin[2]];};
export const groundAt=(x,z)=>terrainAt(...world(x,z));
const F=makeFrame(0,0);
const concrete=paint('concrete_precast','#c5c6bf'),silver=paint('metal_panel','#bcc3c6'),farSilver=paint('concrete_precast','#bcc3c6');
const glass=paint('glass','#466d80',.55),farGlass=paint('far_windows','#466d80',.55);
const dark=paint('glass','#304d5b',.5),frame=paint('window_frame','#777f82'),black=paint('window_frame','#414b50');
const pale=paint('concrete_precast','#dbdcd8'),blue=paint('window_frame','#1574b5'),red=paint('window_frame','#b9463e');
const translucent=paint('glass_roof','#9fbac1',1),roof=paint('concrete_precast','#83847c'),grey=paint('concrete_precast','#b6b6b6');
// Keep far's single opaque material, but match each near shell/roof/detail tint.
const farFrame=paint('concrete_precast','#777f82'),farTranslucent=paint('concrete_precast','#808d89');

function clean(r) {
 const out=[];
 for(const p of r)if(!out.length||Math.hypot(p[0]-out.at(-1)[0],p[2]-out.at(-1)[2])>.025)out.push(p);
 if(out.length>3&&Math.hypot(out[0][0]-out.at(-1)[0],out[0][2]-out.at(-1)[2])<.025)out.pop();
 // Drop only nearly straight vertices (under 2 cm off the joined edge).
 let changed=true;
 while(changed&&out.length>3){changed=false;for(let i=0;i<out.length;i++){
  const a=out[(i+out.length-1)%out.length],b=out[i],c=out[(i+1)%out.length],dx=c[0]-a[0],dz=c[2]-a[2],len=Math.hypot(dx,dz);
  if(len>.04&&Math.abs((b[0]-a[0])*dz-(b[2]-a[2])*dx)/len<.012 &&
    (b[0]-a[0])*dx+(b[2]-a[2])*dz>0&&(b[0]-c[0])*dx+(b[2]-c[2])*dz<0 &&
    Math.abs(b[1]-(a[1]+(c[1]-a[1])*Math.hypot(b[0]-a[0],b[2]-a[2])/len))<.025){out.splice(i,1);changed=true;break;}
 }}
 return out;
}
const xy=r=>r.map(([x,,z])=>[x,z]);
const extrema=r=>({minX:Math.min(...r.map(p=>p[0])),maxX:Math.max(...r.map(p=>p[0])),minZ:Math.min(...r.map(p=>p[2])),maxZ:Math.max(...r.map(p=>p[2]))});
/** Reserve subcentimetric joints between LoD2 roof cells. Their original
 * outlines and elevations are retained, except removal of centimetric redundant vertices. */
function inset(r,amount=.022){
 const c=r.reduce((a,p)=>[a[0]+p[0]/r.length,a[1]+p[2]/r.length],[0,0]);
 const radius=Math.max(...r.map(p=>Math.hypot(p[0]-c[0],p[2]-c[1])));
 const scale=1-amount/Math.max(radius,.1);
 return r.map(([x,y,z])=>[round(c[0]+(x-c[0])*scale),y,round(c[1]+(z-c[1])*scale)]);
}
export const zones=source.buildings.filter(b=>lod2Ids.includes(b.id)).flatMap(b=>b.surfaces.flatMap((s,id)=>{
 if(s.kind!=='roof')return [];
 const r=s.rings[0],ring=clean(Array.from({length:r.length/3},(_,i)=>local(...r.slice(i*3,i*3+3))));
 return [{id,body:b.id.endsWith('Qc2p')?'main':'spine',base:b.baseY,ring:inset(ring)}];
}));
if(zones.length!==29)throw Error('HDM source roof-cell count changed');
const elevated=new Set([11,27,41,51,55,61,81,103,112,122,136,154,161]);
export const isElevated=z=>z.body==='spine'&&elevated.has(z.id);
export const soffit=z=>z.id===136||z.id===81?13.85:Math.min(...z.ring.map(v=>v[1]))-4.1;
function clip(poly,k,v,keepLess){
 let out=[]; const inside=p=>keepLess?p[k]<=v:p[k]>=v;
 for(let i=0;i<poly.length;i++){
  const a=poly[i],b=poly[(i+1)%poly.length],ina=inside(a),inb=inside(b);
  if(ina)out.push(a);
  if(ina!==inb){const t=(v-a[k])/(b[k]-a[k]);out.push(a.map((x,j)=>round(x+(b[j]-x)*t)));}
 }
 return clean(out);
}
function lowerRing(z){
 if([11,112,136,154,161].includes(z.id))return [];
 const {maxX,minZ,maxZ}=extrema(z.ring);
 let r=clip(z.ring,0,maxX-2.8,true);
 // Leave the complete existing pass-through corridor and its south endcap open.
 if(z.id===81)r=clip(r,2,-70.3,false);
 // Recessed end and east-side arcade beneath the upper metal volume.
 if(z.id===27||z.id===55)r=clip(r,2,maxZ-.55,true);
 if(r.length<3||Math.abs(signedAreaXZ(xy(r)))<.5)return [];
 return inset(r,.04);
}
export const groundedZones=zones.flatMap(z=>!isElevated(z)?[{ring:z.ring,base:z.base,z}]:lowerRing(z).length?[{ring:lowerRing(z),base:z.base,z}]:[]);
function solid(mesh,r,base,p,cap=p,flatTop=null){
 if(r.length<3)return;
 const ring=signedAreaXZ(xy(r))>0?r:[...r].reverse();
 const plan=xy(ring);
 const topAt=(x,z)=>{
  const found=ring.find(q=>q[0]===x&&q[2]===z);
  if(!found)throw Error('roof triangulator introduced unknown vertex');
  return flatTop??found[1];
 };
 const tr=triangulatePolygonXZ(plan);
 for(let i=0;i<tr.indices.length;i+=3){
  const pts=tr.indices.slice(i,i+3).map(k=>tr.vertices[k]);
  face(mesh,F,cap,pts.map(([x,z])=>[x,z,topAt(x,z)]));
  face(mesh,F,p,[...pts].reverse().map(([x,z])=>[x,z,base]));
 }
 for(let i=0;i<ring.length;i++){
  const a=ring[i],b=ring[(i+1)%ring.length],ya=flatTop??a[1],yb=flatTop??b[1];
  face(mesh,F,p,[[a[0],a[2],base],[a[0],a[2],ya],[b[0],b[2],yb],[b[0],b[2],base]]);
 }
}
function spans(r){
 const ring=signedAreaXZ(xy(r))>0?r:[...r].reverse();
 return ring.map((a,i)=>{const b=ring[(i+1)%ring.length],length=Math.hypot(b[0]-a[0],b[2]-a[2]),f=makeFrame(b[0],b[2],Math.atan2(a[2]-b[2],a[0]-b[0]));
 return {a,b,length,f};});
}
function contains(p,r){
 let hit=false;
 for(let i=0,j=r.length-1;i<r.length;j=i++){
  const a=r[i],b=r[j];
  if((a[2]>p[1])!==(b[2]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[2])/(b[2]-a[2])+a[0])hit=!hit;
 }
 return hit;
}
const volumes=zones.flatMap(z=>{
 const hi=Math.max(...z.ring.map(v=>v[1]));
 if(!isElevated(z))return [{r:z.ring,lo:z.base,hi}];
 let out=[{r:z.ring,lo:soffit(z),hi}],r=lowerRing(z);
 if(r.length)out.push({r,lo:z.base,hi:soffit(z)-.025});
 return out;
});
function exposed(s,y){
 return [.2,.5,.8].every(t=>{
  const p=toXZ(s.f,s.length*t,.24);
  return !volumes.some(v=>y>v.lo+.02&&y<v.hi-.02&&contains(p,v.r));
 });
}
function mainMass(mesh,z,far){
 const p=concrete;
 solid(mesh,z.ring,z.base,p,roof);
 // The opaque west/rear beyond the photographic views stays restrained.
 for(const s of spans(z.ring)){
  if(s.length<8||Math.abs(s.f.nx)<.65&&z.id!==0)continue;
  const h=Math.min(s.a[1],s.b[1]),grade=Math.max(8,Math.min(h-2,groundAt(...toXZ(s.f,s.length*.5,.1))||8));
  const n=far?Math.min(2,Math.max(1,Math.floor((h-grade)/3.7))):Math.max(1,Math.floor((h-grade)/3.7));
  for(let i=0;i<n;i++){
   const y=grade+i*(h-grade)/n,hi=y+(h-grade)/n*.6;
   if(!exposed(s,(y+hi)/2))continue;
   if(far){if(s.f.nx>.65||s.f.nz<-.65)box(mesh,s.f,farGlass,[.55,s.length-.55],[.035,.09],[y+.2,hi]);}
   else{
    const cnt=Math.max(2,Math.round(s.length/3.0));
    for(let j=0;j<cnt;j++){
     let a=.55+(s.length-1.1)*j/cnt,b=.55+(s.length-1.1)*(j+1)/cnt;
     box(mesh,s.f,glass,[a+.055,b-.055],[.028,.075],[y+.2,hi]);
    }
   }
  }
 }
}
function lowFacade(mesh,z,far){
 if(![95,7,37,22].includes(z.id))return;
 for(const s of spans(z.ring)){
  if(s.length<6||s.f.nx<.58&&s.f.nz<.58)continue;
  const h=Math.min(s.a[1],s.b[1]),grade=groundAt(...toXZ(s.f,s.length*.5,.15));
  if(!Number.isFinite(grade)||h-grade<2.8)continue;
  const y0=grade+.4,y1=h-.55;
  if(!exposed(s,(y0+y1)/2))continue;
  const mid=y0+(y1-y0)*.52;
  if(far){
   for(const [a,b] of [[y0,mid-.12],[mid+.12,y1]])if(b>a+.45)box(mesh,s.f,farGlass,[.65,s.length-.65],[.04,.10],[a,b]);
   continue;
  }
  const n=Math.max(2,Math.round((s.length-1.3)/2.0));
  for(let j=0;j<n;j++){
   const a=.65+(s.length-1.3)*j/n,b=.65+(s.length-1.3)*(j+1)/n;
   for(const [lo,hi] of [[y0,mid-.12],[mid+.12,y1]])if(hi>lo+.45)box(mesh,s.f,glass,[a+.05,b-.05],[.035,.10],[lo,hi]);
   if(j%3!==1)for(let k=0;k<6;k++){
    const y=mid+.20+(y1-mid-.36)*k/6;
    if(y<y1-.05)box(mesh,s.f,frame,[a+.075,b-.075],[.125,.17],[y-.025,y+.025]);
   }
  }
  box(mesh,s.f,far?farSilver:silver,[.55,s.length-.55],[.13,.185],[mid-.105,mid+.105]);
 }
}
function upperFacade(mesh,z,far){
 const low=soffit(z),p=far?farSilver:silver;
 solid(mesh,z.ring,low,p,far?p:silver);
 for(const s of spans(z.ring)){
  const h=Math.min(s.a[1],s.b[1]);
  if(s.length<2.8||h-low<2.4||!exposed(s,(h+low)/2))continue;
  // Photograph-backed long east face and terminal dark-glass enclosure.
  const end=(z.id===161&&s.f.nz>.65);
  if(end){
   box(mesh,s.f,far?farGlass:dark,[.12,s.length-.12],[.04,.115],[low+.22,h-.18]);
   if(!far){
    const cnt=Math.max(3,Math.round(s.length/2.0));
    for(let k=0;k<=cnt;k++){const u=.16+(s.length-.32)*k/cnt;box(mesh,s.f,frame,[u-.035,u+.035],[.15,.22],[low+.2,h-.05]);}
    for(let k=1;k<=4;k++){const y=low+.24+(h-low-.42)*k/5;box(mesh,s.f,frame,[.12,s.length-.12],[.235,.28],[y-.035,y+.035]);}
   }
   continue;
  }
  if(Math.abs(s.f.nx)<.65&&s.length<12)continue;
  const u0=.45,u1=s.length-.45,lo=low+1.05,hi=h-.78;
  if(hi-lo<.55)continue;
  if(far){
   if(s.f.nx>.65||z.id===136&&s.f.nz<-.65||z.id===161&&s.f.nz>.65){
    const cnt=s.length>28?3:s.length>15?2:1;
    for(let k=0;k<cnt;k++){
     const a=u0+(u1-u0)*k/cnt+.3,b=u0+(u1-u0)*(k+1)/cnt-.3;
     if(b-a>.35)box(mesh,s.f,farGlass,[a,b],[.036,.10],[lo,hi]);
    }
   }
   continue;
  }
  const n=Math.max(1,Math.round((u1-u0)/7.0));
  for(let k=0;k<n;k++){
   const a=u0+(u1-u0)*k/n+.42,b=u0+(u1-u0)*(k+1)/n-.42;if(b-a<.4)continue;
   if(far)box(mesh,s.f,farGlass,[a,b],[.026,.078],[lo,hi]);
   else{
    const cnt=Math.max(2,Math.round((b-a)/1.45));
    for(let j=0;j<cnt;j++){
     const x=a+(b-a)*j/cnt,y=a+(b-a)*(j+1)/cnt;
     box(mesh,s.f,glass,[x+.045,y-.045],[.035,.10],[lo,hi]);
    }
    box(mesh,s.f,frame,[a-.08,b+.08],[.12,.19],[hi+.035,hi+.09]);
    box(mesh,s.f,frame,[a-.08,b+.08],[.12,.19],[lo-.09,lo-.035]);
   }
  }
  if(!far&&s.f.nx>.65){
   // Slim standing seams on opaque panel zones, interrupted at window height.
   const count=Math.floor(s.length/.85);
   for(let j=1;j<count;j++){
    const u=s.length*j/count;
    const gap=!Array.from({length:n},(_,k)=>[u0+(u1-u0)*k/n+.42,u0+(u1-u0)*(k+1)/n-.42]).some(([a,b])=>u>=a-.1&&u<=b+.1);
    const rows=gap?[[low+.2,h-.12]]:[[low+.2,lo-.12],[hi+.13,h-.12]];
    for(const [a,b] of rows)if(b>a+.05)box(mesh,s.f,frame,[u-.012,u+.012],[.035,.062],[a,b]);
   }
  }
 }
}
function lowerMass(mesh,z,far){
 const ring=lowerRing(z),low=soffit(z);
 if(ring.length<3)return;
 const isMain=concrete;
 solid(mesh,ring,z.base,isMain,isMain,low-.025);
 for(const s of spans(ring)){
  if(s.length<4||s.f.nx<.6)continue;
  const grade=Math.max(groundAt(...toXZ(s.f,s.length/2,.2))||7,7),y0=grade+.4,y1=low-.65;
  if(y1-y0<1||!exposed(s,(y0+y1)/2))continue;
  if(far){box(mesh,s.f,farGlass,[.3,s.length-.3],[.03,.075],[y0,y1]);continue;}
  const n=Math.max(2,Math.round(s.length/2.0));
  for(let k=0;k<n;k++){
   const a=.3+(s.length-.6)*k/n,b=.3+(s.length-.6)*(k+1)/n;
   box(mesh,s.f,glass,[a+.045,b-.045],[.03,.08],[y0,y1]);
   if(k%3===0)for(let l=0;l<5;l++){const y=y1-.23-l*.24; if(y>y0+.2)box(mesh,s.f,frame,[a+.08,b-.08],[.10,.14],[y-.024,y+.024]);}
  }
 }
}
// The north-end road axis is committed OSM geometry, not an inferred through
// road. Keep the 4.5m-wide mapped strip under the source roof clear.
export const passageWorld=[[-551.6,175.7],[-551,185.6]];
export const passageHalfWidth=2.25;
function supportColumns(mesh,far){
 for(const z of zones.filter(z=>isElevated(z)&&[27,41,81,136,154,161].includes(z.id))){
  const {minX,maxX,minZ,maxZ}=extrema(z.ring),low=soffit(z);
  // Eastern exterior column line; at the north bridge add western supports
  // only outside the road envelope.
  const lines=[maxX-.55];if(z.id===136)lines.push(minX+.29);
  for(const x of lines){
   const f=makeFrame(x,minZ,Math.PI/2),n=Math.max(1,Math.floor((maxZ-minZ)/7.5));
   const at=Array.from({length:n},(_,i)=>1.2+(maxZ-minZ-2.4)*(i+.35)/n).filter(u=>contains(toXZ(f,u,0),z.ring)&&Number.isFinite(groundAt(...toXZ(f,u,0))));
   columnRow(mesh,f,{at,d:0,size:.30,section:far?'square':'round',sides:10,y0:u=>round((groundAt(...toXZ(f,u,0))||7)-.14),y1:low-.004,paint:far?farFrame:frame});
  }
 }
}
function roundRing(cx,cz,rx,rz,n){
 return Array.from({length:n},(_,i)=>[round(cx+rx*Math.cos(i*2*Math.PI/n)),round(cz+rz*Math.sin(i*2*Math.PI/n))]);
}
// A source high tower cluster establishes the elevation, but the rooftop glass
// disc geometry and actual radius are estimated from reference P3.
function disc(mesh,far){
 const cx=38.0,cz=-39.5,y=26.88,rx=4.5,rz=3.45;
 // White strip rises from source high roof volume; separate from narrow tower.
 box(mesh,F,pale,[cx-1.9,cx+1.9],[cz-1.5,cz+1.5],[24.995,y-.16]);
 plate(mesh,F,far?farTranslucent:translucent,roundRing(cx,cz,rx,rz,far?16:32),y,y+.10);
 if(!far){
  for(const off of [-2.4,-1.2,0,1.2,2.4]){
   const len=rx*Math.sqrt(1-(off/rz)**2);
   beam(mesh,F,black,[cx-len,cz+off,y-.12],[cx+len,cz+off,y-.12],.11,.16);
  }
  for(const off of [-3,-1.5,0,1.5,3]){
   const len=rz*Math.sqrt(1-(off/rx)**2);
   beam(mesh,F,black,[cx+off,cz-len,y-.27],[cx+off,cz+len,y-.27],.11,.14);
  }
 }
}
// Closed face panel with actual circular apertures. This keeps both the
// blue wall portholes and perforated steel fascia in the existing materials.
function holePanel(mesh,f,p,u0,u1,y0,y1,d0,d1,holes){
 let outer=[[u0,y0],[u1,y0],[u1,y1],[u0,y1]],inner=holes.map(h=>roundRing(h.u,h.y,h.r,h.r,h.n??16).reverse());
 const plan=r=>r.map(([u,y])=>[u,-y]);
 const t=triangulatePolygonXZ(plan(outer),inner.map(plan));
 for(let k=0;k<t.indices.length;k+=3){
  const points=t.indices.slice(k,k+3).map(i=>t.vertices[i]).map(([u,z])=>[u,-z]);
  face(mesh,f,p,points.map(([u,y])=>[u,d1,y]));
  face(mesh,f,p,[...points].reverse().map(([u,y])=>[u,d0,y]));
 }
 for(const ring of [outer,...inner])for(let i=0;i<ring.length;i++){
  const [a,y]=ring[i],[b,z]=ring[(i+1)%ring.length];
  face(mesh,f,p,[[a,d1,y],[a,d0,y],[b,d0,z],[b,d1,z]]);
 }
}
function northEntry(mesh,far){
 // The photographed northern entrance is represented in the source north
 // recess, east of the mapped road; none of these pieces occupy its envelope.
 const f=makeFrame(31.3,-86.5,Math.PI/2),grade=8.85;
 // Recessed entrance has a modest backing volume against the upper box.
 box(mesh,F,concrete,[31.55,34.4],[-86.5,-77.8],[3.59,13.825]);
 if(far){
  holePanel(mesh,f,paint('concrete_precast','#1574b5'),0,8.7,grade-.05,grade+3.2,.03,.20,
   [1.4,3.8,6.2].map(u=>({u,y:grade+1.55,r:.74,n:8})));
  for(const u of [1.4,3.8,6.2])box(mesh,f,farGlass,[u-.78,u+.78],[-.03,-.007],[grade+.77,grade+2.33]);
  box(mesh,f,farSilver,[.25,8.5],[.25,4.65],[13.12,13.40]);
  columnRow(mesh,f,{at:[.72,8.0],d:3.50,size:.25,section:'square',y0:grade-.15,y1:13.09,paint:farFrame});return;
 }
 holePanel(mesh,f,blue,.0,8.7,grade-.05,grade+3.2,.03,.20,
   [1.4,3.8,6.2].map(u=>({u,y:grade+1.55,r:.74,n:18})));
 // Set dark glass behind actual holes; recess reads as a dark round window.
 for(const u of [1.4,3.8,6.2]){
  // Short filled glass panel in the original rectangular porthole recess.
  holePanel(mesh,f,dark,u-.78,u+.78,grade+.77,grade+2.33,-.03,-.007,[]);
 }
 // Flat perforated steel canopy fascia and ceiling over the pedestrian entry.
 box(mesh,f,silver,[.25,8.5],[.25,4.7],[13.12,13.40]);
 holePanel(mesh,f,frame,.25,8.5,12.78,13.08,4.66,4.76,
   Array.from({length:9},(_,i)=>({u:.7+i*.89,y:12.93,r:.095,n:10})));
 const cf=makeFrame(31.3,-86.5,Math.PI/2);
 columnRow(mesh,cf,{at:[.72,8.0],d:3.50,size:.25,section:'round',sides:10,y0:grade-.15,y1:13.09,paint:frame});
 box(mesh,f,red,[7.2,8.55],[.25,.34],[grade+.05,grade+2.7]);
}
function accents(mesh,far){
 if(far){
  const f=makeFrame(42.55,-39.5,-Math.PI/2);
  box(mesh,f,pale,[.30,5.5],[-1.0,.04],[Math.min(groundAt(...toXZ(f,.35,-.3)),groundAt(...toXZ(f,5.45,-.3)))-.15,24.78]);
  box(mesh,F,paint('concrete_precast','#b9463e'),[47.1,47.23],[76.2,85.1],[18.45,18.58]);return;}
 // Pale façade stack with small square dark openings below the disc.
 const f=makeFrame(42.55,-39.5,-Math.PI/2);
 box(mesh,f,pale,[.30,5.5],[-1.0,.04],[Math.min(groundAt(...toXZ(f,.35,-.3)),groundAt(...toXZ(f,5.45,-.3)))-.15,24.78]);
 for(const u of [1.45,4.35])for(const y of [10.3,13.45,16.6,20.0,23.1])
  box(mesh,f,dark,[u-.22,u+.22],[.06,.105],[y-.22,y+.22]);
 // Long red pole carried above the south cantilever, within model bounds.
 box(mesh,F,red,[47.1,47.23],[76.2,85.1],[18.45,18.58]);
}
export function generate(lod,{clay=false}={}){
 const mesh=new MeshCollector(),far=lod==='far';
 for(const z of zones){
  if(clay){solid(mesh,z.ring,isElevated(z)?soffit(z):z.base,grey);if(isElevated(z)&&lowerRing(z).length)solid(mesh,lowerRing(z),z.base,grey,grey,soffit(z)-.025);}
  else if(isElevated(z)){upperFacade(mesh,z,far);lowerMass(mesh,z,far);}
  else if(z.body==='main')mainMass(mesh,z,far);
  else {solid(mesh,z.ring,z.base,concrete,roof);lowFacade(mesh,z,far);}
 }
 if(!clay){supportColumns(mesh,far);disc(mesh,far);northEntry(mesh,far);accents(mesh,far);}
 return packToGlb('HdM Nobelstraße 10 '+lod,mesh.finalize());
}
