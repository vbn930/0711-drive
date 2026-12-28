# OpenStreetMap Data Attribution and ODbL Notice

The campus road topology, building footprints (including closed ways and `type=multipolygon` building relations such as Fachbereich Informatik at Universitätsstraße 38), transit stop positions, access barrier location, and woodland extents in `campus-extract.json` and the derived game map `src/data/campus-map.json` are derived from OpenStreetMap data.

- **Attribution**: © OpenStreetMap contributors (`https://www.openstreetmap.org/copyright`)
- **License**: Open Database License (ODbL) 1.0 (`https://opendatacommons.org/licenses/odbl/1-0/`)
- **Source acquisition**: Recorded in `data/osm/SOURCE.json` (URL, UTC timestamp, bounding box, SHA-256 checksum).
- **Reproducible build**: Run `npm run map:build` (`node scripts/build-map-data.mjs`) to regenerate `src/data/campus-map.json` from `data/osm/campus-extract.json` (or from `data/osm/campus-raw.osm.xml` when present).

All original game source code, shaders, vehicle model, UI, and procedural 3D art in this repository are separate from the OpenStreetMap geodata extract.
