"""Deterministic, reversible local source-fit correction of the packed DGM grid."""
from __future__ import annotations
import hashlib, json, struct
from pathlib import Path

def sha(raw): return hashlib.sha256(raw).hexdigest()

def transform_pack(raw, chunks, meta, reverse=False):
    start = meta['correctedPackSha256' if reverse else 'originalPackSha256']
    end = meta['originalPackSha256' if reverse else 'correctedPackSha256']
    if sha(raw) != start:
        raise ValueError(f'STEEPROADS expected exact source pack {start}, got {sha(raw)}')
    corrected = bytearray(raw)
    nodes = {}
    for group in meta['groups']:
        fit = group['sourceFit']
        if not (fit['accepted'] and fit['postHeightRms'] <= min(fit['preHeightRms']+.005,.06) and fit['postGradientRms'] <= fit['preGradientRms']+.002 and fit['postCenterRms'] <= min(fit['preCenterRms']+.01,.06) and fit['postSupportRms'] <= fit['preSupportRms']+.025):
            raise ValueError(f'STEEPROADS source-fit gate failed for group {group["id"]}')
        for d in group['deltas']:
            x,z = d['gridX'],d['gridZ']
            if (x,z) in nodes or x%2.5 or z%2.5 or not (abs(d['deltaCm']) <= 20 and d['newCm'] - d['oldCm'] == d['deltaCm']):
                raise ValueError(f'STEEPROADS invalid node {x},{z}')
            nodes[x,z] = d
    found=set()
    for chunk in chunks:
        ox,_,oz=chunk['worldPosition']; t=chunk['terrain']
        for (x,z), d in nodes.items():
            if ox <= x <= ox + (t['width']-1)*t['spacing'] and oz <= z <= oz + (t['height']-1)*t['spacing']:
                i,j=round((x-ox)/t['spacing']),round((z-oz)/t['spacing'])
                idx=t['byteOffset']+2*(j*t['width']+i)
                prior,after=(d['newCm'],d['oldCm']) if reverse else (d['oldCm'],d['newCm'])
                if struct.unpack_from('<h',corrected,idx)[0] != prior:
                    raise ValueError(f'STEEPROADS old height mismatch {chunk["id"]} {x},{z}')
                struct.pack_into('<h',corrected,idx,after); found.add((x,z))
    if found != set(nodes) or sha(corrected) != end:
        raise ValueError(f'STEEPROADS reconstructed hash mismatch (nodes {len(found)}, sha {sha(corrected)})')
    return bytes(corrected)

def update_metadata(raw, manifest):
    manifest['heightsPack']['sha256'] = sha(raw)
    for chunk in manifest['chunks']:
        t=chunk['terrain']; data=raw[t['byteOffset']:t['byteOffset']+t['bytes']]
        v=struct.unpack('<'+'h'*(len(data)//2),data)
        t['sha256']=sha(data); t['minY']=round(min(v)*.01,2); t['maxY']=round(max(v)*.01,2)

NOTICE = ' Local road-corridor DGM1 source-fit corrections (<=20 cm; see scripts/world/steep-ground.json).'

def read_meta():
    return json.loads(Path(__file__).with_name('steep-ground.json').read_text(encoding='utf-8'))

def apply_correction(campus):
    manifest_path=campus/'manifest.json'; pack_path=campus/'heights.bin'
    manifest=json.loads(manifest_path.read_text(encoding='utf-8'));meta=read_meta()
    raw=transform_pack(pack_path.read_bytes(),manifest['chunks'],meta)
    update_metadata(raw,manifest)
    manifest['modifications'] += NOTICE
    pack_path.write_bytes(raw)
    manifest_path.write_text(json.dumps(manifest,ensure_ascii=False,indent=1)+'\n',encoding='utf-8')

def check_correction(campus):
    manifest=json.loads((campus/'manifest.json').read_text(encoding='utf-8'));raw=(campus/'heights.bin').read_bytes();meta=read_meta()
    restored=transform_pack(raw,manifest['chunks'],meta,reverse=True)
    if transform_pack(restored,manifest['chunks'],meta) != raw:
        raise ValueError('STEEPROADS regeneration differs')
    rebuilt=json.loads(json.dumps(manifest));update_metadata(raw,rebuilt)
    if rebuilt != manifest or NOTICE not in manifest['modifications']:
        raise ValueError('STEEPROADS manifest metadata differs')
    print(f'STEEPROADS reversible exact regeneration: {sha(restored)} -> {sha(raw)}')
    return restored

if __name__ == '__main__':
    import argparse
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('action',choices=['apply','check']);p.add_argument('--campus',type=Path,default=Path(__file__).resolve().parents[2]/'assets/world/campus');a=p.parse_args()
    (apply_correction if a.action=='apply' else check_correction)(a.campus)
