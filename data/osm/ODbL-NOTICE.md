# OpenStreetMap Data Attribution and ODbL Notice

The campus road topology, forest tracks, parking lot polygons, building footprints (including closed ways and `type=multipolygon` building relations such as Fachbereich Informatik at Universitätsstraße 38), transit stop positions, access barrier location, and woodland/tree extents in `campus-extract.json`, `src/data/campus-map.json`, `assets/world/roads.json`, `assets/world/vegetation.json`, and `assets/world/campus/route.json` are derived from OpenStreetMap data.

- **Attribution**: © OpenStreetMap contributors (`https://www.openstreetmap.org/copyright`)
- **License**: Open Database License (ODbL) 1.0 (`https://opendatacommons.org/licenses/odbl/1-0/`)
- **Source acquisition**: Recorded in `data/osm/SOURCE.json` (URL, UTC timestamp, bounding box `9.0870, 48.7363, 9.1170, 48.7561`, byte size, SHA-256 checksum). The exact pinned raw XML is carried under ODbL 1.0 with attribution as `data/osm/campus-raw.osm.xml.gz` so clean checkouts and CI can provision it offline without a live download; `python -I -X utf8 scripts/world/fetch-osm.py` verifies the decompressed bytes against the recorded byte size/SHA-256 and atomically materializes the git-ignored local/cache copies (mismatches fail closed and never replace existing files). `--verify-only` checks existing local/cache copies without writing.
- **Reproducible build**: Run `npm run world:build` to regenerate the campus tiles, roads, colliders, vegetation and street furniture from the pinned raw XML extract and cached LGL sources, or `npm run map:build` (`node scripts/build-map-data.mjs`) to regenerate `src/data/campus-map.json`.

All original game source code, shaders, vehicle models, UI, and procedural 3D art in this repository are separate from the OpenStreetMap geodata extract.
