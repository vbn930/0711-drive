import fs from 'node:fs';
import {generate} from './model.mjs';
import {makeFrame} from '../../../tools/building-kit/parts/frame.js';
import {rect,origin,lod2} from './site.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
const a=process.argv.slice(2);if(a.some(x=>x!=='--check'))throw Error('Usage: build.mjs [--check]');
const check=a.includes('--check'),out=new URL('../glb/',import.meta.url);
function save(url,bytes){
 const b=Buffer.from(bytes);
 if(check){if(!fs.existsSync(url)||!fs.readFileSync(url).equals(b))throw Error('regeneration mismatch: '+url.pathname);}
 else fs.writeFileSync(url,b);
}
if(!check)fs.mkdirSync(out,{recursive:true});
let near,nearResult;
for(const lod of ['near','far']){
 const r=generate(lod);if(lod==='near'){near=r.colliders;nearResult=r;}
 else if(JSON.stringify([r.colliders,r.surfaces,r.volumes])!==JSON.stringify([near,nearResult.surfaces,nearResult.volumes]))throw Error('LOD collider definitions disagree');
 const raw=Buffer.from(r.glb),model=parseGlb(raw),p=new URL(lod==='near'?'rennteam.glb':'rennteam-far.glb',out);
 save(p,raw);
 console.log(lod,model.triangles+' triangles',model.drawCalls+' draws',raw.length+' bytes');
}
const collision={schema:'0711-rennteam-collision-proposal/1',origin,rotationDeg:0,lod2Id:lod2.id,ground:{outlines:near.map(c=>c.ring),circles:[],surfaces:[]},components:near.map(({id,kind})=>({id,kind})),source:'Supplied outline and visible prop projections; low-band source terrain audit only. Runtime uses separate height-aware collider file.'};
save(new URL('../colliders.json',import.meta.url),JSON.stringify(collision,null,2)+'\n');

// The occupied rack is not a single invisible box: six real U-bars and
// four bicycle planes. Represent their separate narrow ground projections.
const rackFrame=makeFrame(-13.20,-7.9,Math.PI);
const rackOutlines=Array.from({length:6},(_,i)=>{const u=-1.60+.24+i*.54;return rect(rackFrame,u-.035,u+.035,-.74,.72);});
for(let i=0;i<4;i++){const u=-1.05+i*.70;rackOutlines.push(rect(rackFrame,u-.10,u+.10,-.82,.82));}
const game={schema:'0711-rennteam-runtime-collision/1',origin,rotationDeg:0,lod2Id:lod2.id,
 ground:{outlines:[...near.filter(c=>!['grating-entry-ramp','balcony-low-slab','bicycle-stand'].includes(c.id)).map(c=>c.ring),...rackOutlines],circles:[],surfaces:nearResult.surfaces,volumes:nearResult.volumes}};
save(new URL('../glb/game-colliders.json',import.meta.url),JSON.stringify(game,null,2)+'\n');
