import fs from 'node:fs';
import path from 'node:path';
import { osmCachePath } from '../../scripts/world/osm-cache.mjs';

// Match every generator's default raw-input lookup; only missing files justify a skip.
export function rawOsmPath() {
  const paths = [process.env.OSM_RAW_XML, path.resolve('data/osm/campus-raw.osm.xml'), osmCachePath()];
  for (const p of paths) {
    if (!p) continue;
    try {
      if (!fs.statSync(p).isFile()) throw new Error(`Not a raw OSM file: ${p}`);
      return p;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  return null;
}

export function rawOsmAvailable() {
  return rawOsmPath() !== null;
}
