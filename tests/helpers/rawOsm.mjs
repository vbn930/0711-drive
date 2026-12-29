import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// Match both generators' default raw-input lookup; only missing files justify a skip.
export function rawOsmAvailable() {
  const paths = [process.env.OSM_RAW_XML, path.resolve('data/osm/campus-raw.osm.xml'),
    path.join(process.env.VD_GEODATA_CACHE || path.join(os.homedir(), '.cache', 'vaihingen-drive-geodata'), 'osm', 'campus-v03-raw.osm.xml')];
  for (const p of paths) {
    if (!p) continue;
    try {
      if (!fs.statSync(p).isFile()) throw new Error(`Not a raw OSM file: ${p}`);
      return true;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  return false;
}
