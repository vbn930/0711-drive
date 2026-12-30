/** Exact delivered detailed geometry for identified facade signs.
 * Project actual outward-oriented near triangles to the sign's local XY plane.
 * Certify rectangular back envelope coverage by union of triangles clipped to
 * the allowed depth slab. Reject overlapping geometry in front of the back.
 * No inferred wall from collider footprints, no GLB/registry modifications.
 */
import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {parseGlb} from '../../tools/building-kit/lib/glb.mjs';
import {triangles} from '../../tools/building-kit/lib/geometry.mjs';

const EPS=1e-5, AREA_EPS=1e-7;
const finite=Number.isFinite;
const cache=new Map();
const rawTriangles=(root,entry)=>{
 const rel=entry.detailedGlb;
 if(typeof rel!=='string'||!/^models\/[a-zA-Z0-9_-]+\.glb\.gz$/.test(rel))throw Error('unsafe detailed GLB path');
 const file=path.join(root,'assets/world/buildings',rel),st=fs.statSync(file),key=file+'|'+st.size+'|'+st.mtimeMs;
 if(cache.has(key))return cache.get(key);
 const model=parseGlb(gunzipSync(fs.readFileSync(file))),mesh=triangles(model);
 if(model.moved.length||mesh.broken.length)throw Error('invalid detailed GLB triangle scene');
 cache.set(key,mesh.list);return mesh.list;
};
const lerp=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
function clip(poly,k,bound,greater){
 const out=[];if(!poly.length)return out;
 const d=p=>(greater?1:-1)*(p[k]-bound);
 for(let i=0;i<poly.length;i++){
  const a=poly[i],b=poly[(i+1)%poly.length],da=d(a),db=d(b);
  if(da>=-1e-10)out.push(a);
  if((da<0)!==(db<0))out.push(lerp(a,b,da/(da-db)));
 }return out;
}
const area=p=>Math.abs(p.reduce((s,a,i)=>s+a[0]*p[(i+1)%p.length][1]-p[(i+1)%p.length][0]*a[1],0))/2;
const rectClip=(p,r)=>clip(clip(clip(clip(p,0,r.x0,true),0,r.x1,false),1,r.y0,true),1,r.y1,false);
const edgeList=p=>p.map((a,i)=>[a,p[(i+1)%p.length]]);
const cross=(x,y)=>x[0]*y[1]-x[1]*y[0];
function intersectionX(a,b,c,d){
 const u=[b[0]-a[0],b[1]-a[1]],v=[d[0]-c[0],d[1]-c[1]],den=cross(u,v);
 if(Math.abs(den)<1e-12)return null;
 const w=[c[0]-a[0],c[1]-a[1]],t=cross(w,v)/den,s=cross(w,u)/den;
 return t>EPS&&t<1-EPS&&s>EPS&&s<1-EPS?a[0]+u[0]*t:null;
}
/** For a finite polygon union, x-critical values are all vertices and proper
 * edge intersections. Between them the order of boundary edges is fixed;
 * affine interval endpoints make full-height coverage at both end limits
 * and a midpoint a continuous-union certificate. Include exact critical
 * scanlines and interior midpoints; no sampling of only mesh vertices.
 */
function coverage(polygons,r){
 const edges=polygons.flatMap(edgeList);
 const xs=[r.x0,r.x1,...polygons.flatMap(p=>p.map(q=>q[0]))];
 for(let i=0;i<edges.length;i++)for(let j=i+1;j<edges.length;j++){
  const [a,b]=edges[i],[c,d]=edges[j];
  if(Math.max(a[0],b[0])+EPS<Math.min(c[0],d[0])||Math.max(c[0],d[0])+EPS<Math.min(a[0],b[0]))continue;
  const x=intersectionX(a,b,c,d);if(x!==null)xs.push(x);
 }
 xs.sort((a,b)=>a-b);const unique=xs.filter((x,i)=>!i||x-xs[i-1]>1e-8);
 const checks=[...unique,...unique.slice(1).map((x,i)=>(x+unique[i])/2)];
 for(const x of checks){
  const intervals=[];
  for(const p of polygons){
   const yy=[];
   for(const [a,b] of edgeList(p)){
    if(x<Math.min(a[0],b[0])-EPS||x>Math.max(a[0],b[0])+EPS)continue;
    const dx=b[0]-a[0];
    if(Math.abs(dx)<1e-10){if(Math.abs(x-a[0])<=EPS)yy.push(a[1],b[1]);continue;}
    const t=Math.max(0,Math.min(1,(x-a[0])/dx));yy.push(a[1]+(b[1]-a[1])*t);
   }
   if(yy.length)intervals.push([Math.min(...yy),Math.max(...yy)]);
  }
  intervals.sort((a,b)=>a[0]-b[0]);let end=r.y0;
  for(const [lo,hi] of intervals){if(lo>end+EPS)break;end=Math.max(end,hi);}
  if(end<r.y1-EPS)return {pass:false,x,y:end,scanlines:checks.length};
 }
 return {pass:true,scanlines:checks.length};
}
/** Verify the authored flat normals agree with the actual triangle winding.
 * Facade SVG extrusions have -Z backs and +Z front/overlay faces. Checking
 * those faces independently of the supplied normals also rejects a reflected
 * mesh whose normals have been reflected/recomputed to match its bad winding.
 */
export function checkSignWinding(geometry,back){
 const {position:g,normal:n}=geometry;
 if(!Array.isArray(n)||n.length!==g.length||!n.every(finite))throw Error('invalid sign mesh normals');
 let front=0;
 for(let i=0;i<g.length;i+=9){
  const [a,b,c]=[0,3,6].map(j=>g.slice(i+j,i+j+3));
  const u=b.map((v,k)=>v-a[k]),v=c.map((w,k)=>w-a[k]);
  const normal=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]],length=Math.hypot(...normal);
  if(length<=1e-12)throw Error('degenerate sign triangle');
  const unit=normal.map(v=>v/length);
  for(const j of [0,3,6]){
   const supplied=n.slice(i+j,i+j+3),l=Math.hypot(...supplied);
   if(Math.abs(l-1)>1e-4||unit.reduce((sum,z,k)=>sum+z*supplied[k],0)/l<.999)
    throw Error('sign triangle winding disagrees with outward authored normals');
  }
  if(Math.max(a[2],b[2],c[2])-Math.min(a[2],b[2],c[2])<=1e-8){
   if(Math.abs(a[2]-back)<=1e-8){
    if(unit[2]>=-.999)throw Error('sign back winding is not inward-facing (-Z)');
   }else{
    if(unit[2]<=.999)throw Error('sign front winding is not outward-facing (+Z)');
    front++;
   }
  }
 }
 if(!front)throw Error('sign mesh has no outward-facing front');
}
export function checkDetailedWall(root,s,entry,globalGapLimit=.15){
 try{
  const gapLimit=s.parody?.maxWallGapM;
  if(!finite(gapLimit)||gapLimit<=0||gapLimit>globalGapLimit||gapLimit>.15)throw Error('invalid sign-specific wall gap limit');
  if(!entry||entry.id!==s.parody?.hostBuildingId)throw Error('required host building not found');
  const g=s.parody.near.position;
  if(!Array.isArray(g)||!g.length||g.length%9||!g.every(finite)||!finite(s.parody.baseY))throw Error('invalid sign mesh');
  const xyz=[0,1,2].map(k=>g.filter((_,i)=>i%3===k));
  const rect={x0:Math.min(...xyz[0]),x1:Math.max(...xyz[0]),y0:Math.min(...xyz[1])+s.parody.baseY,y1:Math.max(...xyz[1])+s.parody.baseY};
  const back=Math.min(...xyz[2]);
  checkSignWinding(s.parody.near,back);
  if(rect.x1<=rect.x0||rect.y1<=rect.y0)throw Error('invalid sign envelope');
  if(!Array.isArray(entry.worldPosition)||entry.worldPosition.length!==3||!entry.worldPosition.every(finite)||!finite(entry.rotationYRad))throw Error('invalid host transform');
  const [ox,oy,oz]=entry.worldPosition,c=Math.cos(entry.rotationYRad),sn=Math.sin(entry.rotationYRad),C=Math.cos(s.yaw),S=Math.sin(s.yaw);
  const local=([x,y,z])=>{const X=ox+c*x+sn*z-s.x,Z=oz-sn*x+c*z-s.z;return [C*X-S*Z,oy+y,S*X+C*Z];};
  const normalZ=n=>S*(c*n[0]+sn*n[2])+C*(-sn*n[0]+c*n[2]);
  let closest=-Infinity,lowest=Infinity,covered=[],considered=0;
  for(const t of rawTriangles(root,entry)){
   if(normalZ(t.n)<=.5)continue;
   const p=rectClip(t.v.map(local),rect);
   if(p.length<3||area(p)<=AREA_EPS)continue;
   considered++;
   // Any positive-facing surface intruding into the sign back is an
   // embedded/occluding sign, even if a different recessed surface covers it.
   const intrusion=clip(p,2,back+EPS,true);
   if(intrusion.length>=3&&area(intrusion)>AREA_EPS)
    return {status:'fail',detail:'Detailed '+entry.id+' near sign back is inside/behind surface by up to '+Math.max(...intrusion.map(v=>v[2]-back)).toFixed(4)+' m.'};
   const q=clip(clip(p,2,back-gapLimit-EPS,true),2,back+EPS,false);
   if(q.length<3||area(q)<=AREA_EPS)continue;
   closest=Math.max(closest,...q.map(v=>v[2]));lowest=Math.min(lowest,...q.map(v=>v[2]));covered.push(q);
  }
  if(!covered.length)return {status:'fail',detail:'No '+entry.id+' detailed near surface within '+gapLimit+' m behind sign (floating/beside wall).'};
  const proof=coverage(covered,rect);
  if(!proof.pass)return {status:'fail',detail:'Detailed '+entry.id+' near surface does not cover the full sign back within '+gapLimit+' m (uncovered at local x='+proof.x.toFixed(3)+', Y='+proof.y.toFixed(3)+').'};
  return {status:'pass',host:entry.id,yMin:rect.y0,yMax:rect.y1,backZ:back,rect,triangles:considered,scanlines:proof.scanlines,
   gapMin:Math.max(0,back-closest),gapMax:back-lowest,
   detail:'Detailed '+entry.id+' delivered near GLB: continuous back envelope covered by '+covered.length+' clipped outward triangle polygons ('+proof.scanlines+' critical/mid scanlines); gap '+Math.max(0,back-closest).toFixed(4)+'..'+(back-lowest).toFixed(4)+' m (limit '+gapLimit+'m), no front intrusion.'};
 }catch(e){return {status:'fail',detail:'Detailed near wall evidence unavailable: '+String(e.message??e)};}
}
