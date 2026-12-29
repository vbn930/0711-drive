import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {generate, carColliders} from './model.mjs';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {triangles} from '../../../tools/building-kit/lib/geometry.mjs';
const args=process.argv.slice(2);
if(args.some(a=>!['--check','--grey'].includes(a))||args.includes('--check')&&args.includes('--grey'))throw Error('Usage: build.mjs [--check | --grey]');
const check=args.includes('--check'),clay=args.includes('--grey');
const dir=fileURLToPath(new URL(clay?'../../../output/eti-grey/':'../glb/',import.meta.url));
const files=[];
const models={};
for(const lod of ['near','far']){
 const name='eti'+(lod==='far'?'-far':'')+'.glb',bytes=Buffer.from(generate(lod,{clay}));
 files.push([name,bytes]);
 if(!clay)models[lod]=parseGlb(bytes);
}
if(!clay){
 const stats={nearTriangles:models.near.triangles,nearDrawCalls:models.near.drawCalls,farTriangles:models.far.triangles,farDrawCalls:models.far.drawCalls};
 const summary={id:'eti',lod2Id:'DEBW_5221000Qxmf',position:[-322,0,-310],rotationDeg:-3.868,stats,ground:carColliders(triangles(models.near).list)};
 files.push(['eti.json',Buffer.from(JSON.stringify(summary,null,1)+'\n')]);
}
let same=true;
for(const [name,bytes] of files){
 const out=path.join(dir,name);
 if(check){
  const old=fs.existsSync(out)?fs.readFileSync(out):Buffer.alloc(0);
  const equal=name.endsWith('.json')?old.toString().replaceAll('\r\n','\n')===bytes.toString():old.equals(bytes);
  if(!equal){same=false;console.error(name+': differs');} else console.log(name+': identical '+bytes.length+' bytes');
 } else {fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(out,bytes); console.log(name+': '+bytes.length+' bytes'+(clay&&name.endsWith('.glb')?' grey mass only':''));}
}
if(check&&!same)process.exitCode=1;
