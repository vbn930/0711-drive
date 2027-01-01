# Pfaffenwaldring 10/2 — racing-workshop exterior

Standalone model of the workshop of the two Formula Student teams, OSM way [531089941](https://www.openstreetmap.org/way/531089941), LGL LoD2 `DEBW_522JR00002E`. The standalone asset was originally approved outside the old map; the expanded 64-tile east map now contains the exact LoD2 replacement. See Activation below for the game registry, collision and terrain changes; the historical photo fits are not newly surveyed.

## Geometry and evidence

- Game-space origin `(290, 10.515, -639)` (X east, Z south, height origin 450 m NHN); rotation 0°. Exactly the eight supplied game-coordinate vertices in `scripts/site.mjs`, area 371.24585 m², long dimension 35.23 m; source LoD2 has a simplified six-vertex plan ring shifted slightly relative to the OSM-like outline. OSM API verified way version 4, address Pfaffenwaldring 10/2 and university-building tag; UTM32N transformation agrees with all eight supplied rounded coordinates within 0.00682 m. The official May 24, 2026 DOP20 shows that the supplied eight-point outline aligns closely with the photographed roof edges. OSM/contributor attribution where applicable: © OpenStreetMap contributors, ODbL 1.0; source way address/identity only, no OSM data download committed.
- LGL ground base 460.515 m NHN, measured building height 8.703 m, crest 469.218 m NHN. LoD2 roof is three **sloping proxy** faces, not a survey of the flat roof plates. Real photographs show partial two storeys and flat roofs. Source proxy eaves/shoulders are east 464.041–464.043 m NHN (3.527 m above base), west 466.419/466.431 m (5.910 m average relative), main notch 467.510/467.511 m (6.996 m relative), crest 469.218 m. The 1.086 m west-to-notch proxy difference is **not** a real flat-roof step: R3/R4 show a single high roof. P5 near-front view gives approximate high/low heights 269/160 px (1.681×); at 3.527 m low, high is 5.93 m, matching the west eave 5.910 m. Round 1 uses continuous high 466.425 m NHN (5.910 m relative) behind and in front of the notch, keeps low 464.042 m and crest 469.218 m (8.703 m relative). This photo-first visible form replaces the former 6.996 m main plate and lower west annex. Exact surveyed plate/chimney elevations are unverified. Foundation extends to local Y -1.05, below the independently checked DGM1 surface.
- LGL DOP20 shows greener/mottled roof on west half, brown/grey east half; represented by different vertex tints on the same shared painted material, not an aerial image texture. No source photo or downloaded texture embedded. Photo-informed horizontal corrugated sheet: new reusable 256px `metal_corrugated_sharp` in the same shared kit, with 14 coarse ribs per 2 m (142.9 mm, previous 125 mm) and brighter silver/dark trough waveform; 90° rotated UV; original shared texture unchanged. `metal_polished` uses the existing 256px neutral frame map with higher metalness and low roughness for a round steel pipe. Anthracite frame, 10 north apertures, single continuous upper ribbon with narrow opening wings and pale panels, unchanged grating-ramp and roof rail; the chimney has 2.793 m exposed design height above the corrected roof (previous 1.707 m) while retaining the source crest. Recessed west notch balcony retained. Existing `glass` samples a narrow un-striped neutral UV strip for clear-looking reflection, with shared night emission; no invented interiors or unseen south windows.
- Surroundings separately generated with distinct logical components: parody banner, pale container, generic blue parked van with fictional checker pattern, green and purple original beach flags, blue two-post wayfinding panel (address only, no institution logo), bicycle rack and generic bicycles, mesh fence. Their dimensions and placements are photo-informed; not a surveying or parking inventory. The standalone `colliders.json` states per-component local plan rings, including the actual balcony slab (its underside can be below 2.5 m relative to terrain) and entry ramp. The standalone projection proposal is retained as audit evidence; the activated runtime uses separate height-aware ramp/slab colliders and verified access-lane clearance (see Activation below).

### Photo orientation and calibration
 
| Source | Inferred view | Observation and uncertainty |
|---|---|---|
| R1, supplied privately | E/NE toward east low gable — compass **unverified** | Banner on low short face; pale container and blue van on right, wooded surroundings. Filename said west, but source west mass is higher and the DOP northern access/official frontage support east. Tree shadows do not uniquely fix camera direction. |
| R2, supplied privately | NE toward east/north low corner — exact azimuth **unverified** | Same banner cut off on left, lower glazed door and metal grating/ramp along adjoining long face; primary frontage photo and north access match. |
| R3, supplied privately | NW toward north/west projecting two-storey corner — exact azimuth **unverified** | Upper band left, bright return right, inward plan step and balcony beyond. West return lighting consistent with westward sun but date/time unavailable. |
| R4, supplied privately | N/NW toward western notch — exact azimuth **unverified** | Same flags, sign, bikes, visible recess and raised balcony, north access roadway and notch support interpretation. |
| P5, project authority 2016–17 exterior winter photograph | North frontage, high west on image right; exact camera/azimuth **unverified** | Lower openings extend over length; low east rail left, upper band alternating light panels and dark glass right; historical photo predates current props. |

Private R1–R4 photographs are **viewing only**, no photo or private permalink in the repository or PR. Four poses were fitted by the existing `tools/building-kit/kit.mjs photos` solver, grey first and then color, using marked building landmarks. These are fitted estimates, not measured geotags. R4 is an approximate viewer pose only, not a successful fit; day photos have no authentic night comparison. Viewer uses synthetic paving/grass colors on the real terrain patch, no surrounding tree/building recreation, thus background appearance and shadow comparisons are approximate.

### Public source references (viewing only where photo rights are unclear)

- [Vermögen und Bau Baden-Württemberg — official project](https://www.vermoegenundbau-bw.de/stuttgart-neubau-fuer-rennteam-und-greenteam), construction 2016–17, partially two-storey reclaimed timber system, wave-metal envelope; [direct winter exterior image](https://www.vermoegenundbau-bw.de/fileadmin/user_upload/Vermoegen_und_Bau/Projekte/Universitaetsbauamt_Stuttgart_und_Hohenheim/Stuttgart_-_Neubau_fuer_Rennteam_und_Greenteam/Uni_Stuttgart_Renn_Greenteam_Presenter.jpg). The frontage photograph provides actual opening rhythm. Copyright not cleared; no photograph committed.
- [INFO BAU 2018, p.39](https://fm.baden-wuerttemberg.de/fileadmin/redaktion/m-fm/intern/Publikationen/info_bau_2018_-_Internet.pdf#page=39): primary project description and images, NF 435 m². Source shell described as original 30×10 m system with extension, consistent with longer current outline.
- [University Institute for Automotive Engineering building/contact](https://www.ifs.uni-stuttgart.de/en/institute/team/Rennteam-Uni-Stuttgart-e.V./) and [Team building description](https://rennteam-stuttgart.de/ueber-uns/): address and shared workshop use; not a facade photograph.
- [LGL LoD2](https://opengeodata.lgl-bw.de/data/lod2/LoD2_32_507_5398_2_bw.zip), exact SHA-256 `de63b8192ae01a560e2442213dbd08e4bb6373e4377ce791578c0e13d6ba73f5`; extracted 13 source surfaces only, in local coordinates.
- [LGL DGM1](https://opengeodata.lgl-bw.de/data/dgm/dgm1_32_507_5398_2_bw.zip), SHA-256 `115cffc65cc685144b9453635c217a14224a08e5e85f025010212c208903ad22`; 5,525 source samples, 1 m spacing, copied as local cropped relative millimetres. Original DGM1 date 2023; future runtime grid may differ.
- [LGL DOP20 RGB](https://opengeodata.lgl-bw.de/data/dop20/dop20rgb_32_507_5398_2_bw.zip), SHA-256 `b7645f813b0f8d02d9c7d739a14e68f566529440547faa92d3107351942dec6b`, member `dop20rgb_32_508_5399_1_bw_2026.tif`, image flight 2026-05-24, 20 cm per pixel, inspected for roof colour, footprint, access and nearby trees. Not packaged as texture.

LGL Baden-Württemberg (2026), data licence Germany – attribution – version 2.0 ([dl-de/by-2-0](https://www.govdata.de/dl-de/by-2-0)), modified/cropped and reprojected to local axes. Source ZIP checksums match the parent campus-manifest inputs. `source/` contains only the licensed local LoD2 and DGM excerpts; offline `extract-source.py` reproduces/verifies their data with the original archives. No private photographs or original logos.

## Historical pre-activation Round 1 of 2 — nine photo corrections

The owner selected **RENNDREAM** (purple) and **GREENDREAM** (green). `chosen` in `scripts/marks.mjs` is the single source for the name, original symbol selection, and colour of each identity (one row each). Historical draft names are retained only as prior design options, not rendered. The current filled geometric capitals are original, heavy, oblique and widened to fit each cloth; the simple solid lap-gate/leaf symbols are not traces of the actual team logos. Trademark clearance of the invented names is **not checked**.

| Coordinator point | Round 1 implementation / measured result |
|---|---|
| 1. West notch continuous roof | Source west eaves 466.419/466.431 m, main notch 467.510/467.511 m; former flat proxy gap 1.086 m. P5 high/low image height 269/160 px implies approximately 5.93 m high at 3.527 m low. Both west portions now share 466.425 m / 5.910 m relative; no separate west step or roof overdraw. P5 perspective/occlusion makes precise measurement uncertain. |
| 2. Upper ribbon | One 15.520 m dark perimeter, height 1.358 m (local Y 3.562–4.920), five alternating infill/main pane/narrow wing modules, 0.990 m metal strip above. P5 visible ribbon ~63 px and strip ~45 px; clear-looking reflective glass, not a transparent interior model. |
| 3. Ten north openings | Exact east-to-west D-W-W-D-W-W-D-W-W-D; common Y 2.909822 lintel, all 1.78 m wide. Centres 307.162, 303.813, 300.464, 297.115, 293.774, 290.866, 287.958, 285.049, 282.141, 279.233 m world X; four east and six main openings; consecutive X spacing 2.908–3.350 m across the measured setback. Fitted P5 horizontal center RMS improved from 41.91 to 10.20 px. First door and ramp remain in the previous collider position. Lower sills follow local DGM; true door/window height survey not checked. |
| 4. Low-part length | DOP20 licensed annotated crop: roof seam about x=528.5 px; west and east south corners around 331.5 and 683.5 px (35.0 m). Converted seam X≈292.93 m, rounded 292.9. Low projected length 15.67 m / entire 35.23 m =44.5%; relative to P5 exposed main frontage 31.25 m =50.1%. P5 low width ~650 of 1321 px =49.2%; previous split X294.58 gave 13.99 m, 44.8% of exposed frontage. Aerial seam and perspective are approximate, not surveyed. |
| 5. Sheet metal | Coarser 14 ribs / 2 m vs prior 16; sharper high-contrast procedural shared 256 px sheet (new map 3,418 B, original map SHA unchanged). No per-building texture or new material above 256px. |
| 6. Chimney | Round pipe 0.31 m diameter, 24 near/8 far radial segments, polished shared material (metalness .82/roughness .13), crest unchanged. Above corrected roof 2.793 m vs 1.707 m, R3 fitted tip shifted from (546.38, -78.41) to (496.38, 35.00) px for source (496, 35) px; resulting local pipe center X=-9.32, Z=-1.36 m. Exact surveyed position not checked. |
| 7. East banner + left door | Actual 40% of east face, right-aligned 0.52 m from edge, shallow folded white cloth near / flat far, fictitious purple solid logo; unlit dark left door 0.85 m wide, placed immediately 0.30 m left of the banner; R1 fitted upper-right door edge moved from x=-33.47 to x=192.74 px (photo x=181 px). |
| 8. Flags & lettering | Wide 1.35 m curved feather silhouettes, ~3.48 m cloth height; solid slanted capitals and symbols, two flags overlap/overhang sign as reference. No logo from a source photo. |
| 9. Names | Final owner-approved RENNDREAM in purple and GREENDREAM in green, single `chosen` config. |

### Camera-calibrated round

The unchanged kit limits are RMS ≤12 px, maximum ≤20 px and camera eye clearance 0.8–3 m. The historical fitting was carried out using the then-current standalone GLBs in a separate kit checkout and pinned source LoD2/DGM stand-in (the game map at that time did not reach this site). No private photo or substitute production map fixture is committed. The four accepted camera poses are reproduced in the standalone viewer.

| Photo | Mark count | Final RMS / max (px) | Eye clearance (m) | Status |
|---|---:|---:|---:|---|
| P5 | 5 | 2.09 / 3.35 | 1.4 | Accepted |
| R3 | 6 | 5.53 / 10.44 | 2.3 | Accepted |
| R1 | 6 | 9.76 / 13.04 | 0.9 | Accepted |
| R2 | 6 | 10.58 / 16.12 | 1.9 | Accepted |
| R4 | 5 | 12.31 / 18.53 | 6.19 | Rejected: RMS and eye clearance |

R4 trees and flags occlude reliable roof/window controls. A separate rejected diagnostic is retained, not an accepted camera. An earlier R3 occluded landmark was discarded after the solver produced an implausible below-ground pose. The P5 lower lintel has a remaining ~40–45 px (~0.9 m) vertical residual against the historical photograph; the current DGM/physical door clearance and colliders are preserved rather than burying the opening. The R2 low-roof held-out point also disagrees in height (photo 205,222; model 229.84,367.89); its uncertain source features do not justify forced reshaping. R2 far-window held-out top is (photo 677,510; model 662.64,519.04). R3/P5 outline fits use the corrected roof and ribbon, and R3 dark panel ends just above the ribbon under the visible metal strip. Actual camera geotags, neighboring real geometry and terrain at photo date remain unverified.

P5 captures include an additional, expressly labelled **foreground-clipped facade diagnostic**: same camera and model as the full P5 render, viewer-only model clipping plane at local Z=-7.3 m to remove current movable props (ground unchanged) which do not appear in the historic P5 image; not a different asset or a claim that the props are gone. Camera geotags, true night imagery, true interior glass transparency, surveyed tier/door/window and prop placements, trademark clearance, physical hardware performance remain unverified. The runtime map/collider integration was subsequently checked during activation below. No new unsupported rear details; photos remain out of the repository/PR.

## Build and verification

```sh
node experiments/v04-rennteam/scripts/build.mjs
node experiments/v04-rennteam/scripts/build.mjs --check
node --test experiments/v04-rennteam/scripts/model.test.mjs
# optional offline check with exact original LGL archives:
python experiments/v04-rennteam/scripts/extract-source.py LoD2_32_507_5398_2_bw.zip dgm1_32_507_5398_2_bw.zip
# independent model studio (in addition to the activated game model):
npm run dev
# open /experiments/v04-rennteam/viewer/index.html
```

### Historical standalone evidence (before runtime activation)

The approved standalone round had 4,698 near triangles / 4 draws / 308,928 source GLB bytes and 662 far triangles / 4 draws / 55,620 source GLB bytes, no embedded images/textures. Its pre-activation projection collider JSON SHA-256 was `a676666899a671fc57a13820d1296d2d1b9b0ea7a12188d041d890fc6378fe0b`. The then-current 29 tests included a **non-registration** assertion; they and the original source-DGM low projection audit measured 3,434 near / 454 far triangles with zero violations. Those counts and hash describe the earlier standalone delivery, not the current assets.

At that stage the standalone software WebGL viewer supported day/night, exact same near/far camera poses per reference, and a night-emission toggle plus geometry-occluded glass-mask diagnostic. The R2/R3/P5 near/far framebuffer emission on/off comparisons (+1 pixel edge tolerance; RGB threshold 3/255) were historical standalone visualization checks. They were not repeated against the activated game by that same diagnostic, and no genuine night photo or new photo fit is available.

### Current source and runtime delivery (activation revision)

| LOD | Triangles | Model draws | Source GLB bytes | Runtime GLB bytes (unpacked) | Runtime GLB.gz bytes | Embedded images/textures |
|---|---:|---:|---:|---:|---:|---:|
| Near | 5,146 | 4 | 336,708 | 336,708 | 70,759 | 0 / 0 |
| Far | 690 | 2 | 55,468 | 57,728 | 16,982 | 0 / 0 |

Source files are below `experiments/v04-rennteam/glb/`; runtime downloads are below `assets/world/buildings/models/`. The unpacked near delivery is byte-identical to source. The far delivery includes generated night-projection metadata (2,260 additional unpacked bytes); `projectionGeometryMatches` confirms unchanged source geometry. Gzip sizes are model asset transfers, not the total game startup or full-tour download size.

| Artifact | SHA-256 |
|---|---|
| Source near `rennteam.glb` | `96b7ca730f0607910485b707012d2027a0a516e4f1881d8baf6ba60f091ea6ec` |
| Source far `rennteam-far.glb` | `692a915bf0a20a26a1321a4654220645319c8a98c0fecaf506c6660386c88e57` |
| Runtime near `rennteam.glb.gz` | `d0b4383ac0e26cb6a4a9a9404fe1942c5b3f9b51b4d684c4ad519d1f2590ab09` |
| Runtime far `rennteam-far.glb.gz` | `8de6ba2788d5446df8177cc11382d5ecede6f63c716f45bca66be4c820bf009a` |
| Projection-audit `colliders.json` | `141bef1c2dfaa89f63bd18c34f413f1914c7d381a1f5d5ae340063bf32f4bf00` |
| Runtime `glb/game-colliders.json` | `0a3efb2fad168dd05dfd4adb21352dbc9399b285f60d7ce2fd04cd48157028a3` |

Near uses `window_frame`, `metal_corrugated_sharp`, `glass`, `metal_polished`; polished metal aliases the existing frame texture (3 distinct shared textures). Far uses `metal_corrugated_sharp` and `glass` (2 distinct shared textures). All are shared 256×256 px; one corrugated variant is newly delivered to the game, no owned texture or embedded image. Glass panes carry positive alpha for window emission; opaque vertices carry alpha 1.

Current 29/29 deterministic source model tests cover source identity, footprint/tier coverage, deterministic regeneration, valid triangles and normals, exterior-facing step walls, limits and **exact runtime registration and height-aware colliders**, corrugation UV orientation, window-only positive glow, collision parity and adverse regression (removing the actual fence collider fails). The original conservative source-DGM low-triangle projection audit uses whole projected triangle interiors and the proposal collider union, not the height-aware gameplay collider file; tests purposely overcheck triangles possibly within the 0–2.5 m band. Near 3,891 triangles / 176 subdivisions, zero violations, conservative bound 0.399597 m; far 477 / 16, zero violations, bound 0.333581 m. No threshold relaxed.

## Activation on the 64-tile east map

The registered rennteam replacement owns chunk c_2033_21598 and hides only DEBW_522JR00002E, at the original (290, 10.515, -639) placement. It loads after startup, with 90 m desktop / 55 m mobile switch distances. The far model is conservatively declared not collision-safe on its own if the near asset is unavailable at close range. No existing ground map, road, LGL source fixture, accepted shell footprint, tier, aperture centres or roof crest moved.

Separate props use the quantized game terrain sampler rather than the original 1 m DGM source crop. A comparison at the 60 distinct actual prop/outer-ramp sampling locations (outer ramp corners, balcony posts, container/van corners, flags, wayfinding, rack feet/center, bicycle centers, fence posts and mesh) gives game minus source DGM from −0.194480 to +0.045676 m. The largest absolute difference is 0.194480 m at rack foot local X/Z (−14.54, −8.58); the larger absolute ramp outer-corner difference is about 0.176763 m. These are sampled point differences, not maxima over the entire site or a survey accuracy claim. The two ramp top triangles and balcony slab's local 3.30–3.44 m height volume are generated from the same geometry as the meshes; the runtime file has 19 ground outlines (including the individual rack/bicycle shapes), two surface triangles and one height-aware volume. The former full projection collision proposal is retained for the strict low-triangle audit, not used as an invisible full-height ramp/slab block.

Near shell and pane geometry remain in their accepted positions; glass uses a brighter neutral blue-gray reflection proxy, not transparency or an invented interior. Coping ends, rail joints, glyph depth layers, bicycle joins and wheel winding fix kit coplanar/back-face defects. Far now uses two shared draw batches (glass and corrugated opaque), with frame/prop tints compensated for the shared map's mean colour. Both levels keep identical prop placement and major silhouettes; simplified far bike silhouettes and reduced fine detail remain. The far projection receiver is restricted to actual glass, not opaque walls. No owned texture or source photo is embedded.

Original P5/R3/R1/R2 pose-fit numbers above refer to the unmodified approved shell; no new private photo landmarks were supplied. Changes are small presentation/ground-seating changes, not a new fit. R4 remains approximate. Current game verification: local build/license inventory (239 files) and manifest passed; runtime scene audit checked 2,459 road segments (no crossing), 1,200 reachable near samples (zero exceeding the 0.40 m limit, zero reverse-collider violations), and 190 near/far support samples (no gap, minimum foundation depth 1.71 m). The exact game acceptance near/far desktop and mobile software WebGL tests passed with stable changed pixels 177,711/2,134 (desktop near/far) and 148,138/2,555 (mobile near/far), no wrong LOD/fallback draws. Both endpoints passed the existing draw/triangle/texture budgets. Current delivered night near/far projection passed (north brightness 6.59/6.62, 0.34% difference; 8×8 pattern 4.4%, transport 0.4%, unsupported cells 0/0; E/S/W dark). This is a delivered-mesh numeric projection check, not a rerun of the historic standalone framebuffer-mask test. The kit renderer-only verification had 41 pass/0 fail/1 accepted/3 not checked; full kit check had one local 30 s screenshot timeout (actual game screenshots succeeded). Source-photo refit, fully closed surfaces, real GPU/device FPS, Windows/Edge and field measurements remain not checked. No measured full-tour transfer or physical-device performance is claimed.
