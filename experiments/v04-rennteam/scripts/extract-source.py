#!/usr/bin/env python3
"""Offline verification/re-extraction of the two small attributed LGL fixtures.
Usage: python extract-source.py LOD2_ZIP DGM_ZIP [--write]
No network in tests; archive digests are pinned to the game's source manifest.
"""
import argparse,hashlib,json,pathlib,zipfile,xml.etree.ElementTree as ET
parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('lod2',type=pathlib.Path);parser.add_argument('dgm',type=pathlib.Path);parser.add_argument('--write',action='store_true');args=parser.parse_args()
out=pathlib.Path(__file__).resolve().parents[1]/'source'
gml='{http://www.opengis.net/gml}';bldg='{http://www.opengis.net/citygml/building/1.0}'
def checked(path,key):
    fixture=json.loads((out/key).read_text());h=hashlib.sha256(path.read_bytes()).hexdigest()
    if h!=fixture['sha256']:raise ValueError(f'archive mismatch: {path.name} {h}')
    z=zipfile.ZipFile(path);m=[x for x in z.namelist() if x.endswith(fixture['member'])]
    if len(m)!=1:raise ValueError('member not unique')
    return fixture,z,m[0]
l,z,m=checked(args.lod2,'lod2-extract.json');found=None
with z.open(m) as f:
    for _,obj in ET.iterparse(f,events=['end']):
        if obj.attrib.get(gml+'id')==l['id']:found=obj;break
if found is None:raise ValueError('building not found')
surfaces=[]
for kind in ['GroundSurface','RoofSurface','WallSurface']:
    for s in found.findall('.//'+bldg+kind):
        xyz=list(map(float,s.find('.//'+gml+'posList').text.split()))
        ring=[[round(xyz[i]-508000,3),round(xyz[i+2]-450,3),round(5399000-xyz[i+1],3)] for i in range(0,len(xyz)-3,3)]
        surfaces.append({'kind':kind,'ring':ring})
assert l['surfaces']==surfaces
d,z,m=checked(args.dgm,'dgm1-extract.json');rows=[[None]*d['width'] for _ in range(d['height'])]
with z.open(m) as f:
    for line in f:
        e,n,h=map(float,line.split())
        x=e-508000-d['firstWorldXZ'][0];zz=5399000-n-d['firstWorldXZ'][1]
        if 0<=x<d['width'] and 0<=zz<d['height']:rows[round(zz)][round(x)]=round((h-d['baseNHN'])*1000)
assert rows==d['relativeHeightsMm']
if args.write:
    l['surfaces']=surfaces;d['relativeHeightsMm']=rows
    (out/'lod2-extract.json').write_text(json.dumps(l,indent=2)+'\n')
    (out/'dgm1-extract.json').write_text(json.dumps(d,separators=(',',':'))+'\n')
print(f"Verified {len(surfaces)} LoD2 surfaces and {d['width']*d['height']} DGM1 points from pinned archives.")
