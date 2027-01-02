/**
 * Independent drawing / model comparison. No image or file access.
 *
 * Record (JSON, pixel coordinates in an unwarped drawing, x right / y down):
 * { id: 'south', kind: 'elevation', mirror: false,
 *   view: { origin: [0,0,0], u: [1,0,0], v: [0,1,0] },
 *   scale: { state: 'bar', points: [[0,0],[1000,0]], metres: 20 },
 *   anchors: [{ image:[10,90], model:[0,0,0] },
 *             { image:[110,90], model:[2,0,0] },
 *             { image:[10,40], model:[0,1,0] }],
 *   features: [{ id:'roof', kind:'outline_edge', points:[[30,20],[80,20]],
 *                toleranceM:0.15, readingErrorPx:0.5, searchM:1 }] }
 *
 * u,v are unit orthogonal model-frame vectors. For plans both are horizontal;
 * sections/elevations use horizontal u and world +Y v. For plans/sections
 * origin locates the actual cut plane; elevation looks from +cross(u,v).
 * mirror explicitly flips drawing x before fitting a proper 2D rotation.
 * Alternative independent scale: {state:'printed',ratio:100,
 *   pageMm:[210,297],imagePx:[2100,2970]} (full printed page at known resolution;
 *   no crop, anisotropic resize or perspective distortion);
 * {state:'dimension',points:[[x,y],[x,y]],metres:positivePrintedLength};
 * {state:'none'} (reference only). The state is the annotator's declaration
 * of printed evidence; no other scale fields/sources (e.g. fitted scale)
 * are accepted. Source authenticity and scan rectification are not verified.
 * anchorReadingErrorPx (optional, defaults to 1), scale.readingErrorPx
 * (optional for bar/dimension, defaults to 0), scale.enlargement (optional,
 * drawing pixels per original scan pixel, defaults to 1; applies to reading
 * errors) and feature readingErrorPx are independent bounds on manual pixel
 * reading error, in addition to half a pixel per endpoint. Scale calibration and alignment uncertainty also
 * increase with extrapolation away from the calibration/anchor baseline. Feature toleranceM
 * is the TOTAL permitted positional/dimensional error, not a fitted value.
 * searchM (optional, defaults to max(1,4*toleranceM)) is correspondence search
 * distance, NOT acceptance tolerance. Distinct feature/anchor marks required.
 * Outline_edge/storey_line points mark a segment along a geometric edge;
 * the reported scalar is the worst signed normal position in the view frame
 * across five interior samples. Width/height/opening points mark a dimension
 * scanline between two geometric boundaries; both position and span are checked.
 * Opening means separation of modeled jamb edges, not proof of hidden depth
 * or occupancy behind the view. Texture-only/storey marks and occluded edges
 * cannot be measured here. Nonconforming/ambiguous meshes are not a survey.
 * model.triangles: nonempty Float64Array, 9 numbers per triangle, metres, Y up.
 * Residual modelM/deltaM are null when no defensible measurement is available;
 * a reference-only result has null fit and empty residuals. Finite edge samples
 * and known geometric marks do not prove semantic identity or unseen details.
 */
const EPS = 1e-7;
const AXIS_EPS = 1e-6;
/** Largest total feature tolerance accepted from a caller; larger values stay not_checked. */
export const MAX_TOLERANCE_M = 0.25;
const MIN_SPREAD_FACTOR = 2.5;
const isNum = n => typeof n === 'number' && Number.isFinite(n);
const positive = n => isNum(n) && n > 0;
const nonnegative = n => isNum(n) && n >= 0;
const vec = (a,n) => Array.isArray(a) && a.length === n && a.every(isNum);
const sub = (a,b) => a.map((x,i) => x-b[i]);
const add = (a,b) => a.map((x,i) => x+b[i]);
const mul = (a,s) => a.map(x => x*s);
const dot = (a,b) => a.reduce((s,x,i)=>s+x*b[i],0);
const norm = a => Math.hypot(...a);
const dist = (a,b) => norm(sub(a,b));
const cross2 = (a,b) => a[0]*b[1]-a[1]*b[0];
const cross3 = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit = a => mul(a,1/norm(a));
const kinds = new Set(['plan','section','elevation']);
const edgeKinds = new Set(['outline_edge','storey_line']);
const spanKinds = new Set(['width','height','opening']);
const object = a => a && typeof a === 'object' && !Array.isArray(a);
const string = x => typeof x === 'string' && x.trim().length > 0;
const mean = a => a.reduce((s,x)=>add(s,x),[0,0]).map(x=>x/a.length);
const p2 = p => [p[0],p[1]];
const pointSegmentDistance = (p,a,b) => {
  const d=sub(b,a), n=dot(d,d);
  if (!n) return dist(p,a);
  return dist(p,add(a,mul(d,Math.max(0,Math.min(1,dot(sub(p,a),d)/n)))));
};
function finiteRecord(x,ancestors=new Set()) {
  if(typeof x==='number') return Number.isFinite(x);
  if(x===null||typeof x!=='object') return true;
  if(ancestors.has(x)) return false;
  if(Array.isArray(x))for(let i=0;i<x.length;i++)if(!Object.hasOwn(x,i))return false;
  ancestors.add(x);
  const ok=Object.values(x).every(v=>finiteRecord(v,ancestors));
  ancestors.delete(x);
  return ok;
}
function scaleOf(s) {
  if(s===undefined) return {none:true};
  if(!object(s)) return {error:'scale must describe independent printed evidence'};
  if(s.state==='none') {
    if(Object.keys(s).some(k=>k!=='state')) return {error:'scale state none must not carry other scale fields or sources; use a separate record for unscaled references'};
    return {none:true};
  }
  let mpp,relativeError=0,enlargement=1;
  const allowed=s.state==='printed'?['state','ratio','pageMm','imagePx','enlargement']:
    ['state','points','metres','readingErrorPx','enlargement'];
  if(Object.keys(s).some(k=>!allowed.includes(k)))return {error:'scale contains undeclared evidence fields; only independent printed scale/bar/dimension permitted'};
  if(s.enlargement!==undefined && !(isNum(s.enlargement)&&s.enlargement>=1)) return {error:'scale enlargement must be a finite number of at least 1 (drawing pixels per original scan pixel)'};
  enlargement=s.enlargement??1;
  if(s.state==='printed') {
    if(!positive(s.ratio)||!vec(s.pageMm,2)||!s.pageMm.every(positive)||
       !vec(s.imagePx,2)||!s.imagePx.every(n=>Number.isSafeInteger(n)&&n>0))
      return {error:'printed scale requires positive ratio, full pageMm and imagePx'};
    // Isotropic image pixels, allow only one pixel of page raster rounding.
    const expectedHeight=s.imagePx[0]*s.pageMm[1]/s.pageMm[0];
    if(Math.abs(expectedHeight-s.imagePx[1])>1)
      return {error:'printed page size and resolution are inconsistent or anisotropically resized'};
    mpp=s.ratio*s.pageMm[0]/1000/s.imagePx[0];
    relativeError=1/(s.imagePx[0]-1);
  } else if(s.state==='bar'||s.state==='dimension') {
    if(!Array.isArray(s.points)||s.points.length!==2||!s.points.every(p=>vec(p,2))||
       !positive(s.metres)||dist(...s.points)<2)
      return {error:'scale bar/dimension requires distinct printed points and positive metres'};
    if(!nonnegative(s.readingErrorPx??0)) return {error:'scale readingErrorPx must be non-negative'};
    const baseline=dist(...s.points),error=2*(0.5+(s.readingErrorPx??0)*enlargement);
    if(!Number.isFinite(baseline)||baseline<=error)
      return {error:'scale bar/dimension endpoints are unresolved at their stated reading precision'};
    relativeError=error/(baseline-error);
    mpp=s.metres/baseline;
  } else return {error:'scale state must be printed, bar, dimension or none; model/LoD2 fitting is not evidence'};
  return positive(mpp)&&nonnegative(relativeError)?{mpp,relativeError,enlargement}:{error:'invalid metres per pixel or scale uncertainty'};
}
function viewOf(r) {
  const q=r.view;
  if(!object(q)||!vec(q.origin,3)||!vec(q.u,3)||!vec(q.v,3)||
     Math.abs(norm(q.u)-1)>AXIS_EPS||Math.abs(norm(q.v)-1)>AXIS_EPS||
     Math.abs(dot(q.u,q.v))>AXIS_EPS) return null;
  if(Math.abs(q.u[1])>AXIS_EPS || (r.kind==='plan'?Math.abs(q.v[1])>AXIS_EPS:dist(q.v,[0,1,0])>AXIS_EPS)) return null;
  const n=cross3(q.u,q.v);
  const project=p=>{const d=sub(p,q.origin);return [dot(d,q.u),dot(d,q.v),dot(d,n)];};
  return {project};
}
// Find the longest baseline first; check perpendicular distance of at least one
// mark relative to it. Reject coincident or nearly collinear anchor layouts.
function noncollinear(points) {
  let a,b,longest=0;
  for(let i=0;i<points.length;i++)for(let j=i+1;j<points.length;j++){
    const d=dist(points[i],points[j]); if(d>longest){a=points[i];b=points[j];longest=d;}
  }
  return longest>EPS&&points.some(p=>Math.abs(cross2(sub(b,a),sub(p,a)))/longest>longest*1e-6);
}
const distinct = points => points.every((p,i)=>points.slice(0,i).every(q=>dist(p,q)>EPS));

function spreadMetrics(points) {
  let a=null,b=null,longest=0;
  for(let i=0;i<points.length;i++)for(let j=i+1;j<points.length;j++){
    const d=dist(points[i],points[j]);
    if(d>longest){a=points[i];b=points[j];longest=d;}
  }
  if(!(longest>EPS)) return {longest,height:0};
  let height=0;
  for(const p of points) {
    const d=Math.abs(cross2(sub(b,a),sub(p,a)))/longest;
    if(d>height)height=d;
  }
  return {longest,height};
}

export function validateDrawing(record) {
  const reasons=[];
  if(!object(record)||!finiteRecord(record)) return {status:'invalid',reasons:['record must contain finite values and no cycles']};
  if(!string(record.id)) reasons.push('missing drawing id');
  if(!kinds.has(record.kind)) reasons.push('invalid drawing kind');
  if(record.mirror!==undefined&&typeof record.mirror!=='boolean') reasons.push('mirror must be an explicit boolean');
  const scale=scaleOf(record.scale);
  if(scale.error) reasons.push(scale.error);
  if(scale.none) {
    if(reasons.length) return {status:'invalid',reasons};
    return {status:'reference_only',reasons:['no independently proven printed scale; no metric comparison']};
  }
  const view=viewOf(record);
  if(!view) reasons.push('view requires orthonormal model axes and correct plan/vertical orientation');
  const read=record.anchorReadingErrorPx??1;
  if(!nonnegative(read)) reasons.push('invalid anchorReadingErrorPx');
  const enlargement=scale.enlargement;
  const aa=record.anchors;
  if(!Array.isArray(aa)||aa.length<3||aa.some(a=>!object(a)||!vec(a.image,2)||!vec(a.model,3))) {
    reasons.push('at least three finite anchor pairs required');
  } else {
    const ip=aa.map(a=>a.image);
    if(!distinct(ip)||!noncollinear(ip)) reasons.push('drawing anchors coincide or are collinear');
    if(view){
      const pp=aa.map(a=>view.project(a.model));
      if(pp.some(p=>!vec(p,3))||!distinct(pp.map(p2))||!noncollinear(pp.map(p2)))
        reasons.push('projected model anchors coincide or are collinear');
      if(record.kind!=='elevation'&&pp.some(p=>Math.abs(p[2])>EPS))
        reasons.push('plan/section anchors must lie on the selected cut plane');
      if(!reasons.length && !scale.error) {
        const anchorErrorM=(0.5+read*enlargement)*scale.mpp;
        const thresholdFor=(longest)=>MIN_SPREAD_FACTOR*(anchorErrorM+longest*scale.relativeError);
        for(const [label,points] of [
          ['model',pp.map(p2)],
          ['image',aa.map(a=>[a.image[0]*scale.mpp,-a.image[1]*scale.mpp])],
        ]) {
          const {longest,height}=spreadMetrics(points);
          const threshold=thresholdFor(longest);
          if(!(longest>EPS)||height<=threshold) {
            reasons.push(`drawing anchors are too nearly collinear for their reading error and scale uncertainty in ${label}: perpendicular spread ${height.toFixed(4)} m over baseline ${longest.toFixed(2)} m is below ${threshold.toFixed(4)} m`);
            break;
          }
        }
      }
    }
  }
  const ff=record.features;
  if(!Array.isArray(ff)||!ff.length) reasons.push('at least one measured feature required');
  else {
    const ids=new Set();
    for(const f of ff) {
      if(!object(f)||!string(f.id)||ids.has(f.id)||!(edgeKinds.has(f.kind)||spanKinds.has(f.kind))||
         !Array.isArray(f.points)||f.points.length!==2||!f.points.every(p=>vec(p,2))||
         dist(...f.points)<=EPS||!positive(f.toleranceM)||!nonnegative(f.readingErrorPx)||
         (f.searchM!==undefined&&(!positive(f.searchM)||f.searchM<f.toleranceM))) {
        reasons.push('invalid or duplicate feature (id, kind, distinct points, tolerance, reading error, search)');continue;
      }
      ids.add(f.id);
      const markErrorPx=0.5+(read+f.readingErrorPx)*enlargement;
      if(Array.isArray(aa)&&aa.some(a=>vec(a?.image,2)&&(
        edgeKinds.has(f.kind)?pointSegmentDistance(a.image,...f.points):
          Math.min(...f.points.map(p=>dist(p,a.image))))<=markErrorPx))
        reasons.push('anchor reused as measured feature: '+f.id);
    }
  }
  if(record.scale?.state==='printed'&&!scale.error){
    const [w,h]=record.scale.imagePx;
    const points=[...(Array.isArray(aa)?aa.map(a=>a?.image):[]),...(Array.isArray(ff)?ff.flatMap(f=>Array.isArray(f?.points)?f.points:[]):[])];
    if(points.some(p=>vec(p,2)&&(p[0]<0||p[0]>w||p[1]<0||p[1]>h)))reasons.push('marked pixel outside the full printed page raster');
  }
  if(reasons.length) return {status:'invalid',reasons};
  return {status:'usable',reasons:[]};
}
// Proper 2D rigid alignment after metric conversion. Scale never changes.
// Mirroring is done before centering, not estimated by the solver.
function alignment(record,view,mpp) {
  const metric=p=>[(record.mirror?-1:1)*p[0]*mpp,-p[1]*mpp];
  const a=record.anchors.map(x=>metric(x.image)), b=record.anchors.map(x=>p2(view.project(x.model)));
  const ca=mean(a),cb=mean(b);
  let co=0,si=0;
  for(let i=0;i<a.length;i++){
    const x=sub(a[i],ca),y=sub(b[i],cb); co+=dot(x,y);si+=cross2(x,y);
  }
  if(!Number.isFinite(co)||!Number.isFinite(si)||Math.hypot(co,si)<=EPS*EPS) return null;
  const angle=Math.atan2(si,co), c=Math.cos(angle),s=Math.sin(angle);
  const transform=p=>{const [x,y]=sub(metric(p),ca);return add(cb,[c*x-s*y,s*x+c*y]);};
  const errors=record.anchors.map((x,i)=>dist(transform(x.image),b[i]));
  const rmsM=Math.sqrt(errors.reduce((sum,e)=>sum+e*e,0)/errors.length),maxM=errors.reduce((m,e)=>Math.max(m,e),0);
  if(!isNum(rmsM)||!isNum(maxM))return null;
  let baselineM=0;
  for(let i=0;i<b.length;i++)for(let j=i+1;j<b.length;j++)baselineM=Math.max(baselineM,dist(b[i],b[j]));
  return {transform,center:cb,baselineM,fit:{rmsM,maxM,metresPerPixel:mpp},anchorErrors:errors};
}
const key3=p=>p.map(x=>Math.round(x/EPS)).join(',');
const key2=p=>p.map(x=>Math.round(x/EPS)).join(',');
const undirected=(a,b,key)=>[key(a),key(b)].sort().join('|');
function trianglesOf(model,view) {
  const a=model?.triangles;
  if(!(a instanceof Float64Array)||!a.length||a.length%9) return {error:'model must contain a finite nonempty Float64Array triangle list', stats:null};
  const total=a.length/9;
  const out=[];
  let skippedDegenerate=0;
  for(let i=0;i<a.length;i+=9){
    if(!a.subarray(i,i+9).every(isNum)) return {error:'model contains a non-finite triangle coordinate', stats:{total,used:out.length,skippedDegenerate}};
    const world=[Array.from(a.subarray(i,i+3)),Array.from(a.subarray(i+3,i+6)),Array.from(a.subarray(i+6,i+9))];
    const q=world.map(view.project),n=cross3(sub(world[1],world[0]),sub(world[2],world[0]));
    if(q.some(p=>!vec(p,3))||!Number.isFinite(norm(n))) return {error:'model triangle could not be projected', stats:{total,used:out.length,skippedDegenerate}};
    if(norm(n)<=EPS*EPS){skippedDegenerate++;continue;}
    out.push({q,n:unit(n)});
  }
  const stats={total,used:out.length,skippedDegenerate};
  if(!out.length) return {error:`model has no usable triangles (${skippedDegenerate} degenerate skipped)`, stats};
  return {tris:out, stats};
}
function depthAt(q,p) {
  const a=p2(q[0]),u=sub(p2(q[1]),a),v=sub(p2(q[2]),a),d=sub(p,a),den=cross2(u,v);
  if(Math.abs(den)<=EPS*EPS)return null;
  const s=cross2(d,v)/den,t=cross2(u,d)/den;
  if(s < -EPS||t < -EPS||s+t > 1+EPS)return null;
  const z=q[0][2]+s*(q[1][2]-q[0][2])+t*(q[2][2]-q[0][2]);
  return Number.isFinite(z)?z:null;
}
function onModel(p,tris) {
  // 3D point / triangle distance: handles anchors on edge-on faces, too.
  for(const {q} of tris){
    const a=q[0],u=sub(q[1],a),v=sub(q[2],a),d=sub(p,a),n=unit(cross3(u,v));
    if(Math.abs(dot(d,n))>1e-4)continue;
    const uu=dot(u,u),uv=dot(u,v),vv=dot(v,v),du=dot(d,u),dv=dot(d,v),den=uu*vv-uv*uv;
    if(!(den>0))continue;
    const s=(vv*du-uv*dv)/den,t=(uu*dv-uv*du)/den;
    if(s>=-EPS&&t>=-EPS&&s+t<=1+EPS)return true;
  }
  return false;
}
function cutEdges(tris) {
  const cut=new Map(),coplanar=new Map();
  const insert=(m,a,b,count=false)=>{
    if(dist(a,b)<=EPS)return;
    const k=undirected(a,b,key2),existing=m.get(k);
    if(existing&&count)existing.count++;
    else if(!existing)m.set(k,{a,b,count:1});
  };
  for(const {q} of tris) {
    if(q.every(p=>Math.abs(p[2])<=EPS)){
      for(let i=0;i<3;i++)insert(coplanar,p2(q[i]),p2(q[(i+1)%3]),true);
      continue;
    }
    const hit=[];
    const push=p=>{if(!hit.some(a=>dist(a,p)<=EPS))hit.push(p);};
    for(let i=0;i<3;i++){
      const a=q[i],b=q[(i+1)%3];
      if(Math.abs(a[2])<=EPS)push(p2(a));
      if((a[2]>EPS&&b[2]<-EPS)||(a[2]<-EPS&&b[2]>EPS))
        push(p2(add(a,mul(sub(b,a),a[2]/(a[2]-b[2])))));
    }
    if(hit.length===2)insert(cut,...hit);
  }
  // Suppress triangulation diagonals of coplanar faces; retain boundary.
  for(const e of coplanar.values())if(e.count===1)insert(cut,e.a,e.b);
  return [...cut.values()];
}
function elevationEdges(tris) {
  const map=new Map();
  for(const {q,n} of tris)for(let i=0;i<3;i++){
    const a=q[i],b=q[(i+1)%3],k=undirected(a,b,key3);
    const e=map.get(k);
    if(e)e.normals.push(n);else map.set(k,{a3:a,b3:b,normals:[n]});
  }
  return [...map.values()].filter(e=>e.normals.length===1||
    e.normals.some(n=>Math.abs(dot(n,e.normals[0]))<1-AXIS_EPS))
    .map(e=>({...e,a:p2(e.a3),b:p2(e.b3)})).filter(e=>dist(e.a,e.b)>EPS);
}
function pointVisible(p,z,tris) {
  let front=-Infinity;
  for(const {q} of tris){
    // Bounding box is a cheap guard for the many unrelated triangles.
    if([0,1].some(k=>p[k]<Math.min(q[0][k],q[1][k],q[2][k])-EPS||
                        p[k]>Math.max(q[0][k],q[1][k],q[2][k])+EPS))continue;
    const depth=depthAt(q,p);if(depth!==null)front=Math.max(front,depth);
    if(front>z+1e-5)return false;
  }
  return Number.isFinite(front)&&Math.abs(front-z)<=1e-5;
}
function visible(e,p,tris) {
  if(!e.a3)return true;
  const d=sub(e.b,e.a),fraction=dot(sub(p,e.a),d)/dot(d,d);
  const z=e.a3[2]+fraction*(e.b3[2]-e.a3[2]);
  return pointVisible(p,z,tris);
}
// Intersect a measurement line with real projected edges. No bounding-box
// estimate and no nearest-vertex substitution. Exclude nearly tangent edges.
function intersections(origin,direction,edges,tris,min,max,parallel=null) {
  const out=[];
  for(const e of edges){
    const d=sub(e.b,e.a),len=norm(d),den=cross2(direction,d);
    if(len<=EPS||Math.abs(den)/len<0.25)continue;
    if(parallel&&Math.abs(dot(unit(d),parallel))<Math.cos(Math.PI/18))continue;
    const rel=sub(e.a,origin),t=cross2(rel,d)/den,f=cross2(rel,direction)/den;
    if(t<min-EPS||t>max+EPS||f<-EPS||f>1+EPS)continue;
    const p=add(origin,mul(direction,t));
    if(!visible(e,p,tris))continue;
    if(!out.some(x=>Math.abs(x.t-t)<=EPS))out.push({t,p});
  }
  return out;
}
function closest(hits,target,uncertainty) {
  const ranked=hits.map(h=>({...h,error:Math.abs(h.t-target)})).sort((a,b)=>a.error-b.error||a.t-b.t);
  if(!ranked.length)return {status:'missing'};
  // Any other visible edge inside the search range could explain the mark too.
  if(ranked.length>1&&Math.abs(ranked[1].t-ranked[0].t)>EPS)
    return {status:'ambiguous'};
  return {status:'ok',hit:ranked[0]};
}
function pointInTriangle2D(p,a,b,c) {
  if(Math.abs(cross2(sub(b,a),sub(c,a)))<=EPS*EPS) return false;
  const s1=cross2(sub(b,a),sub(p,a)),s2=cross2(sub(c,b),sub(p,b)),s3=cross2(sub(a,c),sub(p,c));
  return (s1>=-EPS&&s2>=-EPS&&s3>=-EPS)||(s1<=EPS&&s2<=EPS&&s3<=EPS);
}
export function distanceToModel2D(p,tris) {
  let best=Infinity;
  for(const {q} of tris){
    const a=p2(q[0]),b=p2(q[1]),c=p2(q[2]);
    if(pointInTriangle2D(p,a,b,c)) return 0;
    best=Math.min(best,pointSegmentDistance(p,a,b),pointSegmentDistance(p,b,c),pointSegmentDistance(p,c,a));
  }
  return Number.isFinite(best)?best:null;
}
function closestPointOnTriangle3D(p,a,b,c) {
  const ab=sub(b,a), ac=sub(c,a), ap=sub(p,a);
  const d1=dot(ab,ap), d2=dot(ac,ap);
  if(d1<=0&&d2<=0)return a;
  const bp=sub(p,b), d3=dot(ab,bp), d4=dot(ac,bp);
  if(d3>=0&&d4<=d3)return b;
  const vc=d1*d4-d3*d2;
  if(vc<=0&&d1>=0&&d3<=0)return add(a,mul(ab,d1/(d1-d3)));
  const cp=sub(p,c), d5=dot(ab,cp), d6=dot(ac,cp);
  if(d6>=0&&d5<=d6)return c;
  const vb=d5*d2-d1*d6;
  if(vb<=0&&d2>=0&&d6<=0)return add(a,mul(ac,d2/(d2-d6)));
  const va=d3*d6-d5*d4;
  if(va<=0&&(d4-d3)>=0&&(d5-d6)>=0)return add(b,mul(sub(c,b),(d4-d3)/((d4-d3)+(d5-d6))));
  const denom=1/(va+vb+vc);
  return add(a,add(mul(ab,vb*denom),mul(ac,vc*denom)));
}
export function distanceToModel3D(p,tris) {
  let best=Infinity;
  for(const {q} of tris){
    const h=closestPointOnTriangle3D(p,q[0],q[1],q[2]);
    const d=dist(p,h);
    if(d<best)best=d;
    if(best<=EPS)return 0;
  }
  return Number.isFinite(best)?best:null;
}
const fmtPoint=a=>'['+a.map(v=>Number(v.toFixed(3))).join(', ')+']';
function rejectedResult({record,view,transform,fit,reasons,modelStats}) {
  const residuals=(record.features??[]).map(f=>({feature:f.id??'',drawingM:null,modelM:null,deltaM:null,toleranceM:isNum(f?.toleranceM)?f.toleranceM:null,status:'not_checked'}));
  const allReasons=[...reasons];
  for(const r of residuals) if(r.feature) allReasons.push(r.feature+': not_checked (alignment rejected)');
  const lines=[],labels=[];
  (record.anchors??[]).forEach((a,i)=>{
    if(!vec(a?.image,2))return;
    if(transform) {
      const q=transform(a.image),p=vec(a.model,3)&&view?p2(view.project(a.model)):q;
      lines.push({a:q,b:p,color:'#b45309'});
      labels.push({p:q,text:'anchor '+(i+1)});
    } else labels.push({p:a.image,text:'anchor '+(i+1)});
  });
  (record.features??[]).forEach(f=>{
    let pts=f?.points;
    if(transform&&Array.isArray(pts)) pts=pts.map(transform);
    if(Array.isArray(pts)&&pts.length===2&&vec(pts[0],2)&&vec(pts[1],2)) {
      lines.push({a:pts[0],b:pts[1],color:'#2563eb'});
      labels.push({p:pts[0],text:(f.id??'feature')+' not_checked'});
    }
  });
  return result('fail',allReasons,fit,residuals,overlay(lines,labels),modelStats??null);
}
const escape=s=>String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
function overlay(lines,labels) {
  const points=[...lines.flatMap(l=>[l.a,l.b]),...labels.map(l=>l.p)];
  if(!points.length||points.some(p=>!vec(p,2)))return null;
  const xs=points.map(p=>p[0]),ys=points.map(p=>-p[1]);
  const x=Math.min(...xs),y=Math.min(...ys),w=Math.max(...xs)-x,h=Math.max(...ys)-y;
  const pad=Math.max(w,h,1)*0.07,stroke=pad/16,font=pad/2.5;
  const n=v=>Number(v.toPrecision(10));
  if(![x,y,w,h,pad,stroke,font].every(isNum))return null;
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="'+[x-pad,y-pad,w+2*pad,h+2*pad].map(n).join(' ')+'">'+
    lines.map(l=>'<line x1="'+n(l.a[0])+'" y1="'+n(-l.a[1])+'" x2="'+n(l.b[0])+'" y2="'+n(-l.b[1])+'" stroke="'+l.color+'" stroke-width="'+n(stroke)+'"/>').join('')+
    labels.map(l=>'<text x="'+n(l.p[0])+'" y="'+n(-l.p[1])+'" font-size="'+n(font)+'" fill="#222">'+escape(l.text)+'</text>').join('')+'</svg>';
}
const result=(status,reasons,fit=null,residuals=[],overlaySvg=null,modelStats=null)=>({status,reasons,fit,residuals,overlaySvg,modelStats});

export function compareDrawing(input={}) {
  if(!object(input))return result('fail',['comparison input must contain record and model']);
  const {record,model}=input;
  const checked=validateDrawing(record);
  if(checked.status!=='usable')return result(checked.status==='reference_only'?'not_checked':'fail',checked.reasons);
  const scale=scaleOf(record.scale),{mpp,relativeError,enlargement}=scale,view=viewOf(record),aligned=alignment(record,view,mpp);
  if(!aligned)return result('fail',['alignment is degenerate or non-finite']);
  const {fit,transform}=aligned,anchorError=(0.5+(record.anchorReadingErrorPx??1)*enlargement)*mpp;
  const triResult=trianglesOf(model,view);
  if(triResult.error)return result('fail',[triResult.error],fit,[],null,triResult.stats);
  const tris=triResult.tris,modelStats=triResult.stats;
  const reject=(reasons)=>rejectedResult({record,view,transform,fit,reasons,modelStats});
  // Before any feature checks, verify the supplied corresponding anchor points
  // lie on actual triangle surfaces (not arbitrary coordinates or a bbox).
  const offMesh=record.anchors.map((a,i)=>({i:i+1,a,p:view.project(a.model)}))
    .map(x=>({...x,distance:distanceToModel3D(x.p,tris)}))
    .filter(x=>x.distance===null||x.distance>1e-4)
    .sort((a,b)=>(b.distance??Infinity)-(a.distance??Infinity));
  if(offMesh.length)
    return reject([`anchor off the model mesh: ${offMesh.map(x=>`anchor ${x.i} (image ${fmtPoint(x.a.image)}, model ${fmtPoint(x.a.model)}) lies ${(x.distance??Infinity).toFixed(3)} m from the model mesh`).join('; ')}`]);
  if(record.kind==='elevation'){
    const occluded=record.anchors.map((a,i)=>({i:i+1,a,p:view.project(a.model)}))
      .filter(x=>!pointVisible(p2(x.p),x.p[2],tris));
    if(occluded.length)
      return reject([`elevation anchor ${occluded.map(x=>`${x.i} (image ${fmtPoint(x.a.image)}, model ${fmtPoint(x.a.model)})`).join(', ')} is occluded or does not project onto a visible model face`]);
  }
  if(fit.maxM>2*anchorError+relativeError*aligned.baselineM+EPS){
    const worst=record.anchors.map((a,i)=>({i:i+1,image:a.image,model:a.model,errorM:aligned.anchorErrors[i]}))
      .sort((a,b)=>b.errorM-a.errorM).slice(0,3)
      .map(a=>`anchor ${a.i} (image ${fmtPoint(a.image)}, model ${fmtPoint(a.model)}) error ${a.errorM.toFixed(3)} m`).join(', ');
    return reject([`fixed-scale anchor misalignment exceeds reading uncertainty; worst anchors: ${worst}; rmsM ${fit.rmsM.toFixed(3)}, maxM ${fit.maxM.toFixed(3)}; wrong scale, pose or unflagged mirroring`]);
  }
  const edges=record.kind==='elevation'?elevationEdges(tris):cutEdges(tris);
  if(!edges.length)return result('not_checked',['selected view has no measurable geometric edges'],fit);
  const reasons=[],residuals=[],lines=[],labels=[];
  for(const a of record.anchors){
    const q=transform(a.image),p=p2(view.project(a.model));
    lines.push({a:q,b:p,color:'#777'});labels.push({p:q,text:'anchor'});
  }
  for(const f of record.features){
    const [a,b]=f.points.map(transform),len=dist(a,b),d=unit(sub(b,a)),normal=[-d[1],d[0]],edge=edgeKinds.has(f.kind);
    const tol=f.toleranceM,search=f.searchM??Math.max(1,4*tol);
    // Conservative absolute reading uncertainty per endpoint, plus fixed-scale
    // alignment uncertainty. Two endpoints for dimension/position comparison.
    const lever=Math.max(dist(a,aligned.center),dist(b,aligned.center));
    // A conservative chord bound on rotation from the longest anchor pair.
    // Nearby anchors cannot establish precise angles for distant features.
    const chord=Math.min(2,2*(anchorError+fit.maxM)/Math.max(EPS,aligned.baselineM));
    const pointError=(0.5+f.readingErrorPx*enlargement)*mpp+anchorError+fit.maxM+
      lever*(chord+relativeError);
    const uncertainty=edge?pointError:2*pointError;
    const drawingM=edge?dot(normal,a):len;
    let modelM=null,deltaM=null,status='not_checked',note='',modelLine=null,extraError=0;
    if(![len,drawingM,uncertainty,search].every(isNum)||len<=EPS||!vec(a,2)||!vec(b,2))
      note='invalid transformed feature coordinates';
    else if(tol>MAX_TOLERANCE_M)
      note=`toleranceM ${tol} m exceeds the documented maximum ${MAX_TOLERANCE_M} m; not checked`;
    else if(uncertainty>=tol)note='drawing resolution/reading/alignment uncertainty is too coarse for tolerance';
    else if(len<=2*pointError)note='feature endpoints cannot be resolved independently';
    else if(edge){
      // Cover the marked extent close to both ends as well as the interior.
      const samples=[0.01,0.1,0.3,0.5,0.7,0.9,0.99].map(t=>add(a,mul(d,t*len)));
      const hits=samples.map(p=>closest(intersections(p,normal,edges,tris,-search,search,d),0,pointError));
      if(hits.some(h=>h.status==='ambiguous'))note='ambiguous geometric edge correspondence';
      else if(hits.some(h=>h.status==='missing')){status='fail';note='marked edge absent within the search distance';}
      else {
        const offsets=hits.map(h=>h.hit.t);
        const worst=offsets.reduce((x,y)=>Math.abs(x)>=Math.abs(y)?x:y);
        modelM=drawingM+worst;deltaM=worst;
        // Show a tick at each actual intersection, not an interpolated model line.
        const tick=Math.min(len*0.02,0.04);
        for(const h of hits)lines.push({a:sub(h.hit.p,mul(d,tick)),b:add(h.hit.p,mul(d,tick)),color:'#15803d'});
      }
    } else {
      const first=closest(intersections(a,d,edges,tris,-search,Math.min(search,len/2)),0,pointError);
      const last=closest(intersections(a,d,edges,tris,Math.max(len-search,len/2),len+search),len,pointError);
      if(first.status==='ambiguous'||last.status==='ambiguous')note='ambiguous geometric dimension endpoint';
      else if(first.status==='missing'||last.status==='missing'){status='fail';note='marked geometric dimension boundary absent within search distance';}
      else if(last.hit.t-first.hit.t<=2*pointError)note='model dimension boundaries are not independently resolved';
      else {
        const margin=Math.max(2*pointError,1e-4);
        const internal=(f.kind==='width'||f.kind==='opening')?
          intersections(a,d,edges,tris,first.hit.t+margin,last.hit.t-margin):[];
        if(internal.length){
          status='fail';
          note='marked span crosses internal edges; it is not one continuous opening or solid';
        } else {
          modelM=last.hit.t-first.hit.t;deltaM=modelM-drawingM;
          extraError=Math.max(Math.abs(first.hit.t),Math.abs(last.hit.t-len));
          modelLine={a:first.hit.p,b:last.hit.p,color:'#15803d'};
        }
      }
    }
    if(deltaM!==null){
      if(![modelM,deltaM,extraError].every(isNum)){modelM=null;deltaM=null;note='non-finite metric';}
      else {
        const error=Math.max(Math.abs(deltaM),extraError);
        if(error+uncertainty<=tol)status='pass';
        else if(error-uncertainty>tol){status='fail';note='measured span or position exceeds tolerance';}
        else note='uncertainty overlaps the tolerance boundary';
      }
    }
    residuals.push({feature:f.id,drawingM:isNum(drawingM)?drawingM:null,modelM,deltaM,toleranceM:tol,status});
    if(note)reasons.push(f.id+': '+note);
    lines.push({a,b,color:status==='fail'?'#dc2626':'#2563eb'});
    if(modelLine)lines.push(modelLine);
    labels.push({p:a,text:f.id+' '+status+(deltaM===null?'':' Δ '+deltaM.toFixed(3)+' m')});
  }
  const status=residuals.some(r=>r.status==='fail')?'fail':residuals.some(r=>r.status==='not_checked')?'not_checked':'pass';
  return result(status,reasons,fit,residuals,overlay(lines,labels),modelStats);
}
