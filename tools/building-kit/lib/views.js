// The standard pictures. Runs in Node and in the browser.
// Building axes: x and z in plan, turned by axesDeg about the up axis; y is the height in the game world.
export const DISTANCES = [10, 30, 100];
export const SIDES = ['north', 'south', 'east', 'west'];
const RAD = Math.PI / 180;

/** Building axes to an offset in world axes. */
export const turn = ([x, y, z], deg) => { const c = Math.cos(deg * RAD), s = Math.sin(deg * RAD); return [x * c + z * s, y, -x * s + z * c]; };

/** Which building axis looks to each compass side: { north: [axis, sign], ... }. */
export function compass(axesDeg) {
  const world = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }, out = {};
  for (const side of SIDES) {
    let best = -Infinity;
    for (const [axis, sign] of [[0, 1], [0, -1], [2, 1], [2, -1]]) {
      const v = [0, 0, 0]; v[axis] = sign;
      const [x, , z] = turn(v, axesDeg), score = x * world[side][0] + z * world[side][1];
      if (score > best + 1e-9) { best = score; out[side] = [axis, sign]; }
    }
  }
  return out;
}

/** Cameras for 10, 30 and 100 m on four sides and from above, from the LoD2 box in building axes. Config views with the same name win. */
export function standardViews({ min, max }, axesDeg, own = {}) {
  const views = {}, mid = min.map((v, i) => (v + max[i]) / 2), height = max[1] - min[1];
  for (const [side, [axis, sign]] of Object.entries(compass(axesDeg))) {
    for (const d of DISTANCES) {
      const eye = [...mid], look = [...mid];
      eye[axis] = (sign > 0 ? max : min)[axis] + sign * d;
      if (d === 10) look[axis] = (sign > 0 ? max : min)[axis];
      eye[1] = { 10: 1.8, 30: 2.5, 100: 7 }[d];
      look[1] = min[1] + (d === 10 ? Math.min(6, height * 0.5) : height * 0.45);
      const half = Math.max((max[2 - axis] - min[2 - axis]) / 2, height * 0.9);
      const fov = { 10: 78, 30: 66, 100: Math.min(66, Math.max(36, (2 * Math.atan(half / (d + 5) / 1.5)) / RAD)) }[d];
      views[`${side}-${d}`] = { eye, look, fov, ground: true };
    }
  }
  const size = Math.max(max[0] - min[0], max[2] - min[2], height);
  views.above = { eye: [mid[0] - size * 0.75, max[1] + size * 0.75, mid[2] + size * 0.85], look: mid, fov: 52 };
  return { ...views, ...own };
}

/** Every picture of a building: fixed names first, then the named views of the config. */
export function shotList(views) {
  const standard = [...SIDES.flatMap((s) => DISTANCES.map((d) => `${s}-${d}`)), 'above'], list = [];
  for (const view of standard) list.push({ name: view, view, time: 'day', group: 'Day' });
  for (const s of SIDES) list.push({ name: `${s}-30-night`, view: `${s}-30`, time: 'night', group: 'Night' });
  for (const view of [...SIDES.map((s) => `${s}-100`), 'above']) list.push({ name: `${view}-near-far`, view, time: 'day', pair: true, group: 'Near model left, far model right' });
  for (const [view, v] of Object.entries(views)) {
    const times = v.times ?? (standard.includes(view) ? [] : ['day']);
    for (const time of times) {
      const name = time === 'day' ? view : `${view}-${time}`;
      if (!list.some((x) => x.name === name)) list.push({ name, view, time, group: 'Own views' });
    }
  }
  return list;
}
