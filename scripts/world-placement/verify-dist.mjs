/** Run after npm run build; fail if tool code or private reasons reach dist. */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {effectiveAssetBytes} from './overrides.mjs';
import {ADAPTERS} from './adapters.mjs';
const markers=['world-placement-overrides/1','world-placement-assets','WORLD_TOOL_CHROMIUM_PATH','world placement CLI (local only)','scripts/world-placement/','World placement: another placement writer'];
export function verifyPublicDist(root,outDir=path.resolve(root,'dist')) {
  let total=0,bundles=0,bytes=0,bundleBytes=0;
  function walk(dir){
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      const p=path.join(dir,entry.name),rel=path.relative(outDir,p).replaceAll('\\','/');
      if(/(^|\/)(world-placement|world-placement-overrides|overrides)([/.]|$)/.test(rel))throw Error('Dev placement path in release: '+rel);
      if(entry.isDirectory())walk(p);
      else if(entry.isFile()){
        const data=fs.readFileSync(p);total++;bytes+=data.length;
        if(/\.(js|mjs|html|json|map)$/.test(rel)){
          for(const marker of markers)if(data.includes(marker))throw Error('Dev placement code in release: '+rel+' '+marker);
        }
        if(/\.(js|mjs|css)$/.test(rel)){bundles++;bundleBytes+=data.length;}
      }
    }
  }
  walk(outDir);
  if(!bundles||!fs.existsSync(path.join(outDir,'index.html')))throw Error('No built game');
  for(const [type,spec] of Object.entries(ADAPTERS))
    if(!fs.readFileSync(path.join(outDir,spec.url.slice(1))).equals(effectiveAssetBytes(root,type)))throw Error('Public asset projection mismatch: '+spec.url);
  return {ok:true,files:total,bytes,bundles,bundleBytes};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try{console.log(JSON.stringify(verifyPublicDist(fileURLToPath(new URL('../../',import.meta.url)))));}
  catch(e){console.error(String(e));process.exitCode=1;}
}
