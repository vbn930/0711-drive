"""One fixed joint-fit batch, using only frozen FIT entries and original LoD2.
Optional analysis dependencies: NumPy 2.2.6, SciPy 1.15.3, Shapely 2.1.2.
Run export-joint-source.mjs once to an outside-Git folder, then:
  python joint-solve.py <export-folder> <result-json>
No aerial/OSM coordinates, prior check marks, or new hold-outs enter the objective.
The report enumerates all discrete edge/face and door-depth hypotheses, including
rejected solutions. This is a joint numerical reprojection fit, not a kit
framebuffer pass or proof of photographic likeness.
"""
import argparse, itertools, json, math, sys, time
from pathlib import Path
import numpy as np
from scipy.optimize import least_squares
from shapely import Point, Polygon
from shapely.ops import unary_union

HERE=Path(__file__).resolve().parents[1]
ap=argparse.ArgumentParser();ap.add_argument('source_dir',type=Path);ap.add_argument('result',type=Path);args=ap.parse_args()
marks=json.loads((HERE/'source/joint-photo-marks.json').read_text())['photos']
# Extract fitting data only: check coordinates are never read by residual functions.
F=[{x['id']:np.array(x['px'],float) for x in p['fit']} for p in marks]
L=[{x['id']:np.array(x['px'],float) for x in p['fitLines']} for p in marks]
raw=json.loads((args.source_dir/'raw-surfaces.json').read_text());g=json.loads((args.source_dir/'dgm-local-grid.json').read_text());G=np.array(g['grid']);U0,V0,S=g['u0'],g['v0'],g['step']
roof=json.loads((HERE/'source/lod2-roofs.json').read_text())['bodies'][1]['roofs']
# The raw surveyed surfaces and corner/edge identities are fixed; no source mass is adjusted.
roof4=np.array(roof[4][0]);roof1=np.array(roof[1][0]);
# Known hall point at image corner is a hypothesis, not a surveyed photo match.
# High northeast outer corner (roof4): adjacent physical segments run south
# and NW. Alternative low north roof1 corner uses actual adjacent roof edges.
# Both assignments of left/right are tested, without using any held-out marks.
corners={
 'high-east-roof4':(roof4[10],roof4[9],roof4[11]),
 'low-north-roof1':(roof1[0],roof1[1],roof1[-1]),
}
# P2 roof lip has no visible metric endpoint; two source edge alternatives.
# Both true source segments, no synthetic elevation or infinite-segment trick.
p2edges={'raw-north-eave-roof1':(roof1[0],roof1[2]),'raw-high-diagonal-roof4':(roof4[10],roof4[11])}
# Camera outside all surveyed ground footprints; overhangs are not grounds.
polys=[]
for b in raw:
 for s in b['surfaces']:
  if s['kind']!='ground':continue
  rr=s['rings'];p=Polygon([(x,z) for x,y,z in rr[0]], [[(x,z) for x,y,z in h] for h in rr[1:]])
  if not p.is_valid:p=p.buffer(0)
  if not p.is_empty and p.area>.00001:polys.append(p)
solid=unary_union(polys)

def ground(u,v):
 i=(u-U0)/S;j=(v-V0)/S;ii=int(np.floor(i));jj=int(np.floor(j));a=i-ii;b=j-jj
 if ii<0 or jj<0 or ii+1>=G.shape[1] or jj+1>=G.shape[0]:return float('nan')
 return float((1-b)*((1-a)*G[jj,ii]+a*G[jj,ii+1])+b*((1-a)*G[jj+1,ii]+a*G[jj+1,ii+1]))

def matrix(yaw,pitch,roll):
 cy,sy=math.cos(yaw),math.sin(yaw);cx,sx=math.cos(pitch),math.sin(pitch);cz,sz=math.cos(roll),math.sin(roll)
 return np.array([[cy*cz+sy*sx*sz,-cy*sz+sy*sx*cz,sy*cx],[cx*sz,cx*cz,-sx],[-sy*cz+cy*sx*sz,sy*sz+cy*sx*cz,cy*cx]])

def camera(p):
 u,v,h,ya,pi,ro,fov=p;y=ground(u,v)+h
 return {'eye':np.array([u,y,v]),'eyeHeight':h,'yaw':ya,'pitch':pi,'roll':ro,'fov':fov,'R':matrix(ya,pi,ro),'f':666.5/math.tan(math.radians(fov)/2)}

def cspace(cam,pts):return (np.array(pts)-cam['eye'])@cam['R']
def render(cam,pts):
 x=cspace(cam,pts);d=-x[:,2];dd=np.maximum(.12,d);uv=np.c_[1000+cam['f']*x[:,0]/dd,666.5-cam['f']*x[:,1]/dd];return uv,d

def seg_errors(cam,endpoints,px):
 a,b=cspace(cam,endpoints);da,db=-a[2],-b[2];near=.12
 if da<=near and db<=near:return np.full(len(px),2000.)
 if da<near:a=a+(b-a)*((near-da)/(db-da));da=near
 elif db<near:b=b+(a-b)*((near-db)/(da-db));db=near
 def proj(q,d):return np.array([1000+cam['f']*q[0]/d,666.5-cam['f']*q[1]/d])
 a,b=proj(a,da),proj(b,db);dv=b-a;ll=dv@dv
 if ll<1e-8:return np.linalg.norm(px-a,axis=1)
 t=(px-a)@dv/ll;cross=(dv[0]*(px[:,1]-a[1])-dv[1]*(px[:,0]-a[0]))/math.sqrt(ll)
 outside=(t<0)|(t>1);delta=px-(a+np.clip(t,0,1)[:,None]*dv)
 # Signed perpendicular errors for samples on the projected physical segment;
 # for samples beyond the segment, use actual nearest endpoint distance.
 return np.where(outside,np.linalg.norm(delta,axis=1)*np.where(cross<0,-1.,1.),cross)

def pyr(p,face=0):
 u,v,angle,w,box,rise,baseoff=p;a=angle+face*math.pi/2;e=np.array([math.cos(a),math.sin(a)]);n=np.array([-math.sin(a),math.cos(a)]);C=np.array([u,v]);B=ground(u,v)+baseoff;E=B+box;A=E+rise;left=C+.5*w*(e-n);right=C+.5*w*(-e-n)
 P=lambda x,y:np.array([x[0],y,x[1]])
 return {'pyr-front-left-eave':P(left,E),'pyr-front-right-eave':P(right,E),'pyr-front-left-base':P(left,B),'pyr-front-right-base':P(right,B),'pyr-apex':P(C,A)}

def door(p,offset_allowed):
 center,w,height,baseoff,offset=p
 # Actual raw north facade segment, linearly interpolated in plan. Diagnostic
 # offset hypothesis permits an unsurveyed connector plane, never a metric prior.
 slope=(roof1[0,2]-roof1[1,2])/(roof1[0,0]-roof1[1,0]);v=lambda u:roof1[1,2]+slope*(u-roof1[1,0])+offset
 B=ground(center,v(center))+baseoff;left=center+w/2;right=center-w/2;T=B+height
 return {'door-left-top':np.array([left,T,v(left)]),'door-right-top':np.array([right,T,v(right)]),'door-left-bottom':np.array([left,B,v(left)]),'door-right-bottom':np.array([right,B,v(right)])}

def exterior_penalty(cam):
 point=Point(cam['eye'][0],cam['eye'][2]);d=point.distance(solid.boundary)
 return (d+.10)*450 if solid.contains(point) else max(0,.10-d)*450

def arrays(p,h):
 corner,swap,edge,face,offset=h
 C=[camera(p[:7]),camera(p[7:14])];P=[pyr(p[14:21],0),pyr(p[14:21],face)];P[0]['hall-visible-roof-corner']=corners[corner][0];P[1].update(door(p[21:26],offset))
 p0,pL,pR=corners[corner];pL,pR=(pR,pL) if swap else (pL,pR)
 line=[{'hall-roof-from-corner-left':(p0,pL),'hall-roof-from-corner-right':(p0,pR)},{'hall-visible-upper-eave':p2edges[edge],'pyr-left-hip-to-hidden-apex':(P[1]['pyr-front-left-eave'],P[1]['pyr-apex'])}]
 return C,P,line

def residual(p,h,details=False):
 C,P,lines=arrays(p,h);r=[];report=[]
 for i in range(2):
  ids=list(F[i]);uv,depth=render(C[i],[P[i][k] for k in ids]);target=np.array([F[i][k] for k in ids]);d=uv-target
  r.extend(d.ravel());r.extend(np.maximum(0,.12-depth)*450)
  pts=[{'id':k,'photoPx':target[j].tolist(),'projectedPx':uv[j].tolist(),'depthM':float(depth[j]),'errorPx':float(np.linalg.norm(d[j]))} for j,k in enumerate(ids)]
  errors=[a['errorPx'] for a in pts]
  lineRows=[]
  for k,px in L[i].items():
   e=seg_errors(C[i],lines[i][k],px);r.extend(e);errors.extend(np.abs(e));lineRows.append({'id':k,'photoPx':px.tolist(),'sourceSegment':np.array(lines[i][k]).tolist(),'perSampleErrorPx':np.abs(e).tolist()})
  ep=exterior_penalty(C[i]);r.append(ep)
  report.append({'points':pts,'lineSamples':lineRows,'rmsPx':math.sqrt(sum(e*e for e in errors)/len(errors)),'maxPx':float(max(errors)),'exteriorPenalty':ep,'allDepthPositive':bool(np.all(depth>.12))})
 # Enforce physical door extent along available north facade; a free-offset
 # hypothesis remains a diagnostic only, not justification to move surveyed mass.
 cen,w,_,_,delta=p[21:26];r.extend([max(0,1.8-(cen-w/2))*100,max(0,cen+w/2-11.04)*100]);
 if details:return report,C,P,lines
 return np.array(r)

# Bounds reflect site and ordinary lens/eye geometry, not aerial/OSM geometry.
# Width/height are deliberately broad; floor follows DGM with +/-0.5m uncertainty.
lo=np.array([-25,-35,.8,-2*math.pi,-1.15,-.6,18]*2+[5,-5,-math.pi,2.5,1.8,1.4,-.5]+[1.8,1.3,1.7,-.5,-3.0])
hi=np.array([45,25,3,2*math.pi,1.15,.6,105]*2+[20,12,math.pi,8,5.5,5,.5]+[11.04,3.8,3.0,1.,3.0])
Xscale=np.array([8,8,1,.6,.35,.15,20]*2+[4,4,.6,2,1.5,1.5,.4]+[4,1,.5,.5,1.5])
# Deterministic physically varied initializations; not OSM-related. One batch only.
def aim(u,v,h,target,fo):
 E=np.array([u,ground(u,v)+h,v]);d=E-np.array(target);return [u,v,h,math.atan2(d[0],d[2]),-math.atan2(d[1],math.hypot(d[0],d[2])),0,fo]
starts=[((20,-7,1.7),(7,-6,1.6),0,5),((24,-1,1.7),(11,-6,1.6),math.pi/4,4.5),((16,-6,2.3),(4,-4.5,2.1),-.6,5.6),((21,4,1.5),(7,-8,1.8),1.2,4.0)]
# Fixed search family: two roof-corner hypotheses, both edge assignments, two
# P2 raw source edges, same or adjacent pyramid face, door on measured facade
# or a diagnostic free connector depth. Four starts per family.
hypotheses=list(itertools.product(corners,[False,True],p2edges,[0,-1,1],[False,True]))
# 48 families x four starts. Keep at most a fixed number of evaluations per run.
all_rows=[];t0=time.time();best=None;ranked=[]
for hi0,h in enumerate(hypotheses):
 L0=lo.copy();H0=hi.copy()
 if not h[-1]:L0[-1]=-.00001;H0[-1]=.00001
 for si,(p1,p2,theta,w) in enumerate(starts):
  P=[11.5,2.0,theta,w,3.3,3.1,0.0];D=[4.3,2.4,2.2,0,0]
  q=np.array(aim(*p1,[11.5,8,2],62)+aim(*p2,[7,7,-1],52)+P+D);q=np.maximum(L0+1e-8,np.minimum(H0-1e-8,q))
  try:
   opt=least_squares(residual,q,args=(h,),bounds=(L0,H0),x_scale=Xscale,max_nfev=240,ftol=1e-7,xtol=1e-7,gtol=1e-7,method='trf')
   rep,C,P,lines=residual(opt.x,h,True);cost=float(np.linalg.norm(opt.fun));passfit=all(x['rmsPx']<=12 and x['maxPx']<=20 and x['exteriorPenalty']<1e-4 and x['allDepthPositive'] for x in rep)
   row={'family':list(h),'start':si,'success':bool(opt.success),'nfev':opt.nfev,'cost':cost,'fitPass':passfit,'fit':[{'rmsPx':x['rmsPx'],'maxPx':x['maxPx'],'exteriorPenalty':x['exteriorPenalty'],'allDepthPositive':x['allDepthPositive']} for x in rep],'parameters':opt.x.tolist(),'optimality':float(opt.optimality)}
   all_rows.append(row);ranked.append((cost,hi0,si,row))
  except Exception as e:all_rows.append({'family':list(h),'start':si,'error':str(e)})
 if (hi0+1)%4==0:
  minrow=min(ranked,key=lambda x:x[0])[3];print(f'{hi0+1}/{len(hypotheses)} families, {time.time()-t0:.1f}s, best raw cost {minrow["cost"]:.2f}, passes={sum(x.get("fitPass",False) for x in all_rows)}',flush=True)
  args.result.with_suffix('.partial.json').write_text(json.dumps({'attempts':all_rows},indent=2))
ranked.sort(key=lambda q:q[0]);passing=[q[3] for q in ranked if q[3]['fitPass']];best=passing[0] if passing else ranked[0][3]
h=tuple(best['family']);x=np.array(best['parameters']);rep,C,P,ln=residual(x,h,True)
# Scaled finite difference Jacobian at the selected candidate, for observability
# diagnosis (not a calibrated statistical confidence interval).
from scipy.optimize._numdiff import approx_derivative
J=approx_derivative(lambda q:residual(q,h),x)*Xscale[None,:];sv=np.linalg.svd(J,compute_uv=False)
selected={'family':best['family'],'parameters':x.tolist(),'fitPass':best['fitPass'],'fit':rep,'cameras':[{k:(v.tolist() if isinstance(v,np.ndarray) else float(v)) for k,v in cam.items()} for cam in C],'pyramid':{'center':x[14:16].tolist(),'rotationDeg':math.degrees(x[16]),'width':x[17],'floor':ground(*x[14:16])+x[20],'eave':ground(*x[14:16])+x[20]+x[18],'apex':ground(*x[14:16])+x[20]+x[18]+x[19]},'door':{k:v.tolist() for k,v in P[1].items() if k.startswith('door')},'scaledJacobianSingularValues':sv.tolist(),'scaledJacobianRank1e-6':int(sum(sv>sv[0]*1e-6))}
result={'method':'Fixed one-round discrete family/4-start bounded least squares; fit point+finite-segment perpendicular errors; no OSM/aerial/hold-outs objective; standing outside raw ground solids required','elapsedS':time.time()-t0,'hypotheses':len(hypotheses),'attempts':all_rows,'passingCount':len(passing),'selected':selected,'passingCandidates':passing}
args.result.write_text(json.dumps(result,indent=2)+'\n');print('FINISHED',len(all_rows),'attempts',len(passing),'passing',selected['family'],selected['pyramid'],[(x['rmsPx'],x['maxPx']) for x in rep],flush=True)
