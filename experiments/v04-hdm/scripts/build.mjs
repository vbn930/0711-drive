import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {generate} from './model.mjs';
import {buildColliders} from './build-colliders.mjs';
const args=process.argv.slice(2);
if(args.some(a=>!['--check','--grey'].includes(a))||args.includes('--check')&&args.includes('--grey'))throw Error('Usage: build.mjs [--check | --grey]');
const check=args.includes('--check'),clay=args.includes('--grey');
const dir=fileURLToPath(new URL(clay?'../../../output/hdm-grey/':'../glb/',import.meta.url));
for(const lod of ['near','far']){
 const name='hdm'+(lod==='far'?'-far':'')+'.glb',out=path.join(dir,name),bytes=Buffer.from(generate(lod,{clay}));
 if(check){if(!fs.existsSync(out)||!fs.readFileSync(out).equals(bytes)){console.error(name+': differs');process.exitCode=1;}else console.log(name+': identical '+bytes.length+' bytes');}
 else {fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(out,bytes); console.log(name+': '+bytes.length+' bytes'+(clay?' grey mass only':''));}
}

if(!clay)buildColliders(check);
