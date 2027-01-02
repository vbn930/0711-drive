/** Offline inventory for the actual shipped LoD2 world, not the experimental pilot. */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { selectWallTextureKey, collectProtectedHouseWallIds } from '../../src/world3d/buildings.ts';
import { selectHouseWallLook } from '../../src/world3d/houseWalls.ts';
const root = fileURLToPath(new URL('../..', import.meta.url));
const json = (p) => JSON.parse(fs.readFileSync(root + p, 'utf8'));
const manifest = json('/assets/world/campus/manifest.json');
const textures = json('/experiments/campus/fixtures/textures/textures.json');
const detailed = json('/assets/world/buildings/buildings.json').buildings;
const houses = [], streets = new Map(), looks = [0,0,0];
let otherCount=0, protectedCount=0, vertexCount=0;
for (const chunk of manifest.chunks) {
  const payload = json('/assets/world/campus/' + chunk.buildings.file);
  const protectedIds = collectProtectedHouseWallIds(detailed, manifest.replacements, chunk.replacements, payload.replacements);
  for (const b of payload.buildings) {
    const key=selectWallTextureKey(b,textures), look=selectHouseWallLook(b,key,textures,protectedIds);
    const eligible=key==='punched_brick' && (b.function??'').startsWith('31001_1')
      && !Object.hasOwn(textures.rules.landmarkOverrides,b.id) && !protectedIds.has(b.id);
    if (!eligible) {
      if(look!==0) throw Error('Changed a non-generic building '+b.id);
      if(protectedIds.has(b.id)) protectedCount++;
      otherCount++; continue;
    }
    looks[look]++;
    // World position of bbox center; sufficient for a nearest-neighbour summary.
    const vals=b.vertices??b.surfaces.flatMap(s=>s.rings.flat());
    const xs=[],zs=[];for(let i=0;i<vals.length;i+=3){xs.push(vals[i]+chunk.worldPosition[0]);zs.push(vals[i+2]+chunk.worldPosition[2]);}
    const house={id:b.id,look,x:(Math.min(...xs)+Math.max(...xs))/2,z:(Math.min(...zs)+Math.max(...zs))/2,addresses:b.addresses};
    houses.push(house);
    // Geometry counts are measured in the exact runtime separately. Here
    // raw unique position tuples are just a source-inventory statistic.
    vertexCount+=vals.length/3;
    for(const a of b.addresses){
      const m=/^(.+?)\s+(\d+)([a-z]*)\b/i.exec(a);
      const name=(m?.[1]??a).trim(); if(!name)continue;
      if(!streets.has(name))streets.set(name,new Map());
      const rows=streets.get(name);if(!rows.has(b.id))rows.set(b.id,{id:b.id,look,number:m?+m[2]:null,suffix:m?.[3]??''});
    }
  }
}
let sameNearest=0, longestNumberedRun=0, longestStreet='';
for(const h of houses){
  let nearest=null,d=Infinity;
  for(const a of houses)if(a!==h){const dd=(a.x-h.x)**2+(a.z-h.z)**2;if(dd<d||(dd===d&&a.id<(nearest?.id??''))){d=dd;nearest=a;}}
  if(nearest?.look===h.look)sameNearest++;
}
const groups=[...streets.entries()].filter(([,rows])=>rows.size>=3);
const uniformGroups=groups.filter(([,rows])=>new Set([...rows.values()].map(r=>r.look)).size===1);
let numberedGroups=0;
for(const [street,rows] of groups){
  const numbered=[...rows.values()].filter(r=>r.number!==null).sort((a,b)=>a.number-b.number||a.suffix.localeCompare(b.suffix)||a.id.localeCompare(b.id));
  if(numbered.length<3)continue;
  numberedGroups++;let run=0,last=-1;
  for(const r of numbered){run=r.look===last?run+1:1;last=r.look;if(run>longestNumberedRun){longestNumberedRun=run;longestStreet=street;}}
}
const shares=looks.map(n=>100*n/houses.length);
if(shares.some((n,i)=>Math.abs(n-[15,60,25][i])>5)||uniformGroups.length)throw Error('House variation distribution missed target');
console.log(JSON.stringify({totalGenericHouses:houses.length,otherCount,protectedCount,looks:{punched_brick:looks[0],offwhite:looks[1],beige:looks[2]},sharesPercent:shares,sourcePositionTuples:vertexCount,sameNearest,nearestCount:houses.length,addressGroupsWith3Plus:groups.length,uniformGroups:uniformGroups.map(([name])=>name),numberedGroups,longestNumberedRun,longestStreet,representativeIds:[0,1,2].map(look=>houses.find(h=>h.look===look)?.id)},null,2));
