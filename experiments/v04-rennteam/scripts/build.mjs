import fs from 'node:fs';
import {generate} from './model.mjs';
import {origin,lod2} from './site.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
const a=process.argv.slice(2);if(a.some(x=>x!=='--check'))throw Error('Usage: build.mjs [--check]');
const check=a.includes('--check'),out=new URL('../glb/',import.meta.url);
function save(url,bytes){
 const b=Buffer.from(bytes);
 if(check){if(!fs.existsSync(url)||!fs.readFileSync(url).equals(b))throw Error('regeneration mismatch: '+url.pathname);}
 else fs.writeFileSync(url,b);
}
if(!check)fs.mkdirSync(out,{recursive:true});
let near;
for(const lod of ['near','far']){
 const r=generate(lod);if(lod==='near')near=r.colliders;
 else if(JSON.stringify(r.colliders)!==JSON.stringify(near))throw Error('LOD collider definitions disagree');
 const raw=Buffer.from(r.glb),model=parseGlb(raw),p=new URL(lod==='near'?'rennteam.glb':'rennteam-far.glb',out);
 save(p,raw);
 console.log(lod,model.triangles+' triangles',model.drawCalls+' draws',raw.length+' bytes');
}
const collision={schema:'0711-rennteam-collision-proposal/1',origin,rotationDeg:0,lod2Id:lod2.id,ground:{outlines:near.map(c=>c.ring),circles:[],surfaces:[]},components:near.map(({id,kind})=>({id,kind})),source:'Supplied outline, visible standalone prop projections and DGM1 source fixture; not registered with runtime.'};
save(new URL('../colliders.json',import.meta.url),JSON.stringify(collision,null,2)+'\n');
