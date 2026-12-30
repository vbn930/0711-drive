# Pfaffenwaldring 10/2 — racing-workshop standalone exterior

Standalone model of the workshop of the two Formula Student teams, OSM way [531089941](https://www.openstreetmap.org/way/531089941), LGL LoD2 `DEBW_522JR00002E`. **Not registered, loaded or switched on in the game.** The current campus terrain/manifest is west of this building; expansion, clipping of the new map, runtime LOD thresholds, gameplay collision interpretation and physical-hardware performance remain not checked.

## Geometry and evidence

- Game-space origin `(290, 10.515, -639)` (X east, Z south, height origin 450 m NHN); rotation 0°. Exactly the eight supplied game-coordinate vertices in `scripts/site.mjs`, area 371.24585 m², long dimension 35.23 m; source LoD2 has a simplified six-vertex plan ring shifted slightly relative to the OSM-like outline. OSM API verified way version 4, address Pfaffenwaldring 10/2 and university-building tag; UTM32N transformation agrees with all eight supplied rounded coordinates within 0.00682 m. The official May 24, 2026 DOP20 shows that the supplied eight-point outline aligns closely with the photographed roof edges. OSM/contributor attribution where applicable: © OpenStreetMap contributors, ODbL 1.0; source way address/identity only, no OSM data download committed.
- LGL ground base 460.515 m NHN, measured building height 8.703 m, crest 469.218 m NHN. LoD2 roof is three **sloping proxy** faces, not a survey of the flat roof plates. Real photographs show partial two storeys and flat roofs. Roof elevations **derived from distinct source eaves/shoulder vertices**: east low 464.042 m NHN (3.527 m relative to LoD2 base), west shoulder 466.425 m (5.910 m), west main 467.511 m (6.996 m), chimney top 469.218 m. Exact tier cut positions and chimney placement are photo-informed estimates; the verified source footprint and crest are not replaced with invented dimensions. Foundation extends to local Y -1.05, below the independently checked DGM1 surface.
- LGL DOP20 shows greener/mottled roof on west half, brown/grey east half; represented by different vertex tints on the same shared painted material, not an aerial image texture. No source photo or downloaded texture embedded. Photo-informed horizontal corrugated sheet: existing 256px `metal_corrugated` UV axes rotated 90° for horizontal waves; repeat 125 mm. Anthracite frames, double door, actual geometric grating-ramp sloped to sampled DGM, lower windows, upper alternating dark glazing and silver panels, roof rail, narrow chimney, recessed west-shoulder balcony with visible slab, braces and supports. South upper glazing rhythm not directly confirmed; kept modest and explicitly estimated. No interiors or accessibility certification.
- Surroundings separately generated with distinct logical components: parody banner, pale container, generic blue parked van with fictional checker pattern, green and purple original beach flags, blue two-post wayfinding panel (address only, no institution logo), bicycle rack and generic bicycles, mesh fence. Their dimensions and placements are photo-informed; not a surveying or parking inventory. The standalone `colliders.json` states per-component local plan rings, including the actual balcony slab (its underside can be below 2.5 m relative to terrain) and entry ramp. For eventual integration, treat ramp as a walkable slope and balcony slab as a height-aware surface, not a solid invisible full-height wall; runtime registration and car path clearance are **not checked**.

### Photo orientation (approximate)
 
| Source | Inferred view | Observation and uncertainty |
|---|---|---|
| R1, supplied privately | E/NE toward east low gable — compass **unverified** | Banner on low short face; pale container and blue van on right, wooded surroundings. Filename said west, but source west mass is higher and the DOP northern access/official frontage support east. Tree shadows do not uniquely fix camera direction. |
| R2, supplied privately | NE toward east/north low corner — exact azimuth **unverified** | Same banner cut off on left, lower glazed door and metal grating/ramp along adjoining long face; primary frontage photo and north access match. |
| R3, supplied privately | NW toward north/west projecting two-storey corner — exact azimuth **unverified** | Upper band left, bright return right, inward plan step and balcony beyond. West return lighting consistent with westward sun but date/time unavailable. |
| R4, supplied privately | N/NW toward western notch — exact azimuth **unverified** | Same flags, sign, bikes, visible recess and raised balcony, north access roadway and notch support interpretation. |
| P5, project authority 2016–17 exterior winter photograph | North frontage, high west on image right; exact camera/azimuth **unverified** | Lower openings extend over length; low east rail left, upper band alternating light panels and dark glass right; historical photo predates current props. |

Private R1–R4 photographs are **viewing only**, no photo or private permalink in the repository or PR. Camera poses are approximations, not measured geotags; day photos have no authentic night comparison. Viewer uses synthetic paving/grass colors on the real terrain patch, no surrounding tree/building recreation, thus background appearance and shadow comparisons are approximate.

### Public source references (viewing only where photo rights are unclear)

- [Vermögen und Bau Baden-Württemberg — official project](https://www.vermoegenundbau-bw.de/stuttgart-neubau-fuer-rennteam-und-greenteam), construction 2016–17, partially two-storey reclaimed timber system, wave-metal envelope; [direct winter exterior image](https://www.vermoegenundbau-bw.de/fileadmin/user_upload/Vermoegen_und_Bau/Projekte/Universitaetsbauamt_Stuttgart_und_Hohenheim/Stuttgart_-_Neubau_fuer_Rennteam_und_Greenteam/Uni_Stuttgart_Renn_Greenteam_Presenter.jpg). The frontage photograph provides actual opening rhythm. Copyright not cleared; no photograph committed.
- [INFO BAU 2018, p.39](https://fm.baden-wuerttemberg.de/fileadmin/redaktion/m-fm/intern/Publikationen/info_bau_2018_-_Internet.pdf#page=39): primary project description and images, NF 435 m². Source shell described as original 30×10 m system with extension, consistent with longer current outline.
- [University Institute for Automotive Engineering building/contact](https://www.ifs.uni-stuttgart.de/en/institute/team/Rennteam-Uni-Stuttgart-e.V./) and [Team building description](https://rennteam-stuttgart.de/ueber-uns/): address and shared workshop use; not a facade photograph.
- [LGL LoD2](https://opengeodata.lgl-bw.de/data/lod2/LoD2_32_507_5398_2_bw.zip), exact SHA-256 `de63b8192ae01a560e2442213dbd08e4bb6373e4377ce791578c0e13d6ba73f5`; extracted 13 source surfaces only, in local coordinates.
- [LGL DGM1](https://opengeodata.lgl-bw.de/data/dgm/dgm1_32_507_5398_2_bw.zip), SHA-256 `115cffc65cc685144b9453635c217a14224a08e5e85f025010212c208903ad22`; 5,525 source samples, 1 m spacing, copied as local cropped relative millimetres. Original DGM1 date 2023; future runtime grid may differ.
- [LGL DOP20 RGB](https://opengeodata.lgl-bw.de/data/dop20/dop20rgb_32_507_5398_2_bw.zip), SHA-256 `b7645f813b0f8d02d9c7d739a14e68f566529440547faa92d3107351942dec6b`, member `dop20rgb_32_508_5399_1_bw_2026.tif`, image flight 2026-05-24, 20 cm per pixel, inspected for roof colour, footprint, access and nearby trees. Not packaged as texture.

LGL Baden-Württemberg (2026), data licence Germany – attribution – version 2.0 ([dl-de/by-2-0](https://www.govdata.de/dl-de/by-2-0)), modified/cropped and reprojected to local axes. Source ZIP checksums match the parent campus-manifest inputs. `source/` contains only the licensed local LoD2 and DGM excerpts; offline `extract-source.py` reproduces/verifies their data with the original archives. No private photographs or original logos.

## Original signage proposals

Racing group: RUNDTRUPP (selected, angular lap gate), KURVENTRUPP (switchback), RENNSCHICHT (split pennant).
Electric group: GRÜNTRUPP (selected, leaf-spark), SPARKTRUPP (spark), STROMSTAFFEL (linked diamonds).

The lettering, glyph strokes and six symbols are all original geometry in `marks.mjs`, not derived by tracing the actual logos. Colour/form and placement are inspired by the flags and banner only. Trademark clearance of the invented names is **not checked**; the names are draft placeholders.

## Build and verification

```sh
node experiments/v04-rennteam/scripts/build.mjs
node experiments/v04-rennteam/scripts/build.mjs --check
node --test experiments/v04-rennteam/scripts/model.test.mjs
# optional offline check with exact original LGL archives:
python experiments/v04-rennteam/scripts/extract-source.py LoD2_32_507_5398_2_bw.zip dgm1_32_507_5398_2_bw.zip
# independent model studio, not integrated in game:
npm run dev
# open /experiments/v04-rennteam/viewer/index.html
```

| LOD | Triangles | Model draws | GLB bytes | Embedded images/textures |
|---|---:|---:|---:|---:|
| Near | 4,650 | 3 | 296,396 | 0 / 0 |
| Far | 628 | 3 | 45,032 | 0 / 0 |

Only `window_frame`, `metal_corrugated`, `glass`, each shared 256×256 px. No new texture dependency, no runtime registration. Near and far use identical actual glass material with positive pane alpha for night; every non-window vertex alpha exactly 1 (no glowing walls, signs or metal). The standalone viewer uses the building kit's shared shader/lighting.

18 deterministic local model tests cover source identity, footprint/tier coverage, deterministic regeneration, valid triangles and normals, exterior-facing step walls, limits and map non-registration, corrugation UV orientation, window-only positive glow, collision parity and adverse regression (removing the actual fence collider fails). Conservative full low triangle projection clearance checks actual GLB triangles against union of proposed colliders, using exact DGM1 grid corner extrema; convex hull/subdivision and distance bounds certify entire projected interiors, not only vertices. This intentionally overchecks any triangle that might be within the 0–2.5m band. No test threshold relaxed. Near 3,404 triangles checked with 176 subdivisions, zero violations, conservative bound 0.399597 m; far 458 checked with 16 subdivisions, zero violations, conservative bound 0.333581 m.

The standalone software WebGL viewer supports day/night, exact same near/far camera poses per reference, and a night emission toggle + occluded glass mask diagnostic for actual framebuffer differences. Actual software framebuffer night emission on/off test at R2/R3/P5 near/far shows 49,500/55,196, 94,412/109,104, 62,453/67,467 changed glass pixels respectively, zero pixels changed outside the occluded glass mask (+1 pixel edge tolerance; RGB threshold 3/255) in every case. Genuine night images and exact survey/geotag confirmation are unavailable. Real GPU/device FPS, Windows/Edge, game map extension/collider registration, collision along driveable paths and in-game startup/download deltas **not checked** (nothing switched on).
