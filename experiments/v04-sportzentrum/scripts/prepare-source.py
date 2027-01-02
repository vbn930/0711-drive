"""One-time plan extraction using Shapely 2.2.0 and numpy 2.6.0.
No Python dependency in shipped model builds. Derived layout is committed for
deterministic offline Node regeneration. Source coordinate units are metres.
"""
from pathlib import Path
import json, math
import numpy as np
from shapely import Polygon, LineString, Point, box, set_precision, constrained_delaunay_triangles
from shapely.ops import unary_union, polygonize, snap
from shapely.geometry.polygon import orient
D=Path(__file__).resolve().parents[1]
src=json.loads((D/'source/lod2-roofs.json').read_text())
out={'source':'source/lod2-roofs.json, roof polygons noded in XZ; LGL dl-de/by-2-0, changed. SPORTZ3 28B entrance clip from joint-topview.json OSM way 808289921, © OpenStreetMap contributors (ODbL 1.0); pyramid way 1541449106.','origin':src['origin'],'rotationDeg':src['rotationDeg'],'pyramid':{'center':[11.99,2.69],'half':1.975,'rotationDeg':45,'floor':5.86,'eave':8.66,'apex':10.76},'bodies':[]}
def rounded(vals): return [round(float(v),5) for v in vals]
def ring(p): return [rounded(v) for v in list(p.exterior.coords)[:-1]]
def coords(ls): return [rounded(v) for v in list(ls.coords)]
def tri(p): return [ring(orient(q,1)) for q in polys(constrained_delaunay_triangles(p)) if q.area>=1e-6]
def polys(g):
 if g.geom_type=='Polygon': return [g]
 if hasattr(g,'geoms'): return [q for x in g.geoms for q in polys(x)]
 return []
def lines(g):
 if g.geom_type=='LineString': return [g]
 if hasattr(g,'geoms'): return [q for x in g.geoms for q in lines(x)]
 return []
for body in src['bodies']:
 address=body['address']; cells=[]; polygons=[]
 for i,rs in enumerate(body['roofs']):
  p=Polygon([(x,z) for x,y,z in rs[0]]).buffer(0)
  p=set_precision(p,0.01)
  if p.is_empty: continue
  v=np.array(rs[0])
  coeff=np.linalg.lstsq(np.c_[v[:,0],v[:,2],np.ones(len(v))],v[:,1],rcond=None)[0]
  # Original north roof's eave at the entry is below the standing image
  # door/clerestory. Raise it progressively toward the documented ridge,
  # leaving ridge height and all exterior plan axes unchanged.
  if address=='28B' and i==1:
   # +1.25m at north eave v=-2.7 taper to zero ridge at v=20.6.
   coeff[1]-=1.25/23.3
   coeff[2]+=1.25*20.6/23.3
  polygons.append((i,p,coeff))
 # SPORTZ3: OSM 808289921 mapped wall turns at the entrance. Clip only
 # the NE entrance excess, taper the last 0.62m at the original 28F join,
 # preserve all other LoD2 cells and low service projection. North wing
 # facade follows the mapped frontage from the existing x=1.80 transition.
 # Plan precision 0.01m matches the existing source processing.
 cut=unary_union([Polygon([(7.934,-16),(30,-16),(30,15.28),(16.73,15.28),(7.942,7.082),(7.934,-1.11)]),Polygon([(1.80,-3.0),(7.934,-3.0),(7.934,-1.11),(3.274,-.957),(1.80,-.91)])])
 extent=unary_union([p for _,p,_ in polygons])
 if address=='28B': extent=extent.difference(cut)
 boundary=unary_union([p.boundary for _,p,_ in polygons]+([cut.boundary] if address=='28B' else []))
 for q in polygonize(boundary):
  rep=q.representative_point()
  if not extent.covers(rep) or q.area<0.000001: continue
  cands=[(i,p,c) for i,p,c in polygons if p.covers(rep)]
  if not cands: continue
  i,p,c=max(cands,key=lambda t: float(t[2]@[rep.x,rep.y,1]))
  cells.append({'index':i,'ring':ring(orient(q,1)),'holes':[[rounded(v) for v in list(h.coords)[:-1]] for h in q.interiors],'plane':rounded(c),'triangles':tri(q)})
 # Node common cell boundaries; only outer walls and true height steps are
 # emitted. No duplicated faces at same roof interfaces.
 pcell=[set_precision(Polygon(c['ring'],c['holes']),.01) for c in cells]
 # Repartition the snapped linework in the common precision grid.
 linework=unary_union([p.boundary for p in pcell]);parts=list(polygonize(linework));cells0=cells;pcell0=pcell;cells=[];pcell=[]
 for p in parts:
  if p.area<.000001:continue
  mark=p.representative_point(); candidates=[i for i,q in enumerate(pcell0) if q.covers(mark)]
  if not candidates:
   if p.area>.02:continue
   candidates=[min(range(len(pcell0)),key=lambda i:pcell0[i].distance(mark))]
  i=max(candidates,key=lambda i: cells0[i]['plane'][0]*mark.x+cells0[i]['plane'][1]*mark.y+cells0[i]['plane'][2])
  cells.append(dict(cells0[i]));pcell.append(p)
 # Snap precisely noded edges to shared grid; rebuild rings and caps from these polygons.
 for c,p in zip(cells,pcell):
  c['ring']=ring(orient(p,1));c['holes']=[[rounded(v) for v in list(h.coords)[:-1]] for h in p.interiors];c['triangles']=tri(p)
 all_edges=unary_union([p.boundary for p in pcell])
 walls=[]
 def owner(p):
  for i,q in enumerate(pcell):
   if q.covers(p): return i
 def height(i,p):
  a,b,c=cells[i]['plane'];return a*p[0]+b*p[1]+c
 for l in lines(all_edges):
  pts=coords(l)
  for a,b in zip(pts,pts[1:]):
   dx=b[0]-a[0];dz=b[1]-a[1];L=math.hypot(dx,dz)
   if L<.001: continue
   middle=((a[0]+b[0])/2,(a[1]+b[1])/2);delta=min(.001,L*.10)
   left=owner(Point(middle[0]-dz/L*delta,middle[1]+dx/L*delta))
   right=owner(Point(middle[0]+dz/L*delta,middle[1]-dx/L*delta))
   if left==right: continue
   if left is None or right is None:
    inside=left if right is None else right
    # order so outward normal is on the right, with interior left.
    if left is None:a,b=b,a
    walls.append({'a':a,'b':b,'bottom':[1.45,1.45],'top':rounded([height(inside,a),height(inside,b)]),'index':cells[inside]['index'],'outer':True})
   else:
    # orient higher patch inward; a possible zero-crossing is split.
    d=[height(left,x)-height(right,x) for x in (a,b)]
    segments=[(a,b,left,right)]
    if d[0]*d[1]<0:
     t=d[0]/(d[0]-d[1]);m=rounded([a[k]+(b[k]-a[k])*t for k in (0,1)])
     segments=[(a,m,left,right),(m,b,left,right)]
    for aa,bb,lft,rgt in segments:
     if (height(lft,aa)+height(lft,bb)) < (height(rgt,aa)+height(rgt,bb)): aa,bb,lft,rgt=bb,aa,rgt,lft
     high=[height(lft,x) for x in [aa,bb]];low=[height(rgt,x) for x in [aa,bb]]
     if max(abs(x-y) for x,y in zip(high,low))<.002: continue
     walls.append({'a':aa,'b':bb,'bottom':rounded(low),'top':rounded(high),'index':cells[lft]['index'],'outer':False})
 # Adjacent hall and annex share exact wall; retain only hall's exposed upper strip.
 if address=='28B':
  for w in walls:
   if w['outer'] and all(abs(x[0]-16.73)<.002 for x in [w['a'],w['b']]) and min(w['a'][1],w['b'][1])>=15.28-.002 and max(w['a'][1],w['b'][1])<=28.94+.002:
    w['bottom']=[9,9];w['outer']=False
 if address=='28F':
  walls=[w for w in walls if not(w['outer'] and all(abs(x[0]-16.73)<.002 for x in [w['a'],w['b']]) and min(w['a'][1],w['b'][1])>=15.28-.002 and max(w['a'][1],w['b'][1])<=28.94+.002)]
 # Tolerance-deduplicate matched surfaces at nearly coincident noded edges.
 uniq={}
 for w in walls:
  k=tuple(round(x,2) for x in w['a']+w['b']+w['bottom']+w['top'])
  uniq[k]=w
 walls=list(uniq.values())
 # Avoid a redundant long step across two noded segments from source rounding.
 if address=='28B':
  walls=[w for w in walls if not(not w['outer'] and 9.6<w['b'][0]<9.7 and 14.8<w['b'][1]<15.1 and 9.8<w['a'][0]<9.9 and 12.5<w['a'][1]<12.8)]
 # Existing low projection in source (along western hall) remains simple.
 # Separate covered walkway is above terrain, not represented by colliders.
 footprint=[]
 for p in polys(unary_union(pcell)):
  if p.area>.02: footprint.append({'ring':ring(orient(p,1)),'holes':[[rounded(v) for v in list(h.coords)[:-1]] for h in p.interiors],'triangles':tri(p)})
 print(address,'source area',extent.area,'cells',len(cells),'walls',len(walls),'area',sum(p.area for p in pcell),'footprints',len(footprint),'holes',[len(f['holes']) for f in footprint])
 record={k:body[k] for k in ['address','id','chunk']}|{'cells':cells,'walls':walls,'footprint':footprint}
 if address=='28B':
  # Western service projection roof is close to terrain. A full-height
  # ground collider would remain in air above the visible roof. Retain the
  # source plan as actual height-bounded collision volumes instead.
  main=unary_union([Polygon(c['ring'],c['holes']) for c in cells if c['index']!=5]);record['collisionFootprint']=[ring(orient(p,1)) for p in polys(main)]
  # Exact sloped roof and visible exterior wall collider triangles. A
  # full-height outline or constant-height volume would leave invisible walls.
  record['lowSurfaces']=[]
  for c in cells:
   if c['index']!=5:continue
   a,b,d=c['plane']
   for tri0 in c['triangles']:record['lowSurfaces'].append([[x,round(a*x+b*z+d,5),z] for x,z in tri0])
  for w in walls:
   if w['outer'] and w['index']==5:
    a=[w['a'][0],w['bottom'][0],w['a'][1]];b=[w['b'][0],w['bottom'][1],w['b'][1]];c=[w['b'][0],w['top'][1],w['b'][1]];d=[w['a'][0],w['top'][0],w['a'][1]]
    record['lowSurfaces'].extend([[a,b,d],[b,c,d]])
 out['bodies'].append(record)
(D/'source/layout.json').write_text(json.dumps(out,indent=2)+'\n')
