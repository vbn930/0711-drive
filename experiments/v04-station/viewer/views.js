// Views of the station for the comparison page: label, eye [x, z, height above ground], look at [x, y, z], field of view.
import { EXITS, PLACED, PLAZA, polar } from '../lib/layout.mjs';

const round = (az, r, h = 1.9) => { const [x, z] = polar(az, r); return [PLAZA.x + x, PLAZA.z + z, h]; };
const look = (y = 7.5) => [PLAZA.x, y, PLAZA.z];
const by = (o, [dx, dz], d, side, y = 5) => { // d metres in front of the direction, side metres to its right
  const [x, z] = o; return [[x + dx * d - dz * side, z + dz * d + dx * side, 1.9], [x, y, z]];
};
const stops = PLACED.filter(p => p.model === 'shelter'), west = PLACED.find(p => p.model === 'shelter-west'), loop = PLACED.filter(p => p.model === 'stop-post').slice(2);
const mid = [(stops[0].at[0] + stops[1].at[0]) / 2, (stops[0].at[1] + stops[1].at[1]) / 2], front = [-0.479, -0.878];
const exit = (e, d, side, y = 4) => by([e.x, e.z], e.dir.map(v => -v), d, side, y);
const V = {};
for (const [name, az] of [['north', 0], ['east', 90], ['south', 180], ['west', 270]]) for (const d of [10, 30]) V[`${name}-${d}`] = [`Plaza ${name} ${d} m`, round(az, PLAZA.rim + d), look(), d === 10 ? 70 : 58];
Object.assign(V, {
  'photo-n': ['Photo position north', [PLAZA.x + 7.5, PLAZA.z - 15.7, 1.9], look(5.5), 75], 'photo-e': ['Photo position east', [PLAZA.x + 22.7, PLAZA.z + 8.4, 1.9], look(6.5), 75],
  'photo-se': ['Photo position south-east', [PLAZA.x + 16.4, PLAZA.z + 15.7, 1.9], look(6.5), 75], 'photo-w': ['Photo position west', [PLAZA.x - 17, PLAZA.z + 8.6, 1.9], look(5), 75],
  'photo-exit-a': ['Photo position exit A', ...exit(EXITS.a, 7.5, 0.3, 4.3), 62], 'photo-exit-b': ['Photo position exit B', ...exit(EXITS.b, 6.5, 0.5, 4.3), 62],
  'photo-stop-south': ['Photo position, stop south side', [-194.6, -33.7, 1.7], [-160, 5, -52], 62], 'photo-stop-west': ['Photo position, both stops', [-268, 2.5, 1.7], [-228, 5, -21], 62], 'photo-loop': ['Photo position, loop', [-129, -180, 1.7], [-100, 5.5, -178], 72],
  above: ['Plaza from above', round(150, 34, 27), look(4), 58], 'above-far': ['Whole station from above', [-120, -40, 90], [-215, 0, -130], 58],
  down: ['Into the opening', round(20, 13.2, 1.7), [PLAZA.x - 3, 1.8, PLAZA.z + 3], 80],
  'exit-a-10': ['Exit A 10 m', ...exit(EXITS.a, 10, 2), 60], 'exit-a-30': ['Exit A 30 m', ...exit(EXITS.a, 28, 6), 45], 'exit-a-side': ['Exit A side', ...exit(EXITS.a, -4, 12), 62],
  'exit-b-10': ['Exit B 10 m', ...exit(EXITS.b, 10, -2), 60], 'exit-b-30': ['Exit B 30 m', ...exit(EXITS.b, 28, -6), 45],
  'stop-south-10': ['Stop, south side 10 m', ...by(mid, front, 10, 2), 65], 'stop-south-30': ['Stop, south side 30 m', ...by(mid, front, 14, -26), 50],
  'stop-west-10': ['Stop, west shelter 10 m', ...by(west.at, [0.504, 0.864], 10, -4), 65], 'stop-west-30': ['Stop, west shelter 30 m', ...by(west.at, [0.504, 0.864], 12, -27), 50],
  // the west shelter from its four sides
  ...Object.fromEntries([['front', [0.504, 0.864]], ['back', [-0.504, -0.864]], ['left', [-0.864, 0.504]], ['right', [0.864, -0.504]]].map(([n, d]) => [`stop-west-${n}`, [`Stop, west shelter ${n}`, ...by(west.at, d, 9, 0, 4), 65]])),
  'loop-1': ['Loop, position 1', ...by(loop[0].at, [-0.738, 0.675], 10, -4, 6.5), 62], 'loop-2': ['Loop, position 2', ...by(loop[1].at, [0.7, -0.7], 10, 0, 6), 62], 'loop-3': ['Loop, position 3', ...by(loop[2].at, [0.968, -0.25], 10, 4, 6), 62], 'loop-30': ['Loop from 30 m', [-90, -140, 2], [-108, 6, -182], 58],
});
export const STATION_VIEWS = V;
