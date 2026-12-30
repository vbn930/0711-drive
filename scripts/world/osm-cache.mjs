import os from 'node:os';
import path from 'node:path';

/** Shared cache file name for the pinned v0.4-east OpenStreetMap extract. */
export const OSM_CACHE_FILENAME = 'campus-v04-east-raw.osm.xml';

export function osmCachePath() {
  const base = process.env.VD_GEODATA_CACHE || path.join(os.homedir(), '.cache', 'vaihingen-drive-geodata');
  return path.join(base, 'osm', OSM_CACHE_FILENAME);
}
