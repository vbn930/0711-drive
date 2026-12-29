import test from 'node:test';
import assert from 'node:assert/strict';
import {MeshCollector} from '../parts/mesh-builder.js';
import {box,makeFrame,paint} from '../parts/frame.js';
import {packToGlb} from '../parts/glb-writer.js';
import {SHARED_MATERIALS} from '../parts/shared-palette.js';
import {parseGlb} from '../lib/glb.mjs';
import {meshChecks} from '../lib/verify.mjs';
import {triangles,closedness,flicker,zeroArea} from '../lib/geometry.mjs';
const F=makeFrame(0,0,0),wall=paint('concrete_precast','#cdcbc5'),dark=paint('concrete','#55504a');
const make=(draw,change=()=>{})=>{const mesh=new MeshCollector();draw(mesh);const set=mesh.finalize();change(set);return Buffer.from(packToGlb('m',set));};
const block=m=>box(m,F,wall,[0,10],[0,8],[0,6]);
const checks=(m,opts={closed:['near'],flatNormals:true})=>Object.fromEntries(meshChecks(m,{triangles:30000,drawCalls:8,bytes:2e6},{materials:Object.keys(SHARED_MATERIALS),...opts}).map(c=>[c.name,c.result]));
function alterJson(buf,fn){
  const len=buf.readUInt32LE(12),j=JSON.parse(buf.subarray(20,20+len));fn(j);
  const raw=Buffer.from(JSON.stringify(j)),pad=Buffer.alloc((4-raw.length%4)%4,32),payload=Buffer.concat([raw,pad]);
  const out=Buffer.concat([buf.subarray(0,12),Buffer.alloc(8),payload,buf.subarray(20+len)]);out.writeUInt32LE(out.length,8);out.writeUInt32LE(payload.length,12);out.writeUInt32LE(0x4e4f534a,16);return out;
}
test('GLB reads only the active scene, rejects short buffer views, sparse or wrong-width accessors',()=>{
  const clean=make(block), attr=j=>j.meshes[0].primitives[0].attributes;
  assert.equal(parseGlb(clean).triangles,12);
  for(const [edit,msg] of [
    [j=>{j.bufferViews[j.accessors[attr(j).POSITION].bufferView].byteLength=4;},/buffer view/],
    [j=>{j.scenes[j.scene].nodes=[];},/active GLB scene/],
    [j=>{j.accessors[attr(j).POSITION].sparse={count:1};},/unsupported format/],
    [j=>{j.accessors[attr(j).NORMAL].type='VEC2';},/unsupported format/],
    [j=>{j.accessors[attr(j).NORMAL].count--;},/format\/count/],
  ]) assert.throws(()=>parseGlb(alterJson(clean,edit)),msg);
  const moved=alterJson(clean,j=>{const node=j.nodes.length;j.nodes.push({translation:[10,0,0],children:j.scenes[0].nodes});j.scenes[0].nodes=[node];});
  assert.equal(checks(parseGlb(moved))['mesh data'],'fail');
});
test('finite unit-length normals required even in smooth models; one opposed corner is not averaged away',()=>{
  for(const change of [n=>n.fill(0,0,3),n=>n.fill(NaN,0,3),n=>{for(let i=0;i<3;i++)n[i]*=-1;},n=>{for(let i=0;i<3;i++)n[i]*=2;}]){
    const m=parseGlb(make(block));change(m.parts[0].normal);
    assert.equal(checks(m,{flatNormals:false}).normals,'fail');
  }
  const m=parseGlb(make(block));m.parts[0].uv[0]=NaN;
  assert.equal(checks(m)['mesh data'],'fail');
  const named=parseGlb(make(block));named.parts[0].name='concrete';
  assert.equal(checks(named)['shared materials'],'fail');
});
test('same material/colour potential coplanar overlap is no longer skipped; truly buried overlap remains invisible',()=>{
  const m=parseGlb(make(mesh=>{block(mesh);box(mesh,F,wall,[2,5],[2,5],[4,6]);}));
  assert.equal(checks(m).flicker,'fail');
  const buried=parseGlb(make(mesh=>{box(mesh,F,wall,[-5,15],[-5,15],[-5,12]);block(mesh);box(mesh,F,dark,[2,5],[2,5],[4,6]);}));
  assert.equal(checks(buried).flicker,'pass');
  const repeated=parseGlb(make(mesh=>{block(mesh);block(mesh);}));
  assert.equal(checks(repeated)['duplicate faces'],'fail');
});
test('overlap corners remain visible when only the intersection centroid is enclosed',()=>{
  const t={v:[[0,0,0],[0,0,10],[10,0,0]],n:[0,1,0],area:50,material:'m1',color:'red'};
  const body=parseGlb(make(mesh=>box(mesh,F,wall,[2.8,3.8],[2.8,3.8],[-1,1])));
  const r=flicker([t,{...t,material:'m2',color:'blue'},...triangles(body).list]).find(f=>f.materials.join()==='m1,m2');
  assert.equal(r?.buried,false);
});
test('closed components are checked separately, including a valid mixed multi-shell mesh',()=>{
  const draw=m=>{block(m);box(m,F,wall,[30,31],[0,1],[0,1]);};
  const good=parseGlb(make(draw));assert.equal(checks(good)['closed component orientation'],'pass');
  const broken=parseGlb(make(draw,({parts:[p]})=>{
    for(let i=36;i<p.index.length;i+=3)[p.index[i],p.index[i+1]]=[p.index[i+1],p.index[i]];
    for(const k of new Set(p.index.subarray(36)))for(let j=0;j<3;j++)p.normal[k*3+j]*=-1;
  }));
  const c=closedness(triangles(broken).list,0);assert.ok(c.volume>0);assert.equal(c.closedComponents,2);assert.equal(c.inward,1);
  assert.equal(checks(broken)['closed surfaces'],'fail');
  assert.equal(checks(broken,{closed:undefined,flatNormals:true})['closed component orientation'],'fail');
  const mixed=parseGlb(make(draw,({parts:[p]})=>{p.index[1]=p.index[0];}));
  const t=triangles(mixed);assert.equal(t.broken.length,0);assert.equal(zeroArea(t.list).length,1);assert.ok(t.list.length>1);
  assert.equal(checks(mixed)['zero-area triangles'],'fail');
});
