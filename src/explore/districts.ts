import type { DistrictId, DistrictZone } from '../contracts/app.ts';

/** Districts plus the landmark places that have no DistrictId in the shared contract. */
export type CampusZoneId = DistrictId | 'nwz' | 'bibliothek' | 'guesthouse';
export type ZoneDef<Id extends string> = Omit<DistrictZone, 'id'> & { id: Id };

/** The seven contract districts (docs/v0.2-plan.md, world x/z). */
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
    id: 'allmandring',
    title: 'Allmandring',
    subtitle: 'Student residences',
    priority: 15,
    shapes: [
      { type: 'polygon', points: [[-760, -180], [-550, -180], [-550, -70], [-760, -70]] },
      { type: 'corridor', road: 'Allmandring', halfWidthM: 25 },
    ],
  },
  {
    id: 'campuswald',
    title: 'Campuswald',
    subtitle: 'Pfaffenwald',
    priority: 5,
    shapes: [
      { type: 'polygon', points: [[-423, -606], [-54, -606], [-54, -464], [-423, -464]] },
      { type: 'polygon', points: [[150, -245], [250, -245], [250, 0], [150, 0]] },
    ],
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

export const CAMPUS_PLACES: readonly ZoneDef<CampusZoneId>[] = [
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
];

/** All ten banner zones: the districts and the landmark places. */
export const CAMPUS_ZONES: readonly ZoneDef<CampusZoneId>[] = [...CAMPUS_DISTRICTS, ...CAMPUS_PLACES];
