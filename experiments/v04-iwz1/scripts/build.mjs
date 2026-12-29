import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {generate} from './model.mjs';
import {collisionData,canonicalColliderText} from './colliders.mjs';
const finalDir=fileURLToPath(new URL('../glb/',import.meta.url));
const args=process.argv.slice(2);
if(args.some(a=>!['--check','--grey'].includes(a))||args.includes('--check')&&args.includes('--grey'))throw Error('Usage: build.mjs [--check | --grey]');
const check=args.includes('--check'), clay=args.includes('--grey');
const dir=clay?fileURLToPath(new URL('../../../output/iwz1-grey/',import.meta.url)):finalDir;
for(const lod of ['near','far']){
 const name='iwz1'+(lod==='far'?'-far':'')+'.glb',out=path.join(dir,name);
 const bytes=Buffer.from(generate(lod,{clay}));
 if(check){if(!fs.existsSync(out)||!fs.readFileSync(out).equals(bytes)){console.error(name+': differs');process.exitCode=1;}else console.log(name+': identical '+bytes.length+' bytes');}
 else {fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(out,bytes); console.log(name+': '+bytes.length+' bytes'+(clay?' grey mass only':''));}
}

if(!clay){
 const file=fileURLToPath(new URL('../colliders.json',import.meta.url)),text=JSON.stringify(collisionData(),null,2)+'\n';
 if(check){if(!fs.existsSync(file)||canonicalColliderText(fs.readFileSync(file,'utf8'))!==text){console.error('colliders.json differs');process.exitCode=1;}else console.log('colliders.json identical');}
 else {fs.writeFileSync(file,text);console.log('colliders.json generated');}
}
