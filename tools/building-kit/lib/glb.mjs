// Reads the active GLB scene into flat arrays. Unsupported sparse/compressed/morphed geometry is rejected rather than sampled incorrectly.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
const TYPES={5120:[Int8Array,127],5121:[Uint8Array,255],5122:[Int16Array,32767],5123:[Uint16Array,65535],5125:[Uint32Array,1],5126:[Float32Array,1]};
const WIDTH={SCALAR:1,VEC2:2,VEC3:3,VEC4:4};
const nat=n=>Number.isSafeInteger(n)&&n>=0;
const need=(ok,message)=>{if(!ok)throw new Error(message);};
export function parseGlb(data){
  need(Buffer.isBuffer(data)&&data.length>=28&&data.toString('latin1',0,4)==='glTF'&&data.readUInt32LE(4)===2&&data.readUInt32LE(8)===data.length,'not a complete GLB 2.0 file');
  const length=data.readUInt32LE(12),binHeader=20+length;
  need(length>0&&length%4===0&&data.readUInt32LE(16)===0x4e4f534a&&binHeader+8<=data.length,'invalid GLB JSON chunk');
  const json=JSON.parse(data.subarray(20,binHeader));
  const binLength=data.readUInt32LE(binHeader);
  need(binLength%4===0&&data.readUInt32LE(binHeader+4)===0x004e4942&&binHeader+8+binLength===data.length,'invalid GLB BIN chunk');
  const bin=data.subarray(binHeader+8),buffer=json.buffers?.[0];
  need(json.asset?.version==='2.0'&&json.buffers?.length===1&&buffer&&buffer.uri===undefined&&nat(buffer.byteLength)&&buffer.byteLength<=bin.length&&bin.length-buffer.byteLength<=3,'unsupported or invalid GLB buffer');
  need((json.extensionsRequired??[]).every(e=>e==='KHR_mesh_quantization'),'unsupported required GLB extension');
  const read=(index,types,count,indices=false)=>{
    const a=nat(index)?json.accessors?.[index]:undefined,v=json.bufferViews?.[a?.bufferView],label='accessor '+index;
    need(a&&v&&v.buffer===0&&a.sparse===undefined&&!v.extensions&&types.includes(a.type)&&TYPES[a.componentType]&&nat(a.count)&&a.count>0&&(count===undefined||a.count===count),label+': invalid or unsupported format/count');
    need(!indices||[5121,5123,5125].includes(a.componentType)&&!a.normalized&&v.byteStride===undefined,label+': indices must be packed unsigned scalars');
    const [Type,scale]=TYPES[a.componentType],n=WIDTH[a.type],size=Type.BYTES_PER_ELEMENT;
    const vo=v.byteOffset??0,ao=a.byteOffset??0,stride=v.byteStride??n*size;
    need(nat(vo)&&nat(ao)&&nat(v.byteLength)&&nat(stride)&&stride>=n*size&&stride%size===0&&(v.byteStride===undefined||stride>=4&&stride<=252&&stride%4===0)&&ao%size===0&&(vo+ao)%size===0&&vo+v.byteLength<=buffer.byteLength,label+': invalid buffer view or stride');
    need(!a.normalized||[5120,5121,5122,5123].includes(a.componentType),label+': invalid normalized component type');
    need(ao+stride*(a.count-1)+n*size<=v.byteLength,label+' reads past the end of its buffer view');
    const start=vo+ao,out=new Float64Array(a.count*n),view=new DataView(bin.buffer,bin.byteOffset,bin.length),get='get'+Type.name.replace('Array','');
    for(let i=0;i<a.count;i++)for(let k=0;k<n;k++){
      const value=view[get](start+i*stride+k*size,true);
      out[i*n+k]=a.normalized?Math.max(-1,value/scale):value;
    }
    return out;
  };
  const parts=[],moved=[],visited=new Set(),scene=json.scenes?.[json.scene??0];
  need(scene&&Array.isArray(scene.nodes),'GLB has no active scene');
  const visit=i=>{
    const node=nat(i)?json.nodes?.[i]:undefined;
    need(node&&!visited.has(i),'invalid or repeated node in active GLB scene');visited.add(i);
    if(node.translation||node.rotation||node.scale||node.matrix||node.children?.length||node.skin!==undefined||node.weights||node.extensions)moved.push(node.name??i);
    if(node.mesh!==undefined){
      const mesh=json.meshes?.[node.mesh];
      need(mesh&&Array.isArray(mesh.primitives)&&mesh.primitives.length&&!mesh.weights,'invalid or unsupported GLB mesh');
      for(const p of mesh.primitives){
        need(p.attributes&&!p.targets&&!p.extensions,'unsupported compressed or morphed GLB primitive');
        const position=read(p.attributes.POSITION,['VEC3']),count=position.length/3,m=json.materials?.[p.material];
        parts.push({material:m?.extras?.sharedMaterial??null,name:m?.name??'',mode:p.mode??4,position,
          normal:p.attributes.NORMAL===undefined?null:read(p.attributes.NORMAL,['VEC3'],count),
          uv:p.attributes.TEXCOORD_0===undefined?null:read(p.attributes.TEXCOORD_0,['VEC2'],count),
          color:p.attributes.COLOR_0===undefined?null:read(p.attributes.COLOR_0,['VEC3','VEC4'],count),
          index:p.indices===undefined?Float64Array.from({length:count},(_,i)=>i):read(p.indices,['SCALAR'],undefined,true)});
      }
    }
    if(node.children!==undefined){need(Array.isArray(node.children),'invalid child nodes');node.children.forEach(visit);}
  };
  scene.nodes.forEach(visit);need(parts.length>0,'active GLB scene contains no mesh primitives');
  return {parts,moved,bytes:data.length,sha256:createHash('sha256').update(data).digest('hex'),images:json.images?.length??0,textures:json.textures?.length??0,triangles:parts.reduce((s,p)=>s+p.index.length/3,0),drawCalls:parts.length};
}
export const readGlb=file=>parseGlb(fs.readFileSync(file));
