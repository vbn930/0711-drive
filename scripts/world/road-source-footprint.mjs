// Plan-only acceptance oracle. Inputs are the three committed JSON data sets,
// not renderer registrations, prepared patches, tessellation or sampled heights.
// Each original station span is accounted for before collinear simplification.
// Constants here specify the expected design independently of runtime code.
const PAVED_STEP=1.25, GRAVEL_STEP=2.5, CROSS_STEP=1.25, KERB=.65, MARK=.11;
const DASH=3.2, GAP=4.2;
const length=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
const mix=(a,b,t)=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
const inside=(poly,[x,z])=>{
 let n=0;
 for(let i=0;i<poly.length;i++){
  const [a,b]=poly[i],[c,d]=poly[(i+1)%poly.length];
  if((b>z)!==(d>z)&&x<a+(c-a)*(z-b)/(d-b))n++;
 }
 return n%2===1;
};
const lotRingsOf=ground=>ground.flatMap(g=>g.zones.filter(z=>z.lot).map(z=>z.polygon));
export {lotRingsOf};

function stationsFor(road){
 const p=[];
 for(const point of road.points)if(!p.length||length(p.at(-1),point)>=1e-4)p.push(point);
 if(road.closed&&p.length>1&&length(p[0],p.at(-1))<1e-4)p.pop();
 if(p.length<2)return [];
 const step=road.surface==='gravel'?GRAVEL_STEP:PAVED_STEP;
 const rows=[];let s=0;
 for(let i=0;i<(road.closed?p.length:p.length-1);i++){
  const a=p[i],b=p[(i+1)%p.length],d=length(a,b);
  if(d<1e-4)continue;
  const n=Math.ceil(d/step);
  for(let k=0;k<n;k++)rows.push({p:mix(a,b,k/n),s:s+d*(k/n)});
  s+=d;
 }
 if(!road.closed)rows.push({p:p.at(-1),s});
 const l=rows.length;if(l<2)return [];
 return rows.map(({p,s},i)=>{
  const a=rows[road.closed?(i+l-1)%l:Math.max(i-1,0)].p;
  const b=rows[road.closed?(i+1)%l:Math.min(i+1,l-1)].p;
  const d=length(a,b);
  return {p,s,n:d>1e-6?[-(b[1]-a[1])/d,(b[0]-a[0])/d]:[0,1]};
 });
}
const offset=(st,lateral)=>[st.p[0]+st.n[0]*lateral,st.p[1]+st.n[1]*lateral];
const convex=q=>{
 const turns=q.map((a,i)=>cross(a,q[(i+1)%4],q[(i+2)%4]));
 return turns.every(v=>v>=-1e-9)||turns.every(v=>v<=1e-9);
};
/** Expected plan polygons including deliberately overlapping joint wedges.
 * Recompute against the raw manifest footprint (outer borders included),
 * never by mounting a road layer or using its source registration. */
export function* expectedRawRoadFootprint(rawRoads,manifest,rawGround){
 if(rawRoads.schema!=='campus-roads/0.1'||!Array.isArray(rawRoads.roads))throw Error('Missing raw roads');
 const size=manifest.chunkSize, domain=manifest.chunks.map(c=>[c.worldPosition[0],c.worldPosition[2]]);
 const valid=([x,z])=>domain.some(([ox,oz])=>x>=ox&&x<=ox+size&&z>=oz&&z<=oz+size);
 const areaAt=p=>rawGround.find(g=>inside(g.area,p));
 const lot=p=>areaAt(p)?.zones.some(z=>z.lot&&inside(z.polygon,p))??false;
 const inLot=ps=>ps.every(lot);
 const src=rawRoads.roads.map(road=>({road,rows:stationsFor(road)})).filter(a=>a.rows.length>=2);
 const otherRoad=(self,p)=>src.some(({road,rows})=>{
  if(road===self||road.surface==='gravel')return false;
  const pad=road.halfWidth+KERB;
  const xs=road.points.map(v=>v[0]),zs=road.points.map(v=>v[1]);
  if(p[0]<Math.min(...xs)-pad||p[0]>Math.max(...xs)+pad||p[1]<Math.min(...zs)-pad||p[1]>Math.max(...zs)+pad)return false;
  for(let i=0;i<(road.closed?rows.length:rows.length-1);i++){
   const a=rows[i].p,b=rows[(i+1)%rows.length].p,dx=b[0]-a[0],dz=b[1]-a[1];
   const t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dz)/(dx*dx+dz*dz||1)));
   if(length(p,[a[0]+dx*t,a[1]+dz*t])<road.halfWidth)return true;
  }
  return false;
 });
 const quad=(kind,points)=>convex(points)?[{kind,points}]:[
  {kind,points:[points[0],points[1],points[3]]},{kind,points:[points[1],points[2],points[3]]},
 ];
 for(const {road,rows} of src){
  const gravel=road.surface==='gravel',kind=gravel?'road-gravel':'road-asphalt';
  const w=road.halfWidth*2,cols=Math.max(2,Math.ceil(w/CROSS_STEP));
  for(let i=0;i<(road.closed?rows.length:rows.length-1);i++){
   const a=rows[i],b=rows[(i+1)%rows.length];
   const span=(lo,hi)=>[offset(a,lo),offset(a,hi),offset(b,hi),offset(b,lo)];
   const across=k=>(k/cols-.5)*w;
   const included=k=>{
    const ps=span(across(k),across(k+1));return ps.every(valid)&&!inLot(ps);
   };
   for(let c=0;c<cols;){
    if(!included(c)){c++;continue;}
    const start=c++;while(c<cols&&included(c))c++;
    const ps=span(across(start),across(c));
    if(convex(ps))yield {kind,points:ps};
    else for(let j=start;j<c;j++)yield* quad(kind,span(across(j),across(j+1)));
   }
   if(gravel)continue;
   for(const [lo,hi] of [[-road.halfWidth-KERB,-road.halfWidth],[road.halfWidth,road.halfWidth+KERB]]){
    const ps=span(lo,hi),mid=mix(ps[0],ps[2],.5);
    if(ps.every(valid)&&!(areaAt(mid)&&(lot(mid)||otherRoad(road,mid))))yield* quad('road-shoulders',ps);
   }
   // Marking intervals are computed on the source station arc-length,
   // independent from the ribbon and material registrations.
   if(road.halfWidth<2.6)continue;
   const len=length(a.p,b.p);if(len<1e-4)continue;
   for(let t=0;t<len-1e-3;){
    const phase=((a.s+t)%(DASH+GAP)+(DASH+GAP))%(DASH+GAP);
    if(phase>=DASH-1e-3){t+=Math.max(DASH+GAP-phase,1e-3);continue;}
    const dt=Math.min(len-t,DASH-phase,PAVED_STEP);
    if(dt>=.05){
     const ends=[t/len,(t+dt)/len].map(u=>{
      const p=mix(a.p,b.p,u),v=mix(a.n,b.n,u),m=Math.hypot(...v)||1;
      return [offset({p,n:[v[0]/m,v[1]/m]},-MARK),offset({p,n:[v[0]/m,v[1]/m]},MARK)];
     });
     const ps=[...ends[0],ends[1][1],ends[1][0]];
     if(ps.every(valid)&&!lot(ps[0]))yield* quad('road-markings',ps);
    }
    t+=Math.max(dt,1e-3);
   }
  }
 }
 // Round cap/wedge between precisely two open paved endpoints. Use raw
 // endpoint directions and widths; no dependency on renderer joint emission.
 const junctions=new Map();
 for(const r of rawRoads.roads){
  if(r.closed||r.surface==='gravel'||r.points.length<2)continue;
  for(const [a,b] of [[r.points[0],r.points[1]],[r.points.at(-1),r.points.at(-2)]]){
   const d=length(a,b)||1,key=a.map(x=>x.toFixed(2)).join();
   const ends=junctions.get(key)??[];ends.push({at:a,half:r.halfWidth,dir:[(b[0]-a[0])/d,(b[1]-a[1])/d]});junctions.set(key,ends);
  }
 }
 for(const ends of junctions.values()){
  if(ends.length!==2)continue;
  const [a,b]=ends,at=a.at;
  if(Math.abs(a.dir[0]*b.dir[1]-a.dir[1]*b.dir[0])<.002)continue;
  const outward=(u,v)=>{
   const n=[-u.dir[1],u.dir[0]];
   return n[0]*v.dir[0]+n[1]*v.dir[1]>0?n.map(x=>-x):n;
  };
  const na=outward(a,b),nb=outward(b,a),angle=Math.atan2(na[1],na[0]),delta=Math.atan2(na[0]*nb[1]-na[1]*nb[0],na[0]*nb[0]+na[1]*nb[1]);
  const count=Math.max(1,Math.ceil(Math.abs(delta)*(Math.max(a.half,b.half)+KERB)/.6));
  const line=(wa,wb)=>{
   const end=(p,n,w,along)=>[at[0]+n[0]*w+p.dir[0]*along,at[1]+n[1]*w+p.dir[1]*along];
   const points=[end(a,na,wa,.4),end(a,na,wa,0)];
   for(let i=1;i<count;i++){
    const t=i/count,w=wa+(wb-wa)*t;points.push([at[0]+Math.cos(angle+delta*t)*w,at[1]+Math.sin(angle+delta*t)*w]);
   }
   points.push(end(b,nb,wb,0),end(b,nb,wb,.4));return points;
  };
  function* between(kind,p,q){
   for(let i=0;i<p.length-1;i++)for(const points of [[p[i],p[i+1],q[i+1]],[p[i],q[i+1],q[i]]]){
    if(points.every(valid)&&Math.abs(cross(...points))>1e-6&&!inLot(points))yield {kind,points};
   }
  }
  const rings=Math.max(2,Math.ceil(Math.max(a.half,b.half)/.6));
  for(let i=0;i<rings;i++)yield* between('road-asphalt',line(a.half*(i/rings),b.half*(i/rings)),line(a.half*((i+1)/rings),b.half*((i+1)/rings)));
  yield* between('road-shoulders',line(a.half,b.half),line(a.half+KERB,b.half+KERB));
 }
}
