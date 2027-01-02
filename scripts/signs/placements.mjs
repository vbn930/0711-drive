/**
 * Where each sign stands, described only by open map features: OSM street
 * names, junctions, house numbers and entrances (ODbL 1.0) and the game's LGL
 * LoD2 footprints (dl-de/by-2-0). The research file also holds detector
 * positions; none of them were used to write or solve these rules.
 *
 * World metres: x east, z south. Kinds:
 *   road     beside `road`, nearest to the mean of `near`
 *   junction beside `road`, `back` metres from its crossing with `cross`, on the leg towards `from`
 *   entrance in front of the OSM entrance(s) of a house number
 *   building in front of a building (house numbers), towards `road`
 *   stop     at the OSM bus stop or sign node
 *   facade   flat on the building wall that looks towards `road`
 *   overpass across the road at a fixed point
 * `arrow: {to, dir}` makes the painted arrow `dir` point towards `to`.
 */
export const RING = 'Pfaffenwaldring';
const UNI = 'Universitätsstraße';
const NOBEL = 'Nobelstraße';
const ALM = 'Allmandring';

const pwr = (...n) => n.map((h) => `${RING} ${h}`);
const alm = (...n) => n.map((h) => `${ALM} ${h}`);

/** Junction helpers: [streetA, streetB, hintX, hintZ] picks among several crossings. */
const J = {
  ringUniEast: [RING, UNI, 122, -333],
  ringUniSouth: [RING, UNI, -354, 92],
  ringAllmand: [ALM, RING, -461, -81],
  uniNobel: [UNI, NOBEL, -371, 354],
  nobelBuesnau: [NOBEL, 'Büsnauer Straße', -1155, 577],
};

const building = (numbers, road, extra = {}) => ({ kind: 'building', numbers, road, ...extra });
const road = (name, near, extra = {}) => ({ kind: 'road', road: name, near, ...extra });
const junction = (j, roadName, from, back, extra = {}) => ({ kind: 'junction', junction: j, road: roadName, from, back, ...extra });
const entrance = (numbers, roadName, extra = {}) => ({ kind: 'entrance', numbers, road: roadName, ...extra });
/** One pole at the Pfaffenwaldring crossing near the footbridge steps to NWZ/Allmandring. */
const FOOTBRIDGE_POLE = junction(J.ringAllmand, RING, [-465, -200], 30, { accuracy: 20, arrow: { to: [[-185, -40]], dir: 'right' }, pole: 'footbridge', slideAlongRoad: true, clearShifts: [0.6, -0.6] });

export const PLACEMENTS = {
  // Building boards: at the entrance when OSM maps one, else in front of the addressed building.
  'NB-01': building(alm('3'), ALM, { accuracy: 12 }),
  'NB-03': building(alm('28'), ALM, { accuracy: 15 }),
  'NB-05': building(alm('31'), ALM, { accuracy: 15 }),
  'NB-06': entrance(pwr('4'), RING, { accuracy: 6 }),
  'NB-07': building(pwr('5A'), RING, { accuracy: 12 }),
  'NB-08': building(pwr('5B'), RING, { accuracy: 12 }),
  'NB-09': building(pwr('5C'), RING, { accuracy: 12 }),
  'NB-10': building(pwr('7'), RING, { accuracy: 12 }),
  'NB-11': entrance(pwr('9'), RING, { accuracy: 8 }),
  'NB-12': road(RING, pwr('13', '15'), { accuracy: 30, arrow: { to: pwr('13', '15'), dir: 'right' } }),
  'NB-15': entrance(pwr('29'), RING, { accuracy: 6 }),
  'NB-16': entrance(pwr('31'), RING, { accuracy: 6 }),
  'NB-18': entrance(pwr('47'), RING, { accuracy: 8, pick: 'south' }),
  'NB-19': road(RING, pwr('47'), { accuracy: 25 }),
  'NB-20': entrance(pwr('53'), RING, { accuracy: 6 }),
  'NB-21': entrance(pwr('57'), RING, { accuracy: 8 }),
  'NB-22': entrance([`${UNI} 38`], UNI, { accuracy: 6, pick: 'south' }),
  'NB-23': building([`${NOBEL} 19A`], NOBEL, { accuracy: 30 }),

  // Number panels: on the ring or street where one turns off towards the listed houses.
  'NP-01': road(RING, pwr('1', '3', '5A', '5B', '5C', '7', '9'), { accuracy: 50 }),
  'NP-02': road(RING, pwr('2', '4'), { accuracy: 40 }),
  'NP-03': road(RING, pwr('6'), { accuracy: 40 }),
  'NP-04': road(RING, pwr('6A', '6B', '8'), { accuracy: 40 }),
  'NP-05': road(RING, pwr('11', '13', '15', '19'), { accuracy: 50 }),
  'NP-06': road(RING, pwr('21'), { accuracy: 40 }),
  'NP-07': road(RING, pwr('21', '23A'), { accuracy: 50 }),
  'NP-08': road(RING, pwr('27', '31'), { accuracy: 40 }),
  'NP-09': road(RING, pwr('31'), { accuracy: 40 }),
  'NP-10': road(RING, pwr('32C', '32D'), { accuracy: 40 }),
  'NP-11': road(RING, pwr('35', '37A', '39A'), { accuracy: 50 }),
  'NP-12': road(RING, pwr('43'), { accuracy: 40 }),
  'NP-13': road(RING, pwr('47'), { accuracy: 40 }),
  'NP-14': road(RING, pwr('55', '57', '57A', '59', '61'), { accuracy: 50 }),
  'NP-15': road(RING, pwr('62', '64A', '66A', '68A', '70', '72', '74A', '76A'), { accuracy: 50 }),
  'NP-16': road(ALM, alm('6', '8A', '10A', '12A', '14A', '16A', '18A', '20A', '22A'), { accuracy: 50 }),
  'NP-17': road(ALM, alm('15', '17'), { accuracy: 40 }),
  'NP-18': road(ALM, alm('19'), { accuracy: 40 }),
  'NP-19': road(ALM, alm('30', '30 A', '30 B'), { accuracy: 50 }),
  'NP-20': road(ALM, alm('37'), { accuracy: 50 }),
  'NP-21': road(UNI, [`${UNI} 80`, `${UNI} 90`, `${UNI} 104A`], { accuracy: 50, arrow: { to: [`${UNI} 90`], dir: 'left' } }),

  // Guide posts: beside the road, on the side from which the painted arrows are true.
  'GP-01': road(RING, pwr('2', '4'), { accuracy: 40, arrow: { to: [[-185, -40]], dir: 'right' } }),
  'GP-02': road(RING, pwr('29'), { accuracy: 30, arrow: { to: pwr('21'), dir: 'right' } }),
  'GP-04': road(RING, pwr('47'), { accuracy: 30, arrow: { to: pwr('32'), dir: 'left' } }),
  'GP-06': road(RING, pwr('55'), { accuracy: 40, arrow: { to: pwr('32'), dir: 'left' } }),
  // GP-08 tall face and GP-09 small blades share this modelled pole, side by side.
  'GP-08': { ...FOOTBRIDGE_POLE, panelShift: 0.6 },
  'GP-09': { ...FOOTBRIDGE_POLE, panelShift: -0.6, omitPost: true },
  'GP-10': junction(J.ringAllmand, ALM, [-600, -74], 12, { accuracy: 20, arrow: { to: pwr('61'), dir: 'right' } }),
  'GP-11': road(ALM, alm('15'), { accuracy: 30, arrow: { to: alm('15'), dir: 'left' } }),
  'GP-12': road(ALM, alm('31'), { accuracy: 30, arrow: { to: alm('28'), dir: 'left' } }),
  'GP-14': road(RING, pwr('19'), { accuracy: 40, arrow: { to: pwr('21'), dir: 'right' } }),

  // Street name plates: at the named junction.
  'SN-01': junction(J.ringUniEast, RING, [0, -300], 9, { accuracy: 10, plates: [RING] }),
  'SN-02': junction([RING, 'Kurze Allee', 92, -755], RING, [0, -740], 8, { accuracy: 30, plates: [RING] }),
  'SN-05': junction(J.ringUniEast, RING, [0, -300], 24, { accuracy: 30, plates: ['Universitätsstraße', RING] }),
  'SN-06': junction(J.ringUniEast, UNI, [0, -180], 12, { accuracy: 15, plates: [UNI] }),
  'SN-07': road(UNI, [[-383, 141]], { accuracy: 40, plates: [UNI] }),
  'SN-08': junction(J.uniNobel, UNI, [-360, 250], 11, { accuracy: 10, plates: [UNI, NOBEL] }),
  'SN-09': junction([ALM, NOBEL, -962, 471], ALM, [-960, 380], 9, { accuracy: 10, plates: [ALM] }),
  'SN-10': road('Allmandstraße', ['Allmandstraße 7', 'Allmandstraße 13'], { accuracy: 30, plates: ['Allmandstraße'] }),
  'SN-11': junction(['In der Schranne', 'Allmandstraße', -261, 481], 'In der Schranne', [-300, 400], 9, { accuracy: 30, plates: ['In der Schranne'] }),
  'SN-13': junction(['Endelbangstraße', UNI, 53, -233], 'Endelbangstraße', [100, -130], 9, { accuracy: 10, plates: ['Endelbangstraße'] }),
  'SN-14': junction(['Libellenweg', UNI, -190, -4], 'Libellenweg', [-135, 80], 9, { accuracy: 10, plates: ['Libellenweg'] }),
  'SN-15': junction(['Bienenweg', UNI, -165, -26], 'Bienenweg', [-115, 40], 9, { accuracy: 10, plates: ['Bienenweg'] }),
  'SN-16': junction(['Meluner Straße', 'Büsnauer Straße', -1165, 597], 'Meluner Straße', [-1210, 690], 9, { accuracy: 10, plates: ['Meluner Straße'] }),
  'SN-17': junction(J.ringUniEast, UNI, [0, -180], 20, { accuracy: 20, arrow: { along: RING, at: J.ringUniEast, toward: [0, -300], dir: 'left' } }),
  'SN-18': junction(['Endelbangstraße', UNI, 53, -233], UNI, [-60, -180], 10, { accuracy: 30, arrow: { along: 'Endelbangstraße', at: ['Endelbangstraße', UNI, 53, -233], toward: [110, -120], dir: 'right' } }),
  'SN-19': junction(J.ringAllmand, RING, [-465, 20], 10, { accuracy: 15, arrow: { along: ALM, at: J.ringAllmand, toward: [-600, -74], dir: 'left' } }),

  // Direction boards face traffic before the junction they describe.
  'DA-01': junction(J.ringUniSouth, UNI, [-370, 250], 42, { accuracy: 20, oncoming: true }),
  'DA-02': junction(J.uniNobel, NOBEL, [-600, 410], 38, { accuracy: 20, oncoming: true }),
  'DA-03': junction(J.nobelBuesnau, NOBEL, [-960, 480], 45, { accuracy: 25, oncoming: true }),
  'DA-04': road(NOBEL, [`${NOBEL} 12`], { accuracy: 40, oncoming: true, arrow: { to: [`${NOBEL} 12`], dir: 'right' } }),
  'DA-05': junction(J.ringUniEast, RING, [0, -300], 40, { accuracy: 30, oncoming: true }),
  'DA-06': junction(J.uniNobel, UNI, [-360, 200], 45, { accuracy: 20, oncoming: true }),

  // Bus stops: OSM stop nodes.
  'BS-03': { kind: 'stop', name: 'Nobelstraße', at: [-691, 408], road: NOBEL, accuracy: 4 },
  'BS-04': { kind: 'stop', name: 'Nobelstraße', at: [-629, 416], road: NOBEL, accuracy: 4 },
  'BS-05': { kind: 'stop', name: 'Lauchhau', at: [-1213, 549], road: 'Büsnauer Straße', accuracy: 4 },
  'BS-06': { kind: 'stop', name: 'Lauchhau', at: [-1231, 560], road: 'Büsnauer Straße', accuracy: 4 },
  'BS-07': { kind: 'stop', name: 'Lauchhau', at: [-1128, 544], road: 'Büsnauer Straße', accuracy: 4 },
  'BS-08': { kind: 'stop', name: 'Schattengrund', at: [-1364, -1221], road: 'Magstadter Straße', accuracy: 4 },

  // Campus and residence boards and facade lettering.
  'DC-01': { kind: 'facade', numbers: [`${NOBEL} 10`], road: NOBEL, accuracy: 15, elevation: 3.2 },
  'DC-02': road(NOBEL, [`${NOBEL} 12`, `${NOBEL} 12C`], { accuracy: 40 }),
  'DC-03': building([`${NOBEL} 15`], NOBEL, { accuracy: 15 }),
  'DC-04': { kind: 'facade', numbers: pwr('38-40'), road: RING, accuracy: 40, elevation: 3.5 },
  'DC-07': { kind: 'facade', numbers: pwr('60'), road: RING, accuracy: 15, elevation: 2.8 },
  'DC-08': building(alm('30A'), ALM, { accuracy: 15 }),
  'DC-10': entrance(pwr('55'), RING, { accuracy: 8, pick: 'near:-326,-138' }),
};

/** Signs with readable words that have no honest position, are a logo, or belong to a building model. */
export const UNPLACED = {
  'BS-01': 'only the S-Bahn symbol was read; it is a logo',
  'DC-06': 'fits on the detailed arena east wall 1.0 m beside the approved ARENA2037 parody without overlap, but ordinary facade signs attach only to the LGL envelope about 1.4 m outside that recessed detailed wall; left out rather than floating',
  'DC-09': 'the lettering on the north glass of the Mensa; the hand-made building model carries it',
  'DC-11': 'the Universitätsbibliothek facade lettering; the hand-made library model carries it',
};
