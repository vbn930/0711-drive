/** Read-only conservative placement screening against the committed world.
 * No generated assets, mesh regeneration, or network access. Metres, x east/z south.
 * A clear 2D screen is not proof of final mesh/canopy/vertical clearance.
 */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {loadGameTerrain} from '../world/game-terrain.mjs';
import {parseChunkBuildings} from '../../src/world3d/chunkBuildingsCodec.ts';
const EPS=1e-8, CONTACT=.01, WORSEN=.05, MAX_MOVE=2, MAX_GROUND_CHANGE=.30;
import {switchCap} from './adapters.mjs';
import {checkDetailedWall,checkSignWinding} from './detailed-wall.mjs';
import {KIND_TRIANGLES, furnitureFootprintShapes, furnitureHeight, furnitureOutlineShapes, furniturePieceId, furniturePlacementRefusal, isSameMastPair, loadStreetFurnitureWorld, round2} from '../build-street-furniture.mjs';
import {knownContact, readKnownContacts} from '../street-furniture-known-contacts.mjs';
import {lowestOverhead} from '../street-furniture-overhead.mjs';
import {groundContactCheck, wallColliderCheck, passageCheck, sceneSegments} from '../../tools/building-kit/lib/scene.mjs';
import {loadBuildingConfig, loadBuildingModels, loadLod2Footprints} from './building-evidence.mjs';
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
const signKinds=['navy_building_board','white_number_panel','white_guide_post','street_name_plate','campus_direction_arrow','bus_sbahn_sign','dorm_campus_board','parody_mesh'];
function signShapes(s){
  if(!vec([s?.x,s?.z,s?.yaw,s?.width,s?.height,s?.totalHeight],6)||s.width<=0||s.height<=0||s.totalHeight<=0||!signKinds.includes(s.type)||!['posts','facade','overpass'].includes(s.mount)||(s.elevation!==undefined&&(!finite(s.elevation)||s.elevation<0))||(s.plates!==undefined&&(!Array.isArray(s.plates)||!s.plates.every(p=>finite(p?.yaw)))))throw Error('invalid sign pose, dimensions, mount or plate yaw');
  if(s.type==='parody_mesh'){
    const p=s.parody;
    if(!p||!p.near||!Array.isArray(p.near.position)||!p.near.position.every(finite))throw Error('invalid parody geometry');
    if(s.mount==='posts'){
      const f=p.footprint;
      if(!Array.isArray(f)||!validRing(f))throw Error('invalid exact parody solid footprint');
      const c=Math.cos(s.yaw),sn=Math.sin(s.yaw);
      return [polygon([f.map(([x,z])=>[s.x+c*x+sn*z,s.z-sn*x+c*z])])];
    }
    return [];
  }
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
function terrainAccessor(root){
  const {heightAt}=loadGameTerrain(root);
  return p=>heightAt(p[0],p[1]);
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
const WALL_GAP_MAX=.15, WALL_LINE_TOL=.05, PASSAGE_MIN_Y=4.5;
function flatRing3(ring){
  if(!Array.isArray(ring)||ring.length<9||ring.length%3)throw Error('invalid wall ring');
  const pts=[];
  for(let i=0;i<ring.length;i+=3){const p=[ring[i],ring[i+1],ring[i+2]];if(!p.every(finite))throw Error('invalid wall point');pts.push(p);}
  return pts;
}
function inWallFace(poly,u,y){
  let inside=false;
  for(let i=0,j=poly.length-1;i<poly.length;j=i++){
    const [ui,yi]=poly[i],[uj,yj]=poly[j];
    if(pointSeg([u,y],[ui,yi],[uj,yj])<=1e-6)return true;
    if((yi>y)!==(yj>y)&&u<(uj-ui)*(y-yi)/(yj-yi)+ui)inside=!inside;
  }
  return inside;
}
function wallFacesNear(root,read,x,z){
  const manifest=read('assets/world/campus/manifest.json');
  if(!Array.isArray(manifest?.chunks))throw Error('campus manifest chunks missing');
  if(!finite(manifest.chunkSize)||manifest.chunkSize<=0)throw Error('campus manifest chunkSize missing');
  const size=manifest.chunkSize;
  const tiles=manifest.chunks.filter(c=>{
    if(!c||!c.buildings||!(c.buildings.count>0)||!vec(c.worldPosition,3))return false;
    const dx=Math.max(c.worldPosition[0]-x,0,x-(c.worldPosition[0]+size));
    const dz=Math.max(c.worldPosition[2]-z,0,z-(c.worldPosition[2]+size));
    return dx<=2&&dz<=2;
  });
  if(!tiles.length)throw Error('wall data unavailable near sign');
  const faces=[];let buildingsRead=0;
  for(const c of tiles){
    const file=c.buildings.file;
    if(typeof file!=='string'||!/^chunks\/[A-Za-z0-9_-]+\/buildings\.json$/.test(file)||file.split('/').includes('..'))throw Error('invalid chunk buildings path');
    const data=parseChunkBuildings(fs.readFileSync(path.join(root,'assets/world/campus',file),'utf8'));
    if(!Array.isArray(data?.buildings))throw Error('invalid chunk buildings data');
    const [ox,oy=0,oz]=c.worldPosition;
    for(const b of data.buildings){
      buildingsRead++;
      if(!b||typeof b.id!=='string'||!Array.isArray(b.surfaces))throw Error('invalid building wall data');
      const grounds=[],facesHere=[];
      for(const s of b.surfaces){
        if(s?.kind!=='ground'||!Array.isArray(s.rings))continue;
        for(const ring of s.rings){
          if(!Array.isArray(ring)||ring.length<9||ring.length%3)continue;
          const pts=[];
          for(let i=0;i+2<ring.length;i+=3){const px=ring[i],pz=ring[i+2];if(!finite(px)||!finite(pz))throw Error('invalid ground ring');pts.push([ox+px,oz+pz]);}
          if(validRing(pts))grounds.push(pts);
        }
      }
      for(const s of b.surfaces){
        if(s?.kind!=='wall'||!Array.isArray(s.rings))continue;
        for(const ring of s.rings){
          const pts=flatRing3(ring).map(([px,py,pz])=>[ox+px,oy+py,oz+pz]);
          if(pts.length<3)continue;
          let a=pts[0],bb=pts[0],best=0;
          for(let i=0;i<pts.length;i++)for(let k=i+1;k<pts.length;k++){
            const d=Math.hypot(pts[i][0]-pts[k][0],pts[i][2]-pts[k][2]);
            if(d>best){best=d;a=pts[i];bb=pts[k];}
          }
          if(best<1e-4)continue;
          const tx=(bb[0]-a[0])/best,tz=(bb[2]-a[2])/best;
          if(pts.some(p=>Math.abs((p[0]-a[0])*tz-(p[2]-a[2])*tx)>WALL_LINE_TOL))continue;
          let nx=-tz,nz=tx;
          const mx=pts.reduce((sum,p)=>sum+p[0],0)/pts.length,mz=pts.reduce((sum,p)=>sum+p[2],0)/pts.length;
          const inside=(px,pz)=>grounds.some(g=>inRing([px,pz],g));
          if(grounds.length){
            if(inside(mx+nx*.3,mz+nz*.3)){nx=-nx;nz=-nz;}
            else if(inside(mx-nx*.3,mz-nz*.3)){}
            else if(grounds.length&&grounds[0].length){
              const ring=grounds[0];const cx=ring.reduce((sum,p)=>sum+p[0],0)/ring.length,cz=ring.reduce((sum,p)=>sum+p[1],0)/ring.length;
              if((cx-mx)*nx+(cz-mz)*nz>0){nx=-nx;nz=-nz;}
            }
          }else{
            const all=[];for(const s2 of b.surfaces)if(s2?.kind==='wall'&&Array.isArray(s2.rings))for(const r2 of s2.rings){try{for(const p of flatRing3(r2))all.push([ox+p[0],oz+p[2]]);}catch(e){}}
            if(!all.length)throw Error('wall orientation data missing');
            const cx=all.reduce((sum,p)=>sum+p[0],0)/all.length,cz=all.reduce((sum,p)=>sum+p[1],0)/all.length;
            if(Math.hypot(cx-mx,cz-mz)<1e-3)throw Error('wall orientation data missing');
            if((cx-mx)*nx+(cz-mz)*nz>0){nx=-nx;nz=-nz;}
          }
          facesHere.push({buildingId:b.id,ox:a[0],oz:a[2],nx,nz,tx,tz,poly:pts.map(p=>[(p[0]-a[0])*tx+(p[2]-a[2])*tz,p[1]])});
        }
      }
      faces.push(...facesHere);
    }
  }
  if(!buildingsRead)throw Error('wall data unavailable near sign');
  return faces;
}
function checkFacadeWall(root,read,s,buildings,original){
  const pinnedLod2=s.type==='parody_mesh'&&(s.parody?.lod2HostId!==undefined||original.parody?.lod2HostId!==undefined);
  if(pinnedLod2&&(!s.parody?.lod2HostId||s.parody.lod2HostId!==original.parody?.lod2HostId||s.parody.hostBuildingId!==undefined||s.parody.maxWallGapM!==original.parody?.maxWallGapM||!finite(s.parody.maxWallGapM)||s.parody.maxWallGapM<=0||s.parody.maxWallGapM>WALL_GAP_MAX||buildings?.some(b=>b.hideLod2Ids?.includes(s.parody.lod2HostId))))return {status:'fail',detail:'LoD2 facade sign has no unchanged, non-replaced certified host and gap limit.'};
  if(!pinnedLod2&&s.type==='parody_mesh'&&(s.parody?.hostBuildingId!==undefined||s.parody?.maxWallGapM!==undefined||original.parody?.hostBuildingId!==undefined||original.parody?.maxWallGapM!==undefined)){
    // The limit is certified with the original placement, not adjustable by a
    // placement proposal. Never fall back to a LoD2 wall for a detailed sign.
    if(!s.parody?.hostBuildingId||s.parody.maxWallGapM!==original.parody?.maxWallGapM)return {status:'fail',detail:'Detailed facade sign has no host or changed its certified wall gap limit.'};
    const host=buildings?.find(b=>b.id===s.parody.hostBuildingId),detail=checkDetailedWall(root,s,host,WALL_GAP_MAX);
    if(detail.status!=='pass')return detail;
    const h=terrainAccessor(root),groundY=h([s.x,s.z]);
    if(groundY===null||detail.yMin<=groundY+1e-4)return {status:'fail',detail:'Detailed sign lower edge not above actual terrain.'};
    const corridors=read('assets/world/colliders.json').corridors;
    if(!Array.isArray(corridors))throw Error('passage data unavailable');
    const c=Math.cos(s.yaw),sn=Math.sin(s.yaw);
    for(const corridor of corridors.filter(c=>host.hideLod2Ids?.includes(c.buildingId))){
      if(!(finite(corridor.halfWidthM)&&corridor.halfWidthM>0)||!Array.isArray(corridor.centerline)||corridor.centerline.length<2||!corridor.centerline.every(p=>vec(p,2)))throw Error('invalid passage data');
      const a=[s.x+c*detail.rect.x0+sn*detail.backZ,s.z-sn*detail.rect.x0+c*detail.backZ], b=[s.x+c*detail.rect.x1+sn*detail.backZ,s.z-sn*detail.rect.x1+c*detail.backZ];
      if(detail.yMin-groundY<PASSAGE_MIN_Y-1e-6&&segments(corridor.centerline).some(([p,q])=>segDist(a,b,p,q)<=corridor.halfWidthM+1e-6))return {status:'fail',detail:'Detailed sign over corridor below passage minimum.'};
    }
    return {...detail,detail:detail.detail+' Lower edge '+detail.yMin.toFixed(3)+' m above local grade '+groundY.toFixed(3)+' m; passage screen clear.'};
  }
  const faces=wallFacesNear(root,read,s.x,s.z).filter(f=>!pinnedLod2||f.buildingId===s.parody.lod2HostId);
  const maxGap=pinnedLod2?s.parody.maxWallGapM:WALL_GAP_MAX;
  let backZ,yMin=null,yMax=null;
  if(s.type==='parody_mesh'){
    const pos=s.parody?.near?.position;
    if(!Array.isArray(pos)||!pos.length||pos.length%3||!pos.every(finite))throw Error('parody wall geometry missing');
    let minZ=Infinity,minY=Infinity,maxY=-Infinity;
    for(let i=0;i<pos.length;i+=3){minZ=Math.min(minZ,pos[i+2]);minY=Math.min(minY,pos[i+1]);maxY=Math.max(maxY,pos[i+1]);}
    if(![minZ,minY,maxY,s.parody.baseY].every(finite))throw Error('parody wall geometry invalid');
    backZ=minZ;yMin=s.parody.baseY+minY;yMax=s.parody.baseY+maxY;
    if(pinnedLod2){
      try{checkSignWinding(s.parody.near,backZ);}catch(e){return {status:'fail',detail:String(e.message??e)};}
      if(pos.some((v,i)=>i%3===0&&Math.abs(v)>s.width/2+1e-6))return {status:'fail',detail:'LoD2 sign geometry exceeds its certified width.'};
    }
  }else{
    backZ=-.015;
    yMin=null;yMax=null;
  }
  const h=terrainAccessor(root),groundY=h([s.x,s.z]);
  if(groundY===null)throw Error('terrain height unavailable for wall sign lower edge');
  if(yMin===null){const elev=s.elevation??3;yMin=groundY+elev;yMax=yMin+s.height;}
  if(!faces.length)return {status:'fail',detail:'No vertical wall face was found behind the sign.'};
  const c=Math.cos(s.yaw),sn=Math.sin(s.yaw),rx=c,rz=-sn;
  const nW=Math.max(9,Math.ceil(s.width/.25)+1);
  const ys=[yMin+1e-4,(yMin+yMax)/2,yMax-1e-4].filter((y,i,a)=>a.indexOf(y)===i);
  const matched=new Set();let gmin=Infinity,gmax=-Infinity,failure=null;
  const planX=lx=>s.x+c*lx+sn*backZ,planZ=lx=>s.z-sn*lx+c*backZ;
  if(pinnedLod2){
    const support=faces.find(f=>{
      // Convex wall polygon and linear projection imply that corner coverage
      // certifies every point of the backing rectangle.
      const turns=f.poly.map((p,i)=>{const a=f.poly[(i+1)%f.poly.length],b=f.poly[(i+2)%f.poly.length];return (a[0]-p[0])*(b[1]-a[1])-(a[1]-p[1])*(b[0]-a[0]);});
      if(!turns.some(t=>Math.abs(t)>1e-8)||!(turns.every(t=>t>=-1e-8)||turns.every(t=>t<=1e-8))||sn*f.nx+c*f.nz<=.5)return false;
      return [-s.width/2,s.width/2].every(lx=>[yMin,yMax].every(y=>{
        const px=planX(lx),pz=planZ(lx),u=(px-f.ox)*f.tx+(pz-f.oz)*f.tz,gap=(px-f.ox)*f.nx+(pz-f.oz)*f.nz;
        return inWallFace(f.poly,u,y)&&gap>=-1e-6&&gap<=maxGap+1e-6;
      }));
    });
    if(!support)return {status:'fail',detail:'Certified LoD2 host does not support the entire sign rectangle within '+maxGap+' m.'};
    faces.splice(0,faces.length,support);
  }
  for(let i=0;i<nW&&!failure;i++){
    const lx=-s.width/2+s.width*i/(nW-1),px=planX(lx),pz=planZ(lx);
    for(const y of ys){
      let hit=null,best=null,wrong=null;
      for(const f of faces){
        const u=(px-f.ox)*f.tx+(pz-f.oz)*f.tz;
        if(!inWallFace(f.poly,u,y))continue;
        const gap=(px-f.ox)*f.nx+(pz-f.oz)*f.nz,facing=sn*f.nx+c*f.nz;
        if(facing<=.5){if(Math.abs(gap)<=1&&(!wrong||Math.abs(gap)<Math.abs(wrong.gap)))wrong={gap};continue;}
        if(!best||Math.abs(gap)<Math.abs(best.gap))best={f,gap};
      }
      if(best&&best.gap>=-1e-6&&best.gap<=maxGap+1e-6)hit=best;
      if(!hit){
        failure=best?(best.gap<-1e-6?'Sign back is inside the wall (gap '+best.gap.toFixed(3)+' m)':'Sign back gap '+best.gap.toFixed(3)+' m exceeds '+maxGap+' m'):wrong?'Sign back faces the wall from the wrong side':'Wall does not cover the whole sign width and height';
        break;
      }
      matched.add(hit.f.buildingId);gmin=Math.min(gmin,hit.gap);gmax=Math.max(gmax,hit.gap);
    }
  }
  if(failure)return {status:'fail',detail:failure+' at '+s.width+' m width.'};
  if(yMin<=groundY+1e-4)return {status:'fail',detail:'Sign lower edge '+yMin.toFixed(3)+' m is not above ground '+groundY.toFixed(3)+' m.'};
  const col=read('assets/world/colliders.json');
  if(!Array.isArray(col?.corridors))throw Error('passage data unavailable');
  for(const corridor of col.corridors){
    if(!corridor||!matched.has(corridor.buildingId))continue;
    if(!(finite(corridor.halfWidthM)&&corridor.halfWidthM>0)||!Array.isArray(corridor.centerline)||corridor.centerline.length<2||!corridor.centerline.every(p=>vec(p,2)))throw Error('invalid passage data');
    let over=false;
    for(let i=0;i<nW&&!over;i++){
      const lx=-s.width/2+s.width*i/(nW-1),p=[planX(lx),planZ(lx)];
      for(let k=1;k<corridor.centerline.length;k++)if(pointSeg(p,corridor.centerline[k-1],corridor.centerline[k])<=corridor.halfWidthM+1e-6){over=true;break;}
    }
    if(over&&yMin-groundY<PASSAGE_MIN_Y-1e-6)return {status:'fail',detail:'Sign is in front of passage '+corridor.buildingId+' below '+PASSAGE_MIN_Y+' m above ground (lower edge '+(yMin-groundY).toFixed(3)+' m).'};
  }
  return {status:'pass',detail:'Wall contact gap '+gmin.toFixed(3)+'..'+gmax.toFixed(3)+' m along width; lower edge '+yMin.toFixed(3)+' m above ground '+groundY.toFixed(3)+' m; no passage conflict below '+PASSAGE_MIN_Y+' m.'};
}
function clearanceSamplePoints(shapes,anchor){
  const points=[anchor];
  for(const shape of shapes){
    if(shape.rings){
      for(const ring of shape.rings)for(const [a,b] of edges(ring)){
        const n=Math.max(1,Math.ceil(length(a,b)/0.5));
        for(let i=0;i<=n;i++)points.push([a[0]+(b[0]-a[0])*i/n,a[1]+(b[1]-a[1])*i/n]);
      }
    }else{
      const len=length(shape.a,shape.b),n=Math.max(1,Math.ceil(len/0.25));
      if(len<1e-6){
        for(let k=0;k<16;k++){const a=k*Math.PI/8;points.push([shape.a[0]+Math.cos(a)*shape.r,shape.a[1]+Math.sin(a)*shape.r]);}
      }else{
        for(let i=0;i<=n;i++){
          const p=[shape.a[0]+(shape.b[0]-shape.a[0])*i/n,shape.a[1]+(shape.b[1]-shape.a[1])*i/n];
          points.push(p,[p[0]+shape.r,p[1]],[p[0]-shape.r,p[1]],[p[0],p[1]+shape.r],[p[0],p[1]-shape.r]);
        }
      }
    }
  }
  return points;
}
function shapeDepthSamples(shape){
  const points=[];
  if(shape.rings){
    for(const ring of shape.rings)for(const [a,b] of edges(ring)){
      const n=Math.max(1,Math.ceil(length(a,b)/0.1));
      for(let i=0;i<=n;i++)points.push([a[0]+(b[0]-a[0])*i/n,a[1]+(b[1]-a[1])*i/n]);
    }
    return points;
  }
  const len=length(shape.a,shape.b),n=Math.max(1,Math.ceil(len/0.05));
  for(let i=0;i<=n;i++){
    const p=[shape.a[0]+(shape.b[0]-shape.a[0])*i/n,shape.a[1]+(shape.b[1]-shape.a[1])*i/n];
    if(shape.r<=0){points.push(p);continue;}
    for(let k=0;k<64;k++){
      const a=k*Math.PI/32;
      points.push([p[0]+Math.cos(a)*shape.r,p[1]+Math.sin(a)*shape.r]);
    }
  }
  return points;
}
function polygonInsideDepth(p,rings){
  if(!inPoly(p,rings))return 0;
  let best=Infinity;
  for(const ring of rings)for(const [a,b] of edges(ring))best=Math.min(best,pointSeg(p,a,b));
  return best;
}
function drivablePenetration(shape,obs){
  let depth=0;
  if(obs.rings){
    for(const p of shapeDepthSamples(shape))depth=Math.max(depth,polygonInsideDepth(p,obs.rings));
  }else{
    for(const p of shapeDepthSamples(shape))depth=Math.max(depth,obs.r-pointSeg(p,obs.a,obs.b));
  }
  return depth;
}
function pieceTopHeight(type,original,effective){
  if(type==='furniture')return furnitureHeight(original.kind);
  if(type==='sign'){
    if(effective.mount==='posts'){
      if(!finite(effective.totalHeight))throw Error('sign totalHeight missing');
      return effective.totalHeight;
    }
    if(!finite(effective.height))throw Error('sign height missing');
    const elevation=effective.elevation??3;
    if(!finite(elevation))throw Error('sign elevation missing');
    return elevation+effective.height;
  }
  if(type==='building'){
    if(!finite(effective.roofMinY))throw Error('building roofMinY missing');
    return effective.roofMinY;
  }
  throw Error('unsupported type for vertical clearance');
}
function buildingLocalFootprintSamples(b){
  const pts=[[0,0]];
  for(const ring of b.colliders.outlines){
    let cx=0,cz=0;
    for(let i=0;i<ring.length;i++){
      const p=ring[i],q=ring[(i+1)%ring.length];
      pts.push(p,[(p[0]+q[0])/2,(p[1]+q[1])/2]);
      cx+=p[0];cz+=p[1];
    }
    pts.push([cx/ring.length,cz/ring.length]);
  }
  for(const [x,z,r] of b.colliders.circles)pts.push([x,z],[x+r,z],[x-r,z],[x,z+r],[x,z-r]);
  return pts;
}

function groundMaskCheck(root,read,original,effective){
  const data=read('assets/world/buildings/buildings.json');
  if(!data||!Array.isArray(data.ground)||!Array.isArray(data.files))throw Error('building ground/mask manifest missing');
  const grounds=data.ground.filter(g=>g&&g.chunk===effective.chunk);
  if(!grounds.length)return {status:'pass',detail:`No made-ground area/mask is authored for chunk ${effective.chunk}; DGM ground contact governs the moved footprint.`};
  const masks=new Set();
  for(const g of grounds){
    if(typeof g.mask!=='string'||!/^ground\/[A-Za-z0-9_.-]+\.png$/.test(g.mask)||!Array.isArray(g.area)||g.area.length<3||!g.area.every(p=>vec(p,2))||!Array.isArray(g.zones)||!g.zones.every(z=>z&&Array.isArray(z.polygon)&&z.polygon.length>=3&&z.polygon.every(p=>vec(p,2)))||typeof g.base!=='string')
      throw Error(`made-ground data/mask for chunk ${effective.chunk} is invalid`);
    const rel=`assets/world/buildings/${g.mask}`;
    let stat;try{stat=fs.lstatSync(path.join(root,rel));}catch(error){throw Error(`ground mask unavailable (${rel}): ${String(error.message??error)}`);}
    if(stat.isSymbolicLink()||!stat.isFile())throw Error(`ground mask is not a regular file: ${rel}`);
    const bytes=fs.readFileSync(path.join(root,rel));
    if(bytes.length<8||bytes[0]!==0x89||bytes.toString('latin1',1,4)!=='PNG')throw Error(`ground mask ${rel} is not a PNG`);
    const manifest=data.files.find(f=>f&&f.file===g.mask);
    if(!manifest||manifest.bytes!==bytes.length||manifest.sha256!==createHash('sha256').update(bytes).digest('hex'))
      throw Error(`ground mask ${g.mask} does not match buildings.json.files evidence`);
    masks.add(g.mask);
  }
  const at=(b,p)=>{
    const q=worldPoint(b,p);
    for(const g of grounds){
      if(!inRing(q,g.area))continue;
      let material=g.base;
      for(const z of g.zones)if(inRing(q,z.polygon))material=z.material+(z.lot?':lot':'');
      return {mask:g.mask,material};
    }
    return null;
  };
  const samples=buildingLocalFootprintSamples(effective);
  for(const p of samples){
    const oldAt=at(original,p),newAt=at(effective,p);
    if(!oldAt&&!newAt)continue;
    if(!oldAt||!newAt)return {status:'fail',detail:`Footprint sample at local ${p[0].toFixed(2)}, ${p[1].toFixed(2)} changes made-ground coverage (${oldAt?oldAt.material:'outside area'} -> ${newAt?newAt.material:'outside area'}); update buildings.json ground area/zones and regenerate the mask before moving.`};
    if(oldAt.mask!==newAt.mask||oldAt.material!==newAt.material)
      return {status:'fail',detail:`Footprint sample at local ${p[0].toFixed(2)}, ${p[1].toFixed(2)} changes made-ground material ${oldAt.material} -> ${newAt.material} on ${oldAt.mask}; update buildings.json ground zones and regenerate the mask before moving.`};
  }
  return {status:'pass',detail:`All ${samples.length} footprint samples retain their authored made-ground area/material zones on ${[...masks].join(', ')}; mask bytes match buildings.json.files.`};
}

function sourceLod2Check(read,original,effective){
  const d=read('assets/world/colliders.json');
  if(!Array.isArray(d.footprints)||!Array.isArray(d.ids)||!Array.isArray(d.segments))throw Error('LoD2 colliders missing');
  if(!Array.isArray(effective.hideLod2Ids)||!effective.hideLod2Ids.length)throw Error('hidden source LoD2 IDs missing');
  const samples=buildingLocalFootprintSamples(effective);
  for(const id of effective.hideLod2Ids){
    const index=d.ids.indexOf(id);
    if(index<0)throw Error(`hidden source LoD2 ${id} is missing from colliders.json`);
    const rings=d.footprints.filter(f=>f[0]===index).flatMap(f=>f[1].map(unpackRing));
    if(!rings.length)throw Error(`hidden source LoD2 ${id} has no footprint in colliders.json`);
    const overlap=b=>samples.some(p=>rings.some(ring=>inRing(worldPoint(b,p),ring)));
    if(!overlap(original))throw Error(`original footprint does not overlap hidden source LoD2 ${id}; source-LoD2 evidence unavailable`);
    if(!overlap(effective))return {status:'fail',detail:`Moved footprint no longer overlaps hidden source LoD2 ${id}; moving off its fixed hideLod2Ids needs regenerated replacement IDs/trim before saving.`};
  }
  return {status:'pass',detail:`Moved footprint still overlaps every hidden source LoD2 (${effective.hideLod2Ids.join(', ')}); source hide IDs remain protected.`};
}

export function buildingPoseRefusal(checks){
  const list=Array.isArray(checks)?checks:[];
  const required=['geometry','displacement','switch_distance','placement_dependencies','collider_source','lod2_registry','terrain','ground_contact','ground_mask','pose_alignment','source_lod2','passage','roads','lod2','replacements','signs','vegetation','props_station','vertical_clearance'];
  const byName=new Map(list.map(c=>[c.check,c]));
  for(const name of required)if(!byName.has(name))return `missing mandatory check ${name}`;
  const failures=list.filter(c=>c.status==='fail');
  if(failures.length)return failures.map(c=>`${c.check} failed: ${c.detail}`).join('; ');
  const baselineAllowed=(c)=>
    (c.check==='collider_source'&&c.detail==='Manual colliders; no generated source')||
    (['roads','lod2','replacements','signs','vegetation','props_station'].includes(c.check)&&
      c.detail.includes('baseline contacts retained')&&c.detail.includes('new/worsened: none')&&c.detail.includes('unresolved: none'));
  for(const c of list)if(c.status==='not_checked'&&!baselineAllowed(c))return `${c.check} not checked: ${c.detail}`;
  return null;
}

export function checkPlacement({root,type,original,effective,buildings,signs,furniture,knownContacts:suppliedKnown=undefined,collectContacts=null}){
  const out=[], result=(check,status,detail)=>out.push({check,status,detail});
  const read=relative=>JSON.parse(fs.readFileSync(path.join(root,relative),'utf8'));
  const tryCheck=(name,fn)=>{try{fn();}catch(e){result(name,'not_checked','Evidence unavailable or unsupported: '+String(e.message??e));}};
  if(!['building','sign','furniture'].includes(type)||!original||!effective||!effective.id||original.id!==effective.id){result('geometry','fail','Expected original/effective entries of the same building, sign or furniture piece ID.');return out;}
  let known=suppliedKnown??null, knownError=null;
  if(type==='furniture'&&suppliedKnown===undefined){
    try{known=readKnownContacts(root);}catch(error){knownError=error;}
  }
  let world=null;
  if(type==='furniture'){
    if(typeof original.kind!=='string'||!Number.isFinite(KIND_TRIANGLES[original.kind]?.near)){result('geometry','fail','Unknown street furniture kind.');return out;}
    try{world=loadStreetFurnitureWorld(root);}catch{world=null;}
  }
  const make=type==='building'?buildingShapes:type==='sign'?signShapes:furnitureShapes;
  let before,after;
  try{before=make(original);after=make(effective);}catch(e){result('geometry','fail',String(e.message??e));return out;}
  result('geometry','pass',type==='building'?'Finite model transform, simple nondegenerate collider rings, positive circles, validated optional 3D surface/volume shape structure.':type==='sign'?'Finite sign pose, positive dimensions, supported mount/type and plate yaw; conservative board envelope.':'Finite furniture pose, heading and known kind; conservative plan footprint.');
  if(type==='furniture'&&knownError&&!collectContacts){
    result('known_contacts','fail',String(knownError.message??knownError));
    return out;
  }
  if(type==='furniture'&&effective.removed===true){
    const frozen=Object.keys(known?.[effective.id]??{});
    if(frozen.length)result('known_contacts','fail','Stale frozen contact(s) for removed piece '+effective.id+': '+summary(frozen)+'.');
    else result('removal','pass','Piece removed by override; the generator omits it from the asset.');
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
    const changedDeps=[];
    if(JSON.stringify(original.colliders)!==JSON.stringify(effective.colliders))changedDeps.push('colliders');
    if(JSON.stringify(original.hideLod2Ids)!==JSON.stringify(effective.hideLod2Ids))changedDeps.push('hideLod2Ids');
    if(JSON.stringify(original.trim)!==JSON.stringify(effective.trim))changedDeps.push('trim');
    const altered=changedDeps.length>0;
    const unsupported=[];
    if(moved&&(effective.trim??[]).length)unsupported.push(`source LoD2 trim for ${effective.trim.map(t=>t.lod2Id).join(', ')} is fixed in model frame and needs a source migration`);
    if(moved&&(effective.id==='mensa'||(effective.colliders.surfaces?.length??0)>0||(effective.colliders.volumes?.length??0)>0))unsupported.push('vertical surfaces/volumes/Mensa under-passage/terrace clearance need a vertical-geometry migration');
    if(altered)result('placement_dependencies','fail',`Building source dependency changed (${changedDeps.join(', ')}); pose overrides may only transform the unchanged model and colliders.`);
    else if(moved&&unsupported.length)result('placement_dependencies','fail','Building pose override unsupported: '+unsupported.join('; ')+'.');
    else if(moved)result('placement_dependencies','pass','Pose-only override: colliders, hideLod2Ids and trim retained byte-for-byte; runtime pose transforms model/colliders; ground contact, mask, pose alignment, passage and source-LoD2 dependencies checked below.');
    else result('placement_dependencies','pass','Unchanged transform, collider geometry, hide/trim; fixed masks, openings and surfaces are retained byte-for-byte.');
    tryCheck('collider_source',()=>{
      if(!effective.colliderSource){result('collider_source','not_checked','Manual colliders; no generated source');return;}
      if(!/^experiments\/[A-Za-z0-9_/-]+\/glb\/[A-Za-z0-9_.-]+\.json$/.test(effective.colliderSource)||effective.colliderSource.split('/').includes('..')){result('collider_source','fail','Unsafe colliderSource');return;}
      const src=read(effective.colliderSource).ground;
      result('collider_source',JSON.stringify(src)===JSON.stringify(effective.colliders)?'pass':'fail','All source collider rings/circles/surfaces/volumes compared to manifest (Mensa bridge/terrace retained).');
    });
    tryCheck('lod2_registry',()=>{
      const manifest=read('assets/world/campus/manifest.json'),c=manifest.chunks.find(x=>x.id===effective.chunk);
      if(!c||!c.buildings||typeof c.buildings.file!=='string'||!/^chunks\/[A-Za-z0-9_-]+\/buildings\.json$/.test(c.buildings.file)){result('lod2_registry','fail','Invalid owner chunk or buildings file');return;}
      const ids=new Set(parseChunkBuildings(fs.readFileSync(path.join(root,'assets/world/campus',c.buildings.file),'utf8')).buildings.map(x=>x.id));
      result('lod2_registry',Array.isArray(effective.hideLod2Ids)&&effective.hideLod2Ids.length&&effective.hideLod2Ids.every(id=>ids.has(id))?'pass':'fail','All hide IDs belong to the owner chunk.');
    });
    const surfaces=effective.colliders.surfaces?.length??0,volumes=effective.colliders.volumes?.length??0;
    if(surfaces||volumes||effective.id==='mensa')result('vertical_geometry','not_checked',surfaces+' surface triangles, '+volumes+' volumes; Mensa under-bridge clearance and terrace elevation require existing geometry/collider alignment tests; 2D screen does not certify 3D surfaces.');
    if(moved){
      let evidence=null;
      const getEvidence=()=>{
        if(!evidence)evidence={config:loadBuildingConfig(root,effective.id),models:loadBuildingModels(root,effective)};
        return evidence;
      };
      tryCheck('ground_contact',()=>{
        const {config,models}=getEvidence(),h=terrainAccessor(root);
        const r=groundContactCheck({config,entry:effective,near:models.near,far:models.far,terrain:(x,z)=>{const y=h([x,z]);return y===null?NaN:y;}});
        result('ground_contact',r.result==='pass'?'pass':r.result==='fail'?'fail':'not_checked',r.detail);
      });
      tryCheck('ground_mask',()=>{
        const r=groundMaskCheck(root,read,original,effective);
        result('ground_mask',r.status,r.detail);
      });
      tryCheck('source_lod2',()=>{
        const r=sourceLod2Check(read,original,effective);
        result('source_lod2',r.status,r.detail);
      });
      tryCheck('pose_alignment',()=>{
        const {models}=getEvidence(),h=terrainAccessor(root);
        const r=wallColliderCheck({entry:effective,near:models.near,terrain:(x,z)=>{const y=h([x,z]);if(y===null||!finite(y))throw Error('terrain height unavailable for pose alignment');return y;}});
        result('pose_alignment',r.result==='pass'?'pass':'fail',r.detail);
      });
      tryCheck('passage',()=>{
        const roads=read('assets/world/roads.json');
        if(!Array.isArray(roads.roads))throw Error('roads data missing for passage check');
        const route=read('assets/world/campus/route.json');
        const {config,models}=getEvidence(),h=terrainAccessor(root);
        const footprints=loadLod2Footprints(root,effective.hideLod2Ids);
        const r=passageCheck({config,entry:effective,near:models.near,far:models.far,segments:sceneSegments(roads.roads,route),footprints,terrain:(x,z)=>{const y=h([x,z]);if(y===null||!finite(y))throw Error('terrain height unavailable for passage check');return y;}});
        result('passage',r.result==='pass'?'pass':'fail',r.detail);
      });
    }
  }else if(type==='sign'&&effective.type==='parody_mesh'){
    const d=effective.parody.switchDistanceM,m=effective.parody.switchDistanceMobileM;
    result('switch_distance',finite(d)&&finite(m)&&m>0&&d>m&&d<=170?'pass':'fail',`Parody desktop ${d}m; mobile ${m}m, same sign layer and shared material.`);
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
    const h=terrainAccessor(root),oldPts=terrainSamples(before,a),newPts=terrainSamples(after,b);
    const oldY=oldPts.map(h),newY=newPts.map(h);
    if(newY.some(y=>y===null)){result('terrain','fail','Effective anchor or footprint edge sample lies outside manifest DGM coverage.');return;}
    if(type==='sign'){
      if(effective.type==='parody_mesh'&&effective.mount==='posts'){
        const lo=Math.min(...newY),hi=Math.max(...newY),delta=effective.parody.baseY-lo;
        result('terrain',Math.abs(delta)<=.08&&hi-lo<.15?'pass':'fail','Parody solid base above minimum DGM '+delta.toFixed(3)+'m, footprint terrain range '+(hi-lo).toFixed(3)+'m.');return;
      }
      if(effective.type==='parody_mesh'&&effective.mount==='facade'&&(effective.parody?.hostBuildingId||effective.parody?.lod2HostId)){
        const backY=effective.parody.baseY+Math.min(...effective.parody.near.position.filter((_,i)=>i%3===1));
        result('terrain',backY>newY[0]+1e-4?'pass':'fail','Certified facade sign lower edge '+backY.toFixed(3)+'m, DGM anchor '+newY[0].toFixed(3)+'m; attachment separately certified by wall check.');return;
      }
      result('terrain',effective.mount==='posts'?'pass':'not_checked',effective.mount==='posts'?'DGM anchor '+newY[0].toFixed(2)+'m and footprint sampled; signsLayer.ts seats post bases automatically.':'DGM anchor sampled, but facade/overpass actual mounting surface and clearance not established.');return;
    }
    if(oldY.some(y=>y===null)||oldY.length!==newY.length||JSON.stringify(original.colliders)!==JSON.stringify(effective.colliders)){result('terrain','not_checked','Cannot compare corresponding baseline contact samples (coverage or collider layout changed).');return;}
    const deltas=newY.map((y,i)=>dy-(y-oldY[i]));
    const min=Math.min(...deltas),max=Math.max(...deltas);
    result('terrain',min< -MAX_GROUND_CHANGE-EPS||max>MAX_GROUND_CHANGE+EPS?'fail':'pass','Relative to baseline, '+min.toFixed(3)+'..'+max.toFixed(3)+'m change in model Y minus DGM Y over '+deltas.length+' samples; positive=float risk, negative=buried risk; threshold ±'+MAX_GROUND_CHANGE+'m. Absolute mesh-ground contact not certified.');
  });
  if(type==='sign'&&effective.mount==='facade')tryCheck('wall',()=>{
    const w=checkFacadeWall(root,read,effective,buildings,original);
    result('wall',w.status,w.detail);
  });
  const special=type==='sign'&&effective.mount!=='posts';
  const beforeBound=before.map(bounds),afterBound=after.map(bounds);
  const seenContacts=new Set();
  function screen(name,features,description,oldFeatures=features){
    const old=new Map(),now=new Map();
    function scan(shapes,bs,target,list){
      for(const f of list){
        let min=Infinity;
        for(const obs of f.shapes){
          const box=bounds(obs);
          for(let i=0;i<shapes.length;i++)if(overlaps(bs[i],box))min=Math.min(min,clearance(shapes[i],obs));
        }
        if(min<=CONTACT){
          let depth=-min;
          if(name==='roads'){
            depth=0;
            for(const shape of shapes)for(const obs of f.shapes)depth=Math.max(depth,drivablePenetration(shape,obs));
          }
          target.set(f.key,{min,reason:f.reason,depth});
        }
      }
    }
    if(type==='furniture'){
      if(!collectContacts&&knownError)throw Error('known contacts unavailable: '+String(knownError.message??knownError));
      if(!collectContacts&&!known)throw Error('known contacts unavailable');
      scan(after,afterBound,now,features);
      const [ox,oz]=anchor(type,original),[ex,ez]=anchor(type,effective);
      const moved=Math.hypot(ex-ox,ez-oz)>0.001;
      const fresh=[],movedHits=[],deeper=[],uncertain=[],retained=[];
      for(const key of now.keys())seenContacts.add(`${name}|${key}`);
      if(collectContacts){
        const bucket=collectContacts[effective.id]??(collectContacts[effective.id]={});
        for(const [key,hit] of now)bucket[`${name}|${key}`]={depthM:hit.depth};
      }
      for(const [key,hit] of now){
        if(hit.reason){uncertain.push(key+' ('+hit.reason+')');continue;}
        const entry=knownContact(known,effective.id,name,key);
        if(!entry)fresh.push(key);
        else if(moved)movedHits.push(key);
        else{
          const depth=hit.depth;
          if(depth>entry.depthM+0.001)deeper.push(key+' (depth '+depth.toFixed(4)+'m > frozen '+entry.depthM.toFixed(4)+'m)');
          else retained.push(key+' ('+depth.toFixed(4)+'m <= '+entry.depthM.toFixed(4)+'m)');
        }
      }
      result(name,[...fresh,...movedHits,...deeper].length?'fail':uncertain.length?'not_checked':'pass',description+'; new: '+summary(fresh)+'; moved frozen: '+summary(movedHits)+'; deeper than frozen by >1mm: '+summary(deeper)+'; frozen contacts retained: '+summary(retained)+'; unresolved: '+summary(uncertain)+'.');
      return;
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
    const features=entries=>entries
      .filter(v=>v.id!==effective.id&&v.removed!==true&&!isSameMastPair(effective,v))
      .map(v=>obstacle(v.id,furnitureShapes(v)));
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
  if(type==='furniture'){
    const frozen=Object.keys(known?.[effective.id]??{});
    if(frozen.length)tryCheck('known_contacts',()=>{
      const stale=frozen.filter(key=>!seenContacts.has(key));
      if(stale.length)result('known_contacts','fail','Stale frozen contact(s) for '+effective.id+' no longer exist: '+summary(stale)+'.');
      else result('known_contacts','pass','All '+frozen.length+' frozen contact(s) still exist for '+effective.id+'.');
    });
  }
  tryCheck('vertical_clearance',()=>{
    if(type==='building'){
      result('vertical_clearance','pass','Building placement is the overhead structure itself; underside clearance applies to pieces beneath it.');
      return;
    }
    const [x,z]=anchor(type,effective);
    const shapes=type==='furniture'
      ? furnitureOutlineShapes(effective).map(s=>capsule(s.a,s.b,s.r))
      : after;
    const points=clearanceSamplePoints(shapes,[x,z]);
    const height=pieceTopHeight(type,original,effective);
    let baseY;
    if(type==='furniture'){
      if(!finite(effective.y))throw Error('piece base height unavailable');
      baseY=effective.y;
    }else{
      const ground=terrainAccessor(root)([x,z]);
      if(ground===null||!finite(ground))throw Error('terrain height unavailable for sign clearance');
      baseY=ground;
    }
    // Parody vertices use absolute authored baseY, unlike atlas signs which
    // are terrain-relative. Use actual delivered top for the clearance.
    const topY=type==='sign'&&effective.type==='parody_mesh'?
      effective.parody.baseY+Math.max(...effective.parody.near.position.filter((_,i)=>i%3===1)):baseY+height;
    const overhead=lowestOverhead(root,points,baseY);
    if(!overhead){
      result('vertical_clearance','pass','No overhead geometry above the piece outline (city roofs, own near models, station canopies).');
      return;
    }
    const clearanceM=overhead.y-topY;
    if(clearanceM< -1e-6){
      result('vertical_clearance','fail','Piece top '+topY.toFixed(2)+' m exceeds overhead underside '+overhead.y.toFixed(2)+' m of '+overhead.source+' at '+overhead.at[0].toFixed(2)+', '+overhead.at[1].toFixed(2)+' by '+(-clearanceM).toFixed(2)+' m.');
    }else{
      result('vertical_clearance','pass','Piece top '+topY.toFixed(2)+' m clears overhead underside '+overhead.y.toFixed(2)+' m of '+overhead.source+' at '+overhead.at[0].toFixed(2)+', '+overhead.at[1].toFixed(2)+' (clearance '+clearanceM.toFixed(2)+' m).');
    }
  });
  return out;
}
