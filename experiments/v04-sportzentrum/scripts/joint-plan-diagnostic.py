"""Old-fit-only fixed-camera OSM plan diagnostic; no new check pixels, no refit."""
import json,sys,math,numpy as np
from pathlib import Path
repo=Path(__file__).resolve().parents[1]/'source';sol=json.load(open(repo/'joint-solve-results.json'));S=sol['selected'];F=json.load(open(repo/'joint-photo-marks.json'))['photos'];layout=json.load(open(repo/'layout.json'));old=layout['pyramid'];top=json.load(open(repo/'joint-topview.json'));new={'center':top['osm']['pyramidCenterLocalM'],'half':3.95/2,'floor':old['floor'],'eave':old['eave'],'apex':old['apex'],'angleDeg':45}
# Pick equivalent square face nearest the joint candidate semantic face; fixed
# before projecting old/OSM plan, no new check pixels read. This respects square
# rotational symmetry and avoids assigning physically opposite sides.
def shape_points(p,theta):
 c=np.array(p['center']);a=np.array([math.cos(theta),math.sin(theta)]);b=np.array([-math.sin(theta),math.cos(theta)]);left=c+p['half']*(a-b);right=c+p['half']*(-a-b);P=lambda q,y:np.array([q[0],y,q[1]])
 return {'pyr-front-left-eave':P(left,p['eave']),'pyr-front-right-eave':P(right,p['eave']),'pyr-front-left-base':P(left,p['floor']),'pyr-front-right-base':P(right,p['floor']),'pyr-apex':P(c,p['apex'])}
def project(cam,P):
 p=(np.array(P)-cam['eye'])@np.array(cam['R']);d=-p[2]
 return np.array([1000+cam['f']*p[0]/d,666.5-cam['f']*p[1]/d]),d
rows=[]
for i in [0,1]:
 theta=S['parameters'][16]+(0 if i==0 else S['family'][3]*math.pi/2);cam=S['cameras'][i];r={'file':F[i]['file'],'fixedCamera':cam['eye']}
 for name,plan in [('old',old),('osm',new)]:
  a=math.radians(plan.get('angleDeg',0));a+=round((theta-a)/(math.pi/2))*math.pi/2;P=shape_points(plan,a);chk=[]
  for obs in F[i]['fit']:
   if obs['id'] not in P:continue
   uv,d=project(cam,P[obs['id']]);chk.append({'id':obs['id'],'px':obs['px'],'projectedPx':uv.tolist(),'depthM':float(d),'errorPx':float(np.linalg.norm(uv-obs['px']))})
  r[name]={'faceDeg':math.degrees(a),'rmsPx':math.sqrt(sum(x['errorPx']**2 for x in chk)/len(chk)),'maxPx':max(x['errorPx'] for x in chk),'points':chk}
 rows.append(r)
combined=lambda k:math.sqrt(sum(x['errorPx']**2 for r in rows for x in r[k]['points'])/sum(len(r[k]['points'])for r in rows))
res={'method':'Fixed selected joint-camera diagnostic, no camera refit, no new holdout pixels. Same semantic face nearest selected joint solution modulo 90 degrees. OSM plan supported independently; height preserved. This is diagnostic only if joint FIT fails. Predeclared criterion: combined old FIT-anchor RMS must not worsen and no individual photo RMS may worsen >20px; apply geometry only if physical/clearance/model checks also pass.','oldCombinedRmsPx':combined('old'),'osmCombinedRmsPx':combined('osm'),'acceptPhotoDiagnostic':combined('osm')<=combined('old') and all(x['osm']['rmsPx']-x['old']['rmsPx']<=20 for x in rows),'rows':rows,'oldPlan':old,'osmPlan':new}
print(json.dumps(res,indent=2))
