import fs from 'node:fs';
import { MeshCollector, triangulatePolygonXZ, signedAreaXZ } from '../../../tools/building-kit/parts/mesh-builder.js';
import { box, makeFrame, paint, face, prismAlongU, toXZ, beam } from '../../../tools/building-kit/parts/frame.js';
import { slabEdge } from '../../../tools/building-kit/parts/slab-edge.js';
import { createIwzFacade, ribbonBand } from '../../../tools/building-kit/parts/iwz-facade.js';
import { packToGlb } from '../../../tools/building-kit/parts/glb-writer.js';
import { terrainAt } from '../../../tools/building-kit/lib/lod2.mjs';
import { turn } from '../../../tools/building-kit/lib/views.js';

export const lod2Id = 'DEBW_5221000Qxmf';
export const excludedId = 'DEBW_5221000QyG2';
export const origin = [-322, 0, -310], rotationDeg = -3.868;
export const sourceBottom = -1.67, bottom = -2.0, top = 18.87;
const chunkOrigin = [-500, 0, -500];
const data = JSON.parse(fs.readFileSync(new URL('../../../assets/world/campus/chunks/c_2030_21597/buildings.json', import.meta.url), 'utf8'));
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
const core = paint('concrete_precast','#aeaca4');
const silver = paint('concrete_precast','#a0a3a6');
const roof = paint('concrete_precast','#77796e');
const grey = paint('concrete_precast','#b6b6b6');
const glass = paint('glass','#384954',.55);
const farGlass = paint('far_windows','#384954',.55);
const frame = paint('window_frame','#55595a');
const blind = paint('window_frame','#767b7a',.45);
const metal = paint('metal_panel','#a0a3a6');
const corrugated = paint('metal_corrugated','#a0a3a6');
const rail = paint('metal_panel','#a4a6a6');
const vestibuleGlass = paint('glass_roof','#718c87',1);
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
function solid(mesh,clay) {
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
    face(mesh,F,color,[[a[0],a[1],bottom],[a[0],a[1],top],[b[0],b[1],top],[b[0],b[1],bottom]]);
  }
}

const windowRange = s => s.type==='metal'&&[0,1,80,81].includes(s.i)
  ? [.34,s.length*.62] : [.34,s.length-.34];
function simpleRibbon(mesh,s,far) {
  const pos=windowRange(s);
  for(const [lo,hi] of bands)box(mesh,s.f,far?farGlass:glass,pos,[.035,.10],[lo,hi]);
}
function slabAndRails(mesh,s,detail) {
  const f=s.f, length=s.length, margin=1.04;
  for(const y of slabLevels) {
    slabEdge(mesh,f,{u0:margin,u1:length-margin,d0:.02,d1:.86,top:y,thickness:.26,paint:concrete});
    if(!detail)continue;
    const n=Math.max(2,Math.round((length-2*margin)/2.55));
    for(let k=0;k<=n;k++){
      const u=margin+.08+(length-2*margin-.16)*k/n;
      box(mesh,f,rail,[u-.018,u+.018],[.80,.84],[y+.008,y+.83]);
    }
    for(const dy of [.42,.86])box(mesh,f,rail,[margin+.03,length-margin-.03],[.845,.882],[y+dy,y+dy+.035]);
  }
}
function nearFacade(mesh) {
  for(const s of decorSpans()){
    if(s.type==='plain')continue;
    const {f,length}=s,margin=.34;
    if(s.type==='courtyard'){ simpleRibbon(mesh,s,false); continue; }
    const detail=s.type==='concrete'&&[51,52,60].includes(s.i);
    if(s.type==='concrete'){
      for(const [lo,hi] of bands)windowStrip(mesh,f,margin,length-margin,lo,hi,
        {pitch:2.6,blinds:true,slatted:detail});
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
        if(!glazing)box(mesh,f,corrugated,[margin,length-margin],[.019,.044],[a+.018,b-.018]);
        else if(u1<length-margin-.1)box(mesh,f,corrugated,[u1+.07,length-margin],[.019,.044],[a+.025,b-.025]);
      }
      for(const [lo,hi] of bands){
        windowStrip(mesh,f,u0,u1,lo,hi,{pitch:2.75,blinds:false,mullions:true});
        box(mesh,f,metal,[margin,length-margin],[.053,.082],[lo-.14,lo-.075]);
      }
      if([3,5,6,13].includes(s.i))box(mesh,f,glass,[length*.14,length*.86],[.028,.08],[3.3,4.9]);
    }
  }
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
  const s=spans().find(s=>s.ri===0&&s.i===52), f=s.f,L=s.length;
  const u0=2.2,u1=L-1.6,d0=.24,d1=3.45;
  const centre=toXZ(f,(u0+u1)/2,d1);
  const grade=rounded(groundAt(...centre)),base=grade-.06,eave=grade+2.55,ridge=eave+.72;
  const n=7;
  for(let i=0;i<n;i++){
    const a=u0+(u1-u0)*i/n,b=u0+(u1-u0)*(i+1)/n;
    box(mesh,f,vestibuleGlass,[a+.055,b-.055],[d1-.045,d1+.045],[base+.12,eave-.07]);
  }
  for(let i=0;i<=n;i++){
    const u=u0+(u1-u0)*i/n;
    box(mesh,f,frame,[u-.035,u+.035],[d1-.075,d1+.075],[base,eave]);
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
      beam(mesh,f,frame,[u,a,ya+.15],[u,b,yb+.15],.055);
  }
  // Frame the ridge without coplanar glTF planes.
  box(mesh,f,frame,[u0-.08,u1+.08],[mid-.035,mid+.035],[ridge+.035,ridge+.15]);
  // Forecourt pergola: clear opening between isolated 28cm posts, no simulated road collision.
  const py=grade+3.45,posts=5,nearD=3.92,farD=7.65;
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
  solid(mesh,clay);
  if(!clay){
    if(lod==='near'){nearFacade(mesh);vestibule(mesh);}
    else farFacade(mesh);
  }
  return packToGlb('ETI I / II '+lod,mesh.finalize());
}
