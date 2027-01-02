# 0711 Drive 0.4 — Campus Vaihingen world data

© OpenStreetMap contributors. The OpenStreetMap-derived databases are available under the Open Database License (ODbL) 1.0.

- https://www.openstreetmap.org/copyright
- https://opendatacommons.org/licenses/odbl/1-0/

The source for the campus geodata (excluding the separately pinned sign positions below) is the 2026-12-30 OpenStreetMap extract covering Campus Stuttgart-Vaihingen, Allmandring I–IV, Fraunhofer/Nobelstraße, HLRS, DLR/MPA, ISWA Bandtäle, Pfaffenwald and the eastern FKFS/Greenteam/B14 edge (`bbox=9.0870,48.7363,9.1170,48.7561`). Its acquisition URL, UTC timestamp, byte count, and SHA-256 checksum are recorded in [`data/osm/SOURCE.json`](https://github.com/vbn930/0711-drive/blob/main/data/osm/SOURCE.json) in the source tree.

Sign positions in `signs/signs.json` are estimated from OpenStreetMap streets, house numbers, entrances and stops (ODbL 1.0) and LGL LoD2 building outlines (dl-de/by-2-0). The sign generator used a separate OSM XML snapshot: its exact SHA-256 is recorded in `signs/signs.json` (`sources.osmXmlSha256`), not `data/osm/SOURCE.json`. The separate raw XML and private sign research file are not in the repository; the sign snapshot acquisition URL and date are unverified.

The following OpenStreetMap-derived files are distributed alongside this notice:

- `roads.json` (`campus-roads/0.1`) contains projected paved road and gravel forest track centerlines, parking lot polygons, and world-edge road-exit barrier positions clipped to the 64-chunk campus boundary.
- `vegetation.json` (`campus-vegetation/0.2`) contains compact projected tree positions from `natural=tree`, `natural=tree_row`, and deterministic jittered fill within mapped `natural=wood` / `landuse=forest` areas (excluding roads, forest tracks, paths, buildings, parking areas, and spawn/fast-travel points). Tree coverage is approximate.
- `street-furniture.json` (`campus-street-furniture/0.1`) contains projected street furniture positions (street lamps, benches, waste bins, bollards, cycle racks, and traffic signs) derived from OpenStreetMap nodes (ODbL 1.0), seated on LGL DGM1 terrain heights and filtered against LGL LoD2 building footprints (dl-de/by-2-0), road lanes, and station model areas.
- `campus/route.json` contains the projected core driving route with sampled DGM1 heights and audited road pass-through corridor centerlines. `campus/landmarks.json` includes OSM cross-checks.
- `colliders.json` contains simplified LoD2 building footprints, wall colliders, the 64-chunk outer perimeter, and 5 audited road pass-through corridors (Pfaffenwaldring 45: 4.5 m assumed clearance; Nobelstraße/HdM, Pfaffenwaldring 47, and Allmandstraße 41 / Im Birkhof west & east passages: 4.0 m assumed clearance).
- `station/station.json` (`campus-station/0.1`) contains the S-Bahn station Universität and its bus stops: ground openings, colliders and model positions, placed with OpenStreetMap stairs, exits, stops and walls and measured in LGL DGM1, DOM1, DOP20 and LoD2 data. It also holds corrected roofs for two LoD2 buildings (heights from DOM1). The models in `station/` are drawn by this project; no photograph is used.

Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert).
https://www.govdata.de/dl-de/by-2-0

LGL Baden-Württemberg OpenGeodata DGM1, LoD2, and TrueDOP20 from 4 adjacent 2 km tiles (`507-5398`, `505-5398`, `507-5400`, `505-5400`) were cropped, resampled, packed into `campus/heights.bin`, reprojected to local metre coordinates, and JPEG-compressed into 64 250 m chunks under `campus/`. See [`campus/manifest.json`](https://github.com/vbn930/0711-drive/blob/main/assets/world/campus/manifest.json) and [`scripts/world/sources.json`](https://github.com/vbn930/0711-drive/blob/main/scripts/world/sources.json) for all 12 source archive URLs and SHA-256 checksums.

The hand-made models of Informatik, NWZ II, the Mensa, the Universitätsbibliothek, NWZ I, the Internationales Zentrum, IWZ I, IWZ II, the ETI I/II, HdM, ARENA2036, ZVE, ILEK, P+R Österfeld, RENNDREAM and GREENDREAM, HFT Zentrum für Bauphysik, Sportinstitut Allmandring 28, Sporthalle / Forschungsanbau Allmandring 28B / 28F, IFSW, Pfaffenwaldring 43, Allmandring I, 10A, Luftfahrt 2, Pfaffenwaldring 27, their materials and the ground zones around them are in `buildings/`; `buildings/buildings.json` lists every file with its checksum and licence. Models and materials are drawn by this project. Footprints, heights and ground zones were measured in LGL LoD2, DGM1, DOM1 and TrueDOP20 data (dl-de/by-2-0, Daten verändert). No photograph is used as a texture. The 28B entrance plan also derives from © OpenStreetMap contributors (ODbL 1.0), pinned 2026-12-30 XML ways 808289921 (hall), 1541449106 (pyramid) and 1541449105 (canopy). The projected plan and changes are documented in `experiments/v04-sportzentrum/source/joint-topview.json`, `source/layout.json`, and the SPORTZ3 report; the models are produced works. The raw OSM snapshot and ODbL notice are available under the source-data distribution described above.

The six resized facade textures from ambientCG and Poly Haven are CC0 1.0. See `../textures/textures.json` for individual credits and checksums.

The fictional signs are original unofficial parodies; this project is not affiliated with the institutions.

For gameplay, ground under drivable roads is levelled into a continuous road bed derived from smoothed DGM1 centreline heights. A small named local refinement separates the parking-aisle slope from its neighbouring building foundations. This modified terrain is not a survey of real road grades. See [`scripts/world/STEEP-ROADS.md`](https://github.com/vbn930/0711-drive/blob/main/scripts/world/STEEP-ROADS.md).
