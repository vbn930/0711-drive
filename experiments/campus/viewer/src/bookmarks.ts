import type { BookmarkKey, LandmarkData, RouteFile, Vec3 } from './types';

export interface CameraBookmark {
  key: BookmarkKey;
  shortLabel: string;
  title: string;
  description: string;
  position: Vec3;
  target: Vec3;
  streetPosition: Vec3;
  streetTarget: Vec3;
  orthographic?: boolean;
  orthoHalfWidth?: number;
  landmarkKey?: string;
}

export interface LandmarkPhotoCredit {
  landmarkKeys: string[];
  title: string;
  author: string;
  license: string;
  licenseUrl: string;
  page: string;
}

/**
 * Verified public-web-safe (CC0 / CC BY 4.0 only) Wikimedia Commons photo
 * candidates from reports/photo_candidates.json. No CC BY-SA assets included.
 */
export const VERIFIED_LANDMARK_CREDITS: LandmarkPhotoCredit[] = [
  {
    landmarkKeys: ['nwz_i', 'nwz_ii'],
    title: 'Pfaffenwaldring 55 57 Universität Stuttgart 2015 01.jpg',
    author: 'Julian Herzog',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0',
    page: 'https://commons.wikimedia.org/wiki/File:Pfaffenwaldring_55_57_Universit%C3%A4t_Stuttgart_2015_01.jpg',
  },
  {
    landmarkKeys: ['nwz_i', 'nwz_ii'],
    title:
      'Landappbw 97885 1819 Universität Naturwissenschaftliches Zentrum Stuttgart-Vaihingen.jpg',
    author: 'Martin Hahn',
    license: 'CC0 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    page: 'https://commons.wikimedia.org/wiki/File:Landappbw_97885_1819_Universit%C3%A4t_Naturwissenschaftliches_Zentrum_Stuttgart-Vaihingen.jpg',
  },
  {
    landmarkKeys: ['mensa', 'underpass'],
    title: 'Mensa Vaihingen Universität Stuttgart.jpg',
    author: 'Julian Herzog',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0',
    page: 'https://commons.wikimedia.org/wiki/File:Mensa_Vaihingen_Universit%C3%A4t_Stuttgart.jpg',
  },
  {
    landmarkKeys: ['mensa', 'underpass'],
    title: 'Landappbw 97884 1819 Universität Mensa Stuttgart-Vaihingen.jpg',
    author: 'Martin Hahn',
    license: 'CC0 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    page: 'https://commons.wikimedia.org/wiki/File:Landappbw_97884_1819_Universit%C3%A4t_Mensa_Stuttgart-Vaihingen.jpg',
  },
  {
    landmarkKeys: ['iz'],
    title: 'Internationales Zentrum Universität Stuttgart 1.jpg',
    author: 'Julian Herzog',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0',
    page: 'https://commons.wikimedia.org/wiki/File:Internationales_Zentrum_Universit%C3%A4t_Stuttgart_1.jpg',
  },
];

export function buildBookmarks(
  route: RouteFile,
  landmarks: LandmarkData[],
): Record<BookmarkKey, CameraBookmark> {
  const byKey = new Map(landmarks.map((l) => [l.key, l]));
  const spawn = route.spawn;
  const iz = byKey.get('iz')?.world ?? [-489.87, 3.63, -18.23];
  const u38 = byKey.get('informatik')?.world ?? [-159.55, 3.33, -132.95];
  const hds = byKey.get('hds')?.world ?? [-79.52, 6.34, -286.63];

  return {
    spawn: {
      key: 'spawn',
      shortLabel: 'Spawn',
      title: 'Spawn — Universitätsstraße',
      description:
        'Loop start near Universität S-Bahn facing Universitätsstraße 38 & NWZ towers.',
      position: [spawn[0] + 62, spawn[1] + 38, spawn[2] + 58],
      target: [-215, 10, -110],
      streetPosition: [spawn[0], spawn[1] + 1.8, spawn[2]],
      streetTarget: [-215, spawn[1] + 5.5, -110],
    },
    nwz: {
      key: 'nwz',
      shortLabel: 'NWZ I/II',
      title: 'NWZ I & II (PWR 55 / 57)',
      description:
        'Twin 56.5 m & 56.9 m chemistry/natural-science towers with 0.2 m/px TrueDOP20 roof drape.',
      position: [-252, 92, 34],
      target: [-340, 26, -98],
      streetPosition: [-458, 1.4, -76],
      streetTarget: [-345, 29, -98],
      landmarkKey: 'nwz_i',
    },
    u38: {
      key: 'u38',
      shortLabel: 'U38 Info',
      title: 'Informatik (Universitätsstraße 38)',
      description:
        'Actual 5,428 m² Informatik building (12.5 m tall), 224.6 m from game misplacement.',
      position: [-84, 54, -56],
      target: [u38[0], u38[1] + 8, u38[2]],
      streetPosition: [-142, u38[1] + 1.8, -68],
      streetTarget: [u38[0], u38[1] + 7, u38[2]],
      landmarkKey: 'informatik',
    },
    underpass: {
      key: 'underpass',
      shortLabel: 'Underpass',
      title: 'Pfaffenwaldring 45 Underpass (Mensa)',
      description:
        'Colonnade roadway clearance (assumed 4.5 m) cut through LoD2 solid DEBW_5221000Qycz.',
      position: [-454.2, 1.2, -231],
      target: [-450.2, 1.4, -296],
      streetPosition: [-453.4, -0.3, -236],
      streetTarget: [-450.4, 1.2, -296],
    },
    mensa: {
      key: 'mensa',
      shortLabel: 'Mensa',
      title: 'Mensa & Pfaffenwaldring 45',
      description:
        'Elevated view of Mensa complex (18.8 m) and the Pfaffenwaldring colonnade bridge.',
      position: [-355, 62, -198],
      target: [-428, 7, -274],
      streetPosition: [-454, 0.2, -236],
      streetTarget: [-442, 6.5, -278],
    },
    iz: {
      key: 'iz',
      shortLabel: 'IZ',
      title: 'Internationales Zentrum (PWR 60)',
      description:
        'LoD2 centroid matches OSM within 0.1 m; height 10.7 m, base 453.63 m NHN.',
      position: [iz[0] + 54, iz[1] + 34, iz[2] + 56],
      target: [iz[0], iz[1] + 7, iz[2]],
      streetPosition: [iz[0] + 32, iz[1] + 1.8, iz[2] + 24],
      streetTarget: [iz[0], iz[1] + 5, iz[2]],
      landmarkKey: 'iz',
    },
    hds: {
      key: 'hds',
      shortLabel: 'HdS',
      title: 'Haus der Studierenden (PWR 5C)',
      description:
        '22.7 m landmark tower on elevated eastern campus (456.34 m NHN base).',
      position: [hds[0] + 62, hds[1] + 44, hds[2] + 62],
      target: [hds[0], hds[1] + 12, hds[2]],
      streetPosition: [hds[0] + 34, hds[1] + 1.8, hds[2] + 28],
      streetTarget: [hds[0], hds[1] + 11, hds[2]],
      landmarkKey: 'hds',
    },
    top: {
      key: 'top',
      shortLabel: 'Top Map',
      title: 'Orthographic Campus Map (North Up)',
      description:
        'Full 19-chunk ortho overview aligned with LGL overlay_loop.jpg (North up, East right).',
      position: [-275, 920, -370],
      target: [-275, 0, -370],
      streetPosition: [-275, 920, -370],
      streetTarget: [-275, 0, -370],
      orthographic: true,
      orthoHalfWidth: 780,
    },
    compare: {
      key: 'compare',
      shortLabel: 'Compare',
      title: 'Game vs Real Geodata Comparison',
      description:
        'Frames Game "Informatik" (Ammonitenweg 11, red), real U38 (224.6 m away), and NWZ height gap.',
      position: [85, 175, 130],
      target: [-215, 10, -40],
      streetPosition: [spawn[0], spawn[1] + 1.8, spawn[2]],
      streetTarget: [-215, spawn[1] + 5, -40],
    },
  };
}
