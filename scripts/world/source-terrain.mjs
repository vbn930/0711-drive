// Immutable surveyed DGM1 used for source classification and authored model
// regeneration. Gameplay geometry/physics must instead load manifest heights.
import fs from 'node:fs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
const base=new URL('./',import.meta.url);
export function readSourceTerrain(manifest){
 const m=JSON.parse(fs.readFileSync(new URL('steep-ground.json',base)));
 const raw=zlib.gunzipSync(fs.readFileSync(new URL('road-bed-source.i16.gz',base)));
 if(raw.length!==manifest.heightsPack.bytes||crypto.createHash('sha256').update(raw).digest('hex')!==m.originalPackSha256)throw Error('Pinned source terrain mismatch');
 return raw;
}
