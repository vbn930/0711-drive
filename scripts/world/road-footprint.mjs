// Plan-only source vs actual coverage audit, independent from DGM tessellation.
// Uses exact convex half-plane intersections and an independent 2.5m spatial
// area histogram. Count overlap multiplicity, not a union that masks missing
// faces behind another source strip. Bounds error from Float32 vertices is
// reported quantitatively, not silently equated with a missing polygon.
import {ShapeUtils,Vector2} from 'three';
const EPS=1e-10, CELL=2.5;
// At max world x/z ~2000, float32 quantization <0.00013m. A 2.5m
// cell edge crossing contributes <.001m² per ribbon. Use 0.002m²
// explicitly per cell to allow accumulated rounding at multi-road junctions.
export const CELL_TOLERANCE_M2=.002;
export const TILE_TOLERANCE_M2=.02;
const signed=poly=>poly.reduce((s,p,i)=>s+p[0]*poly[(i+1)%poly.length][1]-p[1]*poly[(i+1)%poly.length][0],0)/2;
const area=poly=>Math.abs(signed(poly));
const box=p=>[Math.min(...p.map(v=>v[0])),Math.min(...p.map(v=>v[1])),Math.max(...p.map(v=>v[0])),Math.max(...p.map(v=>v[1]))];
const clip=(poly,d)=>{
 const out=[];
 for(let i=0;i<poly.length;++i){const a=poly[i],b=poly[(i+1)%poly.length],da=d(a),db=d(b);
  if(da>=0)out.push(a);
  if((da<0&&db>0)||(da>0&&db<0)){const t=da/(da-db);out.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]);}
 }return out;
};
const rect=(p,x,z,size)=>clip(clip(clip(clip(p,q=>q[0]-x),q=>x+size-q[0]),q=>q[1]-z),q=>z+size-q[1]);
const subtract=(poly,ring)=>{
 const r=box(ring),p=box(poly);if(r[0]>=p[2]||r[2]<=p[0]||r[1]>=p[3]||r[3]<=p[1])return [poly];
 let inside=poly;const outside=[],sign=Math.sign(signed(ring));for(let i=0;i<ring.length&&inside.length>=3;i++){
  const a=ring[i],b=ring[(i+1)%ring.length],d=q=>sign*((b[0]-a[0])*(q[1]-a[1])-(b[1]-a[1])*(q[0]-a[0]));
  const away=clip(inside,q=>-d(q));if(away.length>=3&&area(away)>EPS)outside.push(away);
  inside=clip(inside,d);
 }
 return inside.length>=3&&area(inside)>EPS?outside:[poly];
};
export function createFootprintAudit(chunks,size,lotRings=[]){
 const tiles=new Map(chunks.map(c=>[`${c.worldPosition[0]},${c.worldPosition[2]}`,c.id])), expected=new Map(),actual=new Map();
 const lots=lotRings.flatMap(ring=>ShapeUtils.triangulateShape(ring.map(([x,z])=>new Vector2(x,z)),[]).map(t=>t.map(i=>ring[i])));
 function add(out,id,kind,p){
  if(p.length<3||area(p)<=EPS)return;const [x0,z0,x1,z1]=box(p);
  const tk=id+'|'+kind;let t=out.get(tk);if(!t){t={sum:0,cells:new Map()};out.set(tk,t);}
  t.sum+=area(p);
  for(let x=Math.floor(x0/CELL)*CELL;x<x1;x+=CELL)for(let z=Math.floor(z0/CELL)*CELL;z<z1;z+=CELL){
   const q=rect(p,x,z,CELL),a=q.length<3?0:area(q);if(a<=EPS)continue;
   const k=x+','+z;t.cells.set(k,(t.cells.get(k)??0)+a);
  }
 }
 return {
  addExpected({kind,points}){
   if(points.length<3||area(points)<=EPS)return;
   const [x0,z0,x1,z1]=box(points);
   for(let x=Math.floor(x0/size)*size;x<x1;x+=size)for(let z=Math.floor(z0/size)*size;z<z1;z+=size){
    const id=tiles.get(x+','+z);if(!id)continue;
    let ps=[rect(points,x,z,size)].filter(p=>p.length>=3&&area(p)>EPS);
    for(const lot of lots)ps=ps.flatMap(p=>subtract(p,lot));
    for(const p of ps)add(expected,id,kind,p);
   }
  },
  addActual(tile,kind,points){add(actual,tile,kind,points);},
  report(){
   const keys=new Set([...expected.keys(),...actual.keys()]),materials=[],violations=[];let maxCellError=0,maxTileError=0;
   for(const key of [...keys].sort()){
    const [tile,kind]=key.split('|'),e=expected.get(key)??{sum:0,cells:new Map()},a=actual.get(key)??{sum:0,cells:new Map()};
    const delta=a.sum-e.sum;maxTileError=Math.max(maxTileError,Math.abs(delta));
    let badCells=0,cellAbs=0;
    for(const cell of new Set([...e.cells.keys(),...a.cells.keys()])){
     const ev=e.cells.get(cell)??0,av=a.cells.get(cell)??0,d=av-ev;maxCellError=Math.max(maxCellError,Math.abs(d));cellAbs+=Math.abs(d);
     if(Math.abs(d)>CELL_TOLERANCE_M2){badCells++;violations.push({tile,kind,cell,expected:ev,actual:av,delta:d});}
    }
    if(Math.abs(delta)>TILE_TOLERANCE_M2||(!a.sum&&e.sum>EPS)||(!e.sum&&a.sum>EPS))violations.push({tile,kind,cell:'tile-total',expected:e.sum,actual:a.sum,delta});
    materials.push({tile,kind,expected:e.sum,actual:a.sum,delta,badCells,cellAbs});
   }
   return {cellToleranceM2:CELL_TOLERANCE_M2,tileToleranceM2:TILE_TOLERANCE_M2,maxCellError,maxTileError,materials,violations};
  }
 };
}
