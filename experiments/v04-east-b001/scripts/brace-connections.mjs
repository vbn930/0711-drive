// Inspect actual GLB geometry: edge-connected shells, not the generator's beam inputs.
import {triangles} from '../../../tools/building-kit/lib/geometry.mjs';
import {sides,floor,lowerRoof} from './site.mjs';
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const mean=points=>points[0].map((_,i)=>points.reduce((s,p)=>s+p[i],0)/points.length);
const bounds=points=>[points[0].map((_,i)=>Math.min(...points.map(p=>p[i]))),points[0].map((_,i)=>Math.max(...points.map(p=>p[i])))];
function shells(model){
 const ts=triangles(model).list,parent=ts.map((_,i)=>i),edges=new Map();
 const find=i=>{while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}return i;};
 for(const [i,t] of ts.entries())for(let j=0;j<3;j++){
  const key=t.part+'|'+[t.v[j].join(','),t.v[(j+1)%3].join(',')].sort().join('|');
  if(edges.has(key))parent[find(i)]=find(edges.get(key));else edges.set(key,i);
 }
 const groups=new Map();for(const [i,t] of ts.entries()){
  const k=find(i);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(t);
 }
 return [...groups.values()].map(tris=>{
  const points=[...new Map(tris.flatMap(t=>t.v).map(p=>[p.join(','),p])).values()];
  return {tris,points,box:bounds(points),material:tris[0].material};
 });
}
// Points must lie strictly inside a separate shell, not just touch its AABB.
// A non-axis-parallel ray and deduplicated distances avoid double-counting face diagonals.
function inside(shell,p){
 const [min,max]=shell.box;if(p.some((v,i)=>v<=min[i]+1e-5||v>=max[i]-1e-5))return false;
 const ray=[.713,.359,.603],hits=[];
 for(const {v:[a,b,c]} of shell.tris){
  const e1=sub(b,a),e2=sub(c,a),h=cross(ray,e2),det=dot(e1,h);if(Math.abs(det)<1e-10)continue;
  const s=sub(p,a),u=dot(s,h)/det;if(u< -1e-8||u>1+1e-8)continue;
  const q=cross(s,e1),v=dot(ray,q)/det;if(v< -1e-8||u+v>1+1e-8)continue;
  const t=dot(e2,q)/det;if(t>1e-6&&!hits.some(x=>Math.abs(x-t)<1e-6))hits.push(t);
 }
 return hits.length%2===1;
}
export function inspectBraceConnections(model){
 const components=shells(model),bays=[],unsupported=[];
 for(const [side,{a,b,top,type}] of sides.entries()){
  const dx=b[0]-a[0],dz=b[1]-a[1],L=Math.hypot(dx,dz);if(type==='road'||L<1.2)continue;
  const tx=dx/L,tz=dz/L,nx=tz,nz=-tx;
  const local=([x,y,z])=>[(x-a[0])*tx+(z-a[1])*tz,y,(x-a[0])*nx+(z-a[1])*nz];
  const n=Math.max(1,Math.round(L/7.6)),step=(L-.88)/n;
  const levels=top>lowerRoof+.1?[[floor,lowerRoof],[lowerRoof,top]]:[[floor,top]];
  for(const [level,[lo,hi]] of levels.entries())for(let i=1;i<n;i+=3){
   if(hi-lo<.7)continue;const u0=.44+i*step,u1=u0+step;
   const braces=components.filter(c=>{
    if(c.material!=='metal_corrugated'||![6,8].includes(c.points.length)||![8,12].includes(c.tris.length))return false;
    const [min,max]=bounds(c.points.map(local));
    return min[0]>=u0-.15&&max[0]<=u1+.15&&max[0]-min[0]>step*.65&&min[1]>=lo-.15&&max[1]<=hi+.15&&max[1]-min[1]>(hi-lo)*.5&&min[2]>-.55&&max[2]<.55;
   });
   const id=`side ${side}, level ${level}, bay ${i}`;bays.push({id,braces:braces.length});
   for(const [j,c] of braces.entries()){
    const points=[...c.points].sort((a,b)=>a[1]-b[1]),half=points.length/2;
    for(const [end,cap] of [['lower',points.slice(0,half)],['upper',points.slice(half)]]){
     const p=mean(cap);
     // A brace crossing another brace is not an end connection. Check distinct solid support only.
     const support=components.find(s=>{
      if(s===c||braces.includes(s)||!inside(s,p))return false;
      const [min,max]=bounds(s.points.map(local));
      // Both cap centres must be inside an actual narrow, full-height
      // vertical metal post at the corresponding bay boundary. A rail,
      // slab, adjacent brace or just a containing AABB is not enough.
      const u=local(p)[0],atBoundary=Math.min(Math.abs(u-u0),Math.abs(u-u1))<.08;
      return atBoundary&&s.material==='metal_corrugated'&&max[0]-min[0]<.3&&
       max[1]-min[1]>=hi-lo-.25&&max[2]-min[2]<.3;
     });
     if(!support)unsupported.push({id,brace:j,end,point:local(p).map(v=>+v.toFixed(3))});
    }
   }
  }
 }
 return {bays,unsupported};
}
