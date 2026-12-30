import {Color,ShapeUtils,Vector2} from 'three';
const TOK=/[MLZ]|-?(?:\d+(?:\.\d+)?|\.\d+)/g;
const BOARD=new Set(['hlrs','zve','hdm-strip']);
export const PARODY_CAPS={arena:452,'hdm-strip':231,'hdm-lawn':272,zve:213,hlrs:123,fkfs:148};
const area=r=>r.reduce((n,a,i)=>{const b=r[(i+1)%r.length];return n+a[0]*b[1]-b[0]*a[1]},0)/2;
function compilePath(p){
 const rings=p.rings.map((r,i)=>(area(r)>0)===(i===0)?r:[...r].reverse());
 const pts=rings.flat();
 const tri=ShapeUtils.triangulateShape(rings[0].map(v=>new Vector2(...v)),rings.slice(1).map(r=>r.map(v=>new Vector2(...v)))).map(t=>area(t.map(i=>pts[i]))>0?t:[t[0],t[2],t[1]]);
 const a=tri.reduce((s,t)=>s+area(t.map(i=>pts[i])),0),b=rings.reduce((s,r)=>s+area(r),0);
 if(Math.abs(a-b)>1e-8||tri.some(t=>area(t.map(i=>pts[i]))<1e-12))throw Error('Triangulation area mismatch');
 return{color:p.color,rings,tri};
}
export function compileParodySvg(id,svg){
 if(!Object.hasOwn(PARODY_CAPS,id))throw Error('Unknown parody id');
 const vb=svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);if(!vb)throw Error('viewbox');const W=Number(vb[1]),H=Number(vb[2]);if(!(W>0&&H>0))throw Error('viewbox dimensions');
 if(/<(?!\/?(?:svg|title|path)(?:\s|>|\/))[a-z!/\?]/i.test(svg)||/\bhref\s*=|<text\b|<image\b/i.test(svg))throw Error('Forbidden SVG content');
 const paths=[];
 for(const m of svg.matchAll(/<path fill="(#[\dA-F]{6})" fill-rule="evenodd" d="([^"]+)"\/>/gi)){
  const ts=m[2].match(TOK);if(!ts||ts.join('')!==m[2].replace(/[,\s]/g,''))throw Error('token mismatch');let r=null;const rings=[];
  for(let i=0;i<ts.length;){const t=ts[i++];if(t==='M'){if(r)throw Error('unclosed');r=[]}else if(t==='Z'){if(!r||r.length<3||new Set(r.map(p=>p.join(','))).size!==r.length)throw Error('ring');rings.push(r);r=null;continue}else if(t!=='L'||!r)throw Error('command');const x=Number(ts[i++]),y=Number(ts[i++]);if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>W||y<0||y>H)throw Error('coordinate');r.push([x/W,1-y/H]);}
  if(r||!rings.length)throw Error('bad path');paths.push(compilePath({color:m[1],rings}));
 }
 if(paths.length!==(svg.match(/<path\b/g)||[]).length||!paths.length)throw Error('unknown path');
 return{id,ratio:W/H,paths};
}
const sub=(a,b)=>a.map((v,i)=>v-b[i]);const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
export function buildParodyGeometry(compiled,{width,height,depth,bottom=0,standoff=0,sideColor,lod='near',hideFar=false}={}){
 const {id,paths}=compiled;const board=BOARD.has(id);const out={position:[],normal:[],color:[]};
 if(!Object.hasOwn(PARODY_CAPS,id)||!['near','far'].includes(lod)||![width,height,depth].every(x=>Number.isFinite(x)&&x>0)||![bottom,standoff].every(Number.isFinite)||standoff<0)throw Error('Invalid parody dimensions');
 if(lod==='far'&&hideFar)return out;
 const palette=new Set();const colors=new Map();const getColor=c=>{if(!/^#[0-9a-f]{6}$/i.test(c))throw Error('Invalid color');palette.add(c.toUpperCase());if(!colors.has(c)){const x=new Color(c);colors.set(c,[x.r,x.g,x.b])}return colors.get(c)};
 const emit=(a,b,c,color)=>{const n=cross(sub(b,a),sub(c,a)),l=Math.hypot(...n);if(l<1e-12)throw Error('Degenerate face');const C=getColor(color);for(const q of [a,b,c]){out.position.push(...q);out.normal.push(...n.map(v=>v/l));out.color.push(...C)}};
 const quad=(a,b,c,d,col)=>{emit(a,b,c,col);emit(a,c,d,col)};
 const prism=(rings,tri,z0,z1,frontCol,sideCol)=>{const flat=rings.flat();const q=(p,z)=>[p[0],p[1],z];for(const t of tri){const [a,b,c]=t.map(i=>flat[i]);emit(q(a,z1),q(b,z1),q(c,z1),frontCol);emit(q(c,z0),q(b,z0),q(a,z0),sideCol)}for(const r of rings)for(let i=0;i<r.length;i++){const a=r[i],b=r[(i+1)%r.length];quad(q(a,z0),q(b,z0),q(b,z1),q(a,z1),sideCol)}};
 const box=(x0,x1,y0,y1,z0,z1,front,side=front)=>prism([[[x0,y0],[x1,y0],[x1,y1],[x0,y1]]],[[0,1,2],[0,2,3]],z0,z1,front,side);
 let y=bottom;const z0=standoff,z1=z0+depth;
 if(id==='hdm-lawn'){
  const lo=Math.min(...paths.flatMap(p=>p.rings.flat().map(q=>q[1])));y=bottom+.25+.08-lo*height;
  if(lod==='near'){
   const pw=6.7; box(-pw/2,pw/2,bottom,bottom+.25,-.30,.30,'#B4B5AF');
   for(const u of [17.064/250,137.35/250,173.448/250]){const xc=(u-.5)*width;box(xc-.065,xc+.065,bottom+.25,bottom+.33,z0+.01,z1-.01,'#B4B5AF')}
  }
 }
 if(id==='zve')y=bottom+.08;
 if(!board){
  if(lod==='near')for(const p of paths){const rings=p.rings.map(r=>r.map(([x,v])=>[(x-.5)*width,y+v*height]));prism(rings,p.tri,z0,z1,p.color,sideColor)}
 }else{
  box(-width/2,width/2,y,y+height,z0,z1,paths[0].color,sideColor);
  if(lod==='near'){
   for(let i=1;i<paths.length;i++){
    const p=paths[i],rank=id==='zve'?(i===1?1:i===2?2:i<=5?3:2):1,z=z1+rank*.0015;
    const flat=p.rings.flat().map(([x,v])=>[(x-.5)*width,y+v*height,z]);for(const t of p.tri)emit(...t.map(j=>flat[j]),p.color);
   }
   if(id==='hlrs')for(const xc of [-width/2+.025,width/2-.025])box(xc-.045,xc+.045,-.20,y+height+.02,z0-.06,z1-.012,sideColor);
   if(id==='zve')box(-width/2-.025,width/2+.025,bottom,bottom+.08,z0-.03,z1+.03,sideColor);
  }
 }
 const count=out.position.length/9;if(count>(lod==='near'?PARODY_CAPS[id]:12)||palette.size>4)throw Error(`Parody budget ${id}/${lod}: ${count} tris ${palette.size} colors`);
 // Rounding only generated vertex attributes, not source SVG polygons. All shape geometry is offline.
 for(const k of Object.keys(out))out[k]=out[k].map(v=>+v.toFixed(6));
 return out;
}
