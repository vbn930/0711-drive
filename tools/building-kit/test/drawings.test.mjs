import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDrawing, compareDrawing } from '../lib/drawings.mjs';

// Synthetic, closed, axis-aligned triangulated solids, no drawings/artifacts.
function box(x0,y0,z0,x1,y1,z1) {
  const v=[[x0,y0,z0],[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],
    [x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]];
  return [[0,3,2,1],[4,5,6,7],[0,4,7,3],[1,2,6,5],[0,1,5,4],[3,7,6,2]]
    .flatMap(([a,b,c,d])=>[...v[a],...v[b],...v[c],...v[a],...v[c],...v[d]]);
}
const model=(wall=10,storey=3)=>({triangles:new Float64Array([
  ...box(0,0,0,wall,storey,2),...box(0,storey,0,wall,6,1.5)
])});
const pixel=([x,y])=>[50+100*x,700-100*y];
const mark=(id,kind,a,b,toleranceM=0.15)=>({id,kind,points:[pixel(a),pixel(b)],toleranceM,readingErrorPx:0.5});
function record(){
  return {id:'synthetic south',kind:'elevation',view:{origin:[0,0,0],u:[1,0,0],v:[0,1,0]},mirror:false,
    scale:{state:'bar',points:[[10,20],[1010,20]],metres:10},
    anchors:[[0,0,2],[8,0,2],[0,6,1.5]].map(p=>({image:pixel(p),model:p})),
    features:[
      mark('roof','outline_edge',[2,6],[6,6]),
      mark('width','width',[0,4],[10,4]),
      mark('height','height',[4,0],[4,6]),
      mark('wall','outline_edge',[10,3.8],[10,5.6]),
      mark('floor','storey_line',[2,3],[6,3])
    ]};
}
const compare=(r=record(),m=model())=>compareDrawing({record:r,model:m});
const feature=(r,id)=>r.residuals.find(f=>f.feature===id);
const close=(a,b,tol=1e-8)=>assert.ok(Math.abs(a-b)<tol,`${a} vs ${b}`);
const modify=fn=>{const r=record();fn(r);return r;};

test('correct elevation passes actual outline, width, height, storey and position measurements',()=>{
  const r=record(),v=validateDrawing(r);
  assert.deepEqual(v,{status:'usable',reasons:[]});
  const c=compare(r);assert.equal(c.status,'pass',c.reasons.join(';'));
  assert.deepEqual(Object.keys(c),['status','reasons','fit','residuals','overlaySvg','modelStats']);
  assert.deepEqual(c.modelStats,{total:24,used:24,skippedDegenerate:0});
  close(c.fit.metresPerPixel,.01);close(c.fit.rmsM,0);close(c.fit.maxM,0);
  assert.equal(c.residuals.length,5);
  for(const f of c.residuals){assert.equal(f.status,'pass');close(f.deltaM,0);assert.equal(f.toleranceM,.15);}
  close(feature(c,'width').modelM,10);close(feature(c,'height').modelM,6);
  assert.match(c.overlaySvg,/^<svg /);assert.match(c.overlaySvg,/<line /);assert.match(c.overlaySvg,/<text /);
  assert.doesNotMatch(c.overlaySvg,/<(?:image|script|path|foreignObject)\b|data:|href=/i);
});
test('wall displaced 0.5m fails outline and width even with stable anchors',()=>{
  const c=compare(record(),model(10.5));
  assert.equal(c.status,'fail');close(c.fit.maxM,0);
  const w=feature(c,'width'),e=feature(c,'wall');
  assert.equal(w.status,'fail');close(w.modelM,10.5);close(w.deltaM,.5);
  assert.equal(e.status,'fail');close(Math.abs(e.deltaM),.5);
});
test('storey shifted 0.3m is detected from the real geometric step',()=>{
  const c=compare(record(),model(10,3.3));assert.equal(c.status,'fail');
  const f=feature(c,'floor');assert.equal(f.status,'fail');close(Math.abs(f.deltaM),.3);
});
test('wrong printed scale cannot be repaired by fitting model scale',()=>{
  const r=modify(r=>r.scale.metres=12),c=compare(r);
  assert.equal(c.status,'fail');close(c.fit.metresPerPixel,.012);
  assert.ok(c.fit.maxM>.1);
  assert.ok(c.residuals.length>0&&c.residuals.every(x=>x.status==='not_checked'));
  assert.match(c.reasons.join(' '),/fixed-scale/);
});
test('printed ratio with full page size and raster dimensions; printed dimension alternative',()=>{
  for(const scale of [{state:'printed',ratio:100,pageMm:[200,100],imagePx:[2000,1000]},
    {state:'dimension',points:[[10,20],[1010,20]],metres:10}]){
    const c=compare(modify(r=>r.scale=scale));assert.equal(c.status,'pass',c.reasons.join(';'));close(c.fit.metresPerPixel,.01);
  }
  for(const scale of [{state:'printed',ratio:100,pageMm:[200,100],imagePx:[2000,900]},
    {state:'printed',ratio:100,imagePx:[2000,1000]},{state:'model',metres:1},{state:'dimension',points:[[0,0],[100,0]],metres:1,source:'LoD2'},{state:'bar',points:[[0,0],[0,0]],metres:1}]){
    const r=modify(r=>r.scale=scale);assert.equal(validateDrawing(r).status,'invalid');assert.equal(compare(r).status,'fail');
  }
});
test('missing independent scale produces reference_only and never metric residuals',()=>{
  for(const scale of [{state:'none'},undefined]){
    const r=modify(r=>r.scale=scale);assert.equal(validateDrawing(r).status,'reference_only');
    const c=compare(r);assert.equal(c.status,'not_checked');assert.equal(c.fit,null);
    assert.deepEqual(c.residuals,[]);assert.equal(c.overlaySvg,null);
  }
});
test('proper shift/rotation and explicitly flagged mirror; unflagged mirror fails',()=>{
  function remap(r,fn){
    r.anchors.forEach(a=>a.image=fn(a.image));r.features.forEach(f=>f.points=f.points.map(fn));
    r.scale.points=r.scale.points.map(fn);return r;
  }
  const theta=.67,c=Math.cos(theta),s=Math.sin(theta);
  const rotated=remap(record(),([x,y])=>[800+c*x-s*y,240+s*x+c*y]);
  const fit=compare(rotated);assert.equal(fit.status,'pass',fit.reasons.join(';'));close(fit.fit.maxM,0);
  const flipped=remap(record(),([x,y])=>[1300-x,y]);
  const bad=compare(flipped);assert.equal(bad.status,'fail');assert.ok(bad.fit.maxM>1);
  flipped.mirror=true;const good=compare(flipped);assert.equal(good.status,'pass',good.reasons.join(';'));close(good.fit.maxM,0);
});
test('an anchor reused as feature point or edge is invalid',()=>{
  for(const f of [mark('reused','height',[0,0],[0,4]),mark('reused','outline_edge',[0,-1],[0,1])]){
    const r=modify(r=>r.features=[f]);assert.equal(validateDrawing(r).status,'invalid');
    assert.match(validateDrawing(r).reasons.join(' '),/anchor reused/);assert.equal(compare(r).status,'fail');
  }
});
test('too few, duplicate or collinear anchor correspondences, empty features and invalid values',()=>{
  for(const mutate of [
    r=>r.anchors.pop(),r=>r.anchors[2]=r.anchors[0],
    r=>r.anchors[2]={image:pixel([4,0]),model:[4,0,2]},
    r=>r.features=[],r=>r.anchors[0].image[0]=NaN,r=>r.features[0].points[0][0]=NaN,
    r=>r.scale.metres=NaN,r=>r.features[0].toleranceM=Infinity,r=>r.view.u=[2,0,0],
    r=>r.mirror='false',r=>r.features[0].readingErrorPx=-1,
    r=>r.features[0].points[1]=r.features[0].points[0],r=>delete r.anchors[1],r=>delete r.features[0].points[0][0]
  ]){
    const r=modify(mutate);assert.equal(validateDrawing(r).status,'invalid');assert.equal(compare(r).status,'fail');
  }
  const bad=model();bad.triangles[0]=NaN;assert.equal(compare(record(),bad).status,'fail');
  assert.equal(compare(record(),{triangles:new Float64Array(0)}).status,'fail');
  const unattached=modify(r=>r.anchors[0].model[2]=100);
  assert.equal(compare(unattached).status,'fail');
});
test('coarse resolution returns not_checked even for geometrically perfect model',()=>{
  const r=record(),divide=p=>p.map(x=>x/10);
  r.anchors.forEach(a=>a.image=divide(a.image));r.features.forEach(f=>f.points=f.points.map(divide));
  r.scale.points=r.scale.points.map(divide);
  const c=compare(r);assert.equal(c.status,'not_checked');close(c.fit.metresPerPixel,.1);
  assert.ok(c.residuals.every(f=>f.status==='not_checked'&&f.modelM===null));
  assert.match(c.reasons.join(' '),/too coarse/);
});
test('plan and section use the declared actual cut through triangles, not whole-model bounds',()=>{
  const p={id:'plan',kind:'plan',view:{origin:[0,2,0],u:[1,0,0],v:[0,0,-1]},scale:record().scale,
    anchors:[[0,2,0],[8,2,0],[0,2,2]].map(a=>({model:a,image:pixel([a[0],-a[2]])})),
    features:[mark('cut width','width',[0,-1],[10,-1]),mark('cut depth','height',[5,0],[5,-2])]};
  const a=compare(p);assert.equal(a.status,'pass',a.reasons.join(';'));close(feature(a,'cut depth').modelM,2);
  const section={id:'section',kind:'section',view:{origin:[0,0,1.75],u:[1,0,0],v:[0,1,0]},scale:record().scale,
    anchors:[[0,0,1.75],[8,0,1.75],[0,3,1.75]].map(a=>({model:a,image:pixel(a)})),
    features:[mark('cut height','height',[4,0],[4,3]),mark('cut roof','outline_edge',[2,3],[6,3])]};
  const b=compare(section);assert.equal(b.status,'pass',b.reasons.join(';'));close(feature(b,'cut height').modelM,3);
  assert.equal(compare(modify(r=>{r.kind='section';r.view.origin=[0,0,1]})).status,'fail');
});
test('opening span is measured between geometric jambs, missing opening fails',()=>{
  const solid={triangles:new Float64Array(box(0,0,0,10,6,2))};
  const hole={triangles:new Float64Array([...box(0,0,0,4,6,2),...box(6,0,0,10,6,2),...box(4,4,0,6,6,2)])};
  const r=modify(r=>{
    r.anchors=[{image:pixel([0,0]),model:[0,0,2]},{image:pixel([8,0]),model:[8,0,2]},{image:pixel([0,6]),model:[0,6,2]}];
    r.features=[mark('opening','opening',[4,2],[6,2])];
  });
  const a=compare(r,hole);assert.equal(a.status,'pass',a.reasons.join(';'));close(feature(a,'opening').modelM,2);
  const b=compare(r,solid);assert.equal(b.status,'fail');assert.equal(feature(b,'opening').modelM,null);
});
test('coplanar triangulation diagonal is not a real feature edge; hidden rear edges cannot pass',()=>{
  const r=modify(r=>{
    r.anchors=[{image:pixel([0,0]),model:[0,0,2]},{image:pixel([8,0]),model:[8,0,2]},{image:pixel([0,6]),model:[0,6,2]}];
    r.features=[mark('not a seam','outline_edge',[2,1.2],[8,4.8])];
  });
  const solid={triangles:new Float64Array(box(0,0,0,10,6,2))};assert.notEqual(compare(r,solid).status,'pass');
  r.features=[mark('occluded rear seam','storey_line',[2,3],[6,3])];
  const hidden={triangles:new Float64Array([...box(0,0,1,10,6,2),...box(1,0,-2,9,3,0),...box(1,3,-2,9,6,-.5)])};
  assert.notEqual(compare(r,hidden).status,'pass');
});
test('SVG marks only, escapes arbitrary label text without embedding any image',()=>{
  const r=modify(r=>r.features[0].id='<image href="evil"/>&'),c=compare(r);
  assert.equal(c.status,'pass');assert.match(c.overlaySvg,/&lt;image href=&quot;evil&quot;\/&gt;&amp;/);
  assert.doesNotMatch(c.overlaySvg,/<image|<script|<foreignObject/);
});

test('high uncertainty from a short scale baseline or distant feature cannot pass',()=>{
  const short=modify(r=>r.scale={state:'bar',points:[[10,20],[20,20]],metres:.1});
  assert.equal(compare(short).status,'not_checked');
  const r=modify(r=>{r.features[0].points=[pixel([1000,6]),pixel([1004,6])];r.features=[r.features[0]];});
  assert.equal(compare(r).status,'not_checked');
  const out=modify(r=>{r.scale={state:'printed',ratio:100,pageMm:[100,100],imagePx:[1000,1000]};});
  assert.equal(validateDrawing(out).status,'invalid');
  assert.equal(compareDrawing(null).status,'fail');
});
test('same width at the wrong absolute location must not pass',()=>{
  const r=modify(r=>{r.features=[mark('annex','width',[20,1],[22,1],.25)];});
  const m={triangles:new Float64Array([...model().triangles,...box(20.8,0,0,22.8,2,2)])};
  // This long lever arm still carries calibration uncertainty; use a broad
  // enough tolerance to resolve it, without waiving the 0.8 m shift.
  r.features[0].searchM=1.2;
  const c=compare(r,m);
  assert.equal(c.status,'fail',c.reasons.join(';'));
  close(c.residuals[0].deltaM,0);
});

test('an otherwise aligned but occluded elevation anchor cannot establish a fit',()=>{
  const r=modify(r=>r.anchors[0].model=[0,0,0]);
  const c=compare(r);assert.equal(c.status,'fail');assert.match(c.reasons.join(' '),/occluded/);
});

// --- fix batch D1-D10 tests ---
function wallWithOpenings(W,H,openings){
  const y0=Math.min(...openings.map(o=>o[2])), y1=Math.max(...openings.map(o=>o[3])), parts=[];
  parts.push(box(0,0,0,W,y0,2)); parts.push(box(0,y1,0,W,H,2));
  const holes=openings.map(o=>[o[0],o[1]]).sort((a,b)=>a[0]-b[0]);
  let cur=0;
  for(const [a,b] of holes){ if(a>cur)parts.push(box(cur,y0,0,a,y1,2)); cur=Math.max(cur,b); }
  if(cur<W)parts.push(box(cur,y0,0,W,y1,2));
  return {triangles:new Float64Array(parts.flat())};
}

test('D1 nearly collinear anchors are refused and an unflagged mirrored drawing never passes',()=>{
  const solid={triangles:new Float64Array(box(0,0,0,10,6,2))};
  const r={id:'nearcol',kind:'elevation',view:{origin:[0,0,0],u:[1,0,0],v:[0,1,0]},mirror:false,
    scale:{state:'bar',points:[[10,20],[1010,20]],metres:10},
    anchors:[[2,1.5],[5,1.5],[8,1.51]].map(p=>({image:pixel(p),model:[p[0],p[1],2]})),
    features:[mark('w','width',[0,1.5],[10,1.5],0.15)]};
  const flipped=JSON.parse(JSON.stringify(r));
  const fn=([x,y])=>[1300-x,y];
  flipped.anchors.forEach(a=>a.image=fn(a.image));flipped.features.forEach(f=>f.points=f.points.map(fn));
  const v=validateDrawing(r);
  assert.equal(v.status,'invalid');
  assert.match(v.reasons.join(' '),/too nearly collinear|collinear/);
  assert.equal(compareDrawing({record:flipped,model:solid}).status,'fail');
  const wide=record();wide.anchors.forEach(a=>a.image=fn(a.image));wide.features.forEach(f=>f.points=f.points.map(fn));wide.scale.points=wide.scale.points.map(fn);
  assert.equal(compareDrawing({record:wide,model:model()}).status,'fail');
});

test('D2 competing edge in search range is ambiguous; a trim cannot hide a moved wall',()=>{
  const m=model(10.5);
  const extra=box(10.0,3.8,2,10.06,5.6,2.2);
  const c=compare(record(),{triangles:new Float64Array([...m.triangles,...extra])});
  assert.equal(c.status,'not_checked',c.reasons.join(';'));
  assert.notEqual(feature(c,'width').status,'pass');
  assert.notEqual(feature(c,'wall').status,'pass');
  assert.match(c.reasons.join(' '),/ambiguous/);
});

test('D3 an opening or width across repeated windows is not one continuous opening',()=>{
  const m=wallWithOpenings(12,8,[[4.0,4.4,2,5],[5.0,5.4,2,5],[6.0,6.4,2,5]]);
  const r={id:'wall',kind:'elevation',view:{origin:[0,0,0],u:[1,0,0],v:[0,1,0]},mirror:false,
    scale:{state:'bar',points:[[10,20],[1010,20]],metres:10},
    anchors:[[1,7.5],[5,7.5],[3,6.8]].map(p=>({image:pixel(p),model:[p[0],p[1],2]})),
    features:[{...mark('opening','opening',[4,3.5],[6,3.5],0.15),searchM:0.2}]};
  const c=compareDrawing({record:r,model:m});
  assert.equal(c.status,'fail',c.reasons.join(';'));
  assert.match(c.reasons.join(' '),/continuous|internal/);
});

test('D4 a caller tolerance above the documented maximum stays not_checked',()=>{
  const r=modify(r=>{for(const f of r.features){f.toleranceM=1;f.searchM=1;}});
  const c=compare(r,model(10.5));
  assert.equal(c.status,'not_checked',c.reasons.join(';'));
  assert.ok(c.residuals.every(f=>f.status==='not_checked'));
  assert.match(c.reasons.join(' '),/toleranceM.*exceeds.*maximum/);
});

test('D5 scale state none with another scale field or source is invalid',()=>{
  for(const scale of [{state:'none',source:'LoD2'},{state:'none',metres:1},{state:'none',enlargement:10}]){
    const r=modify(r=>r.scale=scale);
    assert.equal(validateDrawing(r).status,'invalid');
    assert.equal(compare(r).status,'fail');
    assert.match(validateDrawing(r).reasons.join(' '),/none must not carry/);
  }
});

test('D6 degenerate triangles are skipped and counted; no usable triangle still fails',()=>{
  const m=model();
  const withDegenerate={triangles:new Float64Array([...m.triangles,0,0,0,0,1,0,0,2,0])};
  const c=compare(record(),withDegenerate);
  assert.equal(c.status,'pass',c.reasons.join(';'));
  assert.equal(c.modelStats.skippedDegenerate,1);
  assert.equal(c.modelStats.used,24);
  assert.equal(c.modelStats.total,25);
  const none={triangles:new Float64Array([0,0,0,0,1,0,0,2,0])};
  const d=compare(record(),none);
  assert.equal(d.status,'fail');
  assert.match(d.reasons.join(' '),/no usable triangles/);
});

test('D7 an outline edge that ends before the marked extent does not pass',()=>{
  const r=modify(r=>{
    r.anchors=[{image:pixel([0,0]),model:[0,0,2]},{image:pixel([8,0]),model:[8,0,2]},{image:pixel([0,5]),model:[0,5,2]}];
    r.features=[mark('wall','outline_edge',[10,0],[10,6],0.15)];
  });
  const m={triangles:new Float64Array(box(0,0,0,10,5.5,2))};
  const c=compareDrawing({record:r,model:m});
  assert.equal(c.status,'fail',c.reasons.join(';'));
  assert.match(c.reasons.join(' '),/marked edge absent/);
});

test('D8 rejected alignment names worst anchors, lists every feature not_checked and writes overlay; off-mesh anchor names distance',()=>{
  const badScale=modify(r=>r.scale.metres=12);
  const c=compare(badScale);
  assert.equal(c.status,'fail');
  assert.match(c.reasons.join(' '),/worst anchors:.*anchor \d+.*error [0-9.]+ m/);
  assert.equal(c.residuals.length,5);
  assert.ok(c.residuals.every(r=>r.status==='not_checked'&&r.deltaM===null));
  assert.ok(c.overlaySvg&&c.overlaySvg.startsWith('<svg '));
  assert.match(c.overlaySvg,/not_checked/);
  const off=modify(r=>{r.anchors[1].model=[12,0,2];});
  const o=compare(off);
  assert.equal(o.status,'fail');
  assert.match(o.reasons.join(' '),/anchor 2 .*2\.000 m from the model mesh/);
  assert.equal(o.residuals.length,5);
  assert.ok(o.residuals.every(r=>r.status==='not_checked'));
  assert.ok(o.overlaySvg&&o.overlaySvg.startsWith('<svg '));
});

test('D9 an unscaled record without anchors or features is reference_only',()=>{
  for(const r of [
    {id:'ref',kind:'elevation',scale:{state:'none'}},
    {id:'ref2',kind:'plan',view:{origin:[0,0,0],u:[1,0,0],v:[0,0,1]},scale:{state:'none'},anchors:[],features:[]},
  ]){
    assert.equal(validateDrawing(r).status,'reference_only');
    const c=compareDrawing({record:r,model:model()});
    assert.equal(c.status,'not_checked');
    assert.equal(c.fit,null);assert.deepEqual(c.residuals,[]);assert.equal(c.overlaySvg,null);
  }
});

test('D10 enlargement scales original-pixel reading error and short bars leave distant features not_checked',()=>{
  const r=modify(r=>{r.scale={state:'bar',points:[[100,100],[1100,100]],metres:10,readingErrorPx:1,enlargement:10};});
  const v=validateDrawing(r);
  assert.equal(v.status,'usable',v.reasons.join(';'));
  const c=compare(r);
  assert.equal(c.status,'not_checked',c.reasons.join(';'));
  assert.match(c.reasons.join(' '),/too coarse/);
  assert.ok(c.residuals.some(f=>f.status==='not_checked'&&f.modelM===null));
  // an even shorter bar: uncertainty grows with the lever arm of the feature
  const short=modify(r=>{
    r.scale={state:'bar',points:[[10,20],[110,20]],metres:1};
    r.anchors=[{image:pixel([0,0]),model:[0,0,2]},{image:pixel([8,0]),model:[8,0,2]},{image:pixel([0,6]),model:[0,6,1.5]}];
    r.features=[mark('near','width',[4,4],[5,4],0.25),mark('far','width',[30,4],[31,4],0.25)];
  });
  const s=compareDrawing({record:short,model:{triangles:new Float64Array([...model().triangles,...box(30,0,0,31,6,2)])}});
  assert.notEqual(s.status,'pass');
  assert.equal(feature(s,'far').status,'not_checked');
});
