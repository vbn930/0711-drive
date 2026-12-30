import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {generate} from './model.mjs';
const a=process.argv.slice(2);if(a.some(x=>!['--check','--grey'].includes(x))||a.includes('--check')&&a.includes('--grey'))throw Error('Usage: build.mjs [--check | --grey]');
const check=a.includes('--check'),grey=a.includes('--grey');
const dir=fileURLToPath(new URL(grey?'../../../output/east-b001-grey/':'../glb/',import.meta.url));
for(const lod of ['near','far']){const f=path.join(dir,'east-b001'+(lod==='far'?'-far':'')+'.glb'),b=generate(lod,{grey});if(check){if(!fs.existsSync(f)||!fs.readFileSync(f).equals(b)){console.error(f+' differs');process.exitCode=1;}}else{fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(f,b);}console.log(lod+' '+b.length+' bytes');}
