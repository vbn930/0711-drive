// Independent audit of the actual delivered meshes and packed numerical masks.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { parseFarNight } from '../../src/buildings3d/farNight.ts';
import { auditProjection,readNightMeta,projectionGate,projectionGeometryMatches,MAX_DELTA,MAX_CHROMA,MAX_PATTERN,MAX_TRANSPORT } from './night-projection.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
const registry=JSON.parse(fs.readFileSync(path.join(root,'assets/world/buildings/buildings.json')));
const darkReasons={nwz1:{N:'solid end facade in committed near model',S:'solid end facade in committed near model'},library:{S:'near model has no direct outward emitting surface on this facade'},iz:{S:'near model has no direct outward emitting surface on this facade',W:'near model has no direct outward emitting surface on this facade'}};
const delivered=f=>zlib.gunzipSync(fs.readFileSync(path.join(root,'assets/world/buildings',f)));
export function checkDeliveredNight(id){
 const e=registry.buildings.find(b=>b.id===id);if(!e)return null;
 const source=f=>fs.readFileSync(path.join(root,e.source,path.basename(f,'.gz'))),near=delivered(e.detailedGlb),far=delivered(e.distantGlb),meta=readNightMeta(far);
 const geometry=near.equals(source(e.detailedGlb))&&projectionGeometryMatches(source(e.distantGlb),far),valid=!!parseFarNight(meta);
 if(!geometry||!valid)return {name:'night near/far projection',result:'fail',detail:`delivery source geometry ${geometry?'unchanged':'changed'}; numeric projection ${valid?'valid':'missing or invalid'}`};
 const rows=auditProjection(id,near,far,e.worldPosition[1]);
 const dark=rows.filter(s=>s.near.brightness<.1).map(s=>({side:s.side,reason:darkReasons[id]?.[s.side]??'no direct near-window radiance in the committed geometry'}));
 const ok=projectionGate(rows),summary=rows.map(s=>`${s.side} ${s.near.brightness.toFixed(2)}/${s.far.brightness.toFixed(2)} (Δ ${(s.delta*100).toFixed(2)}%; 8×8 L1 ${(s.pattern*100).toFixed(1)}%; transport ${(s.transport*100).toFixed(1)}%; unsupported ${s.unsupportedCells}/${s.unlitDepthCells})`).join('; ');
 return {name:'night near/far projection',result:ok?'pass':'fail',detail:`${summary}; brightness limit ${MAX_DELTA*100}%, chroma L1 ${MAX_CHROMA}, 8×8 pattern L1 ${MAX_PATTERN} or adjacent-pane transport ${MAX_TRANSPORT}; <2 equivalent m² absolute Δ≤1; unsupported cells 0; ${dark.length?'dark direction(s): '+dark.map(d=>`${d.side} ${d.reason}`).join('; '):'no dark direction'}`,metrics:{rows,dark}};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2),ids=args.filter(a=>!a.startsWith('--'));
 const results=registry.buildings.filter(b=>!ids.length||ids.includes('all')||ids.includes(b.id)).map(b=>({id:b.id,checks:[checkDeliveredNight(b.id)]}));
 if(args.includes('--json'))console.log(JSON.stringify({results}));else for(const r of results)console.log(`${r.checks[0].result.toUpperCase()} ${r.id}: ${r.checks[0].detail}`);
 process.exitCode=results.some(r=>r.checks[0].result==='fail')?1:0;
}
