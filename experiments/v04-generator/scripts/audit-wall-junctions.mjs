// Read-only audit of all registered game LOD assets, using the exact same
// detector as the generator's conforming pass. No output assets are modified.
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {findWallTJunctions} from '../src/wall-junctions.js';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const dir=path.join(root,'assets/world/buildings');
const registry=JSON.parse(fs.readFileSync(path.join(dir,'buildings.json')));
for(const b of registry.buildings)for(const [level,file] of [['near',b.detailedGlb],['far',b.distantGlb]]){
 const mesh=parseGlb(zlib.gunzipSync(fs.readFileSync(path.join(dir,file))));
 if(mesh.moved.length||mesh.parts.some(p=>p.mode!==4))throw Error('Unsupported transformed/nontriangle model '+b.id);
 const f=findWallTJunctions(mesh);
 console.log(JSON.stringify({id:b.id,level,triangles:mesh.triangles,tJunctions:f.count,uniquePoints:new Set(f.records.map(r=>r.point.join(','))).size,sample:f.records.slice(0,1)}));
}
