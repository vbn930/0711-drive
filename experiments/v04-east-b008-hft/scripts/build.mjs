import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {generate} from './model.mjs';import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
const args=process.argv.slice(2);if(args.some(x=>!['--check','--grey'].includes(x))||args.includes('--check')&&args.includes('--grey'))throw Error('usage build.mjs [--check | --grey]');
const check=args.includes('--check'),grey=args.includes('--grey'),dir=fileURLToPath(new URL(grey?'../../../output/east-b008-hft-grey/':'../glb/',import.meta.url));
for(const lod of ['near','far']){const raw=generate(lod,{grey}),f=path.join(dir,`east-b008-hft${lod==='far'?'-far':''}.glb`),m=parseGlb(raw);
 if(check){if(!fs.existsSync(f)||!fs.readFileSync(f).equals(raw))throw Error(f+' differs');}else{fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(f,raw);}
 console.log(lod, m.triangles,'triangles', m.drawCalls,'draws',raw.length,'bytes');}
