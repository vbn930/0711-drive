/** Read-only conservative placement screening against the committed world.
 * No generated assets, mesh regeneration, or network access. Metres, x east/z south.
 * A clear 2D screen is not proof of final mesh/canopy/vertical clearance.
 */
import fs from 'node:fs';
import path from 'node:path';
const EPS=1e-8, CONTACT=.01, WORSEN=.05, MAX_MOVE=2, MAX_GROUND_CHANGE=.30;
import {switchCap} from './adapters.mjs';
import {KIND_TRIANGLES, furnitureFootprintShapes, furniturePieceId, furniturePlacementRefusal, loadStreetFurnitureWorld, round2} from '../build-street-furniture.mjs';
const finite=n=>typeof n==='number'&&Number.isFinite(n);
const vec=(p,n)=>Array.isArray(p)&&p.length===n&&p.every(finite);
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
const length=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const pointSeg=(p,a,b)=>{
  const d=sub(b,a), den=dot(d,d), t=den?Math.max(0,Math.min(1,dot(sub(p,a),d)/den)):0;
  return length(p,[a[0]+t*d[0],a[1]+t*d[1]]);
};
function intersects(a,b,c,d){
  const abC=cross(a,b,c),abD=cross(a,b,d),cdA=cross(c,d,a),cdB=cross(c,d,b);
  if(abC*abD<0&&cdA*cdB<0)return true;
  return pointSeg(a,c,d)<=EPS||pointSeg(b,c,d)<=EPS||pointSeg(c,a,b)<=EPS||pointSeg(d,a,b)<=EPS;
}
const segDist=(a,b,c,d)=>intersects(a,b,c,d)?0:Math.min(pointSeg(a,c,d),pointSeg(b,c,d),pointSeg(c,a,b),pointSeg(d,a,b));
const edges=ring=>ring.map((p,i)=>[p,ring[(i+1)%ring.length]]);
function inRing(p,ring){
  let yes=false;
  for(const [a,b] of edges(ring)){
    if(pointSeg(p,a,b)<=EPS)return true;
    if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])yes=!yes;
  }
  return yes;
}
const inPoly=(p,rings)=>inRing(p,rings[0])&&!rings.slice(1).some(r=>inRing(p,r));
const polygon=rings=>({rings});
const capsule=(a,b,r=0)=>({a,b,r});
const circle=(p,r)=>capsule(p,p,r);
const unpackRing=flat=>{
  if(!Array.isArray(flat)||flat.length<6||flat.length%2||!flat.every(finite))throw Error('invalid flat footprint ring');
  return Array.from({length:flat.length/2},(_,i)=>flat.slice(i*2,i*2+2));
};
const segments=(points,closed=false)=>{
  if(!Array.isArray(points)||points.length<2||!points.every(p=>vec(p,2)))throw Error('invalid polyline');
  return Array.from({length:points.length-(closed?0:1)},(_,i)=>[points[i],points[(i+1)%points.length]]);
};
function bounds(shape){
  const pp=shape.rings?shape.rings.flat():[shape.a,shape.b],r=shape.r??0;
  return [Math.min(...pp.map(p=>p[0]))-r,Math.min(...pp.map(p=>p[1]))-r,Math.max(...pp.map(p=>p[0]))+r,Math.max(...pp.map(p=>p[1]))+r];
}
const overlaps=(a,b)=>a[0]<=b[2]+CONTACT&&a[2]+CONTACT>=b[0]&&a[1]<=b[3]+CONTACT&&a[3]+CONTACT>=b[1];
function clearance(a,b){
  if(!a.rings&&!b.rings)return segDist(a.a,a.b,b.a,b.b)-a.r-b.r;
  if(!a.rings)return clearance(b,a);
  const ae=a.rings.flatMap(edges);
  if(!b.rings){
    if(inPoly(b.a,a.rings)||inPoly(b.b,a.rings))return -b.r;
    return Math.min(...ae.map(([c,d])=>segDist(b.a,b.b,c,d)))-b.r;
  }
  if(a.rings[0].some(p=>inPoly(p,b.rings))||b.rings[0].some(p=>inPoly(p,a.rings)))return 0;
  let min=Infinity;
  for(const [c,d] of ae)for(const [e,f] of b.rings.flatMap(edges)){min=Math.min(min,segDist(c,d,e,f));if(min===0)return 0;}
  return min;
}
function validRing(ring){
  if(!Array.isArray(ring)||ring.length<3||!ring.every(p=>vec(p,2)))return false;
  const es=edges(ring);
  if(es.some(([a,b])=>length(a,b)<=EPS))return false;
  if(Math.abs(es.reduce((s,[a,b])=>s+a[0]*b[1]-b[0]*a[1],0))<=EPS)return false;
  for(let i=0;i<es.length;i++)for(let j=i+2;j<es.length;j++){
    if(i===0&&j===es.length-1)continue;
    if(intersects(...es[i],...es[j]))return false;
  }
  return true;
}
function worldPoint(b,p){
  const c=Math.cos(b.rotationYRad),s=Math.sin(b.rotationYRad);
  return [b.worldPosition[0]+p[0]*c+p[1]*s,b.worldPosition[2]-p[0]*s+p[1]*c];
}
function validSurface(t){
  if(!Array.isArray(t)||t.length!==3||!t.every(p=>vec(p,3)))return false;
  const [a,b,c]=t,u=b.map((v,i)=>v-a[i]),v=c.map((n,i)=>n-a[i]);
  return Math.hypot(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0])>EPS;
}
function buildingShapes(b){
  const o=b?.colliders?.outlines,c=b?.colliders?.circles;
  if(!vec(b?.worldPosition,3)||!finite(b.rotationYRad)||!Array.isArray(o)||!o.length||!o.every(validRing)||!Array.isArray(c)||!c.every(p=>vec(p,3)&&p[2]>0))throw Error('invalid building pose, simple outlines, or positive-radius circles');
  if(b.colliders.surfaces!==undefined&&(!Array.isArray(b.colliders.surfaces)||b.colliders.surfaces.length>4000||!b.colliders.surfaces.every(validSurface)))throw Error('invalid surface collider triangles');
  if(b.colliders.volumes!==undefined&&(!Array.isArray(b.colliders.volumes)||!b.colliders.volumes.every(v=>v&&validRing(v.outline)&&finite(v.minY)&&finite(v.maxY)&&v.maxY>v.minY)))throw Error('invalid volume collider outline/heights');
  return [...o.map(ring=>polygon([ring.map(p=>worldPoint(b,p))])),...c.map(p=>circle(worldPoint(b,p),p[2]))];
}
const signKinds=['navy_building_board','white_number_panel','white_guide_post','street_name_plate','campus_direction_arrow','bus_sbahn_sign','dorm_campus_board'];
function signShapes(s){
  if(!vec([s?.x,s?.z,s?.yaw,s?.width,s?.height,s?.totalHeight],6)||s.width<=0||s.height<=0||s.totalHeight<=0||!signKinds.includes(s.type)||!['posts','facade','overpass'].includes(s.mount)||(s.elevation!==undefined&&(!finite(s.elevation)||s.elevation<0))||(s.plates!==undefined&&(!Array.isArray(s.plates)||!s.plates.every(p=>finite(p?.yaw)))))throw Error('invalid sign pose, dimensions, mount or plate yaw');
  // Conservative board envelope from layout.ts face width and yaw; .12m covers rear posts/slab depth, not an exact post collider.
  const w=(s.type==='bus_sbahn_sign'?Math.max(.6,s.width):s.width)/2;
  const angles=[s.yaw,...(s.plates??[]).map(p=>s.yaw+p.yaw-s.plates[0].yaw)];
  return [...new Set(angles)].map(a=>{
    const d=[Math.cos(a)*w,-Math.sin(a)*w];
    return capsule([s.x-d[0],s.z-d[1]],[s.x+d[0],s.z+d[1]],.12);
  });
}
function furnitureShapes(f){
  if(!finite(f?.x)||!finite(f?.z)||!finite(f?.heading)||typeof f.kind!=='string')throw Error('invalid furniture pose or kind');
  return furnitureFootprintShapes(f).map(s=>capsule(s.a,s.b,s.r));
}
function terrainAccessor(root,read){
  const m=read('assets/world/campus/manifest.json');
  if(m.heightsPack?.file!=='heights.bin')throw Error('unexpected height pack path');
  const pack=fs.readFileSync(path.join(root,'assets/world/campus/heights.bin'));
  if(pack.length!==m.heightsPack.bytes||m.heightsPack.encoding!=='int16-le')throw Error('invalid height pack');
  const tiles=m.chunks;
  return p=>{
    const meta=tiles.find(c=>{const [x,,z]=c.worldPosition,t=c.terrain;return p[0]>=x&&p[0]<=x+(t.width-1)*t.spacing&&p[1]>=z&&p[1]<=z+(t.height-1)*t.spacing;});
    if(!meta)return null;
    const t=meta.terrain,[x,,z]=meta.worldPosition;
    if(t.encoding!=='int16-le'||t.width<2||t.height<2||!finite(t.spacing)||t.spacing<=0||!finite(t.scale)||!finite(t.offset)||!Number.isInteger(t.byteOffset)||t.byteOffset<0||t.byteOffset+t.width*t.height*2>pack.length)throw Error('invalid tile terrain metadata');
    const gx=(p[0]-x)/t.spacing,gz=(p[1]-z)/t.spacing;
    const i=Math.min(Math.floor(gx),t.width-2),j=Math.min(Math.floor(gz),t.height-2),fx=gx-i,fz=gz-j;
    const h=(dx,dz)=>pack.readInt16LE(t.byteOffset+2*((j+dz)*t.width+i+dx))*t.scale+t.offset;
    const nw=h(0,0),ne=h(1,0),sw=h(0,1),se=h(1,1);
    // Exact SW–NE triangulation from src/world3d/terrain.ts.
    return fx+fz<=1?nw+fx*(ne-nw)+fz*(sw-nw):se+(1-fx)*(sw-se)+(1-fz)*(ne-se);
  };
}
function terrainSamples(shapes,anchor){
  const points=[anchor];
  for(const s of shapes){
    if(s.rings)for(const ring of s.rings)for(const [a,b] of edges(ring)){
      const n=Math.max(1,Math.ceil(length(a,b)/2.5));
      for(let i=0;i<n;i++)points.push([a[0]+(b[0]-a[0])*i/n,a[1]+(b[1]-a[1])*i/n]);
    }else{
      const n=Math.max(1,Math.ceil(length(s.a,s.b)/2.5));
      for(let i=0;i<=n;i++){
        const p=[s.a[0]+(s.b[0]-s.a[0])*i/n,s.a[1]+(s.b[1]-s.a[1])*i/n];
        points.push(p,[p[0]+s.r,p[1]],[p[0]-s.r,p[1]],[p[0],p[1]+s.r],[p[0],p[1]-s.r]);
      }
    }
  }
  return points;
}
const obstacle=(key,shapes,reason='')=>({key,shapes,reason});
const anchor=(type,e)=>type==='building'?[e.worldPosition[0],e.worldPosition[2]]:[e.x,e.z];
const summary=items=>items.length?items.slice(0,10).join(', ')+(items.length>10?' … ('+items.length+' total)':''):'none';
export function checkPlacement({root,type,original,effective,buildings,signs,furniture}){
  const out=[], result=(check,status,detail)=>out.push({check,status,detail});
  const read=relative=>JSON.parse(fs.readFileSync(path.join(root,relative),'utf8'));
  const tryCheck=(name,fn)=>{try{fn();}catch(e){result(name,'not_checked','Evidence unavailable or unsupported: '+String(e.message??e));}};
  if(!['building','sign','furniture'].includes(type)||!original||!effective||!effective.id||original.id!==effective.id){result('geometry','fail','Expected original/effective entries of the same building, sign or furniture piece ID.');return out;}
  let world=null;
  if(type==='furniture'){
    if(typeof original.kind!=='string'||!Number.isFinite(KIND_TRIANGLES[original.kind]?.near)){result('geometry','fail','Unknown street furniture kind.');return out;}
    try{world=loadStreetFurnitureWorld(root);}catch{world=null;}
  }
  const make=type==='building'?buildingShapes:type==='sign'?signShapes:furnitureShapes;
  let before,after;
  try{before=make(original);after=make(effective);}catch(e){result('geometry','fail',String(e.message??e));return out;}
  result('geometry','pass',type==='building'?'Finite model transform, simple nondegenerate collider rings, positive circles, validated optional 3D surface/volume shape structure.':type==='sign'?'Finite sign pose, positive dimensions, supported mount/type and plate yaw; conservative board envelope.':'Finite furniture pose, heading and known kind; conservative plan footprint.');
  if(type==='furniture'&&effective.removed===true){
    result('removal','pass','Piece removed by override; the generator omits it from the asset.');
    // A removed piece has no pose, terrain contact or static-feature clearance left to screen.
    return out;
  }
  const a=anchor(type,original),b=anchor(type,effective),horizontal=length(a,b);
  const dy=type==='building'?effective.worldPosition[1]-original.worldPosition[1]:type==='sign'?(effective.elevation??0)-(original.elevation??0):effective.y-original.y;
  const move=Math.hypot(horizontal,dy);
  result('displacement',move>MAX_MOVE+EPS?'fail':'pass',move.toFixed(3)+'m anchor displacement (horizontal '+horizontal.toFixed(3)+'m, vertical '+dy.toFixed(3)+'m), maximum '+MAX_MOVE+'m.');
  if(type==='furniture'){
    if(!world)result('placement','not_checked','Furniture spatial rules unavailable (manifest/colliders/roads/station/heights).');
    else{
      const refusal=furniturePlacementRefusal(world,original.kind,effective.x,effective.z);
      result('placement',refusal?'fail':'pass',refusal?refusal:'Position satisfies the generator station, building-clearance, road-lane and terrain rules.');
    }
  }
  if(type==='building'){
    const d=effective.switchDistanceM,m=effective.switchDistanceMobileM,cap=switchCap(effective.id);
    const valid=finite(d)&&finite(m)&&d>0&&m>0&&m<d;
    result('switch_distance',!valid||d>cap?'fail':'pass','Desktop '+d+'m; mobile '+m+'m; '+('desktop cap '+cap+'m')+'; positive and mobile < desktop required.');
    const moved=JSON.stringify(original.worldPosition)!==JSON.stringify(effective.worldPosition)||original.rotationYRad!==effective.rotationYRad;
    const altered=JSON.stringify(original.colliders)!==JSON.stringify(effective.colliders)||JSON.stringify(original.hideLod2Ids)!==JSON.stringify(effective.hideLod2Ids)||JSON.stringify(original.trim)!==JSON.stringify(effective.trim);
    result('placement_dependencies',moved||altered?'fail':'pass',moved||altered?'Building transform/geometry migration refused: original measured LoD2/hide/trim, fixed ground masks and openings, terrain surfaces/volumes and budget poses are not automatically migrated. Preview only.':'Unchanged transform, collider geometry, hide/trim; fixed masks, openings and surfaces are retained byte-for-byte.');
    tryCheck('collider_source',()=>{
      if(!effective.colliderSource){result('collider_source','not_checked','Manual colliders; no generated source');return;}
      if(!/^experiments\/[A-Za-z0-9_/-]+\/glb\/[A-Za-z0-9_.-]+\.json$/.test(effective.colliderSource)||effective.colliderSource.split('/').includes('..')){result('collider_source','fail','Unsafe colliderSource');return;}
      const src=read(effective.colliderSource).ground;
      result('collider_source',JSON.stringify(src)===JSON.stringify(effective.colliders)?'pass':'fail','All source collider rings/circles/surfaces/volumes compared to manifest (Mensa bridge/terrace retained).');
    });
    tryCheck('lod2_registry',()=>{
      const manifest=read('assets/world/campus/manifest.json'),c=manifest.chunks.find(x=>x.id===effective.chunk);
      if(!c||!c.buildings||typeof c.buildings.file!=='string'||!/^chunks\/[A-Za-z0-9_-]+\/buildings\.json$/.test(c.buildings.file)){result('lod2_registry','fail','Invalid owner chunk or buildings file');return;}
      const ids=new Set(read('assets/world/campus/'+c.buildings.file).buildings.map(x=>x.id));
      result('lod2_registry',Array.isArray(effective.hideLod2Ids)&&effective.hideLod2Ids.length&&effective.hideLod2Ids.every(id=>ids.has(id))?'pass':'fail','All hide IDs belong to the owner chunk.');
    });
    const surfaces=effective.colliders.surfaces?.length??0,volumes=effective.colliders.volumes?.length??0;
    if(surfaces||volumes||effective.id==='mensa')result('vertical_geometry','not_checked',surfaces+' surface triangles, '+volumes+' volumes; Mensa under-bridge clearance and terrace elevation require existing geometry/collider alignment tests; 2D screen does not certify 3D surfaces.');
  }else if(type==='sign') result('switch_distance','not_checked','Not a per-sign field in current asset schema.');
  // Furniture has no switch distance, building placement dependencies, collider source, LoD2 registry or 3D surface/volume geometry; those building/sign-only checks do not apply.
  tryCheck('terrain',()=>{
    if(type==='furniture'){
      if(!world)throw Error('DGM spatial rules unavailable; cannot evaluate furniture terrain height');
      const terrain=world.heightAt(effective.x,effective.z);
      if(terrain===null||!Number.isFinite(terrain)){result('terrain','fail','Position is outside DGM terrain coverage.');return;}
      const expected=round2(terrain),delta=Math.abs(effective.y-expected);
      result('terrain',delta>0.011?'fail':'pass','Asset y '+effective.y.toFixed(2)+' m versus DGM height '+expected.toFixed(2)+' m (delta '+delta.toFixed(3)+' m).');
      return;
    }
    const h=terrainAccessor(root,read),oldPts=terrainSamples(before,a),newPts=terrainSamples(after,b);
    const oldY=oldPts.map(h),newY=newPts.map(h);
    if(newY.some(y=>y===null)){result('terrain','fail','Effective anchor or footprint edge sample lies outside manifest DGM coverage.');return;}
    if(type==='sign'){
      result('terrain',effective.mount==='posts'?'pass':'not_checked',effective.mount==='posts'?'DGM anchor '+newY[0].toFixed(2)+'m and footprint sampled; signsLayer.ts seats post bases automatically.':'DGM anchor sampled, but facade/overpass actual mounting surface and clearance not established.');return;
    }
    if(oldY.some(y=>y===null)||oldY.length!==newY.length||JSON.stringify(original.colliders)!==JSON.stringify(effective.colliders)){result('terrain','not_checked','Cannot compare corresponding baseline contact samples (coverage or collider layout changed).');return;}
    const deltas=newY.map((y,i)=>dy-(y-oldY[i]));
    const min=Math.min(...deltas),max=Math.max(...deltas);
    result('terrain',min< -MAX_GROUND_CHANGE-EPS||max>MAX_GROUND_CHANGE+EPS?'fail':'pass','Relative to baseline, '+min.toFixed(3)+'..'+max.toFixed(3)+'m change in model Y minus DGM Y over '+deltas.length+' samples; positive=float risk, negative=buried risk; threshold ±'+MAX_GROUND_CHANGE+'m. Absolute mesh-ground contact not certified.');
  });
  const special=type==='sign'&&effective.mount!=='posts';
  const beforeBound=before.map(bounds),afterBound=after.map(bounds);
  function screen(name,features,description,oldFeatures=features){
    const old=new Map(),now=new Map();
    function scan(shapes,bs,target,list){
      for(const f of list){
        let min=Infinity;
        for(const obs of f.shapes){
          const box=bounds(obs);
          for(let i=0;i<shapes.length;i++)if(overlaps(bs[i],box))min=Math.min(min,clearance(shapes[i],obs));
        }
        if(min<=CONTACT)target.set(f.key,{min,reason:f.reason});
      }
    }
    if(type!=='sign'||original.mount===effective.mount)scan(before,beforeBound,old,oldFeatures);
    scan(after,afterBound,now,features);
    const fresh=[],existing=[],uncertain=[];
    for(const [key,hit] of now){
      const prev=old.get(key);
      if(hit.reason||special)uncertain.push(key+' ('+(hit.reason||'facade/overpass vertical clearance unknown')+')');
      else if(!prev||prev.reason||hit.min<prev.min-WORSEN)fresh.push(key+(!prev||prev.reason?' (new or previously unresolved)':' (clearance worsened '+(prev.min-hit.min).toFixed(2)+'m)'));
      else existing.push(key);
    }
    const resolved=[...old.keys()].filter(k=>!now.has(k));
    result(name,fresh.length?'fail':existing.length||uncertain.length?'not_checked':'pass',description+'; new/worsened: '+summary(fresh)+'; baseline contacts retained (not validated intentional or unchanged penetration): '+summary(existing)+'; unresolved: '+summary(uncertain)+'; removed: '+summary(resolved)+'.');
  }
  tryCheck('roads',()=>{
    const d=read('assets/world/roads.json'),f=[];
    if(!Array.isArray(d.roads)||!Array.isArray(d.parkingAreas))throw Error('roads/parking data missing');
    d.roads.forEach((r,i)=>{
      if(!finite(r.halfWidth)||r.halfWidth<=0)throw Error('invalid road width');
      segments(r.points,r.closed).forEach(([a,b],j)=>f.push(obstacle('road:'+i+':'+j+' '+(r.name??r.surface),[capsule(a,b,r.halfWidth)])));
    });
    d.parkingAreas.forEach((r,i)=>f.push(obstacle('parking:'+i,[polygon([unpackRing(r)])])));
    screen('roads',f,'Committed road half-width swept centerlines and parking footprints (plan projection, not exact rendered junction or bridge heights)');
  });
  tryCheck('lod2',()=>{
    const d=read('assets/world/colliders.json'),f=[];
    const hidden=new Set(type==='building'?effective.hideLod2Ids??[]:[]);
    if(type==='building'&&JSON.stringify(original.hideLod2Ids)!==JSON.stringify(effective.hideLod2Ids))throw Error('hideLod2Ids changed; placement-only comparison is not applicable');
    if(!Array.isArray(d.footprints)||!Array.isArray(d.segments)||!Array.isArray(d.ids))throw Error('LoD2 colliders missing');
    d.footprints.forEach(([i,r,c],j)=>{
      const id=d.ids[i];if(!id)throw Error('unknown LoD2 ID');if(hidden.has(id))return;
      f.push(obstacle('footprint:'+id+':'+j,[polygon(r.map(unpackRing))],c===undefined?'':'covered-passage footprint needs height/corridor review'));
    });
    d.segments.forEach(([i,closed,...flat],j)=>{
      const id=d.ids[i];if(!id)throw Error('unknown LoD2 ID');if(hidden.has(id))return;
      if(flat.length<4||flat.length%2||!flat.every(finite))throw Error('invalid LoD2 polyline');
      const p=Array.from({length:flat.length/2},(_,i)=>flat.slice(i*2,i*2+2));
      f.push(obstacle('wall:'+id+':'+j,segments(p,closed===1).map(([a,b])=>capsule(a,b))));
    });
    screen('lod2',f,'Committed LoD2 footprint rings/holes and actual cut wall segments; own hideLod2Ids excluded; other LoD2 fallback remains a possible state');
  });
  tryCheck('replacements',()=>{
    if(!Array.isArray(buildings))throw Error('effective building entries missing');
    const features=entries=>entries.filter(v=>type!=='building'||v.id!==effective.id).map(v=>obstacle(v.id,buildingShapes(v)));
    screen('replacements',features(buildings),'Other effective replacement collision outlines and circles',features(read('assets/world/buildings/buildings.json').buildings));
  });
  tryCheck('signs',()=>{
    if(!Array.isArray(signs))throw Error('effective sign entries missing');
    const features=entries=>entries.filter(v=>type!=='sign'||v.id!==effective.id).map(v=>obstacle(v.id,signShapes(v),v.mount==='posts'?'':'other sign facade/overpass vertical clearance unknown'));
    screen('signs',features(signs),'Other effective signs, conservative board/post envelope (visual only; signs have no runtime collider)',features(read('assets/world/signs/signs.json').signs));
  });
  if(type==='furniture')tryCheck('furniture',()=>{
    if(!Array.isArray(furniture))throw Error('effective furniture entries missing');
    const features=entries=>entries.filter(v=>v.id!==effective.id&&v.removed!==true).map(v=>obstacle(v.id,furnitureShapes(v)));
    const baseline=Object.values(read('assets/world/street-furniture.json').zones).flat().map(v=>({...v,id:furniturePieceId(v)}));
    screen('furniture',features(furniture),'Other effective street furniture pieces, conservative plan footprints',features(baseline));
  });
  tryCheck('vegetation',()=>{
    const v=read('assets/world/vegetation.json'),f=[];
    if(v.schema!=='campus-vegetation/0.2'||!v.chunks)throw Error('unsupported vegetation');
    for(const [chunk,rows] of Object.entries(v.chunks))rows.forEach((r,i)=>{
      if(!vec(r.slice(0,4),4)||r[2]<=0)throw Error('invalid tree radius');
      const [x,z,radiusCm]=r;f.push(obstacle('tree:'+chunk+':'+i,[circle([x,z],radiusCm/100)]));
    });
    screen('vegetation',f,'Committed tree trunk circles, not canopy geometry');
  });
  tryCheck('props_station',()=>{
    const d=read('assets/world/roads.json'),s=read('assets/world/station/station.json'),m=read('src/data/campus-map.json'),r=read('assets/world/campus/route.json'),f=[];
    const barrier=(key,x,z,nx,nz,width)=>{
      const len=Math.hypot(nx,nz);
      if(!vec([x,z,nx,nz,width],5)||len<=0||width<=0)throw Error('invalid barrier');
      const dx=-nz/len*width/2,dz=nx/len*width/2;
      return obstacle(key,[capsule([x-dx,z-dz],[x+dx,z+dz])]);
    };
    d.edgeBarriers.forEach((v,i)=>f.push(barrier('edge-barrier:'+i,v.x,v.z,v.nx,v.nz,v.width)));
    const [a,b,c]=r.gameToWorld.worldX,[d0,e,g]=r.gameToWorld.worldZ;
    for(const v of m.branchClosures.filter(v=>v.kind==='gate')){
      const [x,z]=v.position,[nx,nz]=v.normal;
      f.push(barrier('gate:'+v.id,a*x+b*z+c,d0*x+e*z+g,a*nx+b*nz,d0*nx+e*nz,v.width));
    }
    s.colliders.forEach((c,i)=>{
      if(c.length===5&&c.slice(1).every(finite))f.push(obstacle('station:'+c[0]+':'+i,[capsule(c.slice(1,3),c.slice(3,5))]));
      else if(c.length===4&&c.slice(1).every(finite)&&c[3]>0)f.push(obstacle('station:'+c[0]+':'+i,[circle(c.slice(1,3),c[3])]));
      else throw Error('invalid station collider');
    });
    s.footprints.forEach((v,i)=>f.push(obstacle('station-footprint:'+v.id+':'+i,[polygon([unpackRing(v.ring)])])));
    screen('props_station',f,'Committed physical gate, edge-barrier and station colliders/footprints');
  });
  result('vertical_clearance','not_checked','No exact mesh-surface/underside/canopy clearance, passage height or façade attachment verification; use scene review. Planar overlaps may be intentional but are not silently deemed safe.');
  return out;
}
