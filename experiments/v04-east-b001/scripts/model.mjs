import {MeshCollector,triangulatePolygonXZ,signedAreaXZ} from '../../../tools/building-kit/parts/mesh-builder.js';
import {computeMaterialTint} from '../../../tools/building-kit/parts/shared-palette.js';
import {packToGlb} from '../../../tools/building-kit/parts/glb-writer.js';
import {main,lower,projection,outline,sides,base,baseTop,floor,lowerRoof,mainRoof,crest,projectionRoof,wallDetails,supports,roofSpine} from './site.mjs';

const C='concrete',M='metal_corrugated';
const colors={slab:'#a39d92',base:'#797c79',roof:'#707671',metal:'#bcc3c3',steel:'#77b9b7',rails:'#8eb0ac',coarse:'#555b59'};
const tint=(mat,key,grey)=>[...computeMaterialTint(mat,grey?'#969696':colors[key]),1];
const sub=(a,b)=>a.map((v,i)=>v-b[i]);const add=(a,b)=>a.map((v,i)=>v+b[i]);const mul=(a,s)=>a.map(v=>v*s);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);const unit=a=>mul(a,1/Math.hypot(...a));
function face(b,mat,vertices,color,uvs=null,normal=null){
 const n=unit(cross(sub(vertices[1],vertices[0]),sub(vertices[2],vertices[0])));
 let v=vertices,u=uvs;
 if(normal&&dot(n,normal)<0){v=[...vertices].reverse();u=uvs&&[...uvs].reverse();}
 const actual=unit(cross(sub(v[1],v[0]),sub(v[2],v[0])));
 u ??= v.map((p,i)=> [i===0||i===3?.24:.26,i<2?.24:.26]);
 if(v.length===3)b.addTri(mat,...v,actual,u,color);else b.addQuad(mat,...v,actual,u,color);
}
function prism(b,ring,y0,y1,mat,color){
 const {vertices,indices}=triangulatePolygonXZ(ring);
 for(let i=0;i<indices.length;i+=3){
  const tri=indices.slice(i,i+3).map(k=>vertices[k]);
  for(const [y,n] of [[y1,[0,1,0]],[y0,[0,-1,0]]])face(b,mat,tri.map(([x,z])=>[x,y,z]),color,tri.map(([x,z])=>[x/4,z/4]),n);
 }
 const sign=Math.sign(signedAreaXZ(ring));
 for(let i=0;i<ring.length;i++){const a=ring[i],q=ring[(i+1)%ring.length];const dx=q[0]-a[0],dz=q[1]-a[1];const L=Math.hypot(dx,dz);const n=[sign*dz/L,0,-sign*dx/L];
  face(b,mat,[[a[0],y0,a[1]],[q[0],y0,q[1]],[q[0],y1,q[1]],[a[0],y1,a[1]]],color,[[0,-y0/4],[L/4,-y0/4],[L/4,-y1/4],[0,-y1/4]],n);}
}
// Fully closed rectangular beam. Cross-section axes chosen from nonparallel reference.
function beam(b,a,q,w,d,mat,color,ref=[0,0,1],low=false){
 const v=unit(sub(q,a));if(Math.abs(dot(v,ref))>.95)ref=[1,0,0];const u=unit(cross(v,ref)),t=unit(cross(v,u));
 const corners=p=>[add(add(p,mul(u,-w/2)),mul(t,-d/2)),add(add(p,mul(u,w/2)),mul(t,-d/2)),add(add(p,mul(u,w/2)),mul(t,d/2)),add(add(p,mul(u,-w/2)),mul(t,d/2))];
 const triangle=p=>[add(add(p,mul(u,-w/2)),mul(t,-d/2)),add(add(p,mul(u,w/2)),mul(t,-d/2)),add(p,mul(t,d/2))];
 const A=low?triangle(a):corners(a),B=low?triangle(q):corners(q),mid=mul(add(a,q),.5); const emit=vs=>{const fc=mul(vs.reduce(add,[0,0,0]),1/vs.length);face(b,mat,vs,color,null,sub(fc,mid));};
 emit(A);emit(B);for(let i=0;i<A.length;i++){const j=(i+1)%A.length;emit([A[i],A[j],B[j],B[i]]);}
}
function wallDetail(b,a,q,top,type,lod,grey){
 const dx=q[0]-a[0],dz=q[1]-a[1],L=Math.hypot(dx,dz);
 if(L<1.2)return;
 // clockwise ring: outward points (dz,-dx)
 const tx=dx/L,tz=dz/L,nx=tz,nz=-tx,normal=[nx,0,nz];
 const P=(u,y,depth)=>[a[0]+tx*u+nx*depth,y,a[1]+tz*u+nz*depth];
 const metal=tint(M,'metal',grey),steel=tint(M,'steel',grey),rail=tint(M,'rails',grey),slab=tint(C,'slab',grey),coarse=tint(M,'coarse',grey);
 const box=(u0,u1,y0,y1,depth,thick,mat,col)=>{if(u1-u0<.04||y1-y0<.04)return;const p=[P(u0,y0,depth),P(u1,y0,depth),P(u1,y0,depth+thick),P(u0,y0,depth+thick)].map(v=>[v[0],v[2]]);prism(b,p,y0,y1,mat,col);};
 const railBeam=(u0,y0,u1,y1,w=.10,d=.09,dep=.15,col=steel)=>beam(b,P(u0,y0,dep),P(u1,y1,dep),w,d,M,col,normal,lod==='far');
 const railFace=(u0,y0,u1,y1,w=.14,dep=.17,col=steel)=>{
  if(lod==='near'){railBeam(u0,y0,u1,y1,w,.09,dep,col);return;}
  // Thin closed prisms for both LODs, with a far-only simplified cross-section.
  // Rectangular rails remain physical rather than colour-only marks.
  railBeam(u0,y0,u1,y1,w,.065,dep,col);
 };
 const mainLevel=top>lowerRoof+.1;
 const levels=mainLevel?[[floor,lowerRoof],[lowerRoof,top]]:[[floor,top]];
 const nBays=Math.max(1,Math.round(L/7.6));
 const margin=.44,step=(L-margin*2)/nBays;
 // The ground-level shell is built below from closed wall sections separated
 // by the two source-backed SW drive portals. No mesh/rail crosses those openings.
 // Keep every original visible braced-bay boundary column in far LOD,
 // even when its index is odd. Reallocate three far-only intermediate
 // columns on the unphotographed roadside to pay for seven new anchors.
 const braceEdges=new Set();
 if(type!=='road')for(let i=1;i<nBays;i+=3){braceEdges.add(i);braceEdges.add(i+1);}
 const omitRoadColumn=i=>type==='road'&&((nBays===12&&(i===4||i===8))||(nBays===4&&i===2));
 for(let i=0;i<=nBays;i++){
  const u=margin+i*step;
  if(lod==='near'||i===0||i===nBays||braceEdges.has(i)||(i%2===0&&!omitRoadColumn(i)))railBeam(u,floor+.09,u,top-.08,.16,.13,.12,steel);
 }
 for(let k=0;k<levels.length;k++){
  const [lo,hi]=levels[k],gap=hi-lo;
  if(gap<.7)continue;
  if(lod==='far'){
   box(margin,L-margin,lo+.14,lo+.68,.015,.045,C,slab);
   railFace(margin,lo+1.00,L-margin,lo+1.00,.075,.16,rail);
  }
  for(let i=0;i<nBays;i++){
   const u0=margin+i*step,u1=u0+step;
   // Panels at every third bay, full-height with pale corrugation; open bays alternate
   // X braces and sky/parking deck. Actual bay count and unseen roadside rhythm estimated.
   const panel=type==='road' ? i%3===0 : (i+1)%3===0;
   const diag=type!=='road' && !panel && i%3===1;
   if(panel){
    box(u0+.20,u1-.20,lo+.18,hi-.22,.035,.075,M,metal);
   }else{
    if(lod==='near'){box(u0+.18,u1-.18,lo+.14,lo+.68,.015,.045,C,slab);
    railFace(u0+.22,lo+1.00,u1-.22,lo+1.00,.075,.16,rail);}
    if(lod==='near')railFace(u0+.22,lo+1.22,u1-.22,lo+1.22,.050,.16,rail);
    if(diag){
      // Both tips meet the centre positions of actual structural posts.
      // Separate the two crossing members in depth without leaving either
      // post's physical cross-section. Far retains these boundary posts.
      railFace(u0,lo+.78,u1,hi-.27,.13,lod==='near'?.073:.074,steel);
      railFace(u1,lo+.78,u0,hi-.27,.13,lod==='near'?.167:.147,steel);
    }
   }
  }
 }
 if(mainLevel&&type!=='road'){
  // Short repeated roof outriggers / inclined truss tips, visible in the station photo.
  // Keep the high GLB crest within the surveyed proxy. No unverified plant.
  for(let i=0;i<=nBays;i++){
   const u=margin+i*step;
   const p=P(u,mainRoof+.025,-.30),q=P(u,crest-.065,.62);
   if(top===mainRoof&&(lod==='near'||i===0||i===nBays||i%2===0))beam(b,p,q,.11,.10,M,steel,normal,lod==='far');
   if(lod==='near'&&top===mainRoof){
    beam(b,P(u,mainRoof-.36,.15),P(u,crest-.10,.54),.075,.07,M,steel,normal,lod==='far');
   }
  }
 }
}
export function generate(lod,{grey=false}={}){
 if(!['near','far'].includes(lod))throw Error('Unknown LOD');
 const b=new MeshCollector(),mat=key=>tint(C,key,grey);
 // Grey geometry is the same outline/detail, without coloured vertex tints.
 prism(b,outline,base,baseTop,C,mat('base'));
 for(const {ring,type,a,b:q,u,v} of wallDetails){
  const mesh=type!=='road';prism(b,ring,baseTop+.012,floor-.235,mesh?M:C,mesh?tint(M,'coarse',grey):mat('base'));
  if(lod==='near'&&mesh){
   const dx=q[0]-a[0],dz=q[1]-a[1],L=Math.hypot(dx,dz),tx=dx/L,tz=dz/L,n=[tz,0,-tx];
   const P=(u,y,dep)=>[a[0]+tx*u+n[0]*dep,y,a[1]+tz*u+n[2]*dep];
   for(let x=u+.18;x<v-.18;x+=.32)beam(b,P(x,-12.1,.055),P(x,-10.52,.055),.025,.025,M,tint(M,'rails',grey),n);
   for(let y=-11.9;y<=-10.6;y+=.32)beam(b,P(u+.08,y,.085),P(v-.08,y,.085),.02,.022,M,tint(M,'rails',grey),n);
  }
 }
 for(const ring of supports)prism(b,ring,baseTop+.012,floor-.235,C,mat('slab'));
 prism(b,outline,floor-.22,floor,C,mat('slab'));
 prism(b,outline,lowerRoof-.22,lowerRoof-.04,C,mat('slab'));
 prism(b,lower,lowerRoof-.03,lowerRoof,M,tint(M,'metal',grey));
 // High roof and small end projection are not merged into the lower roof.
 prism(b,main,mainRoof-.12,mainRoof,C,mat('roof'));
 prism(b,roofSpine,mainRoof+.008,mainRoof+.10,M,tint(M,'metal',grey));
 prism(b,projection,projectionRoof-.18,projectionRoof,C,mat('roof'));
 for(const side of sides)wallDetail(b,side.a,side.b,side.top,side.type,lod,grey);
 const mesh=b.finalize();
 return Buffer.from(packToGlb('east-b001 '+lod,mesh));
}
