"""Audit ground contact deltas against round 1, without moving model assets."""
import argparse,csv,json,math,gzip,struct
from collections import Counter
from pathlib import Path
import numpy as np
from steep_ground import reference_packs

ROOT=Path(__file__).resolve().parents[2]
WORLD=ROOT/'assets/world';CAMPUS=WORLD/'campus'
def read(p):return json.loads(Path(p).read_text(encoding='utf-8'))

def sampler(manifest,raw,detail):
    chunks={}
    size=manifest['chunkSize']
    for c in manifest['chunks']:
        x,_,z=c['worldPosition'];t=c['terrain'];v=np.frombuffer(raw[t['byteOffset']:t['byteOffset']+t['bytes']],'<i2').reshape(t['height'],t['width'])*.01
        d=t.get('detail') if detail else None
        chunks[x,z]=(v,t['spacing'],d,np.array(d['heightsMm']).reshape(d['height'],d['width'])*.001 if d else None)
    def height(grid,s,x,z):
        gx,gz=x/s,z/s;i,j=min(int(gx),grid.shape[1]-2),min(int(gz),grid.shape[0]-2)
        u,v=gx-i,gz-j;nw,ne,sw,se=grid[j,i],grid[j,i+1],grid[j+1,i],grid[j+1,i+1]
        return float(nw+u*(ne-nw)+v*(sw-nw) if u+v<=1 else se+(1-u)*(sw-se)+(1-v)*(ne-se))
    def sample(x,z):
        ix,iz=math.floor(x/size)*size,math.floor(z/size)*size
        key=(ix,iz)
        if key not in chunks:
            key=next((k for k in [(ix-size,iz),(ix,iz-size),(ix-size,iz-size)] if k in chunks and 0<=x-k[0]<=size and 0<=z-k[1]<=size),None)
            if key is None:return None
        grid,s,d,f=chunks[key];lx,lz=x-key[0],z-key[1]
        if d and d['x']<=lx<=d['x']+(d['width']-1)*d['spacing'] and d['z']<=lz<=d['z']+(d['height']-1)*d['spacing']:
            return height(f,d['spacing'],lx-d['x'],lz-d['z'])
        return height(grid,s,lx,lz)
    return sample

def ring_points(ring,spacing):
    for a,b in zip(ring,np.roll(ring,-1,axis=0)):
        count=max(1,int(np.ceil(np.linalg.norm((b-a)[[0,-1]])/spacing)))
        for t in np.arange(count)/count:yield a+(b-a)*t

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--out',type=Path,default=ROOT/'output/steep-roads/contacts');a=parser.parse_args();a.out.mkdir(parents=True,exist_ok=True)
    m=read(CAMPUS/'manifest.json');orig,prior=reference_packs();final=(CAMPUS/'heights.bin').read_bytes()
    old=sampler(m,prior,False);raw_source=sampler(m,orig,False);new=sampler(m,final,True)
    moved=[];missing=[];counts=Counter();building_results=[];new_contact_errors=[]
    def record(kind,id,x,z,foundation=None):
        b=old(x,z);v=new(x,z);counts[kind]+=1
        if b is None or v is None:missing.append((kind,id,x,z));return
        d=v-b
        if abs(d)>1e-8:moved.append((kind,id,x,z,b,v,d))
        if foundation is not None:
            err=max(0,abs(v-foundation)-abs(b-foundation))
            return err,d
    for zone,v in read(WORLD/'vegetation.json')['chunks'].items():
        for i,q in enumerate(v):record('tree',f'{zone}:{i}',q[0],q[1])
    for zone,v in read(WORLD/'street-furniture.json')['zones'].items():
        for i,q in enumerate(v):record('furniture:'+q['kind'],q.get('osmNodeId',f'{zone}:{i}'),q['x'],q['z'])
    for q in read(WORLD/'signs/signs.json')['signs']:record('sign',q['id'],q['x'],q['z'])
    route=read(CAMPUS/'route.json')
    for k in ('loop','spur'):
        for i,q in enumerate(route[k]):record('route',f'{k}:{i}',q[0],q[2])
    for i,q in enumerate(route['passThrough']):
        for j,pt in enumerate(q['centerline']):record('passage',f'{i}:{j}',pt[0],pt[1])
    for q in read(WORLD/'buildings/buildings.json')['buildings']:record('detailed-building-anchor',q['id'],q['worldPosition'][0],q['worldPosition'][2])
    for c in m['chunks']:
        wx,_,wz=c['worldPosition']
        for b in read(CAMPUS/c['buildings']['file'])['buildings']:
            worst=0.;delta=0.;site=None;total=0
            for sf in b['surfaces']:
                if sf['kind']!='ground':continue
                for q in sf['rings']:
                    for x,y,z in ring_points(np.asarray(q).reshape(-1,3)+[wx,0,wz],.5):
                        bf,v=old(x,z),new(x,z)
                        if bf is None or v is None:continue
                        total+=1
                        # Additional floating or burial relative to the actual
                        # mapped foundation, not merely a change toward it.
                        error=max(0.,abs(v-y)-abs(bf-y))
                        if error>worst:worst=error;site=(x,z,y,bf,v)
                        delta=max(delta,abs(v-bf))
            if total:building_results.append((b['id'],','.join(b['addresses']),total,worst,delta,site))
            if worst>.1:new_contact_errors.append((b['id'],b['addresses'],worst,site))
    station=read(WORLD/'station/station.json');station_max=0.;station_sites=[]
    for part in station['parts']:
        record('station-anchor',part['id'],part['position'][0],part['position'][2])
        for key in ('near','far'):
            data=gzip.decompress((WORLD/'station'/part[key]).read_bytes());jslen=struct.unpack_from('<I',data,12)[0];gltf=json.loads(data[20:20+jslen]);binary=data[28+jslen:]
            assert all(set(node)<= {'name','mesh'} for node in gltf['nodes'])
            points=[]
            for mesh in gltf['meshes']:
                for prim in mesh['primitives']:
                    q=gltf['accessors'][prim['attributes']['POSITION']];view=gltf['bufferViews'][q['bufferView']];off=view.get('byteOffset',0)+q.get('byteOffset',0)
                    assert q['componentType']==5126 and q['type']=='VEC3' and view.get('byteStride',12)==12
                    points.append(np.frombuffer(binary,dtype='<f4',count=q['count']*3,offset=off).reshape(-1,3))
            vertices=np.unique(np.vstack(points),axis=0)+part['position']
            for x,y,z in vertices:
                src=raw_source(x,z)
                if src is None or abs(y-src)>.65:continue
                bf,v=old(x,z),new(x,z)
                if bf is None or v is None:continue
                station_max=max(station_max,abs(v-bf))
                if abs(v-bf)>.04:station_sites.append((part['id'],key,x,z,bf,v))
    with (a.out/'moved-anchors.csv').open('w',newline='') as f:
        w=csv.writer(f);w.writerow(['type','id','x','z','priorGroundY','newGroundY','deltaM']);w.writerows(moved)
    with (a.out/'buildings-contact.csv').open('w',newline='') as f:
        w=csv.writer(f);w.writerow(['building','addresses','samples','maxAdditionalContactErrorM','maxGroundChangeM','worstSite']);w.writerows(building_results)
    # Largest actual surface change at coarse and refined vertices (extrema
    # of the common refinement of the two piecewise-linear surfaces).
    maxchange=(0.,None)
    for c in m['chunks']:
        x,_,z=c['worldPosition'];t=c['terrain'];d=t.get('detail')
        oldgrid=np.frombuffer(prior[t['byteOffset']:t['byteOffset']+t['bytes']],'<i2').reshape(t['height'],t['width'])
        newgrid=np.frombuffer(final[t['byteOffset']:t['byteOffset']+t['bytes']],'<i2').reshape(t['height'],t['width'])
        delta=(newgrid.astype(np.int32)-oldgrid.astype(np.int32))*.01
        jj,ii=np.unravel_index(np.argmax(np.abs(delta)),delta.shape)
        xx,zz=x+ii*t['spacing'],z+jj*t['spacing'];chg=new(xx,zz)-old(xx,zz)
        if abs(chg)>abs(maxchange[0]):maxchange=(chg,(xx,zz,c['id'],'coarse'))
        if d:
            for j in range(d['height']):
                for i in range(d['width']):
                    xx=x+d['x']+i*d['spacing'];zz=z+d['z']+j*d['spacing'];chg=new(xx,zz)-old(xx,zz)
                    if abs(chg)>abs(maxchange[0]):maxchange=(chg,(xx,zz,c['id'],'detail'))
    summary={'anchorCounts':dict(counts),'movedCounts':dict(Counter(q[0] for q in moved)),'missing':missing,'maxDynamicAnchorChangeM':max(abs(q[-1]) for q in moved),'buildingsChecked':len(building_results),'buildingGroundSamples':sum(q[2] for q in building_results),'maxAdditionalBuildingContactErrorM':max(q[3] for q in building_results),'buildingContactErrorsAbove10cm':new_contact_errors,'maxStationGroundChangeM':station_max,'stationSitesOver4cm':station_sites,'largestGroundChangeM':maxchange}
    (a.out/'summary.json').write_text(json.dumps(summary,indent=2,ensure_ascii=False)+'\n')
    print(json.dumps({**summary,'buildingContactErrorsAbove10cm':len(new_contact_errors),'stationSitesOver4cm':len(station_sites)},indent=2))
    if missing or new_contact_errors or station_sites:raise SystemExit(1)

if __name__=='__main__':main()
