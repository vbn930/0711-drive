import fs from 'node:fs';
import { MeshCollector, triangulatePolygonXZ, signedAreaXZ } from '../../../tools/building-kit/parts/mesh-builder.js';
import { box, makeFrame, paint, face, prismAlongD, prismAlongU, toXZ, beam } from '../../../tools/building-kit/parts/frame.js';
import { slabEdge } from '../../../tools/building-kit/parts/slab-edge.js';
import { createIwzFacade, ribbonBand } from '../../../tools/building-kit/parts/iwz-facade.js';
import { packToGlb } from '../../../tools/building-kit/parts/glb-writer.js';
import { terrainAt } from '../../../tools/building-kit/lib/lod2.mjs';
import { parseChunkBuildings } from '../../../src/world3d/chunkBuildingsCodec.ts';
import { turn } from '../../../tools/building-kit/lib/views.js';

export const lod2Id = 'DEBW_5221000Qxmf';
export const excludedId = 'DEBW_5221000QyG2';
export const origin = [-322, 0, -310], rotationDeg = -3.868;
export const sourceBottom = -1.67, bottom = -2.0, top = 18.87;
const chunkOrigin = [-500, 0, -500];
const data = parseChunkBuildings(fs.readFileSync(new URL('../../../assets/world/campus/chunks/c_2030_21597/buildings.json', import.meta.url), 'utf8'));
const target = data.buildings.find(b => b.id === lod2Id);
if (!target || target.baseY !== sourceBottom || target.surfaces.filter(s => s.kind === 'ground').length !== 1) throw Error('ETI source footprint changed');
const rounded = n => Math.round(n * 1e6) / 1e6;
const modelXZ = (x,z) => {
  const [u,,d] = turn([x+chunkOrigin[0]-origin[0],0,z+chunkOrigin[2]-origin[2]],-rotationDeg);
  return [rounded(u),rounded(d)];
};
export const rings = target.surfaces.find(s => s.kind === 'ground').rings.map(r =>
  Array.from({length:r.length/3},(_,i)=>modelXZ(r[3*i],r[3*i+2])));
if (rings.length !== 2 || signedAreaXZ(rings[0]) <= 0 || signedAreaXZ(rings[1]) >= 0) throw Error('ETI expected one outer ring and a courtyard of opposite orientation');
export const groundAt = (x,z) => {
  const [wx,,wz] = turn([x,0,z],rotationDeg);
  return terrainAt(origin[0]+wx,origin[2]+wz);
};
const F = makeFrame(0,0);
const concrete = paint('concrete_precast','#b2b0a7');
const balconyEdge = paint('concrete_precast','#bcbab2');
const core = paint('concrete_precast','#b9b8b2');
const silver = paint('concrete_precast','#afb2b4');
const roof = paint('concrete_precast','#77796e');
const grey = paint('concrete_precast','#b6b6b6');
const glass = paint('glass','#384954',.55);
const farGlass = paint('far_windows','#384954',.55);
const frame = paint('window_frame','#55595a');
const blind = paint('window_frame','#767b7a',.45);
const metal = paint('metal_panel','#91979b');
const corrugated = paint('metal_corrugated','#afb2b4');
const rail = paint('metal_panel','#aeb1b0');
const canopyFrame = paint('window_frame','#a5aba8');
const vestibuleGlass = paint('glass_roof','#82958e',1);
// ETI II reference details (IKR/INT photos): opaque white inserts, narrow steel
// maintenance galleries with light metal guardrails, and a dark unlit entry glass
// (alpha 0 keeps the verified night projection unchanged).
const whitePanel = paint('window_frame','#e8eae8');
const galleryDeck = paint('metal_panel','#6f7477');
const galleryRail = paint('metal_panel','#b9bcbb');
const entranceGlass = paint('glass','#384954',0);
const {windowStrip} = createIwzFacade({grade:1.2,glass,frame,blind,railColor:'#a4a6a6'});

// Exact LoD2 boundary segments; the photo assignment is a zoned visual estimate,
// not a claim that the LoD2 object separates ETI I from ETI II. Short projecting
// stair/service returns and the southern L-junction core remain windowless.
const concreteSpans = new Set([25,28,37,40,51,52,60,61,71,79]);
const metalSpans = new Set([0,1,2,3,4,5,6,13,14,22,80,81]);
export function spans() {
  return rings.flatMap((ring,ri)=>ring.map((a,i)=>{
    const b=ring[(i+1)%ring.length], length=Math.hypot(b[0]-a[0],b[1]-a[1]);
    // The building interior stays on the left of both original rings.
    const f=makeFrame(b[0],b[1],Math.atan2(a[1]-b[1],a[0]-b[0]));
    let type = 'plain';
    if(ri===0&&concreteSpans.has(i))type='concrete';
    if(ri===0&&metalSpans.has(i))type='metal';
    // Unseen courtyard faces: one continuous ribbon, no invented sash/door detail.
    if(ri===1&&length>6)type='courtyard';
    return {ri,i,a,b,length,f,type};
  }));
}

/** Forecourt notch and its glazed vestibule / pergola, shared by the model and its colliders. */
export const forecourt = (() => {
  const s=spans().find(s=>s.ri===0&&s.i===52), f=s.f, L=s.length;
  return {s,f,L,u0:2.2,u1:L-1.6,d0:.24,d1:3.45,posts:5,nearD:3.92,farD:7.65};
})();

/** ETI II east main entrance: a recessed bay carved inside the existing wall
 * envelope. Its north edge abuts the clean start of the untouched east lower
 * window strip; width, depth, height and ramp profile are estimates, not a
 * survey. Everything lies inside span 5 so the car colliders (outer ring and
 * facade strips) stay unchanged. */
export const eti2Entrance = (() => {
  const s = spans().find(s => s.ri === 0 && s.i === 5);
  const east = decorSpans().find(s => s.ri === 0 && s.i === 3);
  const oldStripU0 = east.length * .14, oldStripU1 = east.length * .86;
  const z0 = east.f.oz + east.f.tz * oldStripU0;
  const z1 = z0 - 7.6;
  const u0 = (z0 - s.f.oz) / s.f.tz, u1 = (z1 - s.f.oz) / s.f.tz;
  // Depth stays under the 0.40 m scene wall/collider tolerance so the existing
  // outer-ring collider still has visible car-height geometry at the opening.
  const y0 = 1.32, y1 = 5.0, depth = 0.38;
  if (!(u0 > 1 && u1 < s.length - 1 && u1 > u0 + 4)) throw Error('ETI II entrance position invalid');
  return {s, east, oldStripU0, oldStripU1, z0, z1, u0, u1, y0, y1, depth};
})();

const round6 = n => Math.round(n*1e6)/1e6;

/** Existing covered campus passage through the east wing (route.json passThrough).
 * The opening spans the corridor footprint with 4 m clearance; the tunnel is
 * lined so the shell stays closed and no facade element floats in the passage. */
const route = JSON.parse(fs.readFileSync(new URL('../../../assets/world/campus/route.json', import.meta.url), 'utf8'));
const passageRoute = route.passThrough.find(p => p.buildingId === lod2Id);
if (!passageRoute) throw Error('ETI passage missing from route.json');
const passageCenterline = passageRoute.centerline.map(([wx, wz]) => {
  const [x,,z] = turn([wx - origin[0], 0, wz - origin[2]], -rotationDeg);
  return [round6(x), round6(z)];
});
const passageHalfWidth = passageRoute.corridorHalfWidthM;
const passageXs = passageCenterline.map(p => p[0]);
const passageX0 = round6(Math.min(...passageXs) - passageHalfWidth - .10);
const passageX1 = round6(Math.max(...passageXs) + passageHalfWidth + .08);
let passageGroundMin = Infinity, passageGroundMax = -Infinity;
for (let t = 0; t <= 1; t += 1 / 24) {
  const i = Math.min(passageCenterline.length - 2, Math.floor(t * (passageCenterline.length - 1)));
  const a = passageCenterline[i], b = passageCenterline[i + 1];
  const frac = Math.min(1, Math.max(0, t * (passageCenterline.length - 1) - i));
  const cx = a[0] + (b[0] - a[0]) * frac, cz = a[1] + (b[1] - a[1]) * frac;
  for (let off = -passageHalfWidth; off <= passageHalfWidth; off += .5) {
    const g = groundAt(cx + off, cz);
    passageGroundMin = Math.min(passageGroundMin, g);
    passageGroundMax = Math.max(passageGroundMax, g);
  }
}
export const passage = {
  centerline: passageCenterline, halfWidthM: passageHalfWidth,
  x0: passageX0, x1: passageX1,
  floorY: Math.floor((passageGroundMin - .5) * 10) / 10,
  ceilingY: Math.ceil((passageGroundMax + 4.05) * 10) / 10,
};
for (const span of spans()) {
  if (span.ri !== 0 || ![22, 28].includes(span.i)) continue;
  if (!(passage.x0 > Math.min(span.a[0], span.b[0]) && passage.x1 < Math.max(span.a[0], span.b[0]))) throw Error('ETI passage does not cross east wing walls as expected');
}

/** Point on an outer wall edge parameterised by model x, at height y. */
function edgePoint(span, x, y) {
  return [x, y, span.a[1] + (span.b[1] - span.a[1]) * (x - span.a[0]) / (span.b[0] - span.a[0])];
}
function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
/** Emits a polygon whose normal (from corner order in world x/y/z) points along `normal`. */
function orientedFace(mesh, paint, corners, normal) {
  const n = cross3(sub3(corners[1], corners[0]), sub3(corners[2], corners[0]));
  const ordered = dot3(n, normal) >= 0 ? corners : [corners[0], ...corners.slice(1).reverse()];
  // face() takes [model x (u), model z (d), y] for the world-axis frame F.
  face(mesh, F, paint, ordered.map(([x, y, z]) => [x, z, y]));
}
/** Closed hexahedron between two axis-aligned cross-sections in the wall
 * frame, each with its own depth range. Used for the east lower strip so the
 * old far-end corner keeps the approved collider while the new entrance end
 * tucks inside the wall footprint (no new car-height collider strip). */
function taperedBox(mesh, f, p, uA, y0, uB, y1, dA0, dA1, dB0, dB1) {
  const P = (u, y, d) => { const [x, z] = toXZ(f, u, d); return [x, y, z]; };
  const back = [P(uA, y0, dA0), P(uB, y0, dB0), P(uB, y1, dB0), P(uA, y1, dA0)];
  const front = [P(uA, y0, dA1), P(uB, y0, dB1), P(uB, y1, dB1), P(uA, y1, dA1)];
  const t = [f.tx, 0, f.tz], nt = [-f.tx, 0, -f.tz], n = [f.nx, 0, f.nz];
  orientedFace(mesh, p, back, [-n[0], 0, -n[2]]);
  orientedFace(mesh, p, front, n);
  orientedFace(mesh, p, [back[0], front[0], front[1], back[1]], [0, -1, 0]);
  orientedFace(mesh, p, [back[3], front[3], front[2], back[2]], [0, 1, 0]);
  orientedFace(mesh, p, [back[0], back[3], front[3], front[0]], nt);
  orientedFace(mesh, p, [back[1], front[1], front[2], back[2]], t);
}
function passageCrosses(span) {
  return span.ri === 0 && (span.i === 22 || span.i === 28);
}
function passageFrameCut(span) {
  const uAt = x => (x - span.f.ox) / span.f.tx;
  const a = uAt(passage.x0), b = uAt(passage.x1);
  return [Math.min(a, b) - .03, Math.max(a, b) + .03];
}
function outsideRanges(u0, u1, cut) {
  return [[u0, Math.min(u1, cut[0])], [Math.max(u0, cut[1]), u1]].filter(([a, b]) => b - a > .04);
}
function clippedBox(mesh, span, paint, u, d, y, mask) {
  if (!passageCrosses(span) || y[0] >= passage.ceilingY || y[1] <= passage.floorY) {
    box(mesh, span.f, paint, u, d, y, mask);
    return;
  }
  for (const [a, b] of outsideRanges(u[0], u[1], passageFrameCut(span))) box(mesh, span.f, paint, [a, b], d, y, mask);
}
function clippedStrip(mesh, span, u0, u1, y0, y1, opts) {
  if (!passageCrosses(span) || y0 >= passage.ceilingY || y1 <= passage.floorY) {
    windowStrip(mesh, span.f, u0, u1, y0, y1, opts);
    return;
  }
  for (const [a, b] of outsideRanges(u0, u1, passageFrameCut(span))) windowStrip(mesh, span.f, a, b, y0, y1, opts);
}

/** Car colliders in the model frame: the exact LoD2 outer ring, the exact
 * courtyard ring (a hole in the footprint and a wall around the open yard),
 * the glazed vestibule footprint, one circle per pergola post so the open bays
 * stay driveable, and thin outlines for facade parts that actually reach car
 * height (0..2.5 m above local ground). */
export function carColliders(nearTriangles) {
  const {f,u0,u1,d0,d1,posts,nearD,farD}=forecourt;
  const pad=.08;
  const outline=[[u0-pad,0],[u1+pad,0],[u1+pad,d1+pad],[u0-pad,d1+pad]]
    .map(([u,d])=>toXZ(f,u,d).map(round6));
  const outlines=[rings[0].map(([x,z])=>[round6(x),round6(z)]),outline];
  const holes=[rings[1].map(([x,z])=>[round6(x),round6(z)])];
  const circles=[];
  for(let k=0;k<posts;k++){
    const u=u0-.45+(u1-u0+.9)*k/(posts-1);
    for(const d of [nearD,farD]){
      const [x,z]=toXZ(f,u,d);
      // 0.14 m square post: circumscribed radius, rounded to a tenth.
      circles.push([round6(x),round6(z),.2]);
    }
  }
  // The four concrete columns of the lower forecourt glazing start at car height.
  for(const s of spans()){
    if(s.ri!==0||![51,60].includes(s.i))continue;
    for(const u of [1.01,s.length-1.01]){
      const [x,z]=toXZ(s.f,u,.2);
      circles.push([round6(x),round6(z),.15]);
    }
  }
  const inside=(p,r)=>{let hit=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const [xi,zi]=r[i],[xj,zj]=r[j];if((zi>p[1])!==(zj>p[1])&&p[0]<xi+((xj-xi)*(p[1]-zi))/(zj-zi))hit=!hit;}return hit;};
  const covered=(x,z)=>{
    for(const h of holes)if(inside([x,z],h))return false;
    if(outlines.some(o=>inside([x,z],o)))return true;
    for(const [cx,cz,r] of circles)if(Math.hypot(x-cx,z-cz)<=r+1e-6)return true;
    return false;
  };
  const edge=(s,u0,u1,d)=>[toXZ(s.f,u0,0),toXZ(s.f,u1,0),toXZ(s.f,u1,d),toXZ(s.f,u0,d)].map(p=>p.map(round6));
  // Slabs of the concrete facade bays reach car height where the hillside rises (east/north-east).
  for(const s of spans()){
    if(s.ri!==0||!['concrete'].includes(s.type))continue;
    const active=[];
    for(let u=0;u<=s.length+1e-9;u+=.25){
      const [x,z]=toXZ(s.f,Math.min(u,s.length),.5);
      active.push(groundAt(x,z)+2.5>=6.5);
    }
    for(let i=0;i<active.length;i++){
      if(!active[i]||(i>0&&active[i-1]))continue;
      let j=i; while(j+1<active.length&&active[j+1])j++;
      const uA=Math.max(0,i*.25-.25),uB=Math.min(s.length,j*.25+.25);
      if(uB-uA>.05)outlines.push(edge(s,uA,uB,.9));
      i=j;
    }
  }
  // Remaining facade projections (window ribbons, frames, ribs) that sit in the car band.
  const buckets=new Map();
  if(nearTriangles?.length){
    const perEdge=rings[0].map((a,i)=>{
      const b=rings[0][(i+1)%rings[0].length],dx=b[0]-a[0],dz=b[1]-a[1],len=Math.hypot(dx,dz);
      let nx=-dz/len,nz=dx/len;
      if(inside([(a[0]+b[0])/2+nx*.5,(a[1]+b[1])/2+nz*.5],rings[0])){nx=-nx;nz=-nz;}
      return {i,a,b,dx,dz,len,nx,nz};
    });
    const remaining=[];
    for(const t of nearTriangles)for(const [x,y,z] of t.v){
      const rel=y-groundAt(x,z);
      if(!(rel>=0&&rel<=2.5))continue;
      if(covered(x,z))continue;
      remaining.push([x,z]);
    }
    for(const [x,z] of remaining){
      let best=null;
      for(const e of perEdge){
        const px=x-e.a[0],pz=z-e.a[1],along=(px*e.dx+pz*e.dz)/(e.len*e.len);
        const qx=e.a[0]+e.dx*Math.max(0,Math.min(1,along)),qz=e.a[1]+e.dz*Math.max(0,Math.min(1,along));
        const dist=Math.hypot(x-qx,z-qz);
        if(!best||dist<best.dist)best={e,dist};
      }
      if(!best)continue;
      const {e}=best, out=(x-e.a[0])*e.nx+(z-e.a[1])*e.nz;
      if(out<=.005||out>1.5||best.dist>1.5)continue;
      const along=((x-e.a[0])*e.dx+(z-e.a[1])*e.dz)/e.len;
      const k=e.i, b=buckets.get(k)??{min:Infinity,max:-Infinity,out:0};
      b.min=Math.min(b.min,along);b.max=Math.max(b.max,along);b.out=Math.max(b.out,out);
      buckets.set(k,b);
    }
    for(const [i,b] of buckets){
      const e=perEdge[i], u0=Math.max(0,b.min-.06), u1=Math.min(e.len,b.max+.06);
      if(u1-u0<.05)continue;
      const px0=e.a[0]+e.dx*(u0/e.len), pz0=e.a[1]+e.dz*(u0/e.len);
      const px1=e.a[0]+e.dx*(u1/e.len), pz1=e.a[1]+e.dz*(u1/e.len);
      const w=b.out+.04;
      outlines.push([[px0,pz0],[px1,pz1],[px1+e.nx*w,pz1+e.nz*w],[px0+e.nx*w,pz0+e.nz*w]].map(p=>p.map(round6)));
    }
  }
  // Keep the existing covered campus passage through the east wing (route.json passThrough).
  const corridor={centerline:passage.centerline.map(([x,z])=>[x,z]),halfWidthM:passage.halfWidthM};
  // Thin collider strips along both visible tunnel side walls, extending away
  // from the corridor so the pass-through cut keeps them and lengthwise
  // driving stays clear. The strip edge on the tunnel side is the wall plane.
  const s22=spans().find(s=>s.ri===0&&s.i===22), s28=spans().find(s=>s.ri===0&&s.i===28);
  for(const [x,away] of [[passage.x0,-1],[passage.x1,1]]){
    const zN=edgePoint(s22,x,0)[2], zS=edgePoint(s28,x,0)[2], w=.04;
    outlines.push([[x,zN],[x,zS],[x+away*w,zS],[x+away*w,zN]].map(p=>p.map(round6)));
  }
  return {outlines,holes,circles,corridor};
}

/** Long straight facade runs share one ornament span; the structural shell
 * still follows every original vertex. The chord deviations are centimetric. */
export function decorSpans() {
  const edges=spans(),merged=[];
  for(const s of edges){
    if((s.ri===0||s.ri===1)&&s.i>=3&&s.i<=5){
      if(s.i!==3)continue;
      const end=edges.find(e=>e.ri===s.ri&&e.i===5).b;
      const length=Math.hypot(end[0]-s.a[0],end[1]-s.a[1]);
      merged.push({...s,b:end,length,f:makeFrame(end[0],end[1],Math.atan2(s.a[1]-end[1],s.a[0]-end[0]))});
    } else merged.push(s);
  }
  return merged;
}
export const floors = [[6.5,10.6],[10.6,14.7],[14.7,18.73]];
export const bands = floors.map(([a,b])=>ribbonBand(a,b));
const slabLevels = floors.map(([a])=>a+.28);
function solid(mesh,clay,detailed=false) {
  // Hole-aware cap triangulation against the exact outer + courtyard rings.
  const cap=triangulatePolygonXZ(rings[0],rings.slice(1));
  for(let i=0;i<cap.indices.length;i+=3){
    const tri=cap.indices.slice(i,i+3).map(k=>cap.vertices[k]);
    face(mesh,F,clay?grey:roof,tri.map(([x,z])=>[x,z,top]));
    face(mesh,F,clay?grey:concrete,[...tri].reverse().map(([x,z])=>[x,z,bottom]));
  }
  for(const s of spans()){
    const color=clay?grey:s.type==='metal'?silver:s.type==='plain'?core:concrete;
    const {a,b}=s;
    if(detailed&&s.ri===0&&s.i===5){
      // Conforming wall quad around a rectangular opening, then the concave
      // recess lining. The four outer wall edges remain single edges matching
      // the neighbouring spans; only the new hole edges are shared.
      const {u0,u1,y0,y1,depth}=eti2Entrance, f=s.f;
      const P=(u,y,d)=>{const [x,z]=toXZ(f,u,d);return [x,y,z];};
      const nOut=[f.nx,0,f.nz], tDir=[f.tx,0,f.tz];
      const OBL=[b[0],bottom,b[1]], OTL=[b[0],top,b[1]];
      const OBR=[a[0],bottom,a[1]], OTR=[a[0],top,a[1]];
      // The hole boundary sits 2 mm inside the footprint plane so the
      // car-height vertex check sees it inside the existing outer outline.
      const hd=-.002;
      const HBL=P(u0,y0,hd), HTL=P(u0,y1,hd), HBR=P(u1,y0,hd), HTR=P(u1,y1,hd);
      orientedFace(mesh,color,[OBL,OTL,HTL,HBL],nOut);
      orientedFace(mesh,color,[OTL,OTR,HTR,HTL],nOut);
      orientedFace(mesh,color,[OBR,HBR,HTR,OTR],nOut);
      orientedFace(mesh,color,[OBL,HBL,HBR,OBR],nOut);
      const BBL=P(u0,y0,-depth), BTL=P(u0,y1,-depth);
      const BBR=P(u1,y0,-depth), BTR=P(u1,y1,-depth);
      orientedFace(mesh,core,[HBL,HBR,BBR,BBL],[0,1,0]);
      orientedFace(mesh,core,[HTL,BTL,BTR,HTR],[0,-1,0]);
      orientedFace(mesh,core,[HBL,HTL,BTL,BBL],tDir);
      orientedFace(mesh,core,[HBR,BBR,BTR,HTR],[-tDir[0],0,-tDir[2]]);
      orientedFace(mesh,core,[BBL,BBR,BTR,BTL],nOut);
      continue;
    }
    if(!passageCrosses(s)){
      face(mesh,F,color,[[a[0],a[1],bottom],[a[0],a[1],top],[b[0],b[1],top],[b[0],b[1],bottom]]);
      continue;
    }
    // Wall rectangle in (x, y) with the passage opening cut out; the hole
    // edges are shared exactly with the tunnel lining below.
    const outer=[[a[0],bottom],[b[0],bottom],[b[0],top],[a[0],top]];
    const hole=[[passage.x0,passage.floorY],[passage.x1,passage.floorY],[passage.x1,passage.ceilingY],[passage.x0,passage.ceilingY]];
    const wall=triangulatePolygonXZ(outer,[hole]);
    const normal=[b[1]-a[1],0,-(b[0]-a[0])];
    for(let i=0;i<wall.indices.length;i+=3){
      const tri=wall.indices.slice(i,i+3).map(k=>edgePoint(s,wall.vertices[k][0],wall.vertices[k][1]));
      orientedFace(mesh,color,tri,normal);
    }
  }
  // Tunnel lining through the east wing: floor and soffit ceiling are at least
  // 0.5 m below the terrain and 4 m above it; the side walls sit just outside
  // the corridor footprint and join the wall openings without open edges.
  const s22=spans().find(s=>s.ri===0&&s.i===22), s28=spans().find(s=>s.ri===0&&s.i===28);
  const p22Lf=edgePoint(s22,passage.x0,passage.floorY), p22Rf=edgePoint(s22,passage.x1,passage.floorY);
  const p22Lc=edgePoint(s22,passage.x0,passage.ceilingY), p22Rc=edgePoint(s22,passage.x1,passage.ceilingY);
  const p28Lf=edgePoint(s28,passage.x0,passage.floorY), p28Rf=edgePoint(s28,passage.x1,passage.floorY);
  const p28Lc=edgePoint(s28,passage.x0,passage.ceilingY), p28Rc=edgePoint(s28,passage.x1,passage.ceilingY);
  const lining=clay?grey:core;
  orientedFace(mesh,lining,[p22Lf,p22Rf,p28Rf,p28Lf],[0,1,0]);
  orientedFace(mesh,lining,[p22Lc,p22Rc,p28Rc,p28Lc],[0,-1,0]);
  orientedFace(mesh,lining,[p22Lf,p22Lc,p28Lc,p28Lf],[1,0,0]);
  orientedFace(mesh,lining,[p22Rf,p22Rc,p28Rc,p28Rf],[-1,0,0]);
}

const windowRange = s => s.type==='metal'&&[0,1,80,81].includes(s.i)
  ? [.34,s.length*.62] : [.34,s.length-.34];
function simpleRibbon(mesh,s,far) {
  const pos=windowRange(s);
  for(const [lo,hi] of bands){
    // Far LOD budget: omit the lowest ribbon on the two passage walls; the
    // wall face above the opening stays closed and the remaining two bands match.
    if(far&&passageCrosses(s)&&lo<passage.ceilingY)continue;
    box(mesh,s.f,far?farGlass:glass,pos,[.035,.10],[lo,hi]);
  }
}
function slabAndRails(mesh,s,detail) {
  const f=s.f, length=s.length, margin=1.04;
  for(const y of slabLevels) {
    const opts={d0:.02,d1:.86,top:y,thickness:.26,paint:balconyEdge};
    if(passageCrosses(s)&&y<passage.ceilingY){
      for(const [a,b] of outsideRanges(margin,length-margin,passageFrameCut(s)))
        slabEdge(mesh,f,{...opts,u0:a,u1:b});
    } else slabEdge(mesh,f,{...opts,u0:margin,u1:length-margin});
    if(!detail)continue;
    const n=Math.max(2,Math.round((length-2*margin)/2.55));
    for(let k=0;k<=n;k++){
      const u=margin+.08+(length-2*margin-.16)*k/n;
      box(mesh,f,rail,[u-.018,u+.018],[.80,.84],[y+.008,y+.83]);
    }
    for(const dy of [.42,.86])box(mesh,f,rail,[margin+.03,length-margin-.03],[.845,.882],[y+dy,y+dy+.035]);
    // On the photographed balcony runs the guardrail turns back at the slab ends.
    for(const u of [margin+.08,length-margin-.08]){
      for(const dy of [.42,.86])box(mesh,f,rail,[u-.017,u+.017],[.18,.795],[y+dy,y+dy+.035]);
    }
  }
}
// Opaque white panel inserts seen in the IKR SE-corner and INT east-entrance
// photos. Only the documented east long wall (merged span 3) and the south
// return (span 6) receive them; the unphotographed north/west walls keep their
// existing continuous ribbons. Module rhythm is representative, not measured.
function metalWhiteInserts(mesh,s) {
  if(s.ri!==0||![3,6].includes(s.i))return;
  const {f,length}=s,[u0,u1]=windowRange(s),pitch=2.75;
  const n=Math.max(1,Math.round((u1-u0)/pitch));
  // Runs of opaque white panels (about 3-4 modules wide), not a module checker.
  const selected=(i,seed)=>((i+seed)%11)<(seed===2||seed===5?3:4);
  for(let level=0;level<bands.length;level++){
    const [lo,hi]=bands[level], seed=level*3+(s.i===3?1:2);
    for(let i=0;i<n;i++){
      if(!selected(i,seed))continue;
      const a=u0+(u1-u0)*i/n+.058, b=u0+(u1-u0)*(i+1)/n-.058;
      // Opaque insert fills the lower half of each tall storey band; the upper
      // continuous ribbon glass stays visible across the whole wall.
      box(mesh,f,whitePanel,[a,b],[.079,.095],[lo+.05,lo+(hi-lo)*.56]);
    }
  }
  if(s.i!==3)return; // the return's spandrels stay ribbed silver behind its galleries
  const spandrel=(y0,y1,seed)=>{
    for(let i=0;i<n;i++){
      if(!selected(i,seed))continue;
      const a=u0+(u1-u0)*i/n+.045, b=u0+(u1-u0)*(i+1)/n-.045;
      box(mesh,f,whitePanel,[a,b],[.047,.052],[y0,y1]);
    }
  };
  spandrel(5.32,7.06,4);
  spandrel(bands[0][1]+.06,bands[1][0]-.06,7);
  spandrel(bands[1][1]+.06,bands[2][0]-.06,9);
}

// Three levels of narrow projecting steel maintenance galleries with light
// metal guardrails on the short south return (span 6), confirmed by IKR and
// the INT history corner photo. Depths, post spacing and bracket form are
// estimated; the unphotographed returns keep no invented galleries.
function metalGalleries(mesh,s) {
  if(s.ri!==0||s.i!==6)return;
  const {f,length}=s,u0=.78,u1=length-.12;
  const postCount=Math.max(2,Math.round((u1-u0)/1.55));
  const bracketCount=Math.max(2,Math.round((u1-u0)/2.8));
  for(const y of slabLevels){
    box(mesh,f,galleryDeck,[u0,u1],[.06,.80],[y-.10,y]);
    box(mesh,f,galleryDeck,[u0,u1],[.80,.86],[y-.16,y+.015]);
    for(let k=0;k<=bracketCount;k++){
      const u=u0+(u1-u0)*k/bracketCount;
      beam(mesh,f,galleryDeck,[u,.09,y-.88],[u,.58,y-.14],.05,.07);
    }
    for(let k=0;k<=postCount;k++){
      const u=u0+(u1-u0)*k/postCount;
      box(mesh,f,galleryRail,[u-.02,u+.02],[.735,.765],[y+.004,y+.90]);
    }
    box(mesh,f,galleryRail,[u0,u1],[.77,.805],[y+.90,y+.95]);
    box(mesh,f,galleryRail,[u0,u1],[.77,.80],[y+.42,y+.46]);
    for(const u of [u0,u1]){
      box(mesh,f,galleryRail,[u-.02,u+.02],[.06,.72],[y+.90,y+.95]);
      box(mesh,f,galleryRail,[u-.02,u+.02],[.06,.72],[y+.42,y+.46]);
    }
  }
}

// Recessed ramp entrance detail inside the span-5 wall recess: a concrete ramp
// wedge, dark thin-frame glazed entry and an estimated module grid. All parts
// are set behind the outer wall plane (inside the footprint).
function eti2EntranceDetail(mesh) {
  const {s,u0,u1,y0,y1,depth}=eti2Entrance, f=s.f, dBack=-depth;
  const ramp=[[-.03,y0],[-depth+.02,y0],[-depth+.02,y0+.14],[-.03,y0+.02]];
  prismAlongU(mesh,f,concrete,ramp,u0+.08,u1-.08);
  const n=6, a0=u0+.28, a1=u1-.28, yG0=y0+.18, yG1=y1-.18;
  for(let i=0;i<n;i++){
    const a=a0+(a1-a0)*i/n, b=a0+(a1-a0)*(i+1)/n;
    box(mesh,f,entranceGlass,[a+.055,b-.055],[dBack+.03,dBack+.075],[yG0,yG1]);
  }
  for(let i=0;i<=n;i++){
    const u=a0+(a1-a0)*i/n;
    box(mesh,f,frame,[u-.045,u+.045],[dBack+.015,dBack+.105],[yG0+.04,yG1-.04]);
  }
  box(mesh,f,frame,[a0-.04,a1+.04],[dBack+.015,dBack+.105],[yG0-.05,yG0+.04]);
  box(mesh,f,frame,[a0-.04,a1+.04],[dBack+.015,dBack+.105],[yG1-.04,yG1+.05]);
  const yT=yG0+(yG1-yG0)*.62;
  box(mesh,f,frame,[a0+.04,a1-.04],[dBack+.08,dBack+.102],[yT-.035,yT+.035]);
}

function nearFacade(mesh) {
  for(const s of decorSpans()){
    if(s.type==='plain')continue;
    const {f,length}=s,margin=.34;
    if(s.type==='courtyard'){ simpleRibbon(mesh,s,false); continue; }
    const detail=s.type==='concrete'&&[51,52,60].includes(s.i);
    if(s.type==='concrete'){
      for(const [lo,hi] of bands){
        clippedStrip(mesh,s,margin,length-margin,lo,hi,{pitch:2.6,blinds:true,slatted:detail});
        // The photos show a continuous lower sash line beneath the blind field.
        // Keep the glazing and blind luminance inputs intact for far projection.
        if(detail){
          const transom=lo+(hi-lo)*.21;
          box(mesh,f,frame,[margin,length-margin],[.066,.099],[transom-.023,transom+.023]);
        }
      }
      slabAndRails(mesh,s,detail);
      // The reference forecourt shows lower glazing and exposed frame below
      // the balcony belts; avoid extending it onto unseen faces.
      if([51,60].includes(s.i)){
        windowStrip(mesh,f,1.15,length-1.15,3.00,5.55,{pitch:2.9,blinds:false,mullions:true});
        for(const u of [1.01,length-1.01])box(mesh,f,concrete,[u-.09,u+.09],[.12,.28],[2.65,6.43]);
      }
      // Slim raw-concrete columns at end bays, separated from ribbon/slab edges.
      for(const u of [.25,length-.25])box(mesh,f,concrete,[u-.065,u+.065],[.02,.10],[6.62,18.68]);
    } else {
      // Silver-grey modular horizontal cladding. Seam rhythm is representative,
      // not a measured facade grid. Upper 3 ribbons, partial lower on entrance side.
      const [u0,u1]=windowRange(s);
      // Actual ETI II has expansive silver ribbed spandrels, not only seams.
      // Closed cladding panels stop clear of the glass, preserving flat normals.
      const cuts=[5.12,...bands.flat(),18.73];
      for(let j=0;j<cuts.length-1;j++){
        const a=cuts[j],b=cuts[j+1];
        const glazing=bands.some(([lo,hi])=>lo===a&&hi===b);
        if(!glazing)clippedBox(mesh,s,corrugated,[margin,length-margin],[.019,.044],[a+.018,b-.018]);
        else if(u1<length-margin-.1)clippedBox(mesh,s,corrugated,[u1+.07,length-margin],[.019,.044],[a+.025,b-.025]);
      }
      for(const [lo,hi] of bands){
        clippedStrip(mesh,s,u0,u1,lo,hi,{pitch:2.75,blinds:false,mullions:true});
        clippedBox(mesh,s,metal,[margin,length-margin],[.053,.082],[lo-.14,lo-.075]);
        if(s.i===3){
          const transom=lo+(hi-lo)*.49;
          box(mesh,f,frame,[u0,u1],[.066,.099],[transom-.023,transom+.023]);
        }
      }
      metalWhiteInserts(mesh,s);
      if([3,5,6,13].includes(s.i)){
        if(s.i===3){
          // Exposed lower window strip: one crisp horizontal rectangle right
          // of the recessed entrance. Its old north corner keeps the approved
          // collider; its new entrance end tucks inside the wall footprint so
          // no extra car-height collider is added. The old south corner is
          // retained by the slim tapered entrance jamb trim left of the bay.
          const e=eti2Entrance, uA=Math.max(e.oldStripU0+1.0,(e.z1-f.oz)/f.tz+.30), uB=e.oldStripU1;
          prismAlongD(mesh,f,entranceGlass,[[e.oldStripU0,1.32],[e.oldStripU0,5.0],[e.oldStripU0+.08,5.0]],.028,.08);
          taperedBox(mesh,f,glass,uA,3.3,uB,4.9,-.008,-.004,.028,.08);
        } else clippedBox(mesh,s,glass,[length*.14,length*.86],[.028,.08],[3.3,4.9]);
      }
      if(s.i===6&&s.ri===0)metalGalleries(mesh,s);
    }
  }
  eti2EntranceDetail(mesh);
}

function farFacade(mesh) {
  // The distant LOD retains the same three ribbon heights and intentionally
  // blank corners; no new material or projected rail vertices.
  for(const s of decorSpans()){
    if(s.type==='plain')continue;
    simpleRibbon(mesh,s,true);
    if(s.type==='concrete'&&[51,52,60].includes(s.i))slabAndRails(mesh,s,false);
    if(s.type==='metal'&&[3,5,6,13].includes(s.i))box(mesh,s.f,farGlass,[s.length*.14,s.length*.86],[.028,.08],[3.3,4.9]);
  }
}

// Photo-observed lean-to/pitched glazed entrance and beam-post pergola at the
// sheltered forecourt outside the south-facing notch. Exact lengths, roof pitch,
// and offset are estimated within the visible courtyard, not surveyed.
function vestibule(mesh) {
  const {s,f,L,u0,u1,d0,d1,posts,nearD,farD}=forecourt;
  const centre=toXZ(f,(u0+u1)/2,d1);
  const grade=rounded(groundAt(...centre)),base=grade-.06,eave=grade+2.55,ridge=eave+.72;
  const n=7;
  for(let i=0;i<n;i++){
    const a=u0+(u1-u0)*i/n,b=u0+(u1-u0)*(i+1)/n;
    box(mesh,f,vestibuleGlass,[a+.055,b-.055],[d1-.045,d1+.045],[base+.12,eave-.07]);
  }
  for(let i=0;i<=n;i++){
    const u=u0+(u1-u0)*i/n;
    box(mesh,f,canopyFrame,[u-.035,u+.035],[d1-.075,d1+.075],[base,eave]);
  }
  // Ends and the back attachment, with simple framed panels instead of copying imagery.
  for(const u of [u0,u1])box(mesh,f,vestibuleGlass,[u-.045,u+.045],[d0,d1-.13],[base+.13,eave-.075]);
  const mid=(d0+d1)/2;
  for(const [a,b,ya,yb] of [[d0,mid-.02,eave,ridge],[mid+.02,d1,ridge,eave]]){
    prismAlongU(mesh,f,vestibuleGlass,[[a,ya],[b,yb],[b,yb+.095],[a,ya+.095]],u0-.04,u1+.04);
  }
  // Frame both slopes with light metal ribs raised clear of the panes.
  for(let i=0;i<=n;i++){
    const u=u0+(u1-u0)*i/n;
    for(const [a,b,ya,yb] of [[d0,mid-.08,eave,ridge],[mid+.08,d1,ridge,eave]])
      beam(mesh,f,canopyFrame,[u,a,ya+.15],[u,b,yb+.15],.055);
  }
  // Frame the ridge without coplanar glTF planes.
  box(mesh,f,canopyFrame,[u0-.08,u1+.08],[mid-.035,mid+.035],[ridge+.035,ridge+.15]);
  // The eave is a continuous metal edge above the glazing and door heads.
  box(mesh,f,canopyFrame,[u0-.055,u1+.055],[d1-.069,d1+.069],[eave+.004,eave+.081]);
  // Forecourt pergola: clear opening between isolated 28cm posts, no simulated road collision.
  const py=grade+3.45;
  for(let k=0;k<posts;k++){
    const u=u0-.45+(u1-u0+.9)*k/(posts-1);
    for(const d of [nearD,farD]){
      const xy=toXZ(f,u,d),g=rounded(groundAt(...xy));
      box(mesh,f,concrete,[u-.14,u+.14],[d-.14,d+.14],[g-.12,py-.22]);
    }
    box(mesh,f,concrete,[u-.115,u+.115],[nearD-.22,farD+.22],[py+.005,py+.29]);
  }
  for(const d of [nearD,farD])box(mesh,f,concrete,[u0-.67,u1+.67],[d-.17,d+.17],[py-.24,py+.002]);
}
export function generate(lod,{clay=false}={}) {
  if(!['near','far'].includes(lod))throw Error('unknown LOD');
  const mesh=new MeshCollector();
  solid(mesh,clay,lod==='near');
  if(!clay){
    if(lod==='near'){nearFacade(mesh);vestibule(mesh);}
    else farFacade(mesh);
  }
  const model=mesh.finalize();
  // The shared sheet texture runs vertically by default. ETI II's ribs run
  // horizontally, so rotate only these panels' UVs without a new material.
  const sheet=model.parts.find(part=>part.material===corrugated.material);
  if(sheet){
    for(let i=0;i<sheet.uv.length;i+=2){
      const u=sheet.uv[i];
      sheet.uv[i]=sheet.uv[i+1];
      sheet.uv[i+1]=-u;
    }
  }
  return packToGlb('ETI I / II '+lod,model);
}
