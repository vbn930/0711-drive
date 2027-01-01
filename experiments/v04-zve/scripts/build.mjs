import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {generate} from './model.mjs';
const args=process.argv.slice(2);
if(args.some(a=>!['--check','--grey'].includes(a))||args.includes('--check')&&args.includes('--grey'))throw Error('Usage: build.mjs [--check | --grey]');
const check=args.includes('--check'),clay=args.includes('--grey');
const dir=fileURLToPath(new URL(clay?'../../../output/zve-grey/':'../glb/',import.meta.url));
for(const lod of ['near','far']){
 const name='zve'+(lod==='far'?'-far':'')+'.glb',out=path.join(dir,name),bytes=Buffer.from(generate(lod,{clay}));
 if(check){if(!fs.existsSync(out)||!fs.readFileSync(out).equals(bytes)){console.error(name+': differs');process.exitCode=1;}else console.log(name+': identical '+bytes.length+' bytes');}
 else {fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(out,bytes); console.log(name+': '+bytes.length+' bytes'+(clay?' grey mass only':''));}
}

// The delivered runtime collision source is a deterministic derivative of the actual near GLB.
if(!clay&&!process.exitCode)execFileSync(process.execPath,[fileURLToPath(new URL('./build-colliders.mjs',import.meta.url)),...(check?['--check']:[])],{stdio:'inherit'});
