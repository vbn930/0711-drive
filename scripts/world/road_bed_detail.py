"""Solve the single documented narrow frontage at finer resolution.
The perimeter is constrained to the coarse surface exactly, including its
half-centimetre midpoints. Contact constraints preserve mapped foundation
levels; only the named pre-existing parking aisle can retain edge residuals.
"""
import json
from pathlib import Path
import numpy as np
from road_bed import profile,unpack,segment_breaks
from buildings_codec import load_buildings_file
from common import Terrain,E0,N0,H0
from scipy.sparse import coo_matrix,diags,vstack,hstack,eye,block_diag,csc_matrix
import osqp
# Worst-05: named 30 x 27.5 m refinement centred on the LoD2/parking aisle
# conflict. No per-node manual edits; both coarse and fine surfaces are solved.
def generate_detail(raw,final,m,roads,terrain,campus_dir:Path):
    r=roads['roads']
    old,X,Z=unpack(raw,m);coarse,_,_=unpack(final,m)
    def sample(grid,x,z):
        gx=(x-X)/2.5;gz=(z-Z)/2.5
        i=max(0,min(grid.shape[1]-2,int(gx)));j=max(0,min(grid.shape[0]-2,int(gz)))
        u=gx-i;v=gz-j;nw,ne,sw,se=grid[j,i],grid[j,i+1],grid[j+1,i],grid[j+1,i+1]
        return nw+u*(ne-nw)+v*(sw-nw) if u+v<=1 else se+(1-u)*(sw-se)+(1-v)*(ne-se)
    x0,z0=-1225.,575.;x1,z1=-1195.,602.5;st=.625;nc=round((x1-x0)/st)+1;nr=round((z1-z0)/st)+1;n=nc*nr
    xx,zz=np.meshgrid(x0+np.arange(nc)*st,z0+np.arange(nr)*st);
    b=np.array([sample(coarse,x,z) for x,z in zip(xx.ravel(),zz.ravel())])
    o=np.array([sample(old,x,z) for x,z in zip(xx.ravel(),zz.ravel())])
    # Keep non-road ground close to the already constrained coarse surface.
    desired=b.copy();scores=np.zeros(n);weights=np.zeros(n)
    rr=[];cc=[];vv=[];lo=[];hi=[];flags=[];wids=[]
    def row(ids,coeff,l,h,flag=None,way=-1):
     k=len(lo);rr.extend([k]*len(ids));cc.extend(ids);vv.extend(coeff);lo.append(l);hi.append(h);flags.append(flag);wids.append(way)
    def tri_terms(x,z):
        gx=(x-x0)/st;gz=(z-z0)/st;i=min(int(gx),nc-2);j=min(int(gz),nr-2);u=gx-i;v=gz-j
        nw=j*nc+i;ne=nw+1;sw=nw+nc;se=sw+1
        return ([nw,ne,sw],[1-u-v,u,v]) if u+v<=1 else ([se,sw,ne],[u+v-1,1-u,1-v])
    def in_patch(x,z):return x0-1e-9<=x<=x1+1e-9 and z0-1e-9<=z<=z1+1e-9
    for ri,road in enumerate(r):
     p=np.array(road['points'])
     if p[:,0].max()+road['halfWidth']<x0 or p[:,0].min()-road['halfWidth']>x1 or p[:,1].max()+road['halfWidth']<z0 or p[:,1].min()-road['halfWidth']>z1:continue
     p,s,t,y=profile(road,terrain);w=road['halfWidth']
     for k,(a,c) in enumerate(zip(p[:-1],p[1:])):
      L=s[k+1]-s[k];ux,uz=(c-a)/L;nx,nz=-uz,ux;nodes=set()
      for j in range(max(0,int(np.floor((min(a[1],c[1])-abs(nz)*w-z0)/st))),min(nr-2,int(np.floor((max(a[1],c[1])+abs(nz)*w-z0)/st)))+1):
       for i in range(max(0,int(np.floor((min(a[0],c[0])-abs(nx)*w-x0)/st))),min(nc-2,int(np.floor((max(a[0],c[0])+abs(nx)*w-x0)/st)))+1):
        dx=x0+(i+.5)*st-a[0];dz=z0+(j+.5)*st-a[1];along=dx*ux+dz*uz;cross=dx*nx+dz*nz
        nw=j*nc+i;ne=nw+1;sw=nw+nc;se=sw+1
        diag=x0+i*st+z0+j*st+st
        rdiag0=min(a.sum(),c.sum())-abs(nx+nz)*w;rdiag1=max(a.sum(),c.sum())+abs(nx+nz)*w
        for tri,ids,ox,oz in [(0,[nw,ne,sw],[-.5,.5,-.5],[-.5,-.5,.5]),(1,[se,sw,ne],[.5,-.5,.5],[.5,.5,-.5])]:
         if (tri==0 and rdiag0>=diag) or (tri==1 and rdiag1<=diag):continue
         us=along+st*(np.array(ox)*ux+np.array(oz)*uz);vs=cross+st*(np.array(ox)*nx+np.array(oz)*nz)
         if max(us)<=0 or min(us)>=L or max(vs)<=-w or min(vs)>=w:continue
         nodes.update(ids)
         for ax,az,lim in [(ux,uz,.24),(nx,nz,.144)]:
          row(ids,[-ax-az,ax,az] if tri==0 else [ax+az,-ax,-az],-lim*st,lim*st,flag=bool(min(vs)<=0<=max(vs)),way=ri)
      if nodes:
       ids=np.array(sorted(nodes));dx=xx.ravel()[ids]-a[0];dz=zz.ravel()[ids]-a[1];along=np.clip(dx*ux+dz*uz,0,L);dist=np.hypot(dx-along*ux,dz-along*uz);value=np.interp(s[k]+along,t,y);weight=1/(.4+dist)**2
       scores[ids]+=value*weight;weights[ids]+=weight
    print('roads',sorted(set(wids)),flush=True)
    # Off-road banks must not become steeper than the prior terrain measured
    # over the same 1 m outward strip beside every asphalt edge in this patch.
    for ri,road in enumerate(r):
     p=np.array(road['points'])
     if p[:,0].max()+road['halfWidth']+1<x0 or p[:,0].min()-road['halfWidth']-1>x1 or p[:,1].max()+road['halfWidth']+1<z0 or p[:,1].min()-road['halfWidth']-1>z1:continue
     w=road['halfWidth']
     for a,c in zip(p[:-1],p[1:]):
      d=c-a;L=np.hypot(*d)
      if L<1e-9:continue
      u=d/L;nvec=np.array([-u[1],u[0]])
      for ss in np.arange(0,L+1e-9,.05):
       base=a+u*ss
       for side in (-1,1):
        p0=base+nvec*side*w;p1=base+nvec*side*(w+1.)
        if not (in_patch(*p0) and in_patch(*p1)):continue
        v0=sample(old,*p0);v1=sample(old,*p1);limit=max(.0005,abs(v1-v0)-.0005)
        ids0,c0=tri_terms(*p0);ids1,c1=tri_terms(*p1)
        coef={}
        for k,v in zip(ids1,c1):coef[k]=coef.get(k,0.)+v
        for k,v in zip(ids0,c0):coef[k]=coef.get(k,0.)-v
        ids=list(coef);vals=list(coef.values())
        for sign in (1.,-1.):
         row(ids,[sign*v for v in vals],-1e6,limit)
    active=weights>0;desired[active]=scores[active]/weights[active]
    # Full original footprint contact: retain ground within prior-to-foundation interval.
    for c in m['chunks']:
     wx,_,wz=c['worldPosition']
     if not (wx<=x0<wx+250 and wz<=z0<wz+250): continue
     f=load_buildings_file(campus_dir/c['buildings']['file'])
     for building in f['buildings']:
      for sf in building['surfaces']:
       if sf['kind']!='ground':continue
       for ring in sf['rings']:
        pts=np.asarray(ring).reshape(-1,3)+[wx,0,wz]
        for a,c0 in zip(pts,np.roll(pts,-1,axis=0)):
         base=segment_breaks(a,c0,st,x0,z0);cuts=set(base)
         for t0,t1 in zip(base[:-1],base[1:]):
          if t1-t0<1e-12:continue
          xa,ya,za=a+(c0-a)*t0;xb,yb,zb=a+(c0-a)*t1
          fa,fb=sample(old,xa,za)-ya,sample(old,xb,zb)-yb
          if fa*fb<0:cuts.add(float(t0+(t1-t0)*(-fa)/(fb-fa)))
         for t in sorted(cuts):
          x,y,z=a+t*(c0-a)
          if not(x0<=x<=x1 and z0<=z<=z1):continue
          gx=(x-x0)/st;gz=(z-z0)/st;i=min(int(gx),nc-2);j=min(int(gz),nr-2);u=gx-i;v=gz-j;nw=j*nc+i;ne=nw+1;sw=nw+nc;se=sw+1
          ids=[nw,ne,sw] if u+v<=1 else [se,sw,ne];coef=[1-u-v,u,v] if u+v<=1 else [u+v-1,1-u,1-v]
          prior=sample(old,x,z);row(ids,coef,min(prior,y)-.035,max(prior,y)+.035)
    # Patch border exact coarse interpolation; no cracks; half-centimetre values are retained.
    for j in range(nr):
     for i in range(nc):
      if i in (0,nc-1) or j in (0,nr-1):
       idx=j*nc+i;row([idx],[1.],b[idx]-.001,b[idx]+.001)
    A=coo_matrix((vv,(rr,cc)),shape=(len(lo),n)).tocsc();lo=np.array(lo);hi=np.array(hi)
    # Only worst-05 may retain an existing source-strip violation; heavy centre penalty.
    source_ids=json.loads((Path(__file__).resolve().parent/'road-grade-sources.json').read_text())['roads']
    worst_road=next(i for i,info in enumerate(source_ids) if info['wayId']=='1299946847')
    bad=np.flatnonzero(np.asarray(wids)==worst_road);ns=len(bad)
    J=coo_matrix((np.ones(ns),(bad,np.arange(ns))),shape=(A.shape[0],ns)).tocsc()
    I=eye(ns,format='csc')
    AA=vstack([hstack([A,-J]),hstack([A,J]),hstack([csc_matrix((ns,n)),I])],format='csc')
    l=np.r_[np.full(len(lo),-np.inf),lo,np.zeros(ns)];u=np.r_[hi,np.full(len(lo),np.inf),np.full(ns,3.)]
    # Suppress oscillatory sawtooth ridges outside the asphalt while still
    # preserving hard building contacts. A bending-energy term penalises
    # second differences, not slope itself: a continuous steep bank remains
    # possible beside the road where the actual foundation levels require it.
    dr=[];dc=[];dv=[];rowidx=0
    for j in range(nr):
        for i in range(nc):
            k=j*nc+i
            for stride,valid in [(1,0<i<nc-1),(nc,0<j<nr-1)]:
                if valid:
                    dr.extend([rowidx]*3);dc.extend([k-stride,k,k+stride]);dv.extend([1.,-2.,1.]);rowidx+=1
    D=coo_matrix((dv,(dr,dc)),shape=(rowidx,n)).tocsc()
    w=np.where(active,1.,2.);q=-desired*w
    P=diags(w)+128*(D.T@D)
    prob=osqp.OSQP();prob.setup(P=block_diag([P,diags(np.full(ns,.001))],format='csc'),q=np.r_[q,[2000. if flags[v] else 200. for v in bad]],A=AA,l=l,u=u,eps_abs=.001,eps_rel=.00005,max_iter=30000,adaptive_rho_interval=50,verbose=True)
    res=prob.solve();print(res.info.status)
    if not res.info.status.startswith('solved'):raise RuntimeError('fine patch infeasible')
    out=res.x[:n].reshape(nr,nc);out=np.rint(out*1000)/1000
    # border values sampled exactly from coarse even when a midpoint ends in .005m.
    for j in range(nr):
     for i in range(nc):
      if i in (0,nc-1) or j in (0,nr-1):out[j,i]=b[j*nc+i]
    print('slack',np.sum(res.x[n:]>.005),'center',sum(res.x[n:][j]>.005 and flags[v] for j,v in enumerate(bad)))
    print('range delta',np.min(out.ravel()-b),np.max(out.ravel()-b))
    return dict(x=x0,z=z0,spacing=st,width=nc,height=nr,heightsMm=((np.rint(out.ravel()*4000))/4).tolist())
