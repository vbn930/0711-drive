import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readGlb } from '../../../tools/building-kit/lib/glb.mjs';
import { triangles, flatten, firstHit, bounds, flicker, oppositeCoplanar, closedness } from '../../../tools/building-kit/lib/geometry.mjs';

const home = process.env.NWZ2_MODEL_DIR ?? fileURLToPath(new URL('../glb/', import.meta.url));
function load(name) {
  const model = readGlb(path.join(home, name + '.glb')), list = triangles(model).list;
  return { model, list, flat: flatten(list) };
}
const near = load('nwz2'), far = load('nwz2-far');
function ray(model, origin, direction) {
  const hit = firstHit(model.flat, origin, direction);
  assert.ok(hit, `missing surface from ${origin}`);
  return { point: origin.map((v, i) => v + hit.distance * direction[i]), material: model.list[hit.index].material };
}
const approx = (actual, expected, tolerance=.025) => assert.ok(Math.abs(actual-expected) <= tolerance, `${actual} outside ${expected} ± ${tolerance}`);
const north = (model,x,y) => ray(model,[x,y,-100],[0,0,1]);
const east = (model,y,z) => ray(model,[40,y,z],[-1,0,0]);
const top = (model,x,z) => ray(model,[x,70,z],[0,-1,0]);

test('north stair bay opens to all seven diagonal flights, doors and distinct landings', () => {
  // Photo NW2-07: north end open diagonal stair flights with doors at the landing
  // on the right, not a continuous dark glazed band. Position is the existing
  // 8.6..14.5m recess, 4m floor pitch. Probes inspect first real mesh intersection.
  for(let i=0;i<7;i++) {
    const stair=north(near,11.3,20.75+4*i);
    assert.equal(stair.material,'metal_panel');
    approx(stair.point[2],-85.7);
    const door=north(near,9.1,20+4*i);
    assert.equal(door.material,'metal_panel','door is no longer a dark glass slit');
    approx(door.point[2],-84.67);
    const landing=ray(near,[8.9,18.42+4*i,-85.5],[0,-1,0]);
    assert.equal(landing.material,'metal_panel');
    approx(landing.point[1],18.3+4*i);
    // An open patch to the recessed wall must not hit glass at the eave face.
    const wall=north(near,12.3,20.75+4*i);
    assert.equal(wall.material,'concrete_precast');
    approx(wall.point[2],-84.55);
  }
  const roofFlight=north(near,9.8,46.55);
  assert.equal(roofFlight.material,'metal_panel');
  approx(roofFlight.point[2],-85.7);
});
test('north tall window has a light perimeter frame per floor', () => {
  // Measured aid: photo west-of-stair tall window x≈5.0..7.3, height≈2.0m.
  // Existing concrete opening x5.1..7.4 retained, now framed.
  for(let i=0;i<7;i++) {
    const border=north(near,5.15,20+4*i);
    assert.equal(border.material,'window_frame');
    approx(border.point[2],-86.805);
    const pane=north(near,6.1,20.1+4*i);
    assert.equal(pane.material,'glass');
  }
});
test('east shafts break projecting galleries and windows in both LODs, within podium footprint',()=>{
  // Actual LoD2 DEBW_5221000Qfvo roof caps in tower GLB axes:
  // z −51.55..−45.55 at y 53.71..53.95 and −8.38..−2.27 at y 52.66..52.82.
  // Confirm visually in NW2-14; no metre claims from an unaccepted photo.
  for(const [model,mat,x] of [[near,'concrete_precast',23.4],[far,'render',23.425]]) {
    for(const z of [-48.5,-5.3]) for(let i=0;i<7;i++) {
      const railLevel=east(model,18.45+4*i,z);
      assert.equal(railLevel.material,mat);approx(railLevel.point[0],x);
      const windowLevel=east(model,19.65+4*i,z);
      assert.equal(windowLevel.material,mat);approx(windowLevel.point[0],x);
    }
    for(const z of [-55,-15,16.5]) for(let i=0;i<7;i++) {
      // A regular gallery rail outside both shaft intervals remains projecting.
      const rail=east(model,18.45+4*i,z);approx(rail.point[0],24.7,.05);
    }
    const a=top(model,23.38,-48.5),b=top(model,23.38,-5.3);
    approx(a.point[1],53.85,.13);approx(b.point[1],52.75,.13);
    // Actual collidable tower width unchanged at podium base. Shafts start at
    // podium level, not on the retained footpaths or covered drive.
    // The existing adjacent hall at z=-5.3 extends to x=29.9 in the registered ground outline.
    for(const [z,boundary] of [[-48.5,23.4],[-5.3,29.9]]) approx(east(model,3,z).point[0],boundary,.15);
  }
});
test('corrected north roof plant housing contains measured-aid C3 corner in near and far',()=>{
  // NW2-07 C3 (2035,495) was 73.98px out of accepted tolerance.
  // Fixed camera ray intersected existing north housing plane z=-80.6 at
  // x3.58,y51.25; orthophoto supports x≈3.7..7.4 and z≈−80.6..−73.4.
  // This is a measuring aid, not calibrated acceptance, and the corner was
  // used to correct the model; do not treat it as an independent holdout now.
  const goal=[3.6,51.3,-80.6];
  for(const [model,mat] of [[near,'metal_panel'],[far,'render']]) {
    const corner=model.list.filter(t=>t.material===mat).flatMap(t=>t.v).find(p=>Math.hypot(...p.map((v,i)=>v-goal[i]))<.02);
    assert.ok(corner,'corrected measured-aid housing corner absent');
    approx(top(model,4,-79.5).point[1],51.3);
    approx(top(model,13.2,-82.7).point[1],50.4);
  }
});
test('unchanged performance and external safety gates; far has no opposite coplanar exemptions',()=>{
  for(const [model,max,draws] of [[near,30000,8],[far,1500,2]]) {
    assert.ok(model.model.triangles<=max);
    assert.ok(model.model.drawCalls<=draws);
    assert.equal(model.model.images,0);assert.equal(model.model.textures,0);
    const box=bounds(model.list);
    approx(box.min[1],-1.25,.1);approx(box.min[2],model===near?-88.19:-88,.15);
    assert.equal(flicker(model.list).filter(q=>!q.buried).length,0);
    for(let i=0;i<model.model.parts.length;i++){
      const c=closedness(model.list,i);
      assert.equal(c.open+c.crowded+c.unbalanced+c.inward,0);
    }
  }
  assert.equal(oppositeCoplanar(far.list).length,0);
});
