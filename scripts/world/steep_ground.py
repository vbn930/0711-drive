"""Rebuild the gameplay road bed from pinned source terrain and verify assets."""
from __future__ import annotations
import gzip, hashlib, json, struct, sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parent))
from heights_codec import decode_pack_raw, encode_pack_raw, LEGACY, GRADIENT

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
NOTICE = ' DGM1 ground under roads levelled into a gameplay road bed; see scripts/world/STEEP-ROADS.md.'

def sha(raw): return hashlib.sha256(raw).hexdigest()

def read_meta():
    return json.loads((HERE/'steep-ground.json').read_text(encoding='utf-8'))

def reference_packs(meta=None):
    meta=meta or read_meta()
    raw=gzip.decompress((HERE/'road-bed-source.i16.gz').read_bytes())
    delta=gzip.decompress((HERE/'road-bed-round1-delta.i16.gz').read_bytes())
    if sha(raw)!=meta['originalPackSha256'] or len(raw)!=len(delta):
        raise ValueError('Pinned source baseline mismatch')
    round1=(np.frombuffer(raw,'<i2').astype(np.int32)+np.frombuffer(delta,'<i2')).astype('<i2').tobytes()
    if sha(round1)!=meta['round1PackSha256']:
        raise ValueError('Pinned round-one baseline mismatch')
    return raw,round1

def detail_hash(detail):
    # JSON serialization uses exact canonical input types, including fractional
    # final border millimetres. This is build-time metadata, not a second grid.
    return sha(json.dumps(detail,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode())

def update_metadata(raw, manifest):
    pack=manifest['heightsPack']
    encoded=encode_pack_raw(raw, manifest)
    pack['bytes']=len(encoded)
    pack['sha256']=sha(encoded)
    for chunk in manifest['chunks']:
        t=chunk['terrain']; data=raw[t['byteOffset']:t['byteOffset']+t['bytes']]
        v=np.frombuffer(data,'<i2')
        t['sha256']=sha(data); t['minY']=round(float(v.min())*.01,2); t['maxY']=round(float(v.max())*.01,2)
    return encoded

def detail_to_manifest(manifest, detail):
    for chunk in manifest['chunks']:
        x,_,z=chunk['worldPosition']
        if x<=detail['x']<x+manifest['chunkSize'] and z<=detail['z']<z+manifest['chunkSize']:
            d={**detail,'x':detail['x']-x,'z':detail['z']-z}
            chunk['terrain']['detail']=d
            return chunk['id'],d
    raise ValueError('Road bed detail outside campus')

def verify_detail(raw,manifest,meta):
    details=[(c,c['terrain']['detail']) for c in manifest['chunks'] if 'detail' in c['terrain']]
    if len(details)!=1:raise ValueError('Expected exactly one named road-bed refinement')
    c,d=details[0];t=c['terrain'];size=manifest['chunkSize'];step=t['spacing'];ds=d['spacing']
    if c['id']!=meta['detailChunk'] or detail_hash(d)!=meta['detailSha256']:
        raise ValueError('Road bed detail digest mismatch')
    w,h=d['width'],d['height'];x,z=d['x'],d['z'];x1=x+(w-1)*ds;z1=z+(h-1)*ds
    if not (0<x<x1<size and 0<z<z1<size and ds>0 and step%ds==0 and all(v%step==0 for v in (x,z,x1,z1)) and 2<=w<=101 and 2<=h<=101 and len(d['heightsMm'])==w*h):
        raise ValueError('Invalid aligned detail bounds')
    g=np.frombuffer(raw[t['byteOffset']:t['byteOffset']+t['bytes']],'<i2').reshape(t['height'],t['width'])*.01
    fine=np.asarray(d['heightsMm'],float).reshape(h,w)*.001
    if not np.isfinite(fine).all():raise ValueError('Invalid detail height')
    # Boundary sample agreement: exactly the same piecewise-linear coarse edge,
    # including the half/quarter-centimetre values at intermediate nodes.
    for j in range(h):
        for i in range(w):
            if i not in (0,w-1) and j not in (0,h-1):continue
            u0=(x+i*ds)/step;v0=(z+j*ds)/step;a=int(u0);b=int(v0);u=u0-a;v=v0-b
            nw,ne,sw,se=g[b,a],g[b,a+1],g[b+1,a],g[b+1,a+1]
            y=nw+u*(ne-nw)+v*(sw-nw) if u+v<=1 else se+(1-u)*(sw-se)+(1-v)*(ne-se)
            if abs(y-fine[j,i])>1e-7:raise ValueError(f'Road bed detail border discontinuity {i},{j}')
    print(f'Road bed refinement {c["id"]}: {w}x{h}, {ds} m; exact border verified')

def apply_correction(campus,terrain=None):
    # Import the solver only on the source-generation path; regular offline
    # validation does not require scipy, OSQP or downloaded source archives.
    from road_bed import generate
    from road_bed_detail import generate_detail
    if terrain is None:
        from common import Terrain
        terrain=Terrain()
    manifest_path=campus/'manifest.json'; pack_path=campus/'heights.bin'
    manifest=json.loads(manifest_path.read_text(encoding='utf-8'));meta=read_meta()
    encoding=manifest['heightsPack'].get('encoding',LEGACY)
    if encoding not in (LEGACY,GRADIENT): raise ValueError(f'unsupported heights encoding {encoding!r}')
    original,prior=reference_packs(meta)
    source_raw=decode_pack_raw(pack_path.read_bytes(), manifest)
    if source_raw!=original:raise ValueError('Source-generated terrain does not match pinned DGM1')
    roads=json.loads((ROOT/'assets/world/roads.json').read_text())
    raw=generate(original,manifest,roads,terrain,prior,campus)
    if sha(raw)!=meta['correctedPackSha256']:raise ValueError('Road bed solver output differs from pinned build')
    detail=generate_detail(prior,raw,manifest,roads,terrain,campus)
    detail_to_manifest(manifest,detail);verify_detail(raw,manifest,meta)
    encoded=update_metadata(raw,manifest)
    if NOTICE not in manifest['modifications']:manifest['modifications'] += NOTICE
    pack_path.write_bytes(encoded)
    manifest_path.write_text(json.dumps(manifest,ensure_ascii=False,indent=1)+'\n',encoding='utf-8',newline='\n')

def check_correction(campus):
    manifest=json.loads((campus/'manifest.json').read_text(encoding='utf-8'));raw=decode_pack_raw((campus/'heights.bin').read_bytes(),manifest);meta=read_meta()
    original,_=reference_packs(meta)
    if sha(raw)!=meta['correctedPackSha256']:raise ValueError('Road bed terrain pack mismatch')
    rebuilt=json.loads(json.dumps(manifest));encoded=update_metadata(raw,rebuilt)
    if encoded!=(campus/'heights.bin').read_bytes():raise ValueError('Road bed encoded pack mismatch')
    if rebuilt!=manifest or NOTICE not in manifest['modifications']:raise ValueError('Road bed manifest metadata differs')
    verify_detail(raw,manifest,meta)
    print(f'Pinned source/road bed SHA-256: {sha(original)} -> {sha(raw)}')
    return original

if __name__ == '__main__':
    import argparse
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('action',choices=['apply','check']);p.add_argument('--campus',type=Path,default=ROOT/'assets/world/campus');a=p.parse_args()
    (apply_correction if a.action=='apply' else check_correction)(a.campus)
