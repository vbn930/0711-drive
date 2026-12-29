# STEEPROADS: bounded source-ground correction (partial; strict gate remains red)

Base: `36f54f04e7eddc08817d6e02ec1821d7dfcc2aac` (`dot/road-ground`, ROADFIX).

## Exact audit and limitations

`node scripts/world/check-steep-roads.mjs --check --out output/steep-roads/strict`
clips all 517 drivable source centerline-segment rectangles against each exact
2.5 m packed terrain triangle. The slope along the segment and across its normal
are constant on each clipped triangle; thresholds are 25% and 15% respectively.
CSV records include OSM way, name/class, coordinates, chainage, lengths, signed
slopes, height range and centerline intersection. Overlapping source strips are
counted independently. This is a conservative source-strip audit, not a survey of
actual physical road grades; joints, shoulders and parking polygons are not
separately directional grade-surveyed. Shared seam continuity is independently
checked by `validate-campus.py`. No real steep road exemptions are asserted.

| Exact source-strip measure | Before | After |
|---|---:|---:|
| Road ways/chains | 517 | 517 |
| Source road length (m) | 48,459.441 | 48,446.194 |
| Bad road chains | 249 | 240 |
| Bad segments | 773 | 712 |
| Bad clipped triangles | 8,216 | 7,751 |
| Bad projected length (m) | 8,384.035 | 7,966.466 |
| Bad projected centerline length (m) | 1,877.652 | 1,859.257 |
| Worst longitudinal grade (%) | 327.261 | 229.586 |
| Worst transverse grade (%) | 233.750 | 201.601 |

## Source-ground corrections

The exact four pinned LGL DGM1 source ZIPs in `sources.json` were used to build a
1 m source mosaic and compare exact source-strip triangles. Of 470 coarse-only
violating intervals, 231 were repaired within 178 independent spatial components
using 740 shared 2.5 m grid nodes (centimetre-quantized deltas no larger than
±20 cm). The retained components satisfy the independent source-height fit,
centerline fit, directional gradient and local-support error limits recorded in
`steep-ground.json`; all other overlapping source strips were constrained not to
create or worsen a threshold violation. Mean sampled source-strip height RMSE
25.44→19.28 mm and gradient RMS 6.40→4.64%; changed road strip length 380.134 m.
Outside the road strip, whole affected-cell support RMSE 73.30→84.46 mm; this
bounded compromise is disclosed, not hidden. Building outlines, detailed models,
station, passage, route, sign and street-furniture anchors were protected.

`steep_ground.py` performs deterministic exact forward/inverse centimetre pack
transformation, including duplicated seam nodes and updated pack/slice hashes.
`build-campus.py` applies it to the original source-generated pack. The full
source validator reconstructs the exact original bytes before comparing against
raw DGM1 (unchanged 6 mm limit); committed corrected pack hashes and min/max are
verified separately. Pack length is unchanged. `--check-repair` fails on the
original reconstruction and passes only when all 231 repair targets and two
portal closures are clear, with zero new or worsened source-strip violations:

```
python -I -X utf8 scripts/world/steep_ground.py check
node scripts/world/check-steep-roads.mjs --original --check-repair  # expected 1
node scripts/world/check-steep-roads.mjs --check-repair             # expected 0
node scripts/world/check-steep-roads.mjs --check                    # expected 1 (residuals)
```

Only the explicitly named scoped regression is wired into regeneration CI.
The global strict gate is intentionally **not** represented as passing.

## Missing underground tunnel (not an invented deck)

Both approaches of Dachswaldweg share actual OSM nodes with underground way
[22734672](https://www.openstreetmap.org/way/22734672) (`tunnel=yes`, `layer=-1`),
which is excluded by the current world builder. Bare-earth DGM has extreme
wall slopes at both portal approaches. The real elevation profile is unknown.
OSM ways [14009835](https://www.openstreetmap.org/way/14009835) and
[160037232](https://www.openstreetmap.org/way/160037232) are clipped to defensible
low-grade existing surface points (207.4,49.6) and (64.0,112.3). The shortened
modeled play road (13.247 m total) terminates in solid **virtual game boundary**
barriers, seated to the existing terrain and with matching planar colliders.
The physical tunnel and adjacent terrain wall are not reconstructed or flattened.
Both steep portal source-strip ranges are removed, 9.0 bad m (7.287 center m).
Integration regression drives into both barriers and reverses away; real tunnel
grade remains NC.

## Remaining NC

1,497 unresolved ranges include 239 coarse-grid-only, 245 coarse centerline
contamination, 6 mapped bridge deck omissions (actual deck grade unknown), and
1,007 unverified grade/feature ranges. No exemption or inferred real-grade claim.
Worst-05 parking aisle OSM 1299946847 near (-1212,587) remains unresolved; 1 m DGM
shows flat centerline and steep building-side ground, orthophoto and LoD2
footprint confirm frontage proximity, but existing 2.5 m shared-grid samples do
not resolve pavement independently of the adjacent raised terrain. A local
shared-sampler/mesh/drape microgrid refinement would need separate robust work;
we do not move a building, invent a flattened grade, change the road line without
surveyed evidence, or remove this violation from the strict audit. Other severe
places also remain marked NC. The externally supplied full A/B and raw audit
artifact contains every residual with source references and uncertainty.
