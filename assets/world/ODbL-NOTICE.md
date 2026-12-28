# 0711 Drive 0.2 — campus data

© OpenStreetMap contributors. The OpenStreetMap-derived databases are available under the Open Database License (ODbL) 1.0.

- https://www.openstreetmap.org/copyright
- https://opendatacommons.org/licenses/odbl/1-0/

The source is the 2026-12-28 OpenStreetMap extract of Campus Vaihingen, Stuttgart, Germany. Its bounds, acquisition URL and checksum are recorded in data/osm/SOURCE.json in the source tree.

The Credits panel links to the machine-readable campus map. Roads, place names, stops, gate positions and outlines were selected, simplified and transformed for the game. The following files are distributed alongside this notice.

- vegetation.json contains projected tree positions, samples along rows and deterministic fill within mapped woods. The generator excludes roads, buildings and reserved areas. Tree coverage is incomplete.
- ../pilot/route.json contains the projected driving route with sampled heights. ../pilot/landmarks.json includes OSM cross-checks.
- colliders.json contains simplified building outlines and a passage along the mapped road at Pfaffenwaldring 45. Clearance of 4.5 m is assumed.

Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert).
https://www.govdata.de/dl-de/by-2-0

LGL terrain, imagery, building data and their contributions to the derived files were cropped, resampled, reprojected or re-encoded. See ../pilot/manifest.json for source URLs and checksums. The six resized facade textures from ambientCG and Poly Haven are CC0 1.0. See ../textures/textures.json for individual credits and checksums.
