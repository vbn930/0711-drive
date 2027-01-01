import fs from 'node:fs';
import {generate,colliderSource} from './model.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
const a=process.argv.slice(2),check=a.includes('--check'),shape=a.includes('--shape');
if(a.some(x=>!['--check','--shape'].includes(x)) || check&&shape)throw Error('Usage: build.mjs [--check | --shape]');
const dir=new URL('../glb/',import.meta.url);
if(!check)fs.mkdirSync(dir,{recursive:true});
function save(name,bytes){const p=new URL(name,dir),b=Buffer.from(bytes);if(check){if(!fs.existsSync(p)||!fs.readFileSync(p).equals(b))throw Error('Regeneration mismatch '+name);}else fs.writeFileSync(p,b);}
for(const [kind,name] of [['all','sportzentrum'],['institution','sportzentrum-institute'],['hall','sportzentrum-hall']]){
 for(const far of [false,true]){
  const r=generate(kind,far,shape),m=parseGlb(Buffer.from(r)),name0=name+(far?'-far':'')+'.glb';save(name0,r);
  console.log(name0,m.triangles,'triangles',m.drawCalls,'draws',r.length,'bytes');
 }
 if(kind!=='all')save(name+'-colliders.json',JSON.stringify(colliderSource(kind),null,2)+'\n');
}
