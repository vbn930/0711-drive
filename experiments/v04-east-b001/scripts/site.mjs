// Source: LGL campus chunk c_2033_21593, DEBW_5221000QlGh. Game Y = NHN - 450m.
// In the local frame +X follows the 90.7m NE-going road side, +Z faces SE.
// Collinear source vertices simplified; coordinates rounded to 1mm.
export const position=[347.2,0,714.73];
export const rotationDeg=44.772;
const d=(45-rotationDeg)*Math.PI/180;
const frame=ring=>ring.map(([x,z])=>[+(x*Math.cos(d)+z*Math.sin(d)).toFixed(4),+(-x*Math.sin(d)+z*Math.cos(d)).toFixed(4)]);
export const roofSpine=frame([[.55,14.7],[90.05,15.05],[90.05,16.0],[.55,15.65]]);
export const sourceId='DEBW_5221000QlGh';
export const main=frame([[0,0],[90.686,.361],[90.644,10.882],[90.644,24.671],[90.778,24.664],[90.743,31.346],[60.005,31.226],[-.127,30.985]]);
export const lower=frame([[60.005,31.226],[90.743,31.346],[90.559,71.58],[59.842,71.453]]);
export const projection=frame([[90.644,10.882],[91.068,10.882],[90.998,24.657],[90.778,24.664],[90.644,24.671]]);
export const outline=frame([[0,0],[90.686,.361],[90.644,10.882],[91.068,10.882],[90.998,24.657],[90.778,24.664],[90.743,31.346],[90.559,71.58],[59.842,71.453],[60.005,31.226],[-.127,30.985]]);
export const base=-14.12, baseTop=-14.00, floor=-9.38, lowerRoof=-6.31, mainRoof=-3.18, crest=-2.68, projectionRoof=-3.32;
// Exterior walls only; interior circulation and surveyed bay counts unavailable.
// NW roadside and SW end are intentionally simple; SE and NE are photo-informed.
export const sides=[
 {a:outline[0],b:outline[1],type:'road',top:mainRoof},
 {a:outline[1],b:outline[2],type:'end',top:mainRoof},
 {a:outline[2],b:outline[3],type:'end',top:projectionRoof},
 {a:outline[3],b:outline[4],type:'end',top:projectionRoof},
 {a:outline[4],b:outline[5],type:'end',top:projectionRoof},
 {a:outline[5],b:outline[6],type:'end',top:mainRoof},
 {a:outline[6],b:outline[7],type:'end',top:lowerRoof},
 {a:outline[7],b:outline[8],type:'rail',top:lowerRoof},
 {a:outline[8],b:outline[9],type:'rail',top:lowerRoof},
 {a:outline[9],b:outline[10],type:'rail',top:mainRoof},
 {a:outline[10],b:outline[0],type:'road',top:mainRoof},
];

// The source road graph contains a closed parking aisle and two SW access leads.
// Portal positions use the road/building intersections (centres near local Z 6.5 and 24.2).
// Opening width is a gameplay estimate; not a survey of barriers or clearance.
export const portals=[[3.9,9.3],[21.4,27.2]];
const strip=(a,b,u0,u1,t=.25)=>{
 const dx=b[0]-a[0],dz=b[1]-a[1],L=Math.hypot(dx,dz),tx=dx/L,tz=dz/L;
 const p=(u,d)=>[+(a[0]+u*tx-d*tz).toFixed(4),+(a[1]+u*tz+d*tx).toFixed(4)];
 return [p(u0,0),p(u1,0),p(u1,t),p(u0,t)];
};
export const wallDetails=sides.flatMap(({a,b,type},i)=>{
 const length=Math.hypot(b[0]-a[0],b[1]-a[1]); if(length<.35)return [];
 const intervals=i===10?[[.28,portals[0][0]],[portals[0][1],portals[1][0]],[portals[1][1],length-.28]]:[[.28,length-.28]];
 return intervals.filter(([u,v])=>v-u>.12).map(([u,v])=>({ring:strip(a,b,u,v),type,a,b,u,v}));
});
const post=(x,z)=>[[x-.21,z-.21],[x+.21,z-.21],[x+.21,z+.21],[x-.21,z+.21]];
// Ordinary structural support approximation away from the mapped vehicle aisle.
export const supports=[...Array.from({length:5},(_,i)=>post(15+i*9,15)),post(73,41),post(73,53)];
export const wallBlocks=wallDetails.map(x=>x.ring);
export const colliderRings=[...wallBlocks,...supports];
