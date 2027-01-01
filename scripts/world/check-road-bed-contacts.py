"""Audit ground contact deltas against round 1, without moving model assets."""
import argparse,csv,json,math,gzip,struct,sys
from collections import Counter
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parent))
from steep_ground import reference_packs
from heights_codec import decode_pack_raw
from buildings_codec import load_buildings_file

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

def segment_breaks_world(a,b,step,x0=0.,z0=0.):
    cuts={0.,1.}
    for lo,hi,origin in [(a[0],b[0],x0),(a[2],b[2],z0),(a[0]+a[2],b[0]+b[2],x0+z0)]:
        if abs(hi-lo)<1e-12:continue
        for k in range(math.floor((min(lo,hi)-origin)/step),math.ceil((max(lo,hi)-origin)/step)+1):
            v=origin+k*step
            if min(lo,hi)<=v<=max(lo,hi):
                t=(v-lo)/(hi-lo)
                if 0<t<1:cuts.add(float(t))
    return cuts

def ring_points_exact(ring,spacing,old,new,detail):
    # Exact breakpoints of the piecewise-linear old/new surfaces along every
    # ring edge: coarse grid lines and SW-NE diagonals, the refined patch's
    # finer grid/diagonals, and zero crossings of new-or-old minus foundation.
    dx0,dz0,dx1,dz1,ds=detail
    for a,b in zip(ring,np.roll(ring,-1,axis=0)):
        cuts=segment_breaks_world(a,b,2.5)
        lo=[min(a[0],b[0]),min(a[2],b[2])];hi=[max(a[0],b[0]),max(a[2],b[2])]
        if hi[0]>=dx0 and lo[0]<=dx1 and hi[1]>=dz0 and lo[1]<=dz1:
            for lo_,hi_,org in [(a[0],b[0],0.),(a[2],b[2],0.),(a[0]+a[2],b[0]+b[2],0.)]:
                if abs(hi_-lo_)<1e-12:continue
                for k in range(math.floor((min(lo_,hi_)-org)/ds),math.ceil((max(lo_,hi_)-org)/ds)+1):
                    v=org+k*ds
                    if not (min(lo_,hi_)<=v<=max(lo_,hi_)):continue
                    t=(v-lo_)/(hi_-lo_)
                    if not (0<t<1):continue
                    x,z=a[0]+t*(b[0]-a[0]),a[2]+t*(b[2]-a[2])
                    if dx0-1e-9<=x<=dx1+1e-9 and dz0-1e-9<=z<=dz1+1e-9:cuts.add(float(t))
        base=sorted(cuts)
        def val(t):
            x,z=a[0]+t*(b[0]-a[0]),a[2]+t*(b[2]-a[2]);y=a[1]+t*(b[1]-a[1])
            return old(x,z),new(x,z),y
        extra=set()
        for lo_t,hi_t in zip(base[:-1],base[1:]):
            bo,no,yo=val(lo_t);bh,nh,yh=val(hi_t)
            if None in (bo,no,bh,nh):continue
            for f0,f1 in [(no-yo,nh-yh),(bo-yo,bh-yh)]:
                if f0*f1<0:
                    extra.add(lo_t+(hi_t-lo_t)*(-f0)/(f1-f0))
        cuts.update(extra)
        ts=sorted(cuts)
        count=max(1,int(np.ceil(np.linalg.norm((b-a)[[0,-2]])/spacing)))
        ts=sorted(set(ts)|{float(t) for t in np.arange(count)/count})
        for t in ts:yield a+(b-a)*t

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--out',type=Path,default=ROOT/'output/steep-roads/contacts');a=parser.parse_args();a.out.mkdir(parents=True,exist_ok=True)
    m=read(CAMPUS/'manifest.json');orig,prior=reference_packs();final=decode_pack_raw((CAMPUS/'heights.bin').read_bytes(),m)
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
        d=c['terrain'].get('detail')
        detail=(wx+d['x'],wz+d['z'],wx+d['x']+(d['width']-1)*d['spacing'],wz+d['z']+(d['height']-1)*d['spacing'],d['spacing']) if d else (1e30,1e30,-1e30,-1e30,1.)
        for b in load_buildings_file(CAMPUS/c['buildings']['file'])['buildings']:
            worst=0.;delta=0.;site=None;total=0
            for sf in b['surfaces']:
                if sf['kind']!='ground':continue
                for q in sf['rings']:
                    for x,y,z in ring_points_exact(np.asarray(q).reshape(-1,3)+[wx,0,wz],.5,old,new,detail):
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
    with (a.out/'moved-anchors.csv').open('w',newline='',encoding='utf-8') as f:
        w=csv.writer(f);w.writerow(['type','id','x','z','priorGroundY','newGroundY','deltaM']);w.writerows(moved)
    with (a.out/'buildings-contact.csv').open('w',newline='',encoding='utf-8') as f:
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
    (a.out/'summary.json').write_text(json.dumps(summary,indent=2,ensure_ascii=False)+'\n',encoding='utf-8')
    print(json.dumps({**summary,'buildingContactErrorsAbove10cm':len(new_contact_errors),'stationSitesOver4cm':len(station_sites)},indent=2))
    if missing or new_contact_errors or station_sites:raise SystemExit(1)

if __name__=='__main__':main()
