"""Evaluate frozen old/new check marks AFTER the one-round selection/plan decision.
No optimization, no mark re-labeling by pixel error and no model modification.
The selected candidate failed FIT; all resulting projections are diagnostics, not acceptance.
"""
import json, math, sys
from pathlib import Path
import numpy as np
R=Path(__file__).resolve().parents[1]/'source'
read=lambda n:json.loads((R/n).read_text())
sol=read('joint-solve-results.json');S=sol['selected'];F=read('joint-photo-marks.json')['photos'];prior=read('photo-marks.json')['photos'];old1=read('holdout-results.json');old2=read('post-adjustment-results.json');state=read('joint-model-state.json');decision=read('joint-plan-diagnostic.json');top=read('joint-topview.json')
assert not S['fitPass'] and sol['passingCount']==0 and not decision['acceptPhotoDiagnostic'], 'report applies to this retained-model decision only'
# The proposed OSM plan was rejected by the predeclared OLD-fit-only diagnostic.
# Retained model is exactly the same geometry; hence before/after checks equal.
# Equivalent face nearest the joint candidate face, fixed by angle rather than marks.
def square(p,theta):
 c=np.array(p['center']);a=np.array([math.cos(theta),math.sin(theta)]);b=np.array([-math.sin(theta),math.cos(theta)]);L=c+p['half']*(a-b);Q=c+p['half']*(-a-b);P=lambda k,y:np.array([k[0],y,k[1]])
 return lambda t,y:P((1-t)*L+t*Q,y)
def face(i,name):
 theta=S['parameters'][16]+(0 if i==0 else S['family'][3]*math.pi/2)
 if name=='candidate':p={'center':S['pyramid']['center'],'half':S['pyramid']['width']/2,'floor':S['pyramid']['floor'],'eave':S['pyramid']['eave'],'apex':S['pyramid']['apex']};a=theta
 else:p=state['pyramid'];a=round(theta/(math.pi/2))*math.pi/2
 return p,square(p,a),math.degrees(a)
def proj(i,P,px):
 if P is None:return None
 cam=S['cameras'][i];q=(np.array(P)-cam['eye'])@np.array(cam['R']);d=-q[2]
 if d<=.05:return {'worldLocalM':list(P),'depthM':float(d),'status':'NC: point behind fixed diagnostic camera'}
 uv=np.array([1000+cam['f']*q[0]/d,666.5-cam['f']*q[1]/d]);err=float(np.linalg.norm(uv-px));return {'worldLocalM':np.array(P).tolist(),'projectedPx':uv.round(2).tolist(),'depthM':round(float(d),3),'errorPx':round(err,2),'inFrame':bool(0<=uv[0]<2000 and 0<=uv[1]<1333),'status':'projection only; joint FIT failed'}
# Actual duct mesh cap ring: the leftmost projected visible cap boundary is the
# semantic short-mouth lip; select by projection order only, not photo error.
def duct_lip(i,part):
 dx,dy=.29,.21;ll=math.hypot(dx,dy);r=part['r'];C=np.array([part['u']+.48,part['top'],part['v']]);pts=[C+np.array([r*dy/ll*math.cos(j*2*math.pi/16),-r*dx/ll*math.cos(j*2*math.pi/16),r*math.sin(j*2*math.pi/16)]) for j in range(16)]
 candidates=[(proj(i,p,[0,0]),p) for p in pts];candidates=[(r,p) for r,p in candidates if r and 'projectedPx'in r];return min(candidates,key=lambda x:x[0]['projectedPx'][0])[1] if candidates else None
E=state['entrance'];hc=(E['left']+E['right'])/2
handles=[[hc+.095,E['floor']+1.08,E['v']-.1],[hc-.095,E['floor']+1.08,E['v']-.1]]
# Known hall-side supports in retained model (not the institute-side supports).
posts=[[p[0],p[2]-.06,p[1]] for p in state['canopy']['postGround'] if abs(p[1]+3.15)<.02]
order=lambda i,pts:sorted([(proj(i,p,[0,0]),p) for p in pts if proj(i,p,[0,0]) and 'projectedPx'in proj(i,p,[0,0])],key=lambda q:q[0]['projectedPx'][0])
H=order(1,handles);T=order(1,posts)
# The chosen surveyed eave corner is raw 28B roof4 index10 in this selected
# hypothesis. Base check is conditional on the actual photo wall being that
# source corner; overhang makes identification ambiguous, explicitly NC.
corner=[16.73197,12.09,4.16976] if S['family'][0]=='high-east-roof4' else [11.03976,7.44,-2.73083]
base=[corner[0],state['knownHallCornerGround'] if S['family'][0]=='high-east-roof4' else state['lowHallCornerGround'],corner[2]]

def oldpoint(i,k,which):
 p,f,_=face(i,which)
 if k.startswith('pyr-front-'):
  q=k.split('-');t={'first':.2,'center':.4,'third':.6,'fourth':.8,'left':0,'right':1}.get(q[2]);
  if t is not None:return f(t,p['eave'] if k.endswith('eave') else p['floor'])
 if which=='candidate':
  if k=='hall-roof-ne-corner':return corner
  if k.startswith('door-center-'):
   ends=[S['door']['door-left-top' if k.endswith('top') else 'door-left-bottom'],S['door']['door-right-top' if k.endswith('top') else 'door-right-bottom']];return np.mean(ends,axis=0)
  return None
 if k=='hall-roof-ne-corner':return [16.73,12.09,4.17]
 if k=='hall-tall-duct-outlet':return [17.68,9.7,6.4]
 if k.startswith('door-center-'):return [hc,E['top'] if k.endswith('top') else E['floor'],E['v']]
 if k=='door-transom-left-top':return [E['left'],E['transom'],E['v']]
 if k=='door-transom-right-top':return [E['right'],E['transom'],E['v']]
 if k=='entry-left-column-foot':return next(([x,y,z] for x,z,y in state['canopy']['postGround'] if abs(x-5.2)<.01 and abs(z+3.15)<.01),None)
 return None

def newpoint(i,k,which):
 p,f,_=face(i,which);B=p['floor'];Y=p['eave']
 # Glazing details on candidate are conditional on retaining the preexisting
 # five-bay rhythm and 1.40m crossbar; they were not solved/measured dimensions.
 if k in ['p1-pyr-front-third-mullion-base','p1-pyr-front-fourth-mullion-base','p1-pyr-front-left-crossbar','p2-pyr-first-mullion-base','p2-pyr-third-mullion-eave','p2-pyr-center-crossbar']:
  t,h={'p1-pyr-front-third-mullion-base':(.6,B),'p1-pyr-front-fourth-mullion-base':(.8,B),'p1-pyr-front-left-crossbar':(0,B+1.4),'p2-pyr-first-mullion-base':(.2,B),'p2-pyr-third-mullion-eave':(.6,Y),'p2-pyr-center-crossbar':(.4,B+1.4)}[k];return f(t,h),'five-bay/crossbar model assumption, not measured frame geometry'
 if k=='p1-hall-glazed-wall-corner-base':return base,'NC correspondence: conditional projection of chosen raw hall roof corner to DGM ground; actual wall may be inset under overhang'
 if k=='p1-canopy-visible-roof-tip':return None,'NC: canopy corner identity uncertain from oblique image; neither height nor post/roof corner was joint-solved'
 if which=='candidate':return None,'NC: selected joint camera/pyramid candidate did not solve this accessory geometry'
 if k=='p1-tall-duct-foot':d=state['duct'][0];return [d['u'],d['base'],d['v']],'existing approximate duct base center'
 if k=='p1-short-duct-mouth':return duct_lip(i,state['duct'][1]),'leftmost projected cap lip of exact retained tube ring; depth not surveyed'
 if k=='p2-door-left-handle-center':return (H[0][1] if len(H)==2 else None),'leftmost projected retained handle center; prior approximate size'
 if k=='p2-door-right-handle-center':return (H[-1][1] if len(H)==2 else None),'rightmost projected retained handle center; prior approximate size'
 if k=='p2-canopy-far-left-post-foot':return (T[0][1] if len(T)>=2 else None),'leftmost projected hall-side support foot among positive-depth retained posts; correspondence approximate or NC if not enough visible-depth supports'
 if k=='p2-canopy-right-post-foot':return (T[-1][1] if len(T)>=2 else None),'rightmost projected hall-side support foot among positive-depth retained posts; correspondence approximate or NC if not enough visible-depth supports'
 return None,'NC: no predetermined semantic mapping'

photos=[]
for i in [0,1]:
 prior1={q['id']:q for q in old1[i]['checks']};prior2={q['id']:q for q in old2[i]['checks']};oldrows=[];newrows=[]
 for m in prior[i]['checks']:
  k=m['id'];p=oldpoint(i,k,'model');c=oldpoint(i,k,'candidate');r=proj(i,p,m['px']);oldrows.append({'id':k,'photoPx':m['px'],'historicalRound1ErrorPx':prior1[k]['errorPx'],'historicalPostAdjustmentErrorPx':prior2[k]['errorPx'],'retainedModelBefore':r,'retainedModelAfter':r,'jointCandidate':proj(i,c,m['px']),'independentThisRound':False})
 for m in F[i]['checks']:
  k=m['id'];p,note=newpoint(i,k,'model');c,cn=newpoint(i,k,'candidate');r=proj(i,p,m['px']);cr=proj(i,c,m['px']);newrows.append({'id':k,'photoPx':m['px'],'landmark':m['landmark'],'independentThisRound':True,'retainedModelBefore':r,'retainedModelAfter':r,'modelMappingNote':note,'jointCandidate':cr,'candidateMappingNote':cn})
 def metrics(rr,key,independent=False):
  usable=[r[key]['errorPx'] for r in rr if r.get(key) and 'errorPx' in r[key] and not (independent and (r.get('modelMappingNote','').startswith('NC') if key.startswith('retained') else r.get('candidateMappingNote','').startswith('NC')))];return {'count':len(usable),'rmsPx':round(math.sqrt(sum(e*e for e in usable)/len(usable)),2) if usable else None,'maxPx':max(usable) if usable else None,'note':'diagnostic numeric subset only; no independent FIT acceptance because camera calibration failed'}
 photos.append({'file':F[i]['file'],'oldChecks':oldrows,'newChecks':newrows,'oldFixedModelMetrics':metrics(oldrows,'retainedModelAfter'),'newFixedModelMetrics':metrics(newrows,'retainedModelAfter',True),'newCandidateMetrics':metrics(newrows,'jointCandidate',True),'newCheckCount':len(newrows)})
# Descriptive near-cost spread of physically valid solutions; not a confidence interval.
A=sorted([q for q in sol['attempts'] if 'cost'in q],key=lambda q:q['cost']);best=A[0]['cost'];variants=[q for q in A if q['cost']<=1.5*best and all(r['exteriorPenalty']<1e-4 and r['allDepthPositive'] for r in q['fit'])];V=np.array([x['parameters'] for x in variants]);center=np.array(S['pyramid']['center']);a=math.radians(9.47);c,s=math.cos(a),math.sin(a);world=lambda u,v:[-1030+c*u+s*v,250-s*u+c*v];cen=world(*center);old=world(*state['pyramid']['center']);osm=top['osm']['pyramidCenterWorldM'];lgl=top['lgl']['worldCenterM'];D=S['door'];dcenter=np.mean([D['door-left-bottom'],D['door-right-bottom']],axis=0).tolist();
report={'decision':'No model geometry changed. Zero joint FIT passes, and OSM-supported plan worsens old-fit-only fixed-camera diagnostic in both views; retain prior model and document mapped plan discrepancy. No new check point used to guide solving or plan choice. No claim of solved positions or photographic acceptance.','candidateNotAdopted':{'family':S['family'],'pyramid':S['pyramid'],'pyramidWorldCenterM':cen,'doorCandidateCenterLocalM':dcenter,'doorCandidateWorldXZ':world(dcenter[0],dcenter[2]),'doorWidthM':float(np.linalg.norm(np.array(D['door-left-bottom'])-D['door-right-bottom'])),'doorHeightM':float(D['door-left-top'][1]-D['door-left-bottom'][1]),'doorFreeOffsetM':S['parameters'][-1],'centerFromOldM':math.dist(cen,old),'centerFromOsmM':math.dist(cen,osm),'centerFromLglM':math.dist(cen,lgl),'nearCostFactor':1.5,'nearCostCount':len(variants),'nearCostCenterLocalRangesM':[[float(V[:,14].min()),float(V[:,14].max())],[float(V[:,15].min()),float(V[:,15].max())]],'nearCostWidthRangeM':[float(V[:,17].min()),float(V[:,17].max())],'nearCostRotationRangeDeg':[math.degrees(float(V[:,16].min())),math.degrees(float(V[:,16].max()))],'nearCostDoorCenterRangeLocalM':[float(V[:,21].min()),float(V[:,21].max())],'nearCostDoorOffsetRangeM':[float(V[:,-1].min()),float(V[:,-1].max())],'scaledJacobianRank':S['scaledJacobianRank1e-6'],'unknownCount':len(S['parameters']),'uncertaintyNote':'Spread among physically exterior multistart solutions within 1.5 times best failed cost, not a statistical confidence interval; all failed strict FIT. Ducts/canopy true 3D locations/heights not jointly observed; OSM gives independent plan only. No ranges for unsupported heights/placements.'},'photos':photos}
print(json.dumps(report,indent=2,ensure_ascii=False))
