# HdM — Nobelstraße 10 (main building and long east wing)

Independently authored exterior model registered in the game; not an architectural survey. The scope is exactly `DEBW_5221000Qc2p` (Nobelstraße 10) and `DEBW_5221000QulG` (Nobelstraße) in the committed LGL source. **N8** `DEBW_522pp00005r`, **N10a/Würfel** `DEBW_522uJ000015`, and `DEBW_5221000Qwnz` are excluded. The standard building registry replaces only the two stated bodies, with generated car-height colliders; no HdM name lettering or logo, original photo, artwork or new texture is embedded or redistributed.

## Reproduce

```sh
node experiments/v04-hdm/scripts/build.mjs --grey
node experiments/v04-hdm/scripts/build.mjs
node experiments/v04-hdm/scripts/build.mjs --check
node --test experiments/v04-hdm/scripts/model.test.mjs
node tools/building-kit/kit.mjs check hdm
```

The optional grey build writes to ignored `output/hdm-grey`. Uses existing shared frame, round-column, polygon/GLB and glass_roof material helpers without modification. Source GLBs outside this experiment are unchanged. The CI regeneration list also includes HDM.

## Source and placement

- Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert). Read directly from `assets/world/campus/chunks/c_2029_21594/buildings.json`: three roof regions of Qc2p and 26 roof regions of QulG. Source Qc2p OBB about 69.1 × 85.3 m and measured height 20.313 m; QulG about 175.6 × 67 m and measured height 23.515 m. Origin `[-580,0,264]`, rotation `-3.868°`; model local coordinates rounded to micrometres. Source bases 4.77 m and 3.59 m; uppermost source roof 27.11 m. The 29 measured roof-cell outlines and per-vertex heights are retained except centimetric redundant vertices and tiny inset joints at their boundaries. The actual flat/slope roof cell approximation is separate from photographed facade detail. We do not claim a survey of internal rooms or supports.
- OSM contributors (ODbL): committed `assets/world/roads.json` contains an unnamed mapped road strip in the north end, with endpoints `[-551.6,175.7]`, `[-551,185.6]` and 2.25 m half-width; the preceding approach extends north from it. LoD2 represents ground-to-roof solids even at this location, while the actual building is visibly raised/recessed. The model elevates the two northern roof cells (136,81) to an estimated soffit at y=13.85, leaving the photographed open arcade and mapped strip unobstructed; DGM is about 8–9 m high there. Column positions are estimated from photo rhythm and inset from the actual roof polygon edges. The road strip is mapped for only approximately 9.9 m under the north end; no inference is made that a longer route legally or physically passes all 176 m of the building. Other lower spaces are visually simplified recessed volumes, not playable interiors.
- [P1 Wikimedia Commons, Ra Boe/Wikipedia, 2019-11-07, CC BY-SA 3.0 DE](https://commons.wikimedia.org/wiki/File:Stuttgart_2019_-HDM_by-RaBoe001.jpg) shows the dark blue round apertures, metal rail and entrance glazing. [P2 Plan7 east/south oblique](https://plan7-architekten.de/wp-content/uploads/2024/01/IMG_20231205_124035-1600x1200.jpg) shows the raised upper silver seam box, individual windows, lower recessed glazing/louvres, slender round columns, steel-grid dark-glass cantilever and red pole. [P3 Plan7 tower close-up](https://plan7-architekten.de/wp-content/uploads/2024/01/IMG_20231205_122806-1600x2133.jpg) confirms rounded translucent gridded roof disc and pale strip with small square openings. [P4 HdM official](https://hdm-stuttgart.de/media/_processed_/b/4/csm_2025-10-07-hauptgebaeude-1_073ab5be3e.webp) confirms the oversailing glazed terminal and nearby separate N8; [P5 Film Commission BW](https://www.film-bw.de/sites/default/files/styles/gallery/public/medien/2887/bilder/Bild-14_kl.jpg?itok=HbDqdW8V) shows the blue porthole wall, flat perforated metal canopy and red accent in the recessed entrance. All five images were directly inspected only as visual references. Exact measured facade dimensions and redistribution permissions for P2–P5 not established; no source photo used in exported model or previews.

## Five recognizable landmarks

1. **Raised silver upper box and open north underpass:** existing source roof regions with projected metallic #bcc3c6 surfaces, grouped dark blue #466d80 windows, upright standing seams and slim round grey columns. Detailed near seams/louvres; simplified far bands and square supports. Lower volumes are recessed; no synthetic road collision.
2. **South cantilever:** oversailing source terminal volume with dark glass and external steel grid near; far keeps dark glass end. A long slim red pole (#b9463e, estimated length/position) is included in both LODs. No logo or sign.
3. **Roof disc and pale tower strip:** rounded translucent shared glass_roof canopy over an estimated 9×6.9 m oval, steel grid below, pale vertical face with small square openings. Its exact position is inferred near measured high roof zones; not surveyed and the roof equipment is not exhaustively reconstructed. Far retains simplified disc, not its individual bars.
4. **Recessed entrance:** estimated representative cobalt-blue #1574b5 wall with three genuine circular apertures backed by glazing, red lower accent, flat steel canopy with perforated fascia and slender columns near; far preserves blue wall/round apertures and canopy without detailed perforations. Entrance location, canopy dimensions, number and radii of openings are visually inferred. The modeled entrance pieces are east of the mapped road strip.
5. **Mass and context:** 29 measured roof regions reconstruct the broad two-body footprint, height, service returns and main wing. Basic window stripes on the main body and simple unadorned unseen rear/west faces avoid guessing individual windows, ground plan details or exact louvre counts. The separate N8, N10a and Qwnz footprints are not modeled.

## Verification

- Near 19,316 triangles / 5 draws / 1,226,716 bytes; far 1,444 triangles / 2 draws / 100,220 bytes. Zero embedded images or textures; shared materials only.
- Kit mesh and world checks: 28 + 8 pass, no waivers. LoD2 best shift 0 m, 43,327 of 43,378 source roof cells (99.9%) covered, mean 0.02 m roof height difference; minimum independent foundation depth 0.932 m (3,422 sampled points).
- Actual GLB ray test across the full width and length of mapped 4.5 m road strip: 779 samples each LOD, 772 hit overhead geometry, **minimum vertical clearance 4.882 m**, no samples blocked below 4.5 m. The original fallback road corridor and near/far models remain clear at car height; the mapped strip is not evidence of public/legal access or actual surveyed clearance.
- Excluded-object roof cell checks sample N8 (2,443), N10a (702), Qwnz (344) each LOD, excluding cells within two metres of target source footprint; no modeled overlap. Separate structures unaffected.
- LF/CRLF scripts, source JSON and kit config produce byte-identical GLBs. Nine Node model tests verify deterministic bytes, strict mesh/world checks, terrain foundations, mapped bridge clearance, excluded structures, terminal glazing/translucent roof and actual circular apertures.
- Exact roof canopy placement, the complete passage and circulation layout, exact facade elevations and window counts, full real-hardware rendering/mobile performance, physical-device performance and inaccessible views remain unverified.

## Game integration

- Registry: 80 m desktop / 40 m mobile switch, deferred GLB fetch, compressed near 242,505 B and far 24,899 B. Only Qc2p and QulG replaced.
- Reproducible 26 outline polygons and 13 support circles via `scripts/build-colliders.mjs`; aligned near/far support centers and pale tower stack. Model and fallback road sampled through production collision queries: 909 clear poses and 900 sweeps per LOD, no blocked poses or contacts.
- The full pinned OpenStreetMap XML was SHA256-verified; furniture regeneration and deterministic check are byte-identical to base (no omissions or moves added).
- Desktop and emulated phone: four visible actual near/far/fallback acceptance tests passed; the geometry and physics checks use independent expected bounds and the mapped route.

- Actual exported vertical shell area-weighted chroma delta 0.000481 (previous 0.038013; maximum 0.020), for the palette correction alone. The subsequent full original pass-through correction shifts three support positions and recesses the lower ground wall, without changing roof coverage.

- Existing 22 m pass-through (full 7 m capsule with both endcaps, not merely mapped 4.5 m strip) remains clear at car height after moving actual supports and recessing the zone 81 lower wall in both models and matching colliders. Conservative actual triangle distance from corridor centerline: near 3.534977 m, far 3.514200 m (radius 3.5 m); near/far minimum sampled overhead clearance 3.856/4.200 m, above 1.7 m car height. Original mapped strip remains 4.882 m minimum. Production three-disc car sweeps in both directions along full route at nine offsets ±2.2 m, including endpoints, no blocked poses or contacts; existing I6 five-passage regression passes without changes.
