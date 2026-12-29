/** Server-side asset projection. Never imports this module into the browser. */
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import { effectiveAssetBytes } from './overrides.mjs';
import { ADAPTERS } from './adapters.mjs';

const OVERRIDES = 'data/world-placement-overrides.json';
const assets=Object.fromEntries(Object.entries(ADAPTERS).map(([type,spec])=>[spec.url,type]));

export function worldPlacementPlugin() {
  let root, dist;
  return {
    name: 'world-placement-assets',
    // Serve only the two actual public asset URLs, before static middleware.
    // No HTTP write endpoint, path parameters or arbitrary file access.
    configResolved(config) {
      root = config.root;
      dist = path.resolve(root,config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req,res,next)=>{
        let url;
        try{url=decodeURIComponent((req.url??'').split(/[?#]/,1)[0]);}catch{res.statusCode=400;res.end('Bad URL');return;}
        if(url.includes('/data/world-placement-overrides.json')||url.includes('/scripts/world-placement/')||url.includes('/output/world-placement/')||url.includes('/data/.world-placement-overrides.')){res.statusCode=403;res.end('Developer-only source');return;}
        const kind=assets[url];
        if(!kind || (req.method!=='GET' && req.method!=='HEAD'))return next();
        try {
          const bytes=effectiveAssetBytes(root,kind);
          res.statusCode=200;
          res.setHeader('Content-Type','application/json; charset=utf-8');
          res.setHeader('Content-Length',String(bytes.length));
          res.setHeader('Cache-Control','no-store');
          res.end(req.method==='HEAD'?undefined:bytes);
        } catch(error) {
          res.statusCode=500;
          // Detailed error stays in the developer console, not HTTP response.
          server.config.logger.error(String(error));
          res.end('Invalid world placement overrides');
        }
      });
      const file=path.resolve(root,OVERRIDES);
      server.watcher.add(path.dirname(file));
      const changed=(p)=>{if(path.resolve(root,p)===file)server.ws.send({type:'full-reload'});};
      server.watcher.on('add',changed).on('change',changed).on('unlink',changed);
      server.httpServer?.once('close',()=>{
        server.watcher.off('add',changed).off('change',changed).off('unlink',changed);
      });
    },
    // The existing world-assets plugin first copies the original licensed tree.
    // Order=post and sequential guarantee only the two generated output files
    // are replaced, after that copy, and only if bytes differ.
    writeBundle: {
      order:'post', sequential:true,
      handler(){
        for(const [url,kind] of Object.entries(assets)){
          const target=path.resolve(dist,url.slice(1));
          const bytes=effectiveAssetBytes(root,kind);
          if(!fs.readFileSync(target).equals(bytes)){const tmp=target+'.'+randomUUID()+'.tmp';try{fs.writeFileSync(tmp,bytes,{flag:'wx'});fs.renameSync(tmp,target);}finally{fs.rmSync(tmp,{force:true});}}
        }
      }
    }
  };
}
