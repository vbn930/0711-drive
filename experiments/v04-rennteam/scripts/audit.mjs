import {triangles} from '../../../tools/building-kit/lib/geometry.mjs';
import {triangulatePolygonXZ} from '../../../tools/building-kit/parts/mesh-builder.js';
import {gridOrigin,dgm,sample} from './site.mjs';

const cross2=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
const segDist=(p,a,b)=>{
 const dx=b[0]-a[0],dz=b[1]-a[1],l=dx*dx+dz*dz;
 const t=l?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dz)/l)):0;
 return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dz);
};
const triangleDist=(p,q)=>{
 const s=[cross2(q[0],q[1],p),cross2(q[1],q[2],p),cross2(q[2],q[0],p)];
 return s.every(x=>x>=-1e-8)||s.every(x=>x<=1e-8)?0:Math.min(...q.map((a,i)=>segDist(p,a,q[(i+1)%3])));
};
const length=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const midpoint=(a,b)=>[(a[0]+b[0])/2,(a[1]+b[1])/2];

/** Certified conservative test of actual low triangle projections, not just vertices.
 * DGM is 1m sample grid. For each triangle use max of every DGM cell corner in
 * its plan bounding rectangle; if the triangle might intersect ground–2.5m,
 * test the ENTIRE plan projection (including parts above the band and below
 * grade). Each convex collider subtriangle distance is convex; if all three
 * vertices lie <= 0.4m from same subtriangle, the entire projection does.
 * Otherwise deterministic subdivision with the 1-Lipschitz distance to union
 * bound. Fail closed if unable to prove at 0.002m.
 */
export function audit(model,colliderRings,limit=.4){
 const convex=colliderRings.flatMap(r=>{
  const t=triangulatePolygonXZ(r);const out=[];
  for(let i=0;i<t.indices.length;i+=3)out.push(t.indices.slice(i,i+3).map(k=>t.vertices[k]));return out;
 });
 const nearPoint=p=>Math.min(...convex.map(q=>triangleDist(p,q)));
 let subdivisions=0,provenBound=0,checks=0;
 function certify(p,depth=0){
  const ds=p.map(nearPoint),highest=Math.max(...ds);
  if(highest>limit+1e-7)return {reason:'outside',point:p[ds.indexOf(highest)],distance:highest};
  // This certificate covers the interior: distance to one convex set is convex.
  let bound=Infinity;
  for(const q of convex)bound=Math.min(bound,Math.max(...p.map(v=>triangleDist(v,q))));
  if(bound<=limit+1e-7){provenBound=Math.max(provenBound,bound);return null;}
  const edges=[length(p[0],p[1]),length(p[1],p[2]),length(p[2],p[0])],long=Math.max(...edges);
  if(highest+long<=limit+1e-7){provenBound=Math.max(provenBound,highest+long);return null;}
  if(long<.002||depth>28)return {reason:'unresolved',point:p[0],distance:highest};
  const i=edges.indexOf(long),a=p[i],b=p[(i+1)%3],c=p[(i+2)%3],mid=midpoint(a,b);
  subdivisions++;
  return certify([a,mid,c],depth+1)??certify([mid,b,c],depth+1);
 }
 const mesh=triangles(model),violations=[];
 if(mesh.broken.length)throw Error('invalid model triangles');
 for(const [index,t] of mesh.list.entries()){
  const x=t.v.map(p=>p[0]),z=t.v.map(p=>p[2]),minY=Math.min(...t.v.map(p=>p[1]));
  const i0=Math.floor(Math.min(...x)-gridOrigin[0]),i1=Math.ceil(Math.max(...x)-gridOrigin[0]);
  const j0=Math.floor(Math.min(...z)-gridOrigin[1]),j1=Math.ceil(Math.max(...z)-gridOrigin[1]);
  let hi=-Infinity;for(let i=i0;i<=i1;i++)for(let j=j0;j<=j1;j++)hi=Math.max(hi,sample(i,j));
  if(minY>hi+2.5)continue;
  checks++;
  const bad=certify(t.v.map(([x,,z])=>[x,z]));
  if(bad)violations.push({index,material:t.material,...bad});
 }
 return {checks,violations,subdivisions,provenBound,criterion:'conservative projection of all possibly low triangles (minY <= max DGM1 cell-corner + 2.5m); actual triangle interiors certified via convex sets and adaptive Lipschitz bound'};
}
