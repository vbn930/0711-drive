import * as THREE from 'three';

/**
 * Original stylised campus landmarks. These are authored forms, not photogrammetry,
 * traces, copied poses or compositions. Shared opaque vertex-colour rendering only.
 * Local metres, +Y up, +Z front. The footprint is the solid base, including all
 * above-ground mesh projections. Bases start below local grade to meet sloping ground.
 */
export const SCULPTURE_KINDS = ['sculptureSpire', 'sculptureSeats', 'sculptureHouse', 'sculptureStage', 'sculptureBalance'] as const;
export type SculptureKind = typeof SCULPTURE_KINDS[number];
export type SculptureLod = 'near' | 'far';
type Point = [number, number, number];
type Ring = Point[];
type PlanPoint = [number, number];
const kinds = new Set<string>(SCULPTURE_KINDS);
export function isSculptureKind(kind: unknown): kind is SculptureKind {
  return typeof kind === 'string' && kinds.has(kind);
}
export const SCULPTURE_SIZE = {
  sculptureSpire: { width: 2, depth: 2, height: 9, bottom: -.18 },
  sculptureSeats: { width: 3.8, depth: 2.4, height: 1.65, bottom: -.45 },
  sculptureHouse: { width: 4.8, depth: 3.2, height: 3.1, bottom: -.25 },
  sculptureStage: { width: 10, depth: 5, height: 3.4, bottom: -.7 },
  sculptureBalance: { width: 4, depth: 3.2, height: 2.7, bottom: -.25 },
} as const satisfies Record<SculptureKind, { width:number; depth:number; height:number; bottom:number }>;

/** Polygon matches the physical base; spire uses the circumcircle for both LODs. */
export function sculptureFootprint(kind: SculptureKind): PlanPoint[] {
  const {width:w,depth:d}=SCULPTURE_SIZE[kind];
  if(kind==='sculptureSpire') return Array.from({length:16},(_,i)=>[Math.cos(i*Math.PI/8)*w/2,Math.sin(i*Math.PI/8)*d/2]);
  return [[-w/2,-d/2],[w/2,-d/2],[w/2,d/2],[-w/2,d/2]];
}

class Mesh {
  private p:number[]=[]; private n:number[]=[]; private c:number[]=[];
  tri(a:Point,b:Point,c:Point,color:THREE.Color):void {
    const normal=new THREE.Vector3().fromArray(b).sub(new THREE.Vector3().fromArray(a))
      .cross(new THREE.Vector3().fromArray(c).sub(new THREE.Vector3().fromArray(a)));
    if(normal.lengthSq()<1e-14) throw new Error('Degenerate sculpture face');
    normal.normalize();
    for(const q of [a,b,c]){this.p.push(...q);this.n.push(normal.x,normal.y,normal.z);this.c.push(color.r,color.g,color.b);}
  }
  ringSweep(rings:Ring[], colors:THREE.Color[]):void {
    const first=rings[0],last=rings[rings.length-1];
    for(let i=1;i<first.length-1;i++){
      this.tri(first[0],first[i+1],first[i],colors[0]);
      this.tri(last[0],last[i],last[i+1],colors[colors.length-1]);
    }
    for(let k=1;k<rings.length;k++) for(let i=0;i<first.length;i++){
      const a=rings[k-1],b=rings[k],j=(i+1)%first.length,col=colors[(k+i)%colors.length];
      this.tri(a[i],a[j],b[j],col);this.tri(a[i],b[j],b[i],col);
    }
  }
  append(g:THREE.BufferGeometry, color:THREE.Color, transform:THREE.Matrix4):void {
    const geo=g.index?g.toNonIndexed():g;
    try {
      geo.applyMatrix4(transform);
      const p=geo.getAttribute('position');
      const get=(i:number):Point=>[p.getX(i),p.getY(i),p.getZ(i)];
      for(let i=0;i<p.count;i+=3)this.tri(get(i),get(i+1),get(i+2),color);
    } finally { if(geo!==g)geo.dispose();g.dispose(); }
  }
  box(x:number,y:number,z:number,w:number,h:number,d:number,tint:THREE.Color,rz=0):void {
    this.append(new THREE.BoxGeometry(w,h,d),tint,new THREE.Matrix4().compose(
      new THREE.Vector3(x,y,z),new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),rz),new THREE.Vector3(1,1,1)));
  }
  shape(points:PlanPoint[],x:number,y:number,z:number,thickness:number,tint:THREE.Color,angle:number,bevel:boolean):void {
    const shape=new THREE.Shape(points.map(p=>new THREE.Vector2(...p)));
    const geometry=new THREE.ExtrudeGeometry(shape,{depth:thickness,steps:1,bevelEnabled:bevel,bevelThickness:.018,bevelSize:.018,bevelSegments:1,curveSegments:1});
    this.append(geometry,tint,new THREE.Matrix4().compose(
      new THREE.Vector3(x,y,z),new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),angle),new THREE.Vector3(1,1,1)));
  }
  finish():THREE.BufferGeometry {
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(this.p,3));
    g.setAttribute('normal',new THREE.Float32BufferAttribute(this.n,3));
    g.setAttribute('color',new THREE.Float32BufferAttribute(this.c,3));
    g.setAttribute('emissiveMask',new THREE.Float32BufferAttribute(new Float32Array(this.p.length/3),1));
    g.computeBoundingBox();g.computeBoundingSphere();return g;
  }
}
const C=(hex:string)=>new THREE.Color(hex);
const ring=(y:number,r:number,n:number,phase=0,x=0,z=0,ratio=1):Ring=>
  Array.from({length:n},(_,i)=>{const a=phase+Math.PI*2*i/n;return [x+r*Math.cos(a),y,z-r*Math.sin(a)*ratio];});
function slab(m:Mesh,kind:SculptureKind,top:number,tint:THREE.Color):void {
  const {width,depth,bottom}=SCULPTURE_SIZE[kind];m.box(0,(top+bottom)/2,0,width,top-bottom,depth,tint);
}
function spire(m:Mesh,near:boolean):void {
  // A new asymmetric helical prism with a soft jade palette, not the original glass lamination.
  const sides=near?16:6;
  m.ringSweep([ring(-.18,1,sides),ring(.14,1,sides)], [C('#747875'),C('#888d89')]);
  const heights=near?[.12,1.15,2.4,3.8,5.1,6.45,7.85,9]:[.12,4.2,9];
  const colors=['#345f50','#285948','#326d59','#4b826c'].map(C);
  m.ringSweep(heights.map(y=>{const t=y/9;return ring(y,.49*(1-.64*t),near?8:5,t*Math.PI*1.6,.18*Math.sin(t*5),.08*Math.sin(t*3),.73);}),colors);
}
function seats(m:Mesh,near:boolean):void {
  const rose=C('#bd8d90'), light=C('#d6a8a8'), dark=C('#ae7d85');
  slab(m,'sculptureSeats',.08,dark);
  // One staggered sequence of three broad, different-width blocks (not the original row grid).
  m.box(-1.18,.34,.12,1.0,.56,1.8,light);
  m.box(-.04,.57,-.11,1.16,1.0,1.62,rose);
  m.box(1.15,.85,-.22,.96,1.6,1.70,dark);
  if(near){
    // Contrasting top inset detailing adds an original shallow seat accent.
    m.box(-1.18,.635,.12,.87,.038,1.55,rose);
    m.box(-.04,1.089,-.11,1.02,.038,1.46,light);
  }
}
function house(m:Mesh,near:boolean):void {
  const rose=C('#bd8a8e'), dark=C('#a7737a'), light=C('#d29f9c');
  slab(m,'sculptureHouse',.10,C('#b68b8a'));
  // An open portal parallel to X, with a single offset tower and an independent bench.
  // Distinct proportions, position and ordering; no original corner grooves or perforation grid.
  m.box(-1.75,1.03,-.40,.33,1.86,.52,rose);
  m.box(-.15,1.03,-.40,.33,1.86,.52,light);
  const a=Math.atan2(.78,.8), length=Math.hypot(.78,.8);
  m.box(-1.35,2.34,-.40,length,.25,.52,rose,a);
  m.box(-.55,2.34,-.40,length,.25,.52,dark,-a);
  m.box(1.20,1.59,-.60,.92,3.02,1.12,dark);
  m.box(.60,.54,.79,1.80,.88,.62,light);
  if(near)m.box(1.20,2.00,-.025,.63,.36,.065,rose);
}
function stage(m:Mesh,near:boolean):void {
  slab(m,'sculptureStage',.32,C('#b29c88'));
  // Two new abstract upright silhouettes, one coral and one blue; no copied poses,
  // anatomy, graphic details, lettering or original three-person composition.
  const pennant:PlanPoint[]=[[-.69,0],[.56,0],[.86,1.62],[.25,2.28],[.22,3.062],[-.28,3.062],[-.38,2.3],[-.94,1.37]];
  const kite:PlanPoint[]=[[-1.28,0],[1.02,0],[.82,1.12],[.44,1.84],[-.11,1.84],[-.21,1.04],[-.78,.74]];
  // Same silhouettes at far distance; only the near edge bevel adds geometry.
  m.shape(pennant,-2.58,.317,.55,.16,C('#d49b8f'),.16,near);
  m.shape(kite,2.1,.317,-.80,.17,C('#a5c5ce'),-.46,near);
}
function balance(m:Mesh,near:boolean):void {
  // Unplaced until source coordinates are established. A distinct composition
  // with an offset steel-grey cube and unequal cobble-like ellipsoids.
  slab(m,'sculptureBalance',.12,C('#858986'));
  const axis=new THREE.Vector3(0.6,0.2,.7).normalize();
  const rot=new THREE.Quaternion().setFromAxisAngle(axis,.57);
  const size=1.48;
  const g=new THREE.BoxGeometry(size,size,size);
  g.applyQuaternion(rot);
  g.computeBoundingBox();const b=g.boundingBox!;
  const bottom=2.7-b.max.y+b.min.y;
  m.box(-.38,(bottom+.10)/2,-.32,.68,bottom-.10+.035,.68,C('#626966'));
  g.translate(-.38,2.7-b.max.y,-.32);
  m.append(g,C('#353c42'),new THREE.Matrix4());
  for(const [x,z,r,sy] of [[1.14,.6,.51,.75],[-1.3,1.0,.36,.82]]){
    const rock=near?new THREE.IcosahedronGeometry(r,1):new THREE.OctahedronGeometry(r);
    const scale=new THREE.Vector3(1,sy,.85);
    m.append(rock,C(r>.4?'#a2a19a':'#777e7a'),new THREE.Matrix4().compose(
      new THREE.Vector3(x,.12+r*sy,z),new THREE.Quaternion(),scale));
  }
}

/** Non-indexed flat-normal triangle geometry compatible with the existing batcher.
 * Zero emissive vertices, no external assets, no new material or textures.
 */
export function makeSculptureGeometry(kind:SculptureKind,lod:SculptureLod):THREE.BufferGeometry {
  if(!isSculptureKind(kind)||!['near','far'].includes(lod))throw new Error('Unknown sculpture or LOD');
  const mesh=new Mesh(),near=lod==='near';
  switch(kind){case 'sculptureSpire':spire(mesh,near);break;case 'sculptureSeats':seats(mesh,near);break;
    case 'sculptureHouse':house(mesh,near);break;case 'sculptureStage':stage(mesh,near);break;
    case 'sculptureBalance':balance(mesh,near);break;}
  return mesh.finish();
}
