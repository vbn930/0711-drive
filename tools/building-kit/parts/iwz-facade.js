import {box,beam,paint,plate} from './frame.js';
/** Shared IWZ facade parts. Palette and floor datum supplied by each building. */
export function createIwzFacade({grade,glass,frame,blind,slatColor='#555957',railColor='#777a77',pipeColor='#8c8f89'}){
function windowStrip(mesh,f,u0,u1,y0,y1,{pitch=2.15,material=glass,mullions=true,blinds=false,slatted=false}={}){
 const width=u1-u0;if(width<.5||y1-y0<.5)return;
 const n=Math.max(1,Math.round(width/pitch)),gap=mullions?.11:.045;
 for(let i=0;i<n;i++){
  const a=u0+width*i/n,b=u0+width*(i+1)/n;
  const code=(i*17+Math.round(y0*13))%13, shade=.70+code*.02;
  const base=blinds&&!slatted&&code%3===0?blind:material;
  const p={material:base.material,color:[...base.color.slice(0,3).map(v=>v*shade),base.color[3]*(.55+(i%4)*.1)]};
  box(mesh,f,p,[a+gap*.5,b-gap*.5],[.015,.075],[y0,y1]);
  // Optional external venetian blinds: cover the upper part of selected
  // windows, leave the bottom glass visible. Legacy IWZ I default unchanged.
  if(slatted&&code%3!==0){
   const depth=[.085,.102],height=y1-y0,lo=y0+height*.24,hi=y1-.045;
   const shadePaint={...blind,color:[...blind.color.slice(0,3).map(v=>v*(.70+code*.03)),blind.color[3]]};
   box(mesh,f,shadePaint,[a+gap*.75,b-gap*.75],depth,[lo,hi]);
   const slatPaint=paint('window_frame',slatColor),nSlat=7;
   for(let j=1;j<=nSlat;j++){
    const y=lo+(hi-lo)*j/(nSlat+1);
    box(mesh,f,slatPaint,[a+gap*.80,b-gap*.80],[.103,.118],[y-.018,y+.018]);
   }
  }
  if(mullions&&i>0)box(mesh,f,frame,[a-gap*.42,a+gap*.42],[.035,.13],[y0+.02,y1-.02]);
 }
}
function towerGlass(mesh,s,f){
 const W=s.length*.26,u=(s.length-W)/2,y0=Math.max(grade+.3,s.base+.15),y1=s.roof-1.6;
 const n=Math.max(1,Math.round((y1-y0)/2.3)),step=(y1-y0)/n;
 for(let i=0;i<n;i++){
  const y=y0+i*step;
  windowStrip(mesh,f,u,u+W,y+.1,y+step-.1,{pitch:W/2});
  if(i)box(mesh,f,frame,[u,u+W],[.085,.15],[y-.04,y+.04]);
 }
 for(const x of [u-.06,u+W+.06])box(mesh,f,frame,[x-.06,x+.06],[.06,.14],[y0,y1]);
}
// Slim, deliberately unobtrusive guardrails in the confirmed southern view.
// Separate depth from concrete slab, small gaps at post junctions avoid coplanar faces.
function southernBalcony(mesh,f,length,y,margin){
 const front=1.07,postWidth=.035,railPaint=paint('metal_panel',railColor);
 const count=Math.max(2,Math.round((length-2*margin)/2.8));
 for(let k=0;k<=count;k++){
  const u=margin+(length-2*margin)*k/count;
  box(mesh,f,railPaint,[u-postWidth/2,u+postWidth/2],[front-.025,front+.025],[y+.21,y+.88]);
 }
 for(const level of [.41,.83])box(mesh,f,railPaint,[margin,length-margin],[front+.04,front+.07],[y+level,y+level+.035]);
}
function southernPipes(mesh,f,length,y0,y1,{front=1.18}={}){
 const p=paint('metal_panel',pipeColor);
 const n=Math.max(2,Math.round(length/7));
 for(let k=1;k<n;k++){
  const u=k*length/n;
  for(const off of [-.11,.11]){
   beam(mesh,f,p,[u+off,front,y0],[u+off,front,y1],.046);
   beam(mesh,f,p,[u+off,front,y0+.11],[u+off,.8,y0-.34],.034);
  }
 }
}
 return {windowStrip,towerGlass,southernBalcony,southernPipes};
}
/** Physical belts share the same vertical band in near and far. */
export function ribbonBand(a,b){return [a+(b-a)*.19,b-(b-a)*.12];}
export function floorBands(s,grade,floors){
 const step=(s.roof-grade)/floors;
 return Array.from({length:floors},(_,i)=>[grade+i*step,grade+(i+1)*step]).filter(([a,b])=>a>=s.base+.1&&b-a>=2.1);
}
export function concreteFins(mesh,F,outlines,bottom,near,clay,grey){
 for(const [i,ring] of outlines.entries()){
  const y0=bottom+.035+i*.006,top=31.13-i*.10,n=near?6:1;
  for(let k=0;k<n;k++){
   const low=y0+(top-y0)*k/n,high=y0+(top-y0)*(k+1)/n-(k===n-1?0:.008);
   const p=clay?grey:paint('concrete_precast',k%2?'#b8b5ae':'#b0aea8');
   plate(mesh,F,p,ring,low,high);
  }
 }
}
