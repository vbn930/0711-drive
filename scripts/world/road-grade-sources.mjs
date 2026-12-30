#!/usr/bin/env node
// Writes/checks the per-road OSM source-tag index used by the steep-road
// residue gate and the road-bed solver, aligned one-for-one with roads.json.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildRoads} from '../build-roads.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const OUT=path.join(root,'scripts/world/road-grade-sources.json');
const steep=JSON.parse(fs.readFileSync(path.join(root,'scripts/world/steep-ground.json'),'utf8'));
const osm=process.argv.includes('--osm')?process.argv[process.argv.indexOf('--osm')+1]:undefined;
const {output,roadSources}=buildRoads({osmXmlPath:osm,write:false});
const before={...output,roads:output.roads.map(r=>({...r,points:r.points.map(p=>p.slice())}))};
for(const c of steep.closures){before.roads[c.road].points[c.endpoint==='start'?0:before.roads[c.road].points.length-1]=c.original;}
before.edgeBarriers=before.edgeBarriers.filter(b=>b.kind!=='unmodeled-tunnel');
const roadSha256=crypto.createHash('sha256').update(Buffer.from(JSON.stringify(before)+'\n')).digest('hex');
const asset={
  schema:'campus-road-grade-sources/1',
  roadSha256,
  osmSha256:steep.osmSha256,
  roads:roadSources,
  attribution:'© OpenStreetMap contributors; road source tags and identifiers (ODbL 1.0)',
  license:'ODbL 1.0',
};
const json=JSON.stringify(asset,null,2)+'\n';
const canonical=text=>text.replace(/\r\n/g,'\n');
if(process.argv.includes('--check')){
  if(!fs.existsSync(OUT)||canonical(fs.readFileSync(OUT,'utf8'))!==json)throw Error('road-grade-sources.json differs from the generated index');
  console.log(`road-grade-sources identical (${roadSources.length} roads)`);
}else{
  fs.writeFileSync(OUT,json);console.log(`Wrote ${path.relative(root,OUT)} (${roadSources.length} roads)`);
}
