"""Generate one shared, centimetre-encoded road bed from pinned DGM1 and OSM roads.

Road targets come from sampled/smoothed centre lines, not adjoining banks.
The constrained projection fixes all terrain cells touching a road strip,
with triangle-specific separating axes, while shared grid nodes unify seams and junctions.
The source build uses the same algorithm; no new runtime geometry or data.
"""
from pathlib import Path
import json, hashlib, argparse, gzip, struct
import numpy as np
from scipy.ndimage import gaussian_filter1d, distance_transform_edt
from scipy.sparse import coo_matrix, diags, vstack, hstack, eye, block_diag, csc_matrix
from buildings_codec import load_buildings_file
from common import Terrain, E0, N0, H0
import osqp

ROOT=Path(__file__).resolve().parents[2]
STEP=2.5
ALONG=.24
ACROSS=.135
CROSS_TARGET=.06
PROFILE_SIGMA_M=2.5
BLEND_M=7.5

def sha(b): return hashlib.sha256(b).hexdigest()

def unpack(raw,m):
    x0=min(c['worldPosition'][0] for c in m['chunks']); z0=min(c['worldPosition'][2] for c in m['chunks'])
    x1=max(c['worldPosition'][0]+m['chunkSize'] for c in m['chunks']); z1=max(c['worldPosition'][2]+m['chunkSize'] for c in m['chunks'])
    h=np.full((round((z1-z0)/STEP)+1,round((x1-x0)/STEP)+1),np.nan)
    for c in m['chunks']:
        x,_,z=c['worldPosition']; t=c['terrain']; i,j=round((x-x0)/STEP),round((z-z0)/STEP)
        a=np.frombuffer(raw[t['byteOffset']:t['byteOffset']+t['bytes']],'<i2').reshape(t['height'],t['width'])*.01
        h[j:j+t['height'],i:i+t['width']]=a
    return h,x0,z0

def repack(h,m,x0,z0):
    chunks=[]
    for c in m['chunks']:
        x,_,z=c['worldPosition']; t=c['terrain'];i,j=round((x-x0)/STEP),round((z-z0)/STEP)
        chunks.append(np.rint(h[j:j+t['height'],i:i+t['width']]*100).astype('<i2').tobytes())
    return b''.join(chunks)

def profile(road,terrain):
    p=np.asarray(road['points'],float)
    if road['closed']: p=np.vstack([p,p[0]])
    good=np.r_[True,np.linalg.norm(np.diff(p,axis=0),axis=1)>1e-8];p=p[good]
    d=np.linalg.norm(np.diff(p,axis=0),axis=1);s=np.r_[0,np.cumsum(d)]
    t=np.linspace(0,s[-1],max(2,int(np.ceil(s[-1]))+1))
    xx=np.interp(t,s,p[:,0]);zz=np.interp(t,s,p[:,1])
    y=terrain.sample(E0+xx,N0-zz)-H0
    sigma=PROFILE_SIGMA_M/(t[1]-t[0])
    y=gaussian_filter1d(y,sigma,mode='nearest')
    return p,s,t,y

def segment_breaks(a,b,step,x0=0.,z0=0.):
    """Samples at every triangle-boundary crossing along a 3D ring edge."""
    cuts={0.}
    for lo,hi,origin in [(a[0],b[0],x0),(a[2],b[2],z0),(a[0]+a[2],b[0]+b[2],x0+z0)]:
        if abs(hi-lo)<1e-10:continue
        for k in range(int(np.floor((min(lo,hi)-origin)/step))+1,int(np.ceil((max(lo,hi)-origin)/step))):
            t=(origin+k*step-lo)/(hi-lo)
            if 0<t<1:cuts.add(float(t))
    return sorted(cuts)

def generate(raw,m,roads,terrain,prior_raw,campus_dir=ROOT/'assets/world/campus'):
    original,x0,z0=unpack(raw,m)
    prior,_,_=unpack(prior_raw,m)
    nr,nc=original.shape; n=nr*nc
    score=np.zeros(n); weights=np.zeros(n)
    rows=[]; cols=[]; vals=[]; bounds=[]; center_flags=[]
    active=np.zeros(n,bool)
    # A rectangle/cell SAT test first bounds candidate cells, then the
    # triangle separating axes keep only intersected triangles.
    row_keys=[]
    def constraint(ids,coeff,bound,center):
        row=len(bounds)
        row_keys.append((ri,k))
        rows.extend([row]*3);cols.extend(ids);vals.extend(coeff);bounds.append(bound);center_flags.append(center)
    for ri,r in enumerate(roads['roads']):
        p,s,t,y=profile(r,terrain);w=r['halfWidth']
        for k,(a,b) in enumerate(zip(p[:-1],p[1:])):
            u=(b-a)/(s[k+1]-s[k]);L=s[k+1]-s[k];nx,nz=-u[1],u[0]; ux,uz=u
            xmin=min(a[0],b[0])-abs(nx)*w;xmax=max(a[0],b[0])+abs(nx)*w
            zmin=min(a[1],b[1])-abs(nz)*w;zmax=max(a[1],b[1])+abs(nz)*w
            i0=max(0,int(np.floor((xmin-x0)/STEP)));i1=min(nc-2,int(np.floor((xmax-x0)/STEP)))
            j0=max(0,int(np.floor((zmin-z0)/STEP)));j1=min(nr-2,int(np.floor((zmax-z0)/STEP)))
            nodes=set()
            for j in range(j0,j1+1):
                for i in range(i0,i1+1):
                    # projections of cell centre, with half-cell support radius
                    dx=x0+(i+.5)*STEP-a[0]; dz=z0+(j+.5)*STEP-a[1]
                    along=dx*ux+dz*uz; cross=dx*nx+dz*nz
                    radS=STEP*.5*(abs(ux)+abs(uz));radT=STEP*.5*(abs(nx)+abs(nz))
                    if along+radS<0 or along-radS>L or abs(cross)>w+radT:continue
                    nw=j*nc+i;ne=nw+1;sw=nw+nc;se=sw+1
                    # Triangle-specific separating axes: road tangent/normal,
                    # grid horizontal/vertical (bounding box), and shared diagonal.
                    diag0=x0+i*STEP+z0+j*STEP+STEP
                    rdiag0=min(a.sum(),b.sum())-abs(nx+nz)*w
                    rdiag1=max(a.sum(),b.sum())+abs(nx+nz)*w
                    for tri,ids,ox,oz in [(0,[nw,ne,sw],[-.5,.5,-.5],[-.5,-.5,.5]),(1,[se,sw,ne],[.5,-.5,.5],[.5,.5,-.5])]:
                        if (tri==0 and rdiag0>=diag0) or (tri==1 and rdiag1<=diag0):continue
                        us=along+STEP*(np.asarray(ox)*ux+np.asarray(oz)*uz)
                        vs=cross+STEP*(np.asarray(ox)*nx+np.asarray(oz)*nz)
                        if max(us)<=0 or min(us)>=L or max(vs)<=-w or min(vs)>=w:continue
                        nodes.update(ids)
                        for ax,az,lim in [(ux,uz,ALONG),(nx,nz,ACROSS)]:
                            constraint(ids,[-ax-az,ax,az] if tri==0 else [ax+az,-ax,-az],lim*STEP,min(vs)<=0<=max(vs))
            if not nodes:continue
            ids=np.array(sorted(nodes))
            dx=x0+(ids%nc)*STEP-a[0];dz=z0+(ids//nc)*STEP-a[1]
            along=np.clip(dx*ux+dz*uz,0,L);across=dx*nx+dz*nz
            y0=np.interp(s[k]+along,t,y)
            # Retain gentle measured cross slope; clip before extrapolation.
            cx=a[0]+along*ux;cz=a[1]+along*uz
            off=min(w,1.5)
            yl=terrain.sample(E0+cx+nx*off,N0-cz-nz*off)
            yr=terrain.sample(E0+cx-nx*off,N0-cz+nz*off)
            cross=np.clip((yl-yr)/(2*off),-CROSS_TARGET,CROSS_TARGET)
            target=y0+cross*across
            dist=np.hypot(dx-along*ux,dz-along*uz)
            weight=1/(.8+dist)**2
            score[ids]+=target*weight;weights[ids]+=weight;active[ids]=True
        if ri%100==0:print('profile',ri,len(bounds),flush=True)
    # Collect ground-contact interpolation constraints before choosing unknowns.
    # A contact outside the road can use non-road grid nodes to reconstruct its
    # original footing without forcing a steep bank onto the asphalt.
    road_active=active.copy()
    protected=np.zeros(n,bool); contacts=[]; station_contacts=[]; candidates=[]
    def contact(x,z,ground=None,station=False):
        gx=(x-x0)/STEP;gz=(z-z0)/STEP
        if not (0<=gx<=nc-1 and 0<=gz<=nr-1):return
        i=min(int(gx),nc-2);j=min(int(gz),nr-2);u=gx-i;v=gz-j
        nw=j*nc+i;ne=nw+1;sw=nw+nc;se=sw+1
        ns=[nw,ne,sw] if u+v<=1 else [se,sw,ne]
        coeff=np.asarray([1-u-v,u,v] if u+v<=1 else [u+v-1,1-u,1-v])
        protected[ns]=True
        if np.any(road_active[ns]):active[ns]=True
        y=float(coeff@original.ravel()[ns]);old_y=float(coeff@prior.ravel()[ns])
        if station: candidates.append((ns,coeff,old_y-y-.015,old_y-y+.015,True))
        else:
            candidates.append((ns,coeff,min(old_y,ground)-y-.035,max(old_y,ground)-y+.035,False))
    def grid_sample(grid,x,z):
        gx=(x-x0)/STEP;gz=(z-z0)/STEP;i=min(int(gx),nc-2);j=min(int(gz),nr-2);u=gx-i;v=gz-j
        nw,ne,sw,se=grid[j,i],grid[j,i+1],grid[j+1,i],grid[j+1,i+1]
        return float(nw+u*(ne-nw)+v*(sw-nw) if u+v<=1 else se+(1-u)*(sw-se)+(1-v)*(ne-se))
    def ring(points):
        for a,b in zip(points,np.roll(points,-1,axis=0)):
            base=segment_breaks(a,b,STEP,x0,z0)
            cuts=set(base)
            # The max of |new-foundation|-|prior-foundation| can sit where the
            # prior terrain crosses the foundation (an abs kink), not only on
            # grid lines/diagonals. Include those exact crossings too.
            for t0,t1 in zip(base[:-1],base[1:]):
                if t1-t0<1e-12:continue
                x0_,y0_,z0_=a+(b-a)*t0;x1_,y1_,z1_=a+(b-a)*t1
                for f0,f1 in [(grid_sample(prior,x0_,z0_)-y0_,grid_sample(prior,x1_,z1_)-y1_),
                              (grid_sample(original,x0_,z0_)-y0_,grid_sample(original,x1_,z1_)-y1_)]:
                    if f0*f1<0:cuts.add(float(t0+(t1-t0)*(-f0)/(f1-f0)))
            for t0 in sorted(cuts):
                x,y,z=a+(b-a)*t0
                contact(x,z,ground=y)
    for c in m['chunks']:
        wx,_,wz=c['worldPosition']
        payload=load_buildings_file(campus_dir/c['buildings']['file'])
        for b in payload['buildings']:
            for surface in b['surfaces']:
                if surface['kind']!='ground':continue
                for points in surface['rings']:
                    ring(np.asarray(points).reshape(-1,3)+[wx,0,wz])
    station=json.loads((ROOT/'assets/world/station/station.json').read_text())
    # Fixed model contact, not its large bounding rectangle (which also
    # spans unrelated roads). Extract actual baked near/far GLB mesh points.
    for part in station['parts']:
        for key in ('near','far'):
            raw_glb=gzip.decompress((ROOT/'assets/world/station'/part[key]).read_bytes())
            jslen=struct.unpack_from('<I',raw_glb,12)[0]
            gltf=json.loads(raw_glb[20:20+jslen]); binary=raw_glb[28+jslen:]
            assert all(set(node)<= {'name','mesh'} for node in gltf['nodes'])
            points=[]
            for mesh in gltf['meshes']:
                for prim in mesh['primitives']:
                    a=gltf['accessors'][prim['attributes']['POSITION']]
                    view=gltf['bufferViews'][a['bufferView']]
                    assert a['componentType']==5126 and a['type']=='VEC3' and view.get('byteStride',12)==12
                    start=view.get('byteOffset',0)+a.get('byteOffset',0)
                    points.append(np.frombuffer(binary,dtype='<f4',count=a['count']*3,offset=start).reshape(-1,3))
            vertices=np.unique(np.vstack(points),axis=0)+part['position']
            for x,y,z in vertices:
                gx=(x-x0)/STEP;gz=(z-z0)/STEP
                if not(0<=gx<nc-1 and 0<=gz<nr-1):continue
                i,j=int(gx),int(gz);u,v=gx-i,gz-j
                nw,ne,sw,se=original[j,i],original[j,i+1],original[j+1,i],original[j+1,i+1]
                terrain_y=nw+u*(ne-nw)+v*(sw-nw) if u+v<=1 else se+(1-u)*(sw-se)+(1-v)*(ne-se)
                if abs(y-terrain_y)<=.65:contact(x,z,station=True)
    for footprint in station['footprints']:
        pts=np.asarray(footprint['ring']).reshape(-1,2)
        for a,b in zip(pts,np.roll(pts,-1,axis=0)):
            count=max(1,int(np.ceil(np.linalg.norm(b-a)/1.25)))
            for t0 in np.arange(count)/count:contact(*(a+(b-a)*t0),station=True)
    for ns,coeff,l,h,station_contact in candidates:
        if np.any(active[ns]):
            (station_contacts if station_contact else contacts).append((ns,coeff,l,h))
    ids=np.flatnonzero(active)
    remap=np.full(n,-1,np.int32);remap[ids]=np.arange(len(ids))
    A=coo_matrix((vals,(rows,remap[cols])),shape=(len(bounds),len(ids))).tocsc()
    bounds=np.asarray(bounds)
    base=original.ravel()[ids]
    target=np.divide(score[ids],weights[ids],out=base.copy(),where=weights[ids]>0)
    desired=.85*target+.15*base
    def support_matrix(contacts):
        br=[];bc=[];bv=[];lo=[];hi=[]
        for ns,coeff,l,h in contacts:
            row=len(lo);lo.append(l);hi.append(h)
            for k,c in zip(ns,coeff):
                if remap[k]>=0 and c>1e-8:br.append(row);bc.append(remap[k]);bv.append(c)
        return coo_matrix((bv,(br,bc)),shape=(len(lo),len(ids))).tocsc(),np.asarray(lo),np.asarray(hi)
    B,Blo,Bhi=support_matrix(contacts)
    S,Slo,Shi=support_matrix(station_contacts)
    P=diags(np.where(road_active[ids],1.,10.),format='csc')+25*(B.T@B)+1000*(S.T@S)
    print('nodes',len(ids),'constraints',A.shape,'protected contacts',B.shape,S.shape,'initial violations',np.sum(np.abs(A@desired)>bounds),flush=True)
    prior_grade=np.abs(A@prior.ravel()[ids])
    # Slack only at the documented pre-existing round-two residual sites. The
    # independent exact audit rejects any unnamed/new location after quantization.
    source_ids=json.loads((ROOT/'scripts/world/road-grade-sources.json').read_text())['roads']
    fix_meta=json.loads((ROOT/'scripts/world/steep-ground.json').read_text())
    allowed_keys={(road_idx,q['segment']) for road_idx,info in enumerate(source_ids) for q in fix_meta['round2Residuals'] if info['wayId']==q['wayId']}
    bad=np.array([row for row in np.flatnonzero(prior_grade>bounds+STEP*.0125) if row_keys[row] in allowed_keys],dtype=int)
    nslack=len(bad)
    J=coo_matrix((np.ones(nslack),(bad,np.arange(nslack))),shape=(A.shape[0],nslack)).tocsc()
    zero=csc_matrix((B.shape[0]+S.shape[0],nslack))
    I=eye(nslack,format='csc')
    AA=vstack([hstack([A,-J]),hstack([A,J]),hstack([vstack([B,S]),zero]),hstack([csc_matrix((nslack,len(ids))),I])],format='csc')
    ll=np.r_[np.full(A.shape[0],-np.inf),-bounds-A@base,Blo,Slo,np.zeros(nslack)]
    uu=np.r_[bounds-A@base,np.full(A.shape[0],np.inf),Bhi,Shi,np.maximum(0,prior_grade[bad]-bounds[bad])]
    prob=osqp.OSQP()
    prob.setup(P=block_diag([P,diags(np.full(nslack,.01))],format='csc'),q=np.r_[base-desired,np.where(np.asarray(center_flags)[bad],500.,50.)],A=AA,l=ll,u=uu,
               eps_abs=.0005,eps_rel=.0002,max_iter=15000,polishing=False,adaptive_rho=True,adaptive_rho_interval=50,verbose=True)
    result=prob.solve()
    if result.info.status not in ('solved','solved inaccurate'):raise RuntimeError(result.info.status)
    corrected=base+result.x[:len(ids)]
    err=np.max(np.abs(A@corrected)-bounds);print('max constraint excess',err,flush=True)
    print('residual slack count',int(np.count_nonzero(result.x[len(ids):]>.01)),flush=True)
    delta=np.zeros(n);delta[ids]=corrected-base
    # Blend back to source outside strip using closest road-support node;
    # taper over three cells and keep all exact road support nodes unchanged.
    mask=active.reshape(original.shape)
    dist,nearest=distance_transform_edt(~mask,return_indices=True,sampling=STEP)
    f=np.clip(1-dist/BLEND_M,0,1); f=f*f*(3-2*f)
    d=delta.reshape(original.shape)
    blended=d[tuple(nearest)]*f;blended[protected.reshape(original.shape)]=0;blended[mask]=d[mask]
    out=original+blended
    print('maximum change',float(np.max(np.abs(blended))), 'nodes changed', int(np.count_nonzero(np.rint(blended*100))), 'location',np.unravel_index(np.argmax(np.abs(blended)),out.shape),flush=True)
    # Named existing off-road crest beside service way 1495776626.
    # Preserve a smooth part of the measured bank on the outside of its
    # asphalt strip; the generic road constraints remain independently gated.
    # Apply to the centimetre-rounded surface so the build is reproducible.
    packed=repack(out,m,x0,z0)
    out,_,_=unpack(packed,m)
    road=next(r for r,info in zip(roads['roads'],source_ids) if info['wayId']=='1495776626')
    line=np.asarray(road['points'])
    for j in range(round((7.5-z0)/STEP),round((25-z0)/STEP)+1):
        for i in range(round((-345-x0)/STEP),round((-310-x0)/STEP)+1):
            x,z=x0+STEP*i,z0+STEP*j;q=np.array([x,z])
            distances=[]
            for a,b in zip(line[:-1],line[1:]):
                v=b-a;distances.append(np.linalg.norm(q-(a+v*np.clip(np.dot(q-a,v)/np.dot(v,v),0,1))))
            if min(distances)<=road['halfWidth'] or z<12.5:continue
            w=.5*np.exp(-.5*((x+325)/5)**2-.5*((z-15)/3)**2)
            out[j,i]+=w*(prior[j,i]-out[j,i])
    return repack(out,m,x0,z0)

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('source',type=Path);p.add_argument('output',type=Path);p.add_argument('--prior',type=Path,required=True);a=p.parse_args()
    m=json.loads((ROOT/'assets/world/campus/manifest.json').read_text());roads=json.loads((ROOT/'assets/world/roads.json').read_text())
    out=generate(a.source.read_bytes(),m,roads,Terrain(),a.prior.read_bytes());a.output.write_bytes(out);print('sha',sha(out))
