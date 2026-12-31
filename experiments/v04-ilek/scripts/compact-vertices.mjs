// B190-only indexing pass. The shared GLB writer stores float32 POSITION and UV,
// int8 normalized NORMAL (stride 4) and uint8 normalized COLOR_0; sharing is
// legal only when *every* stored component is identical. Preserve the first
// original vertex's full unquantized inputs and every triangle's index order.
// This does not weld seams, simplify triangles or alter the writer's precision.
const normal8=n=>Math.max(-127,Math.min(127,Math.round(n*127)));
const color8=n=>Math.max(0,Math.min(255,Math.round(n*255)));
const bits=f=>new Uint32Array(f.buffer,f.byteOffset,f.length);
export function compactVertices(meshSet){
 return {...meshSet,parts:meshSet.parts.map(part=>{
  const pos=bits(part.position),uv=bits(part.uv),count=part.position.length/3;
  const seen=new Map(),lookup=new Uint32Array(count),original=[];
  for(let i=0;i<count;i++){
   const p=i*3,t=i*2,c=i*4;
   const key=[pos[p],pos[p+1],pos[p+2],uv[t],uv[t+1],
    normal8(part.normal[p]),normal8(part.normal[p+1]),normal8(part.normal[p+2]),
    color8(part.color[c]),color8(part.color[c+1]),color8(part.color[c+2]),color8(part.color[c+3])].join(',');
   let j=seen.get(key);
   if(j===undefined){j=original.length;seen.set(key,j);original.push(i);}
   lookup[i]=j;
  }
  const select=(a,n)=>Float32Array.from(original.flatMap(i=>Array.from(a.subarray(i*n,(i+1)*n))));
  const Index=original.length<=65536?Uint16Array:Uint32Array;
  return {...part,position:select(part.position,3),normal:select(part.normal,3),uv:select(part.uv,2),color:select(part.color,4),index:Index.from(part.index,i=>lookup[i])};
 })};
}
