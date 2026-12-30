import type { DistrictZone } from '../contracts/app.ts';
import { CAMPUS_WORLD_BOUNDS as W } from '../world/worldBounds.ts';

export type ZoneDef<Id extends string> = Omit<DistrictZone, 'id'> & { id: Id };

/** Area districts covering the Vaihingen campus world (world x/z). */
export const CAMPUS_DISTRICTS: readonly DistrictZone[] = [
  {
    id: 'sbahn',
    title: 'S-Bahn Universität',
    subtitle: 'Universität S-Bahn & Bus',
    priority: 30,
    shapes: [
      { type: 'circle', x: -185, z: -45, r: 50 },
      { type: 'circle', x: -255, z: -218, r: 35 },
    ],
  },
  {
    id: 'mensa',
    title: 'Mensa Vaihingen',
    subtitle: 'Campus Vaihingen',
    priority: 20,
    shapes: [{ type: 'circle', x: -425, z: -265, r: 70 }],
  },
  {
    id: 'informatik',
    title: 'Informatik',
    subtitle: 'Fachbereich Informatik · U38',
    priority: 20,
    shapes: [{ type: 'circle', x: -159, z: -137, r: 60 }],
  },
  {
    id: 'fraunhofer',
    title: 'Fraunhofer-Institutszentrum',
    subtitle: 'IPA · IGB · IAO · IBP · Nobelstraße',
    priority: 20,
    shapes: [{ type: 'polygon', points: [[-958, 210], [-595, 210], [-595, 470], [-958, 470]] }],
  },
  {
    id: 'hdm',
    title: 'Hochschule der Medien',
    subtitle: 'HdM · Nobelstraße & Schranne',
    priority: 20,
    shapes: [{ type: 'polygon', points: [[-580, 130], [-340, 130], [-340, 340], [-580, 340]] }],
  },
  {
    id: 'dlr_mpa',
    title: 'DLR & MPA',
    subtitle: 'Pfaffenwaldring Nord',
    priority: 20,
    shapes: [{ type: 'polygon', points: [[-740, -770], [-250, -770], [-250, -350], [-740, -350]] }],
  },
  {
    id: 'sportzentrum',
    title: 'Allmandring IV & Sportzentrum',
    subtitle: 'Allmandring 28–30',
    priority: 20,
    shapes: [{ type: 'polygon', points: [[-1230, 240], [-960, 240], [-960, 480], [-1230, 480]] }],
  },
  {
    id: 'allmandring',
    title: 'Allmandring',
    subtitle: 'Student residences',
    priority: 15,
    shapes: [
      { type: 'polygon', points: [[-1200, -180], [-470, -180], [-470, 240], [-1200, 240]] },
      { type: 'corridor', road: 'Allmandring', halfWidthM: 25 },
    ],
  },
  {
    id: 'pfaffenwald_west',
    title: 'Pfaffenwald West',
    subtitle: 'Katzenbachseekanal · Waldwege',
    priority: 10,
    shapes: [{ type: 'polygon', points: [[W.minX, W.minZ], [-1000, W.minZ], [-1000, -180], [W.minX, -180]] }],
  },
  {
    id: 'campuswald',
    title: 'Campuswald',
    subtitle: 'Pfaffenwald',
    priority: 5,
    shapes: [
      { type: 'polygon', points: [[W.minX, W.minZ], [W.maxX, W.minZ], [W.maxX, -500], [W.minX, -500]] },
      { type: 'polygon', points: [[-423, -606], [-54, -606], [-54, -464], [-423, -464]] },
      { type: 'polygon', points: [[150, -245], [W.maxX, -245], [W.maxX, 0], [150, 0]] },
    ],
  },
  {
    id: 'greenteam',
    title: 'Greenteam & Rennteam',
    subtitle: 'Pfaffenwaldring 10/2 · Racing Teams',
    priority: 20,
    shapes: [{ type: 'polygon', points: [[250, -740], [350, -740], [350, -560], [250, -560]] }],
  },
  {
    id: 'dachswald',
    title: 'Dachswald',
    subtitle: 'Knappenweg · Im Himmel · Weinberg',
    priority: 8,
    shapes: [{ type: 'polygon', points: [[350, -560], [W.maxX, -560], [W.maxX, W.maxZ], [350, W.maxZ]] }],
  },
  {
    id: 'universitaetsstrasse',
    title: 'Universitätsstraße',
    subtitle: 'Campus Vaihingen',
    priority: 1,
    shapes: [{ type: 'corridor', road: 'Universitätsstraße', halfWidthM: 25 }],
  },
  {
    id: 'pfaffenwaldring',
    title: 'Pfaffenwaldring',
    subtitle: 'Campus Vaihingen',
    priority: 1,
    shapes: [{ type: 'corridor', road: 'Pfaffenwaldring', halfWidthM: 25 }],
  },
];

export const CAMPUS_PLACES: readonly DistrictZone[] = [
  {
    id: 'nwz',
    title: 'NWZ I / II',
    subtitle: 'Naturwissenschaftliches Zentrum',
    priority: 25,
    shapes: [{ type: 'circle', x: -296, z: -116, r: 45 }],
  },
  {
    id: 'bibliothek',
    title: 'Universitätsbibliothek',
    subtitle: 'Campus Vaihingen',
    priority: 25,
    shapes: [{ type: 'circle', x: -285, z: -188, r: 30 }],
  },
  {
    id: 'guesthouse',
    title: 'Campus Guesthouse',
    subtitle: 'Universität Stuttgart',
    priority: 25,
    shapes: [{ type: 'circle', x: 9, z: -260, r: 40 }],
  },
  {
    id: 'hlrs',
    title: 'HLRS',
    subtitle: 'Höchstleistungsrechenzentrum · Nobelstraße 19',
    priority: 25,
    shapes: [{ type: 'polygon', points: [[-900, 470], [-750, 470], [-750, 600], [-900, 600]] }],
  },
  {
    id: 'arena2036',
    title: 'ARENA2036',
    subtitle: 'Forschungscampus · Pfaffenwaldring 19',
    priority: 25,
    shapes: [{ type: 'polygon', points: [[-250, -680], [-40, -680], [-40, -440], [-250, -440]] }],
  },
  {
    id: 'iswa_bandtaele',
    title: 'ISWA · Bandtäle',
    subtitle: 'Siedlungswasserbau · Bandtäle 2',
    priority: 25,
    shapes: [{ type: 'polygon', points: [[W.minX, -1000], [-1250, -1000], [-1250, -680], [W.minX, -680]] }],
  },
  {
    id: 'fkfs',
    title: 'FKFS & Rennteam',
    subtitle: 'Forschungsinstitut · Pfaffenwaldring 12',
    priority: 25,
    shapes: [{ type: 'circle', x: 424, z: -695, r: 70 }],
  },
];

/** All twenty-one banner zones: the fourteen districts and seven landmark places. */
export const CAMPUS_ZONES: readonly DistrictZone[] = [...CAMPUS_DISTRICTS, ...CAMPUS_PLACES];
