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
 * (optional for bar/dimension, defaults to 0) and feature readingErrorPx
 * are independent bounds on manual pixel reading error, in addition to half
 * a pixel per endpoint. Scale calibration and alignment uncertainty also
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
  if(s===undefined||s?.state==='none') return {none:true};
  if(!object(s)) return {error:'scale must describe independent printed evidence'};
  let mpp,relativeError=0;
  const allowed=s.state==='printed'?['state','ratio','pageMm','imagePx']:
    ['state','points','metres','readingErrorPx'];
  if(Object.keys(s).some(k=>!allowed.includes(k)))return {error:'scale contains undeclared evidence fields; only independent printed scale/bar/dimension permitted'};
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
    const baseline=dist(...s.points),error=2*(0.5+(s.readingErrorPx??0));
    if(!nonnegative(s.readingErrorPx??0)||!Number.isFinite(baseline)||baseline<=error)
      return {error:'scale bar/dimension endpoints are unresolved at their stated reading precision'};
    relativeError=error/(baseline-error);
    mpp=s.metres/baseline;
  } else return {error:'scale state must be printed, bar, dimension or none; model/LoD2 fitting is not evidence'};
  return positive(mpp)&&nonnegative(relativeError)?{mpp,relativeError}:{error:'invalid metres per pixel or scale uncertainty'};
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

export function validateDrawing(record) {
  const reasons=[];
  if(!object(record)||!finiteRecord(record)) return {status:'invalid',reasons:['record must contain finite values and no cycles']};
  if(!string(record.id)) reasons.push('missing drawing id');
  if(!kinds.has(record.kind)) reasons.push('invalid drawing kind');
  if(record.mirror!==undefined&&typeof record.mirror!=='boolean') reasons.push('mirror must be an explicit boolean');
  const scale=scaleOf(record.scale);
  if(scale.error) reasons.push(scale.error);
  const view=viewOf(record);
  if(!view) reasons.push('view requires orthonormal model axes and correct plan/vertical orientation');
  const read=record.anchorReadingErrorPx??1;
  if(!nonnegative(read)) reasons.push('invalid anchorReadingErrorPx');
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
      if(Array.isArray(aa)&&aa.some(a=>vec(a?.image,2)&&(
        edgeKinds.has(f.kind)?pointSegmentDistance(a.image,...f.points):
          Math.min(...f.points.map(p=>dist(p,a.image))))<=0.5+read+f.readingErrorPx))
        reasons.push('anchor reused as measured feature: '+f.id);
    }
  }
  if(record.scale?.state==='printed'&&!scale.error){
    const [w,h]=record.scale.imagePx;
    const points=[...(Array.isArray(aa)?aa.map(a=>a?.image):[]),...(Array.isArray(ff)?ff.flatMap(f=>Array.isArray(f?.points)?f.points:[]):[])];
    if(points.some(p=>vec(p,2)&&(p[0]<0||p[0]>w||p[1]<0||p[1]>h)))reasons.push('marked pixel outside the full printed page raster');
  }
  if(reasons.length) return {status:'invalid',reasons};
  if(scale.none) return {status:'reference_only',reasons:['no independently proven printed scale; no metric comparison']};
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
  return {transform,center:cb,baselineM,fit:{rmsM,maxM,metresPerPixel:mpp}};
}
const key3=p=>p.map(x=>Math.round(x/EPS)).join(',');
const key2=p=>p.map(x=>Math.round(x/EPS)).join(',');
const undirected=(a,b,key)=>[key(a),key(b)].sort().join('|');
function trianglesOf(model,view) {
  const a=model?.triangles;
  if(!(a instanceof Float64Array)||!a.length||a.length%9||!a.every(isNum))return null;
  const out=[];
  for(let i=0;i<a.length;i+=9){
    const world=[Array.from(a.subarray(i,i+3)),Array.from(a.subarray(i+3,i+6)),Array.from(a.subarray(i+6,i+9))];
    const q=world.map(view.project),n=cross3(sub(world[1],world[0]),sub(world[2],world[0]));
    if(q.some(p=>!vec(p,3))||!Number.isFinite(norm(n))||norm(n)<=EPS*EPS)return null;
    out.push({q,n:unit(n)});
  }
  return out;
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
  if(ranked.length>1&&ranked[1].error-ranked[0].error<=uncertainty&&Math.abs(ranked[1].t-ranked[0].t)>EPS)
    return {status:'ambiguous'};
  return {status:'ok',hit:ranked[0]};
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
const result=(status,reasons,fit=null,residuals=[],overlaySvg=null)=>({status,reasons,fit,residuals,overlaySvg});

export function compareDrawing(input={}) {
  if(!object(input))return result('fail',['comparison input must contain record and model']);
  const {record,model}=input;
  const checked=validateDrawing(record);
  if(checked.status!=='usable')return result(checked.status==='reference_only'?'not_checked':'fail',checked.reasons);
  const {mpp,relativeError}=scaleOf(record.scale),view=viewOf(record),aligned=alignment(record,view,mpp);
  if(!aligned)return result('fail',['alignment is degenerate or non-finite']);
  const {fit,transform}=aligned,anchorError=(0.5+(record.anchorReadingErrorPx??1))*mpp;
  const tris=trianglesOf(model,view);
  if(!tris)return result('fail',['model must contain a finite nonempty nondegenerate Float64Array triangle list'],fit);
  // Before any feature checks, verify the supplied corresponding anchor points
  // lie on actual triangle surfaces (not arbitrary coordinates or a bbox).
  if(record.anchors.some(a=>!onModel(view.project(a.model),tris)))
    return result('fail',['an anchor does not lie on actual model geometry'],fit);
  if(record.kind==='elevation'&&record.anchors.some(a=>{const p=view.project(a.model);return !pointVisible(p2(p),p[2],tris);}))
    return result('fail',['elevation anchor is occluded or does not project onto a visible model face'],fit);
  if(fit.maxM>2*anchorError+relativeError*aligned.baselineM+EPS)
    return result('fail',['fixed-scale anchor misalignment exceeds reading uncertainty; wrong scale, pose or unflagged mirroring'],fit);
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
    const pointError=(0.5+f.readingErrorPx)*mpp+anchorError+fit.maxM+
      lever*(chord+relativeError);
    const uncertainty=edge?pointError:2*pointError;
    const drawingM=edge?dot(normal,a):len;
    let modelM=null,deltaM=null,status='not_checked',note='',modelLine=null,extraError=0;
    if(![len,drawingM,uncertainty,search].every(isNum)||len<=EPS||!vec(a,2)||!vec(b,2))
      note='invalid transformed feature coordinates';
    else if(uncertainty>=tol)note='drawing resolution/reading/alignment uncertainty is too coarse for tolerance';
    else if(len<=2*pointError)note='feature endpoints cannot be resolved independently';
    else if(edge){
      const samples=[0.1,0.3,0.5,0.7,0.9].map(t=>add(a,mul(d,t*len)));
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
        modelM=last.hit.t-first.hit.t;deltaM=modelM-drawingM;
        extraError=Math.max(Math.abs(first.hit.t),Math.abs(last.hit.t-len));
        modelLine={a:first.hit.p,b:last.hit.p,color:'#15803d'};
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
  return result(status,reasons,fit,residuals,overlay(lines,labels));
}
