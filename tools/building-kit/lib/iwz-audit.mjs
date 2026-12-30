import {triangles} from './geometry.mjs';

const sub=(a,b)=>a.map((v,i)=>v-b[i]), dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0), cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const len=a=>Math.hypot(...a), unit=a=>a.map(v=>v/len(a));
const mix=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
const midpoint=(a,b)=>mix(a,b,.5);
const bounds=vs=>[0,1,2].map(k=>[Math.min(...vs.map(v=>v[k])),Math.max(...vs.map(v=>v[k]))]);
const bboxOverlap=(a,b)=>a.every(([lo,hi],i)=>lo<=b[i][1]&&hi>=b[i][0]);
const clip=(poly,fn)=>{
 const out=[];if(!poly.length)return out;let a=poly.at(-1),d=fn(a);
 for(const b of poly){const e=fn(b);if((d<0&&e>0)||(d>0&&e<0))out.push(mix(a,b,d/(d-e)));if(e>=0)out.push(b);a=b;d=e;}return out;
};
// Clipping every original triangle against real 2.5m DGM cells and their
// diagonals makes its clearance affine on each piece. Only then clip to
// [0, maxHeight] metres above ground (default 2.5; callers may pass the
// vehicle envelope). No sampling can skip a low interior point.
function* terrainPieces(v,t){
 const p=v.map(([x,y,z])=>{const [wX,wZ]=t.world(x,z);return [wX,y,wZ,x,z];});
 const b=bounds(p);const step=2.5;
 const x0=Math.floor(b[0][0]/step)*step,z0=Math.floor(b[2][0]/step)*step;
 for(let x=x0;x<=b[0][1];x+=step)for(let z=z0;z<=b[2][1];z+=step){
  let cell=p;for(const f of [v=>v[0]-x,v=>x+step-v[0],v=>v[2]-z,v=>z+step-v[2]])cell=clip(cell,f);
  if(cell.length<3)continue;
  for(const s of [-1,1]){
   const poly=clip(cell,v=>s*(v[0]+v[2]-x-z-step));
   if(poly.length<3)continue;
   for(const v of poly){const ground=t.terrainAt(v[0],v[2]);if(!Number.isFinite(ground))throw Error('Missing world DGM sample');v[5]=v[1]-ground;}
   yield poly;
  }
 }
}
const convex=ring=>{
 const turn=(a,b,c)=>(b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]);
 const d=ring.map((a,i)=>turn(a,ring[(i+1)%ring.length],ring[(i+2)%ring.length]));
 return d.every(v=>v>=-1e-8)||d.every(v=>v<=1e-8);
};
const inConvex=(p,ring)=>{
 const d=ring.map((a,i)=>{const b=ring[(i+1)%ring.length];return (b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]);});
 return d.every(v=>v>=-1e-5)||d.every(v=>v<=1e-5);
};
const maxExtent=vs=>Math.max(...vs.flatMap((p,i)=>vs.slice(i+1).map(q=>Math.hypot(p[3]-q[3],p[4]-q[4]))),0);

// Lipschitz certificate for distance to arbitrary union of collider rings.
// If a triangle cannot be certified, subdivide into 4 children. A witness
// above limit fails immediately; an unresolved sub-mm threshold case fails
// closed rather than treating sampling as continuous proof.
function distanceCertificate(tri,rings,clearance,limit){
 const ds=tri.map(v=>clearance([v[3],v[4]],rings));
 const i=ds.indexOf(Math.max(...ds));if(ds[i]>limit+1e-6)return {distance:ds[i],point:tri[i]};
 const extent=maxExtent(tri);
 if(ds[i]+extent/Math.sqrt(3)<=limit+1e-6)return null;
 if(extent<.0005)return {distance:ds[i],point:tri[i],unresolved:true};
 const [a,b,c]=tri,ab=midpoint(a,b),bc=midpoint(b,c),ca=midpoint(c,a);
 for(const q of [[a,ab,ca],[ab,b,bc],[ca,bc,c],[ab,bc,ca]]){
  const f=distanceCertificate(q,rings,clearance,limit);if(f)return f;
 }
 return null;
}
export function clearanceAudit(model,ctx){
 const list=triangles(model).list,rings=ctx.rings,convexRings=rings.filter(convex);
 const pts=list.flatMap(t=>t.v);const worldBox=bounds(pts.map(([x,y,z])=>{const [X,Z]=ctx.world(x,z);return [X,y,Z];}));
 let upper=-Infinity,lower=Infinity;
 for(let x=Math.floor(worldBox[0][0]/2.5)*2.5;x<=Math.ceil(worldBox[0][1]/2.5)*2.5;x+=2.5)for(let z=Math.floor(worldBox[2][0]/2.5)*2.5;z<=Math.ceil(worldBox[2][1]/2.5)*2.5;z+=2.5){
  const h=ctx.terrainAt(x,z);if(!Number.isFinite(h))throw Error('No DGM');upper=Math.max(upper,h);lower=Math.min(lower,h);
 }
 let checked=0;const failures=[],metalMin={};
 for(const t of list){
  // Report the exact lowest metal in each photo-supported side even above
  // the low-height window. North and west legitimately have no metal.
  if(t.material==='metal_panel'){
   const side=ctx.side(t.v);
   for(const poly of terrainPieces(t.v,ctx))for(const p of poly){
    const sample={height:p[5],world:p.slice(0,3)};
    if(!metalMin[side]||sample.height<metalMin[side].height)metalMin[side]=sample;
   }
  }
  const top=ctx.maxHeight??2.5;
  if(Math.min(...t.v.map(v=>v[1]))>upper+top||Math.max(...t.v.map(v=>v[1]))<lower)continue;
  checked++;
  if(convexRings.some(r=>t.v.every(v=>inConvex([v[0],v[2]],r))))continue;
  for(const poly of terrainPieces(t.v,ctx)){
   const low=clip(clip(poly,v=>v[5]),v=>top-v[5]);
   let worst=null;
   for(let j=1;j<low.length-1;j++){
    const f=distanceCertificate([low[0],low[j],low[j+1]],rings,ctx.clearance,.4);
    if(f&&(!worst||f.distance>worst.distance))worst=f;
   }
   if(worst)failures.push({material:t.material,distance:worst.distance,world:worst.point.slice(0,3),height:worst.point[5],unresolved:!!worst.unresolved});
  }
 }
 return {checked,failures,metalMin};
}

function metalSolids(model){
 const metal=triangles(model).list.filter(t=>t.material==='metal_panel');
 if(metal.length%12)throw Error('IWZ metal not closed 12-triangle bars');
 const solids=[];
 for(let i=0;i<metal.length;i+=12){
  const ts=metal.slice(i,i+12),vs=ts.flatMap(t=>t.v),axes=[];
  for(const t of ts)if(!axes.some(a=>Math.abs(dot(a,t.n))>.999))axes.push(t.n);
  if(axes.length!==3||axes.some((a,i)=>axes.some((b,j)=>j!==i&&Math.abs(dot(a,b))>1e-3)))throw Error('Non-cuboid metal component '+i+' '+JSON.stringify(axes));
  const range=axes.map(a=>[Math.min(...vs.map(v=>dot(v,a))),Math.max(...vs.map(v=>dot(v,a)))]);
  const box=bounds(vs),dims=box.map(([a,b])=>b-a),angled=axes.some(a=>a.every(v=>Math.abs(v)<.999));
  const kind=angled?'hook':dims[1]>2?'rod':dims[1]>.2?'post':'rail';
  solids.push({id:i/12,kind,vs,axes,range,box});
 }
 return solids;
}
// Full OBB separating-axis test with positive penetration; mere coincident
// coplanar faces or a numerical <1 mm gap cannot satisfy mechanical contact.
function overlap(a,b){
 if(!bboxOverlap(a.box,b.box))return false;
 const axes=[...a.axes,...b.axes,...a.axes.flatMap(x=>b.axes.map(y=>cross(x,y)).filter(v=>len(v)>1e-6).map(unit))];
 return axes.every(n=>{
  const av=a.vs.map(v=>dot(v,n)),bv=b.vs.map(v=>dot(v,n));
  return Math.min(Math.max(...av),Math.max(...bv))-Math.max(Math.min(...av),Math.min(...bv))>.001;
 });
}
// Clip actual concrete surface triangles strictly inside the metal OBB.
// Confirms the physical interface rather than AABB proximity, metadata, or
// a pair of visually coincident faces.
function concreteContact(a,t){
 if(!bboxOverlap(a.box,t.box))return false;
 let p=t.v;
 for(let k=0;k<3;k++){
  const n=a.axes[k],[lo,hi]=a.range[k];p=clip(clip(p,v=>dot(v,n)-lo-.0005),v=>hi-.0005-dot(v,n));if(p.length<3)return false;
 }
 let area=0;for(let i=1;i<p.length-1;i++)area+=len(cross(sub(p[i],p[0]),sub(p[i+1],p[0])))/2;
 return area>1e-8;
}
export function contactAudit(model){
 const solids=metalSolids(model),concrete=triangles(model).list.filter(t=>t.material==='concrete_precast'||t.material==='concrete').map(t=>({...t,box:bounds(t.v)}));
 const parts=[],failures=[];
 for(const a of solids){
  const metal=solids.filter(b=>a!==b&&overlap(a,b)).map(b=>b.kind);
  const concreteHit=concrete.some(t=>concreteContact(a,t));
  // A bottom hook specifically requires both the rod and fascia contact,
  // not just a connection to a dangling rod. All posts need slab + rail;
  // every main rod needs a hook and the fascia, rails need a post.
  const ok=a.kind==='hook'?concreteHit&&metal.includes('rod'):a.kind==='rod'?concreteHit&&metal.includes('hook'):a.kind==='post'?concreteHit&&metal.includes('rail'):metal.includes('post');
  const r={id:a.id,kind:a.kind,concreteHit,metal,ok};parts.push(r);if(!ok)failures.push(r);
 }
 return {parts,failures};
}
