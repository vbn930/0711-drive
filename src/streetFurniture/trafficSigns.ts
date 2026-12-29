import * as THREE from 'three';

export const SIGN_KINDS = ['205', '206', '240', '260', '239', '250', '274.1', '301', '314'] as const;
export type SignKind = typeof SIGN_KINDS[number];
type P2 = [number, number];
type P3 = [number, number, number];
type Lod = 'near' | 'far';

// Representative, stylised game assets based on German sign forms/sizes; not road-safety diagrams.
const RED = '#C8102E', WHITE = '#F4F4F2', BLUE = '#0455A1', BLACK = '#171717', METAL = '#A8ADB0';
const BOTTOM = 2, RADIUS = .03, BACK = .03, FRONT = .032;
const SIZE: Record<SignKind, P2> = {
  '205': [.9, .7794], '206': [.9, .9], '240': [.6, .6], '260': [.6, .6],
  '239': [.42, .42], '250': [.6, .6], '274.1': [.84, 1.26], '301': [.9, .7794], '314': [.42, .42],
};

/** CCW in the front XY plane; normalize to the specified outside width and height. */
function regular(n: number, angle = 0): P2[] {
  const p: P2[] = Array.from({ length:n }, (_, i) => [Math.cos(angle + i * Math.PI * 2 / n), Math.sin(angle + i * Math.PI * 2 / n)]);
  const mx = Math.max(...p.map(v => Math.abs(v[0]))), my = Math.max(...p.map(v => Math.abs(v[1])));
  return p.map(([x, y]) => [x / (2 * mx), y / (2 * my)]);
}
const square: P2[] = [[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5]];
const scale = (p: P2[], f: number, dx = 0, dy = 0): P2[] => p.map(([x,y]) => [x*f+dx,y*f+dy]);
function inset(p: P2[], factor: number): P2[] {
  const cx = p.reduce((n,v) => n+v[0],0)/p.length, cy = p.reduce((n,v) => n+v[1],0)/p.length;
  return scale(p, factor, cx*(1-factor),cy*(1-factor));
}

/** One non-indexed mesh: outward normals, linear vertex colours, board front +Z, bottom of pole y=0. */
export function makeSignGeometry(kind: SignKind, lod: Lod): THREE.BufferGeometry {
  const [w,h] = SIZE[kind], centre = BOTTOM+h/2;
  const near = lod === 'near';
  const positions: number[] = [], normals:number[] = [], colours:number[] = [];
  const colourCache = new Map<string, THREE.Color>();
  const tri = (a:P3,b:P3,c:P3,hex:string) => {
    const n = new THREE.Vector3(b[0]-a[0],b[1]-a[1],b[2]-a[2]).cross(new THREE.Vector3(c[0]-a[0],c[1]-a[1],c[2]-a[2])).normalize();
    let color = colourCache.get(hex); if(!color) { color = new THREE.Color(hex); colourCache.set(hex,color); }
    positions.push(...a,...b,...c);
    for(let i=0;i<3;i++){ normals.push(n.x,n.y,n.z); colours.push(color.r,color.g,color.b); }
  };
  const quad = (a:P3,b:P3,c:P3,d:P3,hex:string) => { tri(a,b,c,hex); tri(a,c,d,hex); };
  const polygon = (p:P3[],hex:string) => { for(let i=1;i<p.length-1;i++) tri(p[0],p[i],p[i+1],hex); };
  const vertex = ([x,y]:P2,z:number):P3 => [x*w,centre+y*h,z];
  const art = (p:P2[],hex:string,layer=1) => polygon(p.map(v=>vertex(v,FRONT+layer*.0003)),hex);
  const rect = (x0:number,y0:number,x1:number,y1:number,hex:string,l=1) => art([[x0,y0],[x1,y0],[x1,y1],[x0,y1]],hex,l);
  const line = (a:P2,b:P2,t:number,hex:string,l=1) => {
    const dx=b[0]-a[0],dy=b[1]-a[1],d=Math.hypot(dx,dy), nx=-dy/d*t/2,ny=dx/d*t/2;
    art([[a[0]-nx,a[1]-ny],[b[0]-nx,b[1]-ny],[b[0]+nx,b[1]+ny],[a[0]+nx,a[1]+ny]],hex,l);
  };
  const diamond = (x:number,y:number,r:number,hex:string,l=1) => art([[x,y-r],[x+r,y],[x,y+r],[x-r,y]],hex,l);

  // Four-sided tube. Near end caps are included; the far open ends are occluded by terrain/plate.
  const ring = Array.from({length:4},(_,i) => [RADIUS*Math.cos(i*Math.PI/2),RADIUS*Math.sin(i*Math.PI/2)] as P2);
  const low = ring.map(([x,z]):P3=>[x,0,z]), high = ring.map(([x,z]):P3=>[x,centre,z]);
  for(let i=0;i<4;i++){const j=(i+1)%4; quad(low[i],high[i],high[j],low[j],METAL);}
  if(near){polygon(low,METAL);polygon([...high].reverse(),METAL);}

  let p:P2[], base:string;
  switch(kind){
    case '205': p=[[0,-.5],[.5,.5],[-.5,.5]]; base=RED; break;
    case '301': p=[[-.5,-.5],[.5,-.5],[0,.5]]; base=RED; break;
    case '206': p=regular(8,Math.PI/8);base=RED;break;
    case '240': case '239': p=regular(near?12:8);base=BLUE;break;
    case '250': p=regular(near?12:6);base=RED;break;
    case '260': p=regular(near?8:6);base=RED;break;
    case '274.1': p=square;base=near?BLACK:WHITE;break;
    case '314': p=square;base=BLUE;break;
  }
  const front=p.map(v=>vertex(v,FRONT)),back=p.map(v=>vertex(v,BACK));
  polygon(front,base); polygon([...back].reverse(),METAL);
  if(near)for(let i=0;i<p.length;i++){const j=(i+1)%p.length;quad(front[i],back[i],back[j],front[j],METAL);}

  // Small geometric block glyphs; counters are background-coloured polygons, no font or image assets.
  function glyph(ch:string,x:number,y:number,gw:number,gh:number,fg:string,bg:string,l=1):void {
    const r=(a:number,b:number,c:number,d:number,col=fg,layer=l)=>rect(x+a*gw,y+b*gh,x+c*gw,y+d*gh,col,layer);
    const s=(a:number,b:number,c:number,d:number)=>line([x+a*gw,y+b*gh],[x+c*gw,y+d*gh],Math.min(gw,gh)*.19,fg,l);
    const t=.21;
    switch(ch){
      case 'S':case '3': r(0,1-t,1,1);r(0,.5-t/2,1,.5+t/2);r(0,0,1,t);r(ch==='S'?0:1-t,.5, ch==='S'?t:1,1);r(1-t,0,1,.5);break;
      case 'T': r(0,1-t,1,1);r(.5-t/2,0,.5+t/2,1);break;
      case 'O':case '0':r(0,0,1,1);r(t,t,1-t,1-t,bg,l+1);break;
      case 'P':r(0,0,t,1);r(0,.44,1,1);r(t,.44+t,1-t,1-t,bg,l+1);break;
      case 'Z':r(0,1-t,1,1);r(0,0,1,t);s(.1,.1,.9,.9);break;
      case 'N':r(0,0,t,1);r(1-t,0,1,1);s(.1,.9,.9,.1);break;
      case 'E':r(0,0,t,1);r(0,1-t,1,1);r(0,.5-t/2,.83,.5+t/2);r(0,0,1,t);break;
    }
  }
  function word(text:string,y:number,width:number,gh:number,fg:string,bg:string,l=1){
    const pitch=width/text.length; for(let i=0;i<text.length;i++)glyph(text[i],-width/2+i*pitch,y,pitch*.78,gh,fg,bg,l);
  }
  function person(x:number,y:number,s:number){
    const at=(a:number,b:number):P2=>[x+s*a,y+s*b];
    diamond(x,y+.31*s,.075*s,WHITE);
    line(at(0,.20),at(0,-.05),.10*s,WHITE);
    line(at(-.14,.08),at(.14,.08),.055*s,WHITE);
    line(at(0,-.04),at(-.12,-.29),.065*s,WHITE);
    line(at(0,-.04),at(.12,-.29),.065*s,WHITE);
  }
  switch(kind){
    case '205': art(inset(p,.78),WHITE);break;
    case '301': art(inset(p,.78),WHITE);line([0,-.28],[0,.19],.08,BLACK,2);line([-.18,-.07],[.18,-.07],.045,BLACK,2);break;
    case '206': if(near){art(inset(p,.95),WHITE);art(inset(p,.86),RED,2);word('STOP',-.115,.73,.23,WHITE,RED,3);}break;
    case '240': if(near){
      person(0,.18,.56);rect(-.26,-.02,.26,.015,WHITE);
      diamond(-.17,-.23,.077,WHITE);diamond(.17,-.23,.077,WHITE);
      line([-.17,-.23],[-.04,-.10],.038,WHITE);line([-.04,-.10],[.04,-.23],.038,WHITE);
      line([.04,-.23],[.17,-.23],.038,WHITE);line([.17,-.23],[.10,-.08],.038,WHITE);
    }break;
    case '239': if(near){person(-.12,.02,.94);person(.16,-.08,.63);}break;
    case '250':art(inset(p,.75),WHITE);break;
    case '260':art(inset(p,.75),WHITE);if(near){
      diamond(-.13,.13,.06,BLACK,2);diamond(.13,.13,.06,BLACK,2);
      line([-.13,.15],[.12,.17],.07,BLACK,2);line([.11,.16],[.07,.26],.045,BLACK,2);
      rect(-.22,-.23,.22,-.10,BLACK,2);art([[-.17,-.10],[.17,-.10],[.105,-.025],[-.105,-.025]],BLACK,2);
      rect(-.17,-.27,-.11,-.22,BLACK,2);rect(.11,-.27,.17,-.22,BLACK,2);
    }break;
    case '274.1':{
      if(near)art(inset(p,.97),WHITE);
      const rp=scale(regular(near?8:6),.84,0,.15).map(([x,y]):P2=>[x,y*w/h+.15*(1-w/h)]);
      art(rp,RED,2);art(inset(rp,.76),WHITE,3);
      if(near){word('30',.035,.42,.23,BLACK,WHITE,4);word('ZONE',-.35,.7,.14,BLACK,WHITE,2);}
      break;
    }
    case '314':glyph('P',-.19,-.32,.40,.64,WHITE,BLUE);break;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  g.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));
  g.setAttribute('color',new THREE.Float32BufferAttribute(colours,3));
  g.computeBoundingBox();g.computeBoundingSphere();
  return g;
}
