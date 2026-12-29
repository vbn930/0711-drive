#!/usr/bin/env node
// Exact planar slope scan of every named/source-tagged drivable road strip.
// A 2.5m terrain triangle has constant gradient. Clip each triangle against
// the road segment rectangle; evaluate signed along/normal components.
// Multiple road source strips can overlap; report length per source segment,
// never claim a physical road grade is independently surveyed or verified.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url));
const read=rel=>JSON.parse(fs.readFileSync(path.join(root,rel),'utf8'));
const sha=raw=>crypto.createHash('sha256').update(raw).digest('hex');
const m=read('assets/world/campus/manifest.json'),p=fs.readFileSync(path.join(root,'assets/world/campus/heights.bin'));
const r=read('assets/world/roads.json'), meta=read('scripts/world/road-grade-sources.json'), fix=read('scripts/world/steep-ground.json');
function audit(p,r){
const step=m.heightsPack.spacing;const size=m.chunkSize;const len=m.heightsPack.gridWidth;const cells=new Map(m.chunks.map(c=>[`${c.worldPosition[0]},${c.worldPosition[2]}`,c]));const eps=1e-8;const threshold={along:.25,across:.15};
const valid=(x,z)=>cells.get(`${Math.floor(x/size)*size},${Math.floor(z/size)*size}`);
function cell(x,z){const c=valid(x+.00001,z+.00001);if(!c)return null;const [ox,,oz]=c.worldPosition,i=Math.round((x-ox)/step),j=Math.round((z-oz)/step);const y=(a,b)=>p.readInt16LE(c.terrain.byteOffset+2*(b*len+a))*.01;return [y(i,j),y(i+1,j),y(i,j+1),y(i+1,j+1)];}
function clip(poly,d){const out=[];for(let i=0;i<poly.length;i++){const a=poly[i],b=poly[(i+1)%poly.length],da=d(a),db=d(b);if(da>=-eps)out.push(a);if((da>eps&&db< -eps)||(da< -eps&&db>eps)){const t=da/(da-db);out.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]);}}return out;}
const area=p=>Math.abs(p.reduce((a,v,i)=>a+v[0]*p[(i+1)%p.length][1]-v[1]*p[(i+1)%p.length][0],0))/2;
const records=[];const segments=[];const round=x=>+x.toFixed(7);let totalArea=0,totalLength=0,centerLength=0,covered=0;let globalMaxAlong=0,globalMaxAcross=0;
for(const [ri,road] of r.roads.entries()){
 const info=meta.roads[ri];const pts=road.closed?[...road.points,road.points[0]]:road.points,w=road.halfWidth;let chain=0;
 for(let si=0;si<pts.length-1;si++){const a=pts[si],b=pts[si+1],dx=b[0]-a[0],dz=b[1]-a[1],L=Math.hypot(dx,dz);if(L<eps)continue;totalLength+=L;const ux=dx/L,uz=dz/L,nx=-uz,nz=ux;const local=(x,z)=>[(x-a[0])*ux+(z-a[1])*uz,(x-a[0])*nx+(z-a[1])*nz];const world=(s,t)=>[a[0]+s*ux+t*nx,a[1]+s*uz+t*nz];let loX=Math.min(a[0],b[0])-Math.abs(nx)*w,hiX=Math.max(a[0],b[0])+Math.abs(nx)*w,loZ=Math.min(a[1],b[1])-Math.abs(nz)*w,hiZ=Math.max(a[1],b[1])+Math.abs(nz)*w;
 const bad=[];let badArea=0,centerBadLen=0;let maxAlong=0,maxAcross=0,segmentArea=0;let minY=Infinity,maxY=-Infinity;let centerIntervals=[];
 for(let x=Math.floor(loX/step)*step;x<hiX;x+=step)for(let z=Math.floor(loZ/step)*step;z<hiZ;z+=step){
  const h=cell(x,z);if(!h)continue;
  const [nw,ne,sw,se]=h;
  for(let tri=0;tri<2;tri++){
   const corners=tri===0?[[x,z],[x+step,z],[x,z+step]]:[[x+step,z+step],[x,z+step],[x+step,z]];
   const origin=tri===0?[x,z,nw]:[x+step,z+step,se];const gx=(tri===0?ne-nw:se-sw)/step,gz=(tri===0?sw-nw:se-ne)/step;
   let polygon=corners.map(v=>local(...v));for(const d of [p=>p[0],p=>L-p[0],p=>p[1]+w,p=>w-p[1]]){polygon=clip(polygon,d);if(!polygon.length)break;}
   if(polygon.length<3)continue;
   const ar=area(polygon);if(ar<eps)continue;
   segmentArea+=ar;const al=gx*ux+gz*uz,ac=gx*nx+gz*nz;maxAlong=Math.max(maxAlong,Math.abs(al));maxAcross=Math.max(maxAcross,Math.abs(ac));
   const heights=polygon.map(v=>{const [X,Z]=world(...v);return origin[2]+gx*(X-origin[0])+gz*(Z-origin[1]);});minY=Math.min(minY,...heights);maxY=Math.max(maxY,...heights);
   if(Math.abs(al)<=threshold.along+eps&&Math.abs(ac)<=threshold.across+eps)continue;
   const s0=Math.min(...polygon.map(v=>v[0])),s1=Math.max(...polygon.map(v=>v[0])),t0=Math.min(...polygon.map(v=>v[1])),t1=Math.max(...polygon.map(v=>v[1]));let center=[];
   for(let j=0;j<polygon.length;j++){const v=polygon[j],q=polygon[(j+1)%polygon.length];if(Math.abs(v[1])<eps)center.push(v[0]);if(v[1]*q[1]<0)center.push(v[0]+(q[0]-v[0])*(-v[1])/(q[1]-v[1]));}
   if(center.length>=2){const l=Math.min(...center),h=Math.max(...center);if(h-l>eps)centerIntervals.push([l,h]);}
   const av=polygon.reduce((p,v)=>[p[0]+v[0]/polygon.length,p[1]+v[1]/polygon.length],[0,0]);const loc=world(...av);
   const item={road:ri,segment:si,way:info.wayId,name:road.name,class:info.highway,surface:road.surface,station0:round(chain+s0),station1:round(chain+s1),length:round(s1-s0),cross0:round(t0),cross1:round(t1),x:round(loc[0]),z:round(loc[1]),gridX:x,gridZ:z,triangle:tri,area:round(ar),along:round(al),across:round(ac),minY:round(Math.min(...heights)),maxY:round(Math.max(...heights)),heightRange:round(Math.max(...heights)-Math.min(...heights)),center:center.length>=2&&Math.max(...center)-Math.min(...center)>eps,center0:center.length>=2?round(chain+Math.min(...center)):null,center1:center.length>=2?round(chain+Math.max(...center)):null};
   records.push(item);bad.push(item);badArea+=ar;
  }
 }
 if(segmentArea>0){const union=a=>{let sum=0,end=-Infinity;for(const [l,h] of a.sort((a,b)=>a[0]-b[0])){sum+=Math.max(0,h-Math.max(l,end));end=Math.max(end,h);}return sum;};const badLength=union(bad.map(v=>[v.station0,v.station1]));centerBadLen=union(centerIntervals);if(bad.length)segments.push({road:ri,segment:si,way:info.wayId,name:road.name,class:info.highway,surface:road.surface,length:round(L),station0:round(chain),station1:round(chain+L),start:a,end:b,badLength:round(badLength),centerBadLength:round(centerBadLen),area:round(segmentArea),badArea:round(badArea),maxAlong:round(maxAlong),maxAcross:round(maxAcross),minY:round(minY),maxY:round(maxY),records:bad.length});centerLength+=centerBadLen;globalMaxAlong=Math.max(globalMaxAlong,maxAlong);globalMaxAcross=Math.max(globalMaxAcross,maxAcross);covered+=badLength;totalArea+=segmentArea;}
 chain+=L;
 }
}
const worst=[];for(const rec of [...records].sort((a,b)=>Math.max(Math.abs(b.along)/threshold.along,Math.abs(b.across)/threshold.across)-Math.max(Math.abs(a.along)/threshold.along,Math.abs(a.across)/threshold.across)))if(worst.length<10&&!worst.some(q=>Math.hypot(rec.x-q.x,rec.z-q.z)<20))worst.push(rec);
const summary={roads:r.roads.length,totalLength:round(totalLength),stripArea:round(totalArea),badRoads:new Set(records.map(r=>r.road)).size,badSegments:segments.length,fragments:records.length,violatingCenterLength:round(centerLength),violatingLength:round(covered),globalMaxAlong:round(globalMaxAlong),globalMaxAcross:round(globalMaxAcross),worst,segments};
return {summary,records};
}
const csvEscape=x=>x===null?'':typeof x==='string'?'"'+x.replaceAll('"','""')+'"':String(x);
const out=path.resolve(process.argv.includes('--out')?process.argv[process.argv.indexOf('--out')+1]:path.join(root,'output/steep-roads/live'));
fs.mkdirSync(path.dirname(out),{recursive:true});
const original=process.argv.includes('--original');
const expected=sha(p)===fix.correctedPackSha256;
if(!expected&&sha(p)!==fix.originalPackSha256)throw Error('Unknown terrain pack: cannot audit pinned source revision');
const old=Buffer.from(p),baseRoads=JSON.parse(JSON.stringify(r));
if(expected){
 const dMap=new Map(fix.groups.flatMap(g=>g.deltas.map(d=>[`${d.gridX},${d.gridZ}`,d])));
 for(const c of m.chunks){const [ox,,oz]=c.worldPosition,t=c.terrain;for(let j=0;j<t.height;j++)for(let i=0;i<t.width;i++){const d=dMap.get(`${ox+i*t.spacing},${oz+j*t.spacing}`);if(d){const off=t.byteOffset+2*(j*t.width+i);if(old.readInt16LE(off)!==d.newCm)throw Error('Correction mismatch');old.writeInt16LE(d.oldCm,off);}}}
 for(const c of fix.closures){const road=baseRoads.roads[c.road];road.points[c.endpoint==='start'?0:road.points.length-1]=c.original;}
 baseRoads.edgeBarriers=baseRoads.edgeBarriers.filter(b=>b.kind!=='unmodeled-tunnel');
}
if(sha(old)!==fix.originalPackSha256 || sha(Buffer.from(JSON.stringify(baseRoads)+'\n'))!==fix.originalRoadsSha256 || meta.roadSha256!==fix.originalRoadsSha256)throw Error('Exact baseline source hash mismatch');
const before=audit(old,baseRoads),cur=original?before:audit(p,r);
const key=v=>[v.road,v.segment,v.gridX,v.gridZ,v.triangle].join(':');
const oldRecords=new Map(before.records.map(v=>[key(v),v]));
const newOrWorsened=cur.records.filter(v=>{const b=oldRecords.get(key(v));return !b||Math.abs(v.along)>Math.max(.25,Math.abs(b.along))+1e-6||Math.abs(v.across)>Math.max(.15,Math.abs(b.across))+1e-6;});
const repaired=fix.groups.flatMap(g=>g.places),failedPlaces=repaired.filter(q=>cur.records.some(v=>v.road===q.road&&v.segment===q.segment&&v.station0<q.station1-1e-6&&v.station1>q.station0+1e-6));
const closures=fix.closures.map(c=>{const road=r.roads[c.road],idx=c.endpoint==='start'?0:road.points.length-1,seg=c.endpoint==='start'?0:road.points.length-2;return {...c,closed:!original&&JSON.stringify(road.points[idx])===JSON.stringify(c.inset)&&r.edgeBarriers.some(b=>b.kind==='unmodeled-tunnel'&&b.x===c.inset[0]&&b.z===c.inset[1]),remainingFragments:cur.records.filter(v=>v.road===c.road&&v.segment===seg).length};});
const scopePass=expected&&!original&&!failedPlaces.length&&!newOrWorsened.length&&closures.every(c=>c.closed&&!c.remainingFragments);
const report={schema:'steep-road-slope-audit/1',...cur.summary,limits:{along:.25,across:.15},source:{osm:meta.osmSha256,originalTerrain:fix.originalPackSha256,actualTerrain:sha(original?old:p),road:sha(Buffer.from(JSON.stringify(original?baseRoads:r)+'\n'))},verifiedRealGradeExceptions:[],scope:{status:scopePass?'pass':'fail',acceptedSourceFitPlaces:repaired.length,failedPlaces,newOrWorsened,closures},strictStatus:cur.records.length?'fail':'pass',scopeNotice:'Scoped source-fit and portal closures only. Remaining steep places are unresolved, not exempted.',notes:['Exact rectangle source strips through each 2.5m terrain triangle; shoulder/junction/parking grades and actual physical road grades are not surveyed by this check.','No height discontinuities between shared terrain nodes; heightRange is variation within each clipped fragment, not a discontinuity.']};
const keys=Object.keys(cur.records[0]??before.records[0]??{});fs.writeFileSync(out+'.json',JSON.stringify(report,null,2)+'\n');fs.writeFileSync(out+'.csv',keys.join(',')+'\n'+cur.records.map(v=>keys.map(k=>csvEscape(v[k])).join(',')).join('\n')+'\n');
console.log(JSON.stringify({...report,segments:undefined,scope:{...report.scope,failedPlaces:report.scope.failedPlaces.length,newOrWorsened:report.scope.newOrWorsened.length}},null,2));
if(process.argv.includes('--check')&&cur.records.length||process.argv.includes('--check-repair')&&!scopePass)process.exitCode=1;
