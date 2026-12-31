import fs from 'node:fs';
import {generate,origin,lod2Id,collision,foundationBottom,foundationRing,connectorRing} from './model.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
const args=process.argv.slice(2);
if(args.some(a=>a!=='--check')) throw Error('Usage: build.mjs [--check]');
const check=args.includes('--check'), out=new URL('../glb/',import.meta.url);
if(!check)fs.mkdirSync(out,{recursive:true});
function save(url,data){
 const b=Buffer.from(data);
 if(check){if(!fs.existsSync(url)||!fs.readFileSync(url).equals(b))throw Error('regeneration mismatch: '+url.pathname);}
 else fs.writeFileSync(url,b);
}
for(const lod of ['near','far']){
 const raw=Buffer.from(generate(lod)),m=parseGlb(raw);
 save(new URL(lod==='near'?'ilek.glb':'ilek-far.glb',out),raw);
 console.log(lod,m.triangles+' triangles',m.drawCalls+' draws',raw.length+' bytes');
}
save(new URL('game-colliders.json',out),JSON.stringify({schema:'0711-ilek-collision/1',origin,lod2Id,ground:collision,foundationBottom,foundationRing,connectorRing},null,2)+'\n');
