// Detect and conform wall T-junctions in stored float32 geometry.
// A T-junction is not simply a vertex close to a line: an adjacent triangle
// must share a collinear overlapping edge, either on the opposite coplanar
// side or at a real crease (the subdivided target face is a vertical wall). This
// excludes crossing/recessed details and triangulation-internal diagonals.
// Roofs and soffits can provide adjacent crease evidence but are not wall
// target faces; their very slender roof triangulation is a distinct concern.
const EPS=2e-5, CELL=1;
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const norm=a=>Math.hypot(...a);
const scale=(a,s)=>a.map(v=>v*s);
const edgeKey=(a,b)=>a<b?a+':'+b:b+':'+a;
const key=p=>p.join(',');
const cell=p=>p.map(x=>Math.floor(x/CELL));
const location=(p,a,d,len2)=>{
 const t=dot(sub(p,a),d)/len2;
 const residual=sub(sub(p,a),scale(d,t));
 return {t,dist2:dot(residual,residual)};
};
function topology(mesh){
 const vertices=[],positions=new Map(),edges=new Map(),triangles=[];
 const parts=mesh.parts;
 const get=p=>{
  const k=key(p);let i=positions.get(k);
  if(i===undefined){i=vertices.length;positions.set(k,i);vertices.push({p,edges:new Set()});}
  return i;
 };
 for(let k=0;k<parts.length;k++){
  const p=parts[k];
  for(let i=0;i<p.index.length;i+=3){
   const indices=[p.index[i],p.index[i+1],p.index[i+2]];
   const pts=indices.map(j=>Array.from(p.position.subarray(j*3,j*3+3)));
   const n=cross(sub(pts[1],pts[0]),sub(pts[2],pts[0])),len=norm(n);
   // Near-vertical wall surface, geometric normal (not quantized shading normal).
   if(len<1e-10)continue;
   const ids=pts.map(get),t={part:k,offset:i,indices,ids,n:scale(n,1/len),wall:Math.abs(n[1]/len)<=.04};
   triangles.push(t);
   for(let j=0;j<3;j++){
    const a=ids[j],b=ids[(j+1)%3];
    if(a===b)continue;
    const ek=edgeKey(a,b);
    let e=edges.get(ek);
    if(!e){e={a,b,faces:[]};edges.set(ek,e);vertices[a].edges.add(e);vertices[b].edges.add(e);}
    e.faces.push({t,third:ids[(j+2)%3]});
   }
  }
 }
 const grid=new Map();
 vertices.forEach((v,i)=>{const k=key(cell(v.p));let b=grid.get(k);if(!b)grid.set(k,b=[]);b.push(i);});
 return {vertices,edges,grid,triangles};
}
export function findWallTJunctions(mesh){
 const {vertices,edges,grid}=topology(mesh),splits=new Map();
 const add=(e,f,c,t)=>{
  const k=f.t.part+':'+f.t.offset;
  let m=splits.get(k);if(!m)splits.set(k,m=new Map());
  const ek=edgeKey(e.a,e.b);let s=m.get(ek);
  if(!s)m.set(ek,s={a:e.a,b:e.b,vertices:[]});
  if(!s.vertices.some(v=>v.id===c))s.vertices.push({id:c,p:vertices[c].p,t});
 };
 for(const e of edges.values()){
  const a=vertices[e.a].p,b=vertices[e.b].p,d=sub(b,a),len2=dot(d,d),L=Math.sqrt(len2);
  if(L<4*EPS)continue;
  const boundary=e.faces.map(f=>({f,side:dot(cross(d,sub(vertices[f.third].p,a)),f.t.n)})).filter(({f,side})=>
   f.t.wall&&Math.abs(side)>=EPS*L&&!e.faces.some(g=>g!==f&&dot(f.t.n,g.t.n)>.999&&dot(cross(d,sub(vertices[g.third].p,a)),f.t.n)*side<0));
  if(!boundary.length)continue;
  const candidates=new Set(),cells=new Set(),steps=Math.ceil(L/(CELL*.8));
  for(let i=0;i<=steps;i++){
   const p=a.map((x,j)=>x+d[j]*i/steps),c=cell(p);
   for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++){
    const k=key([c[0]+x,c[1]+y,c[2]+z]);
    if(cells.has(k))continue;cells.add(k);
    for(const v of grid.get(k)??[])candidates.add(v);
   }
  }
  for(const c of candidates){
   if(c===e.a||c===e.b)continue;
   const p=vertices[c].p,loc=location(p,a,d,len2);
   if(loc.t<=EPS/L||loc.t>=1-EPS/L||loc.dist2>EPS*EPS)continue;
   for(const {f,side} of boundary){
    let adjacent=false;
    for(const g of vertices[c].edges){
     const q=vertices[g.a===c?g.b:g.a].p,lq=location(q,a,d,len2);
     if(lq.dist2>EPS*EPS||Math.abs(lq.t-loc.t)*L<=EPS)continue;
     // Both edges overlap over a non-zero interval; c is already interior.
     for(const h of g.faces){
      if(!f.t.wall&&!h.t.wall)continue;
      const cosine=dot(f.t.n,h.t.n),r=vertices[h.third].p;
      if(Math.abs(cosine)<.999){adjacent=true;break;} // exact shared line across a wall crease
      if(cosine<.999||Math.abs(dot(sub(r,a),f.t.n))>EPS*4)continue;
      if(dot(cross(d,sub(r,a)),f.t.n)*side<-EPS*EPS){adjacent=true;break;}
     }
     if(adjacent)break;
    }
    if(adjacent)add(e,f,c,loc.t);
   }
  }
 }
 const records=[];
 for(const [k,m] of splits)for(const e of m.values())for(const v of e.vertices)
  records.push({triangle:k,edge:[vertices[e.a].p,vertices[e.b].p],point:v.p,t:v.t});
 return {splits,records,vertices,count:records.length};
}
// Subdivide the three original triangle edges without ear clipping almost
// collinear vertices. Trying the six edge orders avoids a skinny corner
// depending on which adjacent side was subdivided first.
function triangulateSplits(triangle,sides,point,n){
 const orders=[[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]];
 const valid=t=>dot(cross(sub(point(t[1]),point(t[0])),sub(point(t[2]),point(t[0]))),n)>1e-9;
 for(const order of orders){
  const out=[triangle.slice()];let ok=true;
  for(const edge of order){
   const b=triangle[(edge+1)%3];let a=triangle[edge];
   for(const c of sides[edge]){
    const j=out.findIndex(t=>t.includes(a)&&t.includes(b));
    if(j<0){ok=false;break;}
    const t=out[j],i=t.indexOf(a),forward=t[(i+1)%3]===b;
    const d=t.find(v=>v!==a&&v!==b);
    const pair=forward?[[a,c,d],[c,b,d]]:[[b,c,d],[c,a,d]];
    if(!pair.every(valid)){ok=false;break;}
    out.splice(j,1,...pair);a=c;
   }
   if(!ok)break;
  }
  if(ok)return out.flat();
 }
 return null;
}
function conformPass(mesh,found){
 if(!found.count)return mesh;
 const result=mesh.parts.map((part,k)=>{
  const pos=Array.from(part.position),normal=Array.from(part.normal),uv=Array.from(part.uv),color=Array.from(part.color),index=[];
  const point=i=>Array.from(part.position.subarray(i*3,i*3+3));
  for(let i=0;i<part.index.length;i+=3){
   const triangle=Array.from(part.index.subarray(i,i+3)),m=found.splits.get(k+':'+i);
   if(!m){index.push(...triangle);continue;}
   const vertices=triangle.map(point),perimeter=[],sides=[[],[],[]];
   const n=cross(sub(vertices[1],vertices[0]),sub(vertices[2],vertices[0]));const dir=scale(n,1/norm(n));
   for(let j=0;j<3;j++){
    const a=triangle[j],b=triangle[(j+1)%3],p=vertices[j],q=vertices[(j+1)%3];
    perimeter.push({i:a,p});
    const v=[...m.values()].find(e=>{const x=found.vertices[e.a].p,y=found.vertices[e.b].p;return key(x)===key(p)&&key(y)===key(q)||key(x)===key(q)&&key(y)===key(p);});
    if(!v)continue;
    const d=sub(q,p),len2=dot(d,d);
    const sorted=v.vertices.map(v=>({...v,t:dot(sub(v.p,p),d)/len2})).sort((a,b)=>a.t-b.t);
    for(const v of sorted){
     if(perimeter.some(o=>norm(sub(o.p,v.p))<EPS*.2))continue;
     const id=pos.length/3;pos.push(...v.p);
     for(const [source,dest,w] of [[part.normal,normal,3],[part.uv,uv,2],[part.color,color,4]])
      for(let x=0;x<w;x++)dest.push(source[a*w+x]+(source[b*w+x]-source[a*w+x])*v.t);
     perimeter.push({i:id,p:v.p});sides[j].push(id);
    }
   }
   const at=k=>pos.slice(k*3,k*3+3);
   const triangles=triangulateSplits(triangle,sides,at,dir);
   if(triangles){index.push(...triangles);continue;}
   // Near-collinear quantized edge points can make every sequential order
   // singular. A center fan preserves the same boundary and attributes.
   const center=pos.length/3,mid=vertices[0].map((x,k)=>(x+vertices[1][k]+vertices[2][k])/3);
   pos.push(...mid);
   for(const [source,dest,w] of [[part.normal,normal,3],[part.uv,uv,2],[part.color,color,4]])
    for(let k=0;k<w;k++)dest.push(triangle.reduce((s,j)=>s+source[j*w+k],0)/3);
   for(let j=0;j<perimeter.length;j++){
    const a=perimeter[j],b=perimeter[(j+1)%perimeter.length];
    if(dot(cross(sub(a.p,mid),sub(b.p,mid)),dir)<=1e-9)
     throw Error('Wall T-junction: degenerate center fan');
    index.push(center,a.i,b.i);
   }
  }
  const Index=pos.length/3>65535?Uint32Array:Uint16Array;
  return {...part,position:Float32Array.from(pos),normal:Float32Array.from(normal),uv:Float32Array.from(uv),color:Float32Array.from(color),index:Index.from(index),vertices:pos.length/3,triangles:index.length/3};
 });
 return {...mesh,parts:result,triangles:result.reduce((a,p)=>a+p.triangles,0)};
}

// Conforming one perimeter can expose an additional crease at a triangulation
// edge. A bounded fixed point prevents silently leaving residual seams.
export function conformWallTJunctions(mesh){
 let current=mesh;
 for(let pass=0;pass<4;pass++){
  const found=findWallTJunctions(current);
  if(!found.count)return current;
  current=conformPass(current,found);
 }
 const residual=findWallTJunctions(current).count;
 if(residual)throw Error('Wall T-junction fixed point not reached: '+residual);
 return current;
}
