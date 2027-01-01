// Bake the visible near-model window/lamp radiance into four compact, texture-free
// masks on the distant GLB. The mesh buffers are not touched. Local facade axes:
// N=-Z, E=+X, S=+Z, W=-X. A mask cell can represent several small windows at LOD.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { parseGlb } from '../../tools/building-kit/lib/glb.mjs';
import { triangles, bounds } from '../../tools/building-kit/lib/geometry.mjs';

export const GRID = 32, SAMPLE = GRID * 8, AUDIT_SAMPLE = GRID * 6;
export const SIDES = ['N', 'E', 'S', 'W'];
export const NIGHT_POWER = 0.75;
export const MAX_DELTA = 0.20; // max relative projected brightness difference on any lit facade
export const MAX_CHROMA = 0.08; // L1 normalized linear RGB (warm vs neutral)
export const MAX_PATTERN = 0.35; // normalized L1 of 8x8 merged window radiance pattern
export const MAX_TRANSPORT = 0.10; // normalized 1-D transport of both spatial marginals, allows neighbouring merged pane regions
const NEGLIGIBLE_FLUX = 2, MAX_ABS_FLUX = 1; // 1m² fully lit window equivalent; only near-zero facades
const GLOWING = ['window_frame', 'metal_panel', 'glass_roof'];
const LEGACY_TEXTURE_WALLS = new Set(['informatik','nwz2','mensa','library']);
const EXPLICIT_WINDOWS = new Set(['eti','nwz1','arena2036','rennteam']);
export const receiverMode=id=>id==='iwz1'||id==='iwz2'?2:EXPLICIT_WINDOWS.has(id)?1:0;
const WARM = [1, srgb(194/255), srgb(124/255)];
const LUMA = [0.2126,0.7152,0.0722];
const luma = rgb => rgb.reduce((s,v,i)=>s+v*LUMA[i],0);
const sum = rgb => rgb.reduce((s,v)=>s+v,0);
const frac = x => x-Math.floor(x);
const smooth = (a,b,x)=>{const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t);};
function srgb(v){return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}
// Same dark-pane RGB sample as the old far window shader. The actual generated
// PNG is RGB8, unfiltered scanlines; no new dependencies or texture requests.
let panePixels;
function paneMask(uv) {
 if(!panePixels){
  const png=fs.readFileSync(new URL('../../experiments/v04-buildings/materials/far_windows.png',import.meta.url));
  let at=8,parts=[],w,h;while(at<png.length){const n=png.readUInt32BE(at),type=png.toString('ascii',at+4,at+8),b=png.subarray(at+8,at+8+n);if(type==='IHDR'){w=b.readUInt32BE(0);h=b.readUInt32BE(4);if(b[8]!==8||b[9]!==2)throw Error('far window PNG format');}if(type==='IDAT')parts.push(b);at+=12+n;}
  const raw=zlib.inflateSync(Buffer.concat(parts)),row=w*3+1;
  if(raw.length!==row*h||Array.from({length:h},(_,i)=>raw[i*row]).some(x=>x))throw Error('far window PNG filter');
  panePixels={w,h,raw,row};
 }
 const {w,h,raw,row}=panePixels;const x=frac(uv[0])*w-.5,y=frac(uv[1])*h-.5;
 const pixel=(i,j)=>{const at=((j%h+h)%h)*row+1+((i%w+w)%w)*3;return luma([srgb(raw[at]/255),srgb(raw[at+1]/255),srgb(raw[at+2]/255)]);};
 const i=Math.floor(x),j=Math.floor(y),a=frac(x),b=frac(y);
 return 1-smooth(.17,.25,(1-b)*((1-a)*pixel(i,j)+a*pixel(i+1,j))+b*((1-a)*pixel(i,j+1)+a*pixel(i+1,j+1)));
}
function windowHash(x,y){let q=[frac(x*.1031),frac(y*.1031),frac(x*.1031)];const d=q[0]*(q[1]+33.33)+q[1]*(q[2]+33.33)+q[2]*(q[0]+33.33);q=q.map(v=>v+d);return frac((q[0]+q[1])*q[2]);}
function emission(material,rgba,uv,y){
 if(material==='glass')return WARM.map(v=>v*rgba[3]);
 if(GLOWING.includes(material))return rgba.slice(0,3).map(v=>1.6*v*(1-rgba[3]));
 if(material==='far_windows'){
  const storey=Math.floor((y-frac(uv[1]*4)*3.7)/3.7+.5),chance=windowHash(Math.floor(uv[0]*4),storey+17);
  // Resolved-pane old shader: at the switch distance unresolved panes trend to .2.
  return WARM.map(v=>v*.9*paneMask(uv)*(chance>=.66?.3+chance*.55:0));
 }
 return [0,0,0];
}
function dominant(n){return Math.abs(n[1])>.7?-1:Math.abs(n[0])>Math.abs(n[2])?(n[0]>0?1:3):(n[2]>0?2:0);}
const axis = side=>side%2?[2,0,side===1?1:-1]:[0,2,side===2?1:-1];
function rgbaAt(p,i){const c=p.color?.length/(p.position.length/3);return c===4?Array.from(p.color.slice(i*4,i*4+4)):c===3?[...p.color.slice(i*3,i*3+3),1]:[1,1,1,1];}
function interp(values,w){return values[0].map((_,k)=>values[0][k]*w[0]+values[1][k]*w[1]+values[2][k]*w[2]);}
export function readNightMeta(glb){return JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12))).extras?.farNight;}
function modelBox(near,far){const b=bounds([...triangles(near).list,...triangles(far).list]);return [...b.min,...b.max].map((v,i)=>i<3?Math.floor(v*10)/10:Math.ceil(v*10)/10);}
// A far shell may represent windows that are actual detailed near geometry; only
// projected near-window cells may emit. Existing ground/roof never receive it.
export function receiver(id,material,rgba,uv){
 // The far shell may stand in for detailed near glazing. Its only light is the
 // projected measured near-window mask (zero elsewhere), not the wall material.
 if(['paving','asphalt','grass','roof_gravel','roof_green'].includes(material))return 0;
 const mode=receiverMode(id),window=material==='glass'||material==='far_windows';
 // These far models already have physical window strips: keep slabs,
 // cores and ordinary walls dark even if a coarse cell overlaps them.
 // Both IWZ exports have dark ribbon tint max <= .41 and walls/slabs >= .52.
 if(mode&&!window&&!(mode===2&&material==='concrete_precast'&&Math.max(...rgba.slice(0,3))<=.45))return 0;
 return material==='far_windows'&&LEGACY_TEXTURE_WALLS.has(id)?paneMask(uv):1;
}
// Z-buffer exact triangles at a fixed, deterministic grid of subpixel centres.
// Orthographic projected area, not raw double-counted wall/box face area.
function raster(model,box,side,id,worldY=0,n=SAMPLE){
 const [u,d,sign]=axis(side),minU=box[u],minY=box[1],du=(box[u+3]-minU)/n,dy=(box[4]-minY)/n;
 const depths=new Float64Array(n*n).fill(-Infinity),rgb=new Float32Array(n*n*3),eligible=new Float32Array(n*n),mat=new Uint8Array(n*n);
 for(const t of triangles(model).list){
  if(t.n[d]*sign<=1e-6||t.area<1e-9)continue;
  const p=model.parts[t.part];if(!p.uv)throw Error(`${id} missing UV`);
  const v=t.v.map(q=>[(q[u]-minU)/du,(q[1]-minY)/dy,q[d]*sign]);
  const [a,b,c]=v,det=(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);if(Math.abs(det)<1e-8)continue;
  const x0=Math.max(0,Math.ceil(Math.min(...v.map(q=>q[0]))-.5)),x1=Math.min(n-1,Math.floor(Math.max(...v.map(q=>q[0]))-.5));
  const y0=Math.max(0,Math.ceil(Math.min(...v.map(q=>q[1]))-.5)),y1=Math.min(n-1,Math.floor(Math.max(...v.map(q=>q[1]))-.5));
  const cs=t.id.map(i=>rgbaAt(p,i)),uvs=t.id.map(i=>Array.from(p.uv.slice(i*2,i*2+2)));
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
   const xx=x+.5-a[0],yy=y+.5-a[1],w1=(xx*(c[1]-a[1])-yy*(c[0]-a[0]))/det,w2=((b[0]-a[0])*yy-(b[1]-a[1])*xx)/det,w0=1-w1-w2;if(Math.min(w0,w1,w2)<-1e-8)continue;
   const k=y*n+x,depth=a[2]*w0+b[2]*w1+c[2]*w2;if(depth<=depths[k]+1e-7)continue;
   depths[k]=depth;const w=[w0,w1,w2],rgba=interp(cs,w),uv=interp(uvs,w);
   const dom=dominant(t.n);const color=dom===side?emission(t.material,rgba,uv,minY+(y+.5)*dy+worldY):[0,0,0];rgb.set(color,k*3);
   eligible[k]=dom===side?receiver(id,t.material,rgba,uv):0;mat[k]=dom===side?1:0;
  }
 }
 return {depths,rgb,eligible,mat,cellArea:du*dy,du,dy,n};
}
const coarse=(x,y,n=SAMPLE)=>Math.floor(y*GRID/n)*GRID+Math.floor(x*GRID/n);
const depthCell=(x,y,n=SAMPLE)=>Math.floor(y*8/n)*16+Math.floor(x*16/n); // 16 cols, 8 rows
const metrics=(r, rgb=r.rgb)=>{
 const total=[0,0,0],pattern=new Float64Array(64);let area=0;
 for(let y=0;y<r.n;y++)for(let x=0;x<r.n;x++){
  const k=y*r.n+x, c=rgb.subarray(k*3,k*3+3),l=luma(c)*r.cellArea*NIGHT_POWER;
  if(l>1e-5)area+=r.cellArea;for(let i=0;i<3;i++)total[i]+=c[i]*r.cellArea*NIGHT_POWER;
  pattern[Math.floor(y*8/r.n)*8+Math.floor(x*8/r.n)]+=l;
 }
 return {area,brightness:luma(total),rgb:total,pattern:Array.from(pattern)};
};
const dist=(a,b)=>a.reduce((s,v,i)=>s+(v-b[i])**2,0);
const rgbClamp=c=>c.map(x=>Math.max(0,Math.min(1.6,x)));
function palette(cells){
 const colors=cells.filter(c=>sum(c)>1e-7);if(!colors.length)return [[0,0,0],...Array.from({length:15},()=>[0,0,0])];
 const order=[...colors].sort((a,b)=>luma(a)-luma(b));let centers=Array.from({length:15},(_,i)=>[...order[Math.floor((i+.5)*order.length/15)]]);
 for(let it=0;it<10;it++){
  const sums=centers.map(()=>[0,0,0,0]);for(const c of colors){const k=centers.reduce((m,v,i)=>dist(c,v)<dist(c,centers[m])?i:m,0),s=sums[k];for(let j=0;j<3;j++)s[j]+=c[j];s[3]++;}
  centers=centers.map((c,i)=>sums[i][3]?sums[i].slice(0,3).map(v=>v/sums[i][3]):c);
 }
 return [[0,0,0],...centers.map(c=>c.map(v=>+v.toFixed(5)))];
}
function encodeNibbles(v){const words=new Uint32Array(v.length/8);for(let i=0;i<v.length;i++)words[i>>3]|=v[i]<<((i%8)*4);return Array.from(words);}
function encodeBytes(v){const words=new Uint32Array(v.length/4);for(let i=0;i<v.length;i++)words[i>>2]|=v[i]<<((i%4)*8);return Array.from(words);}
function getNibble(words,i){return (words[i>>3]>>>((i%8)*4))&15;}
function getByte(words,i){return (words[i>>2]>>>((i%4)*8))&255;}
// The depth code selects the existing far receiver plane in each coarse region,
// with a bounded tolerance for merged/angled surfaces. Dark cells have code 0.
function depthScale(box,side){const [,d,s]=axis(side);return {min:s>0?box[d]:-box[d+3],range:box[d+3]-box[d]};}
function gateDepth(box,side,code,depth){if(code===0)return false;const {min,range}=depthScale(box,side),z=min+(code-1)/254*range;return Math.abs(z-depth)<=Math.max(2.5,range/16);}
function computeCells(near,far,box,side){
 const dep=Array.from({length:128},()=>[]),{min,range}=depthScale(box,side);
 for(let y=0;y<SAMPLE;y++)for(let x=0;x<SAMPLE;x++){
  const k=y*SAMPLE+x;if(far.eligible[k]>.01&&Math.abs(far.depths[k]-near.depths[k])<=Math.max(3,range/16)&&sum(Array.from(near.rgb.subarray(k*3,k*3+3)))>.002)dep[depthCell(x,y)].push([far.depths[k],luma(Array.from(near.rgb.subarray(k*3,k*3+3)))]);
 }
 // Empty regions never emit, even if a stray far wall shares the projection.
 const depths=dep.map(a=>{if(!a.length)return 0;a.sort((a,b)=>a[0]-b[0]);let w=a.reduce((s,p)=>s+p[1],0)*.5,z=a.at(-1)[0];for(const p of a){w-=p[1];if(w<=0){z=p[0];break;}}return 1+Math.round(Math.max(0,Math.min(1,(z-min)/range))*254);});
 const targets=Array.from({length:GRID*GRID},()=>[0,0,0]),counts=new Float64Array(GRID*GRID);
 for(let y=0;y<SAMPLE;y++)for(let x=0;x<SAMPLE;x++){
  const k=y*SAMPLE+x,i=coarse(x,y);for(let j=0;j<3;j++)targets[i][j]+=near.rgb[k*3+j];
  if(gateDepth(box,side,depths[depthCell(x,y)],far.depths[k]))counts[i]+=far.eligible[k];
 }
 // Keep actual window locations; if a narrow row has no matching simplified
 // surface, transfer only to a neighbouring non-dark cell (max two cells).
 let missed=0;for(let i=0;i<targets.length;i++){if(counts[i]>.01||sum(targets[i])<1e-7)continue;
  const x=i%GRID,y=i>>5;let best=-1,score=Infinity;for(let j=0;j<counts.length;j++){if(counts[j]<=.01||sum(targets[j])<=1e-7)continue;const d=Math.abs(j%GRID-x)+2*Math.abs((j>>5)-y);if(d<=3&&d<score){score=d;best=j;}}
  if(best>=0)for(let k=0;k<3;k++)targets[best][k]+=targets[i][k];else missed+=luma(targets[i]);targets[i]=[0,0,0];
 }
 return {depths,counts,targets,cells:targets.map((c,i)=>counts[i]>.01?rgbClamp(c.map(v=>v/counts[i])):[0,0,0]),missed};
}
function measureFar(r,meta,side){const out=new Float32Array(r.rgb.length),offset=side*GRID*GRID;
 for(let y=0;y<r.n;y++)for(let x=0;x<r.n;x++){
  const k=y*r.n+x,code=getNibble(meta.cells,offset+coarse(x,y,r.n));if(!code||r.eligible[k]<=0)continue;
  if(!gateDepth(meta.box,side,getByte(meta.depth,side*128+depthCell(x,y,r.n)),r.depths[k]))continue;
  out.set(meta.palette[code].map((v,j)=>v*meta.gains[side][j]*r.eligible[k]),k*3);
 }
 return metrics(r,out);
}
function compare(a,b){
 const top=Math.max(a.brightness,b.brightness),absolute=Math.abs(a.brightness-b.brightness),delta=top>0.1?absolute/top:0;
 const ca=sum(a.rgb),cb=sum(b.rgb),chroma=top>0.1&&ca>1e-5&&cb>1e-5?a.rgb.reduce((s,v,i)=>s+Math.abs(v/ca-b.rgb[i]/cb),0):delta;
 const pattern=top<0.1?0:a.pattern.reduce((s,v,i)=>s+Math.abs(v-b.pattern[i]),0)/(top||1);
 // The far mesh may merge neighbouring panes. Compare the normalized
 // cumulative light distribution along both height and length, in addition
 // to exact-cell L1. Carrying the whole band to the opposite end fails;
 // adjacent curved/sawtooth subdivisions may share a far merged panel.
 let transport=0;
 if(a.brightness>.1&&b.brightness>.1){for(const dim of [0,1]){let c=0,dist=0;for(let i=0;i<7;i++){let p=0,q=0;for(let j=0;j<8;j++){const k=dim===0?j*8+i:i*8+j;p+=a.pattern[k];q+=b.pattern[k];}c+=p/a.brightness-q/b.brightness;dist+=Math.abs(c);}transport=Math.max(transport,dist/7);}}
 else if(top>.1)transport=1;
 return {delta,absolute,chroma,pattern,transport,negligible:top<NEGLIGIBLE_FLUX&&absolute<=MAX_ABS_FLUX};
}
function overlay(near,far,box,id,worldY,n=SAMPLE){return SIDES.map((_,side)=>({near:raster(near,box,side,id,worldY,n),far:raster(far,box,side,id,worldY,n)}));}
export function buildProjection(id,nearGlb,farGlb,worldY=0){
 const near=parseGlb(nearGlb),far=parseGlb(farGlb),box=modelBox(near,far),r=overlay(near,far,box,id,worldY);
 const tables=r.map(({near,far},side)=>computeCells(near,far,box,side)),pal=palette(tables.flatMap(t=>t.cells));
 const codes=tables.flatMap(t=>t.cells.map(c=>sum(c)<1e-7?0:pal.slice(1).reduce((m,v,i)=>dist(v,c)<dist(pal[m],c)?i+1:m,1)));
 const meta={schema:1,box,cells:encodeNibbles(codes),depth:encodeBytes(tables.flatMap(t=>t.depths)),palette:pal,gains:SIDES.map(()=>[1,1,1]),legacy:LEGACY_TEXTURE_WALLS.has(id),receiver:receiverMode(id)};
 for(let side=0;side<4;side++){
  const a=metrics(r[side].near),b=measureFar(r[side].far,meta,side);
  // Preserve colour and total brightness after quantization. Cap exposure gain;
  // the audit reports any residual mismatch rather than lighting extra walls.
  meta.gains[side]=a.rgb.map((v,i)=>+(b.rgb[i]>1e-7?Math.min(2.5,v/b.rgb[i]):1).toFixed(5));
 }
 return meta;
}
export function withProjection(glb,meta){
 const len=glb.readUInt32LE(12),j=JSON.parse(glb.subarray(20,20+len));j.extras={...j.extras,farNight:meta};
 const body=Buffer.from(JSON.stringify(j)),pad=(4-body.length%4)%4,bin=glb.subarray(20+len),head=Buffer.alloc(20);glb.copy(head,0,0,20);head.writeUInt32LE(20+body.length+pad+bin.length,8);head.writeUInt32LE(body.length+pad,12);
 return Buffer.concat([head,body,Buffer.alloc(pad,32),bin]);
}
export function auditProjection(id,nearGlb,farGlb,worldY=0){
 const near=parseGlb(nearGlb),far=parseGlb(farGlb),meta=readNightMeta(farGlb),box=modelBox(near,far),r=overlay(near,far,box,id,worldY,AUDIT_SAMPLE),
 support=meta?overlay(near,far,box,id,worldY,SAMPLE):null;
 return r.map(({near,far},side)=>{
  const a=metrics(near),b=meta?measureFar(far,meta,side):metrics(far);
  let unsupportedCells=0,unlitDepthCells=0;
  if(meta){
   const lit=new Uint8Array(GRID*GRID),depthSupport=new Uint8Array(128),{range}=depthScale(box,side);
   // Independent six-sample grid for flux and pattern. Union both grids for
   // support to avoid classifying a very thin near pane alias as a wall.
   for(const pair of [{near,far},support[side]])for(let y=0;y<pair.near.n;y++)for(let x=0;x<pair.near.n;x++){
    const n=pair.near.n,k=y*n+x;if(luma(Array.from(pair.near.rgb.subarray(k*3,k*3+3)))<=1e-7)continue;
    lit[coarse(x,y,n)]=1;
    if(pair.far.eligible[k]>.01&&Math.abs(pair.far.depths[k]-pair.near.depths[k])<=Math.max(3,range/16))depthSupport[depthCell(x,y,n)]=1;
   }
   for(let i=0;i<lit.length;i++)if(getNibble(meta.cells,side*GRID*GRID+i)&&!lit[i])unsupportedCells++;
   for(let i=0;i<depthSupport.length;i++)if(getByte(meta.depth,side*128+i)&&!depthSupport[i])unlitDepthCells++;
  }
  return {side:SIDES[side],near:a,far:b,...compare(a,b),unsupportedCells,unlitDepthCells,boxMatches:!meta||JSON.stringify(meta.box)===JSON.stringify(box),receiverMatches:!meta||(meta.receiver===receiverMode(id)&&meta.legacy===LEGACY_TEXTURE_WALLS.has(id))};
 });
}

/** The delivery must preserve every original GLB mesh buffer/attribute/material.
 * Only its JSON metadata may differ. The original source may independently
 * be regenerated (IWZ II has a deliberate colour-only correction). */
export function projectionGeometryMatches(source,packed){
 const clean=b=>{const len=b.readUInt32LE(12),j=JSON.parse(b.subarray(20,20+len));if(j.extras){delete j.extras.farNight;if(!Object.keys(j.extras).length)delete j.extras;}return {j,bin:b.subarray(20+len)};};
 const a=clean(source),b=clean(packed);return JSON.stringify(a.j)===JSON.stringify(b.j)&&a.bin.equals(b.bin);
}
export function projectionGate(rows){
 return rows.every(r=>(r.negligible||(r.delta<=MAX_DELTA&&r.chroma<=MAX_CHROMA&&(r.pattern<=MAX_PATTERN||r.transport<=MAX_TRANSPORT)))&&r.unsupportedCells===0&&r.unlitDepthCells===0&&r.boxMatches&&r.receiverMatches);
}
