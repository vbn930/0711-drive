// Where everything of the S-Bahn station and its bus stops stands, in the game world (x east, z south, y = NHN - 450).
// Used by the model builder, the comparison page and the opening test. Sources and estimates: README.md.
export const PLAZA = { x: -251.85, z: -207.35, ground: 5.05, floor: 1.53, rim: 14.35 };

// (a, b) is the plaza's own grid: a to the east-north-east, b up the stairs; b = 0 lies 3.6 m south of the plaza centre, at the foot
// of the stairs. Direction and offset were measured by crossing the lines of sight of eight 360-degree photos.
export const AXIS_A = [0.917, -0.399], AXIS_B = [-0.399, -0.917], GRID_B0 = 3.6;
export const ab = (a, b) => [0, 1].map(j => a * AXIS_A[j] + (b - GRID_B0) * AXIS_B[j]);
/** Point on a circle round the plaza centre: azimuth in degrees clockwise from north. */
export const polar = (az, r) => { const t = az * Math.PI / 180; return [r * Math.sin(t), -r * Math.cos(t)]; };
const world = ([x, z]) => [PLAZA.x + x, PLAZA.z + z];

// South exits: middle of the top step, direction down the stairs, outer width and length of the open well.
export const EXITS = {
  a: { x: -201.75, z: -51.75, dir: [0.9074, -0.4202], ground: 3.72, width: 5.0, length: 11.5, escalator: false },
  b: { x: -190.2, z: -19.85, dir: [0.8872, -0.4614], ground: 3.76, width: 5.4, length: 11.5, escalator: true },
};
const exitPoint = (e, u, v) => [e.x + e.dir[0] * u - e.dir[1] * v, e.z + e.dir[1] * u + e.dir[0] * v];
const exitWell = e => [[0, -1], [1, -1], [1, 1], [0, 1]].map(([u, v]) => exitPoint(e, u * (e.length - 0.05), v * (e.width / 2 - 0.05)));

export const TRENCH = [[-6.9, 14.3], [-14.4, 17.5], [-15.3, 15.4], [-7.8, 12.2]]; // local to the plaza centre
export const SERVICE = [[13.02, 12.85], [17.52, 11.08], [18.18, 12.62], [13.68, 14.12]]; // service stair south-east of the plaza, outer kerb; its open head is the edge between the 2nd and 3rd corner [D]
export const GRATING = [[-0.32, 17.28], [11.85, 13.18], [12.78, 16.08], [0.78, 20.18]]; // ventilation grating beside it, level with the ground [D]
export const shrink = (ring, d) => { const c = [0, 1].map(j => ring.reduce((s, p) => s + p[j], 0) / ring.length); return ring.map(p => { const l = Math.hypot(p[0] - c[0], p[1] - c[1]); return p.map((v, j) => c[j] + (v - c[j]) * (l - d) / l); }); };
/** Convex openings in the ground. The terrain and road triangles are cut along these lines. */
export const OPENINGS = [
  { id: 'plaza', ring: Array.from({ length: 48 }, (_, k) => world(polar(k * 7.5, PLAZA.rim))) },
  { id: 'plaza-trench', ring: TRENCH.map(world) },
  { id: 'service-stair', ring: shrink(SERVICE, 0.12).map(world) },
  { id: 'exit-a', ring: exitWell(EXITS.a) },
  { id: 'exit-b', ring: exitWell(EXITS.b) },
];

const chain = (id, points, closed = false) => points.slice(closed ? 0 : 1).map((p, i) => { const q = closed ? points[(i + 1) % points.length] : points[i]; return { shape: 'segment', kind: 'prop', sourceId: id, ax: q[0], az: q[1], bx: p[0], bz: p[1] }; });
const arc = (from, to, r, step = 7.5) => { const n = Math.ceil((to - from) / step); return Array.from({ length: n + 1 }, (_, i) => world(polar(from + (to - from) * i / n, r))); };
export const TOWERS = [{ x: -11.15, z: -13.15 }, { x: 0.85, z: -17.15 }];
const pillar = [-13.9, 14.1], flue = polar(92.8, 14.75);
const RIM = arc(36, 285, 14.5);
const STAIR_HEADS = [world(polar(285, 14.5)), ...[[-10.6, 11.1], [-4.8, 11.1], [-4.8, 13.6], [-2.1, 14.65], [0.55, 14.95], [3.3, 14.65], [5.85, 13.6], [5.85, 12.5], [6.2, 11.1], [10.6, 11.1]].map(p => world(ab(...p))), world(polar(36, 14.5))];
/** What a car must not pass. Stair heads have no railing, so they carry an invisible line one car radius outside the top step. */
export const COLLIDERS = [
  ...chain('sbahn-plaza-rim', RIM),
  ...chain('sbahn-plaza-stairs', STAIR_HEADS),
  ...chain('sbahn-plaza-trench', TRENCH.map(world), true),
  ...chain('sbahn-service-stair', SERVICE.map(world), true),
  ...TOWERS.map((t, i) => ({ shape: 'circle', kind: 'prop', sourceId: `sbahn-lift-${i + 1}`, x: PLAZA.x + t.x, z: PLAZA.z + t.z, radius: 2.45 })),
  { shape: 'circle', kind: 'prop', sourceId: 'sbahn-flue', x: PLAZA.x + flue[0], z: PLAZA.z + flue[1], radius: 0.35 },
  { shape: 'circle', kind: 'prop', sourceId: 'sbahn-platform', x: PLAZA.x + pillar[0], z: PLAZA.z + pillar[1], radius: 0.7 },
  ...Object.entries(EXITS).flatMap(([k, e]) => chain(`sbahn-exit-${k}`, [[0, -1], [1, -1], [1, 1], [0, 1]].map(([u, v]) => exitPoint(e, u * e.length, v * e.width / 2)), true)),
];
/** Ground shapes in which the game must never place a car: the pit without the paved northern deck, which is solid and may be driven on, and the four wells. */
export const FOOTPRINTS = [
  { id: 'sbahn-plaza', rings: [[...RIM, ...STAIR_HEADS.slice(1, -1)].flat()] },
  ...OPENINGS.slice(1).map(o => ({ id: `sbahn-${o.id}`, rings: [o.ring.flat()] })),
];

const turn = ([dx, dz]) => Math.atan2(-dz, dx); // rotation about Y that brings +x to this direction
const WALL = [0.878, -0.479], WEST = [0.864, -0.504];
const south = (s, off) => [-173.6 + WALL[0] * s + -0.479 * off, -33.5 + WALL[1] * s - 0.878 * off];
const west = (s, off) => [-244 + WEST[0] * s + 0.504 * off, -20 + WEST[1] * s + 0.864 * off];
const LOOP1 = [0.675, 0.738], LOOP3 = [0.25, 0.968];
/** Every separate object: model name, position (height comes from the terrain), rotation. Equal models are drawn instanced. */
const across = ([x, z], rotation, k) => [x + k * Math.sin(rotation), z + k * Math.cos(rotation)]; // moves a marking sideways
export const PLACED = [
  { model: 'exit-a', at: [EXITS.a.x, EXITS.a.z], rotation: turn(EXITS.a.dir), y: EXITS.a.ground },
  { model: 'exit-b', at: [EXITS.b.x, EXITS.b.z], rotation: turn(EXITS.b.dir), y: EXITS.b.ground },
  { model: 'shelter', at: south(4.4, 1.3), rotation: turn(WALL) + Math.PI },
  { model: 'shelter', at: south(11.2, 1.3), rotation: turn(WALL) + Math.PI },
  { model: 'shelter-west', at: west(0, 0), rotation: turn(WEST) },
  { model: 'stop-post', at: south(7.9, 2.6), rotation: turn(WALL) },
  { model: 'stop-post', at: west(3.9, 1.0), rotation: turn(WEST) },
  { model: 'stop-post', at: [-106.3, -202.3], rotation: turn(LOOP1) },
  { model: 'stop-post', at: [-110.9, -176.3], rotation: 0 },
  { model: 'stop-post', at: [-101.4, -158.6], rotation: turn(LOOP3) },
  { model: 'display', at: south(0.4, 2.7), rotation: turn(WALL) },
  { model: 'display', at: west(9.2, 1.2), rotation: turn(WEST) },
  { model: 'vitrine', at: west(6.2, 0.2), rotation: turn(WEST) },
  { model: 'bus-marking', at: across(south(3.6, 7.1), turn(WALL), -2.5), rotation: turn(WALL) },
  { model: 'bus-marking', at: across(south(16.2, 7.1), turn(WALL), -2.25), rotation: turn(WALL) },
  { model: 'bus-marking', at: across([-228.3, -22.3], turn(WEST) + Math.PI, -2.5), rotation: turn(WEST) + Math.PI },
  { model: 'bus-marking', at: across([-241.3, -15], turn(WEST) + Math.PI, -5), rotation: turn(WEST) + Math.PI },
  { model: 'bus-marking', at: across([-115, -203.5], turn(LOOP1) + Math.PI, -2.75), rotation: turn(LOOP1) + Math.PI },
  { model: 'bus-marking', at: across([-105.5, -193.5], turn(LOOP1) + Math.PI, -0.75), rotation: turn(LOOP1) + Math.PI },
  { model: 'bus-marking', at: across([-99.25, -167], turn(LOOP3), -2), rotation: turn(LOOP3) },
  { model: 'bus-marking', at: across([-95.5, -153.5], turn(LOOP3), -2.25), rotation: turn(LOOP3) },
];
export const BARRIERS = [
  { points: [[-140.4, -51.6], [-173.6, -33.5], [-169.2, -26.5], [-184, -17.1], [-182.5, -13.2], [-195.1, -3.2]] },
  { points: [[-191.4, -15.1], [-191.3, -11], [-207, 2.1], [-211.1, 1.5]] },
];
export const LOOP_WALL = [[-135, -175.7], [-124, -175.3], [-112, -174.5]];
/** Origins of the two models that follow the terrain (heights inside them are absolute). */
export const BARRIER_ORIGIN = [-180, -20], LOOP_WALL_ORIGIN = [-124, -175];
// Solid objects outside the openings, in the same collider form as the game's own.
const post = (id, x, z, radius) => ({ shape: 'circle', kind: 'prop', sourceId: id, x, z, radius });
const onModel = ({ at, rotation: r }, points) => points.map(([x, z]) => [at[0] + x * Math.cos(r) + z * Math.sin(r), at[1] - x * Math.sin(r) + z * Math.cos(r)]);
const SHAPES = { shelter: [[2.3, 0.75], [2.3, -0.8], [-2.3, -0.8], [-2.3, 0.75]], 'shelter-west': [[-2.3, -0.85], [2.3, -0.85]], vitrine: [[-0.95, 0], [0.95, 0]] };
COLLIDERS.push(
  ...[4.4, 26.9, 296.9, 319.4, 341.9].map((az, i) => post(`sbahn-column-${i + 1}`, ...world(polar(az, 14.2)), 0.15)), // the other columns stand behind the rim line
  ...chain('sbahn-hedge', arc(221, 272, 15.05)),
  ...chain('sbahn-flight-west', [[-20.6, 13.4], [-17.2, 16.4]].map(world)), ...chain('sbahn-flight-south', [[-10.9, 22.6], [-13.7, 19.05]].map(world)),
  ...Object.entries(EXITS).map(([k, e]) => post(`sbahn-exit-${k}-sign`, ...exitPoint(e, -0.35, e.width / 2 + 0.75), 0.12)),
  ...chain('sbahn-exit-a-hedge', [[0.3, -3.85], [11.3, -3.85]].map(([u, v]) => exitPoint(EXITS.a, u, v))), ...chain('sbahn-exit-b-hedge', [[1.2, 5.0], [11.3, 5.0]].map(([u, v]) => exitPoint(EXITS.b, u, v))),
  ...BARRIERS.flatMap((b, i) => chain(`noise-barrier-${i + 1}`, b.points)), ...chain('loop-wall', LOOP_WALL),
  ...PLACED.flatMap((o, i) => SHAPES[o.model] ? chain(`${o.model}-${i}`, onModel(o, SHAPES[o.model])) : ['stop-post', 'display'].includes(o.model) ? [post(`${o.model}-${i}`, ...o.at, 0.12)] : []),
);
/** Pavement under the stops on Universitätsstraße: [first corner, second corner] along and across the kerb, with its frame. */
export const PAVEMENTS = [{ at: south, from: [-3, 0.12], to: [20, 7.35] }, { at: west, from: [-6, -1.6], to: [12, 6.1] }]; // the side at the road follows the kerb
