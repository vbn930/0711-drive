import { lod2Surfaces, terrainAt } from '../../../tools/building-kit/lib/lod2.mjs';
import { MeshCollector, triangulatePolygonXZ, signedAreaXZ } from '../../../tools/building-kit/parts/mesh-builder.js';
import { computeMaterialTint } from '../../../tools/building-kit/parts/shared-palette.js';
import { packToGlb } from '../../../tools/building-kit/parts/glb-writer.js';
import { compactVertices } from './compact-vertices.mjs';

export const origin = [292, 0, -520];
export const lod2Id = 'DEBW_5221000R0R4';
const source = lod2Surfaces([lod2Id]).find(s=>s.kind==='ground').rings[0].map(([x,,z])=>[+(x-origin[0]).toFixed(2),+(z-origin[2]).toFixed(2)]);
// The official campus guide confirms an enclosed covered connection to the separately built workshop.
// Separate the mapped narrow northeast arm from the radial, photo-backed tent shell.
const spurStart = source.findIndex(p=>p[0]===9.67 && p[1]===-7.86);
const spurEnd = source.findIndex(p=>p[0]===11.49 && p[1]===-6.35);
if(spurStart<0 || spurEnd<=spurStart) throw Error('B190 footprint changed');
const body = [...source.slice(0,spurStart+1),...source.slice(spurEnd)];
const rawLink=source.slice(spurStart,spurEnd+1);
export const connectorRing=[0,6,7,9,10,12,14,15,16,17,18,19,22,25].map(i=>rawLink[i]);
// The first and last vertices reach into the foot of the slanted glazed wall, avoiding a disconnected link.
connectorRing[0]=[8.6,-7.0];connectorRing[connectorRing.length-1]=[10.3,-5.7];
if(signedAreaXZ(connectorRing)<0)connectorRing.reverse();
const connectorRoofY=9.6, connectorBottom=5.99;
export const foundationBottom = 6.05;
// Pylon tip localized approximately in the pinned aerial crop; height from the historical source.
const apex = [-0.2,-0.25], apexY = 23.6, eaveY = 10.1;
const TAU=Math.PI*2, eyeEnd=.59;
const groundAt=([x,z])=>terrainAt(origin[0]+x,origin[2]+z);
const sub=(a,b)=>a.map((v,i)=>v-b[i]), add=(a,b)=>a.map((v,i)=>v+b[i]), scale=(a,s)=>a.map(v=>v*s);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const norm=a=>scale(a,1/Math.hypot(...a));
const mix=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
const cross2=(a,b)=>a[0]*b[1]-a[1]*b[0];
function ray(angle) {
  const d=[Math.cos(angle),Math.sin(angle)];
  let nearest=Infinity;
  for(let i=0;i<body.length;i++) {
    const a=body[i],b=body[(i+1)%body.length],v=sub(b,a),w=sub(a,apex),den=cross2(d,v);
    if(Math.abs(den)<1e-10) continue;
    const t=cross2(w,v)/den,u=cross2(w,d)/den;
    if(t>0 && u>=-1e-8 && u<=1+1e-8) nearest=Math.min(nearest,t);
  }
  if(!Number.isFinite(nearest))throw Error('Missing tent perimeter ray');
  return add(apex,scale(d,nearest));
}
const exactAngles=[...body].filter((p,i)=>{const a=body[(i+body.length-1)%body.length],b=body[(i+1)%body.length];return Math.abs(cross2(norm(sub(p,a)),norm(sub(b,p))))>0.5;}).map(p=>(Math.atan2(p[1]-apex[1],p[0]-apex[0])+TAU)%TAU);
function angles(lod){
  const n=lod==='near'?72:44;
  const list=[...Array.from({length:n},(_,i)=>TAU*i/n),...exactAngles].sort((a,b)=>a-b);
  return list.filter((a,i)=>i===0||a-list[i-1]>0.012);
}
export const eave=(angle)=>{const [x,z]=ray(angle);return [x,eaveY+0.07*Math.cos(8*angle),z];};
export const lower=p=>{const x=apex[0]+(p[0]-apex[0])*0.91,z=apex[1]+(p[2]-apex[1])*0.91;return [x,groundAt([x,z])+.22,z];};
export const radial=(a,t)=>{
  const ep=eave(a), inner=[apex[0]+0.21*Math.cos(a),apexY,apex[1]+0.21*Math.sin(a)];
  const p=mix(inner,ep,t**1.07);
  const shape=(Math.exp(-3.6*t)-Math.exp(-3.6))/(1-Math.exp(-3.6));
  p[1]=ep[1]+(apexY-ep[1])*shape; return p;
};
const ringFor=lod=>angles(lod).map(a=>lower(eave(a))).map(([x,,z])=>[x,z]);
export const foundationRing=ringFor('near');
const palette={
  glass:['glass','#586765'],frame:['roof_gravel','#6e7774'],
  footing:['roof_gravel','#777772'],edge:['roof_gravel','#6a5548']
};
function tri(m,p,q,r,mat,col,alpha=1){
  if(m.far && mat==='metal_panel')mat='roof_gravel';
  const normal=norm(cross(sub(q,p),sub(r,p)));
  const uv=[p,q,r].map(v=>Math.abs(normal[1])>0.6?[v[0]/4,v[2]/4]:[(Math.abs(normal[0])>Math.abs(normal[2])?v[2]:v[0])/2,v[1]/2]);
  m.addTri(mat,p,q,r,normal,uv,[...computeMaterialTint(mat,col),alpha]);
}
const quad=(m,a,b,c,d,mat,col,alpha=1)=>{tri(m,a,b,c,mat,col,alpha);tri(m,a,c,d,mat,col,alpha);};
function cylinder(m,a,b,r,mat,col,n=6){
  const axis=norm(sub(b,a)),u=norm(cross(axis,Math.abs(axis[1])>.9?[1,0,0]:[0,1,0])),v=cross(axis,u);
  const pts=Array.from({length:n},(_,i)=>add(scale(u,r*Math.cos(TAU*i/n)),scale(v,r*Math.sin(TAU*i/n))));
  for(let i=0;i<n;i++){
    const j=(i+1)%n,p=add(a,pts[i]),q=add(a,pts[j]),s=add(b,pts[i]),t=add(b,pts[j]);
    quad(m,p,q,t,s,mat,col);tri(m,a,q,p,mat,col);tri(m,b,s,t,mat,col);
  }
}
function eyeAngle(t) {
  return (0.72+0.95*Math.exp(-13*t))*Math.sqrt(Math.max(0,1-t/eyeEnd));
}
function glassEye(a,t) {return t<eyeEnd && Math.min(a,TAU-a)<eyeAngle(t);}
// Clip a CCW polar cell at the interpolated aperture edge. Both materials share
// precisely the same edge vertices; the roof sampling angles themselves never move.
function clipCell(poly,signed,inside){
  const out=[],keep=p=>{if(!out.length||Math.hypot(...sub(p,out[out.length-1]))>1e-10)out.push(p);};
  for(let i=0;i<poly.length;i++){
    const p=poly[i],q=poly[(i+1)%poly.length],a=inside*signed(p),b=inside*signed(q);
    if(a>=-1e-10)keep(p);
    if((a>=0)!==(b>=0))keep(mix(p,q,a/(a-b)));
  }
  if(out.length>1&&Math.hypot(...sub(out[0],out[out.length-1]))<1e-10)out.pop();
  return out;
}
const roofColor=(i,j)=>['#6c7074','#6a6e71','#687075'][(i*13+j*7)%3];
const anchors=exactAngles.filter((a,i,arr)=>ray(a)[0]<18 && (i===0||Math.abs(a-arr[i-1])>.22)).map(a=>({angle:a,edge:eave(a)}));
// Ten lobe tips, deduplicated by angular proximity.
export const supportAngles=anchors.map(x=>x.angle).filter((a,i,arr)=>i===0||Math.abs(a-arr[i-1])>.30);
const anchorPosition=a=>{const p=eave(a),d=norm([p[0]-apex[0],p[2]-apex[1]]);return [p[0]+d[0]*1.17,p[2]+d[1]*1.17];};
// At car height the glass leans out from the foundation. The blocking ring follows
// the actual glazed plane at 0.9m above grade, rather than its ground-level foot.
const wallRing=angles('near').map(a=>{const p=eave(a),q=lower(p),h=groundAt([q[0],q[2]])+0.9,t=Math.max(0,Math.min(1,(h-q[1])/(p[1]-q[1])));const v=mix(q,p,t);return [v[0],v[2]];});
const longAnchor=[20.8,.85],longY=groundAt(longAnchor),longTop=eave(.06),longFoot=[longAnchor[0],longY+.42,longAnchor[1]];
const side=norm([longTop[2]-longAnchor[1],longAnchor[0]-longTop[0]]);
// Stop the cable collider at the part of its incline a car can reach; no phantom wall all the way up to the roof.
let cableT=0;
for(let i=0;i<=100;i++){const t=i/100,p=mix(longFoot,longTop,t);if(p[1]-groundAt([p[0],p[2]])<=1.5+.05)cableT=t;}
const longEnd=mix(longFoot,longTop,cableT),bandHalf=.37;
const cableBand=[add(longAnchor,scale(side,bandHalf)),add([longEnd[0],longEnd[2]],scale(side,bandHalf)),add([longEnd[0],longEnd[2]],scale(side,-bandHalf)),add(longAnchor,scale(side,-bandHalf))];
export const collision={outlines:[wallRing,connectorRing,cableBand],circles:[...supportAngles.map(a=>[...anchorPosition(a),0.23]),[...longAnchor,.60]],surfaces:[]};
export function generate(lod,{details=true,indexed=true}={}){
  const near=lod==='near', m=new MeshCollector(), A=angles(lod), n=A.length;m.far=!near;
  const ts=near?[0,.012,.028,.05,.075,.105,.14,.18,.23,.29,.35,.42,.49,.56,.59,.63,.70,.78,.86,.94,.985,1]:[0,.055,.15,.29,.47,.59,1];
  const eyeLimit=t=>{
    const v=eyeAngle(t), closest=A.map(a=>Math.min(a,TAU-a)).reduce((best,a)=>Math.abs(a-v)<Math.abs(best-v)?a:best,0);
    return Math.abs(v-closest)<.002?closest:v;
  };
  for(let j=0;j<ts.length-1;j++){
    const t0=ts[j],t1=ts[j+1];
    for(let i=0;i<n;i++){
      const a=A[i],b=i===n-1?TAU:A[i+1],am=(a+b)/2,tm=(t0+t1)/2;
      if(t0>=eyeEnd){
        const glaze=false;
        quad(m,radial(a,t0),radial(b,t0),radial(b,t1),radial(a,t1),glaze?'glass':'roof_gravel',glaze?'#6c8186':roofColor(i,j),glaze?.035:1);
        continue;
      }
      const cell=[[a,t0],[b,t0],[b,t1],[a,t1]];
      const signed=([u,t])=>eyeLimit(t0)+(eyeLimit(t1)-eyeLimit(t0))*(t-t0)/(t1-t0)-Math.min(u,TAU-u);
      for(const glaze of [true,false]){
        const poly=clipCell(cell,signed,glaze?1:-1);
        if(poly.length<3)continue;
        const verts=poly.map(([u,t])=>radial(u,t)),mat=glaze?'glass':'roof_gravel',col=glaze?'#6c8186':roofColor(i,j);
        for(let k=1;k+1<verts.length;k++){
          if(Math.hypot(...cross(sub(verts[k],verts[0]),sub(verts[k+1],verts[0])))>2e-7)tri(m,verts[0],verts[k],verts[k+1],mat,col,glaze?.035:1);
        }
        if(!details||!near||!glaze)continue;
        const over=(v,a)=>add(v,[.045*Math.cos(a),.035,.045*Math.sin(a)]);
        for(let k=0;k<poly.length;k++){
          const l=(k+1)%poly.length,p=poly[k],q=poly[l],eps=1e-8;
          const horizontal=j%2===0&&Math.abs(p[1]-t0)<eps&&Math.abs(q[1]-t0)<eps;
          const vertical=i%3===0&&Math.abs(p[0]-a)<eps&&Math.abs(q[0]-a)<eps;
          const perimeter=Math.abs(signed(p))<eps&&Math.abs(signed(q))<eps;
          if(horizontal||vertical||perimeter){
            const x=over(verts[k],p[0]),y=over(verts[l],q[0]);if(Math.hypot(...sub(x,y))>.015)cylinder(m,x,y,perimeter?.038:.026,'metal_panel','#a5aaa7',4);
          }
        }
      }
    }
  }
  const cap=[...A,eyeLimit(0),TAU-eyeLimit(0)].sort((a,b)=>a-b).filter((a,i,r)=>i===0||a-r[i-1]>1e-8);
  for(let i=0;i<cap.length;i++) tri(m,[apex[0],apexY,apex[1]],radial(cap[(i+1)%cap.length],0),radial(cap[i],0),'roof_gravel','#6d7071');
  const top=A.map(eave), low=top.map(lower), bottom=low.map(p=>[p[0],foundationBottom,p[2]]);
  for(let i=0;i<n;i++){
    const j=(i+1)%n;
    quad(m,low[i],top[i],top[j],low[j],'glass',['#586765','#52615e','#64716b'][i%3],.10);
    quad(m,bottom[i],low[i],low[j],bottom[j],...palette.footing);
    if(details && near) cylinder(m,low[i],top[i],.065,'metal_panel','#989f9a',4);
    if(details && near) cylinder(m,top[i],top[j],.055,...palette.edge,4);
  }
  for(let i=0;i<n;i++)tri(m,[apex[0],foundationBottom,apex[1]],bottom[i],bottom[(i+1)%n],...palette.footing);
  if(details && near){
    // Pjt56 east photo shows a brown double entrance frame just north of the large exterior anchor.
    // Approximate span on the glazing plane; no text/sign or unverified handles.
    const i=A.findIndex(a=>a>=5.78),left=i-1,right=i+1;
    const doorPoint=(u,h)=>{
      const p=mix(top[left],top[right],u),q=mix(low[left],low[right],u);
      const v=mix(q,p,Math.min(.94,h/(p[1]-q[1]))),d=norm([v[0]-apex[0],v[2]-apex[1]]);
      return add(v,[d[0]*.075,0,d[1]*.075]);
    };
    for(const u of [.10,.5,.90]) cylinder(m,doorPoint(u,.05),doorPoint(u,2.1),.065,'metal_panel','#816049',4);
    for(const h of [.05,2.1]) cylinder(m,doorPoint(.10,h),doorPoint(.90,h),.065,'metal_panel','#816049',4);
  }
  if(details){
  for(const a of supportAngles){
    const p=eave(a),xz=anchorPosition(a),y=groundAt(xz),base=[xz[0],y-.15,xz[1]];
    cylinder(m,base,p,near?.073:.075,...palette.frame,near?6:4);
    if(near){
      const inward=mix(lower(p),p,.08);
      cylinder(m,[inward[0],groundAt([inward[0],inward[2]])-.12,inward[2]],p,.075,...palette.frame,6);
      cylinder(m,base,[base[0],y+.12,base[2]],.24,...palette.footing,6);
    }
  }
  const spur=longAnchor,y=longY,pe=longTop;
  cylinder(m,[spur[0],y-.17,spur[1]],[spur[0],y+.42,spur[1]],.60,...palette.footing,4);
  const tangent=norm([pe[2]-spur[1],spur[0]-pe[0]]);
  for(const d of near?[-.30,-.10,.10,.30]:[0]){
    const p=[spur[0]+tangent[0]*d,y+.42,spur[1]+tangent[1]*d],q=add(pe,[tangent[0]*d*.75,.04,tangent[1]*d*.75]);
    cylinder(m,p,q,near?.05:.07,...palette.frame,near?6:4);
  }
  }
  // The plan-backed enclosed connection is represented as a simple low opaque volume.
  // Its exact facade and roof finish were not photographed; avoid invented windows/signage.
  const linkTop=connectorRing.map(([x,z])=>[x,connectorRoofY,z]),linkBottom=connectorRing.map(([x,z])=>[x,connectorBottom,z]);
  for(let i=0;i<connectorRing.length;i++){
    const j=(i+1)%connectorRing.length;
    quad(m,linkBottom[i],linkTop[i],linkTop[j],linkBottom[j],'roof_gravel','#767a79');
  }
  const link=triangulatePolygonXZ(connectorRing);
  for(let i=0;i<link.indices.length;i+=3){
    const [a,b,c]=link.indices.slice(i,i+3).map(k=>link.vertices[k]);
    tri(m,[a[0],connectorRoofY,a[1]],[b[0],connectorRoofY,b[1]],[c[0],connectorRoofY,c[1]],'roof_gravel','#62686b');
    tri(m,[c[0],connectorBottom,c[1]],[b[0],connectorBottom,b[1]],[a[0],connectorBottom,a[1]],...palette.footing);
  }
  const meshSet=m.finalize();
  return packToGlb('ilek-'+lod,indexed?compactVertices(meshSet):meshSet);
}
