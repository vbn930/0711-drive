// LGL LoD2, asset assets/world/campus/chunks/c_2033_21598/buildings.json.
// Local x toward the east (3.8206 degrees south), local z south. Y relative to 462.32m NHN.
export const sourceId='DEBW_5221000R0RY';
export const chunk='c_2033_21598';
export const position=[253.69,12.32,-720.5];
export const rotationDeg=-Math.atan2(1.55,23.21)*180/Math.PI;
export const width=Math.hypot(23.21,1.55),length=Math.hypot(2.85,42.55);
export const top=21.25-12.32,bottom=-0.75;
// Four shallow sloping bays, north (local z=0) high. The source LoD2 roof is flat:
// retain its maximum and footprint; geometry amplitude/bay proportions estimate from figure 11.
export const bays=4,drop=.85,low=top-drop,plinth=.85;
export const roofSections=Array.from({length:bays},(_,i)=>({z0:i*length/bays,z1:(i+1)*length/bays,high:top,low}));
export const footprint=[[0,0],[width,0],[width,length],[0,length]];
// Projected body differs from the original quadrilateral by < 1cm (the latter is rounded to cm).
export const roofOutline=[[0,bottom],[length,bottom],[length,low],...roofSections.slice().reverse().flatMap(({z0},i)=>i===bays-1?[[z0,top]]:[[z0,top],[z0,low]])];
export const northCols=10,northRows=10;
export const rowY=r=>top*(1-r/northRows);
// Looking south at the north elevation, image left is geographical east (NE corner).
export const columnX=c=>width*(1-c/northCols);
