import {MeshCollector} from '../../../tools/building-kit/parts/mesh-builder.js';
import {makeFrame,box,paint,prismAlongU} from '../../../tools/building-kit/parts/frame.js';
import {packToGlb} from '../../../tools/building-kit/parts/glb-writer.js';
import {width as w,length as l,top,bottom,low,plinth,roofOutline,northCols,northRows,roofSections} from './site.mjs';

// Body is a single closed extruded stepped profile, with original project-owned geometry.
// Exterior panels are shallow closed solids, offset from the underlying shell to avoid
// coincident visible triangles. No image, logo, baked signs, custom material or texture.
const colors={shell:'#bbc1c4',plinth:'#858b89',rib:'#a8afb1',cap:'#bfc3c5',glass:'#526765',frame:'#a9b5b4',door:'#aab0ae',doorTrim:'#737c7c'};
const frame=makeFrame(0,0,0);
export function generate(lod,{grey=false}={}){
 if(!['near','far'].includes(lod))throw Error('unknown LOD');
 const near=lod==='near',m=new MeshCollector();
 const p=(mat,c)=>paint(!near&&['concrete','window_frame'].includes(mat)?'metal_panel':mat,grey?'#969696':colors[c]);
 const M='metal_panel',G='glass',C='concrete',F='window_frame';
 prismAlongU(m,frame,p(M,'shell'),roofOutline,0,w);
 const B=(mat,c,x0,x1,z0,z1,y0,y1)=>box(m,frame,p(mat,c),[x0,x1],[z0,z1],[y0,y1]);
 // Continuous concrete-coloured plinth. Individual side solids stop short of the other facade.
 B(C,'plinth',w-.028,w+.025,.02,l-.02,bottom+.01,plinth);
 B(C,'plinth',-.025,.028,.02,l-.02,bottom+.01,plinth);
 B(C,'plinth',.040,w-.040,l-.025,l+.026,bottom+.012,plinth);
 // Silver-white ribbed panel rhythm on the long east side (observed). West & south
 // unobserved, deliberately simple metal shell. No fabricated openings on those elevations.
 const pitch=.40,step=near?1:2;
 for(let k=1;plinth+k*pitch<low-.06;k+=step){const y=plinth+k*pitch;
  B(M,'rib',w-.012,w+.055,.02,l-.02,y-.032,y+.018);
 }
 // Short strips above the common roof low point on the sloping high ends of each bay.
 // Use z from the high (northward) edge, extend only to the intersection with its slope.
 for(const {z0,z1,high,low:lo} of roofSections){
  const dz=z1-z0;
  for(let k=0;k<2;k++){
   if(!near&&k===1)continue;
   const y=lo+.20+k*.35,end=z0+(high-y-.04)/(high-lo)*dz;
   if(end-z0>.1)B(M,'rib',w-.012,w+.055,z0+.025,end,y-.032,y+.018);
  }
 }
 // North curtain wall: ten equally pitched bays and ten rows, with dark glazing and
 // pale mullions. Three interior floors inferred from the source text, no internal mesh.
 // As seen from outside north, rightmost door is in bay 8 from left (local x low).
 const dx=w/northCols,dy=top/northRows,doorBay=1;
 // Use the same physical shell for both LODs, differing only in cell aggregation.
 // Tiny separations are occupied by the frame, avoid exact shared/coplanar faces.
 if(near){
  for(let col=0;col<northCols;col++)for(let row=0;row<northRows;row++){
   if(col===doorBay&&row<3)continue;
   const x0=col*dx+.027,x1=(col+1)*dx-.027,y0=row*dy+.020,y1=(row+1)*dy-.020;
   // Restrained glass tone from dark blue-green to muted green; no actual reflections copied.
   const tone=['#536d6a','#526765','#637a73','#4c6464'][(col*7+row*3)%4];
   box(m,frame,paint(G,grey?'#969696':tone),[x0,x1],[-.056,.012],[y0,y1]);
  }
 }else{
  for(let col=0;col<northCols;col++){
   const x0=col*dx+.027,x1=(col+1)*dx-.027,y0=col===doorBay?3*dy+.020:.020;
   B(G,'glass',x0,x1,-.056,.012,y0,top-.020);
  }
 }
 // Vertical mullions continuous; horizontal pieces end before them. Slightly thicker
 // bands at the apparent three storey divisions are geometry rather than textures.
 const bar=.080;
 for(let c=0;c<=northCols;c++){
  const x=c*dx;
  B(F,'frame',Math.max(-.025,x-bar/2),Math.min(w+.025,x+bar/2),-.105,-.035,.004,top);
 }
 for(let r=0;r<=northRows;r++){
  const y=r*dy,thick=r===0||r===northRows||r===3||r===6?.105:bar;
  if(near){
   for(let c=0;c<northCols;c++){
    if(c===doorBay&&r>0&&r<3)continue;
    B(F,'frame',c*dx+bar/2+.004,(c+1)*dx-bar/2-.004,-.106,-.034,Math.max(.004,y-thick/2),Math.min(top,y+thick/2));
   }
  }else{
   const intervals=r>0&&r<3?[[.030,dx-.03],[2*dx+.03,w-.030]]:[[.030,w-.030]];
   for(const [x0,x1] of intervals)B(F,'frame',x0,x1,-.114,-.075,Math.max(.012,y-thick/2),Math.min(top-.006,y+thick/2));
  }
 }
 // Distinct repeated pale openable-sash frames observed in the full north view.
 // Their four positions and three levels are photo-counted; inset depths and widths are estimates.
 if(near)for(const col of [8,6,4,1])for(const row of [1,4,7]){
  if(col===doorBay&&row<3)continue;
  const x0=col*dx+.075,x1=(col+1)*dx-.075,y0=row*dy+.08,y1=(row+1)*dy-.08,k=.095;
  B(F,'cap',x0,x0+k,-.110,-.049,y0,y1);
  B(F,'cap',x1-k,x1,-.110,-.049,y0,y1);
  B(F,'cap',x0+k+.006,x1-k-.006,-.111,-.048,y0,y0+k);
  B(F,'cap',x0+k+.006,x1-k-.006,-.111,-.048,y1-k,y1);
 }
 const d0=doorBay*dx+.060,d1=(doorBay+1)*dx-.060;
 B(M,'door',d0,d1,-.065,.009,.02,3*dy-.025);
 B(F,'doorTrim',(d0+d1)/2-.018,(d0+d1)/2+.018,-.111,-.046,.055,3*dy-.055);
 return Buffer.from(packToGlb('east-b008-hft '+lod,m.finalize()));
}
