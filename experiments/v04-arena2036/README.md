# ARENA2036 Forschungsfabrik — Pfaffenwaldring 19

An independently authored exterior model integrated into the game, not an architectural survey. Scope is the sole committed LGL building object `DEBW_522JR00002C`; standard game registry and car-height wall collider replace only that body. **No ARENA2036 logo, graphic wordmark, or long-side art lettering.** The east sign field is intentionally blank, and no public reference photo or drawing is embedded or redistributed. All model materials are existing shared project materials; no new textures.

## Reproduce

```sh
node experiments/v04-arena2036/scripts/build.mjs --grey
node experiments/v04-arena2036/scripts/build.mjs
node experiments/v04-arena2036/scripts/build.mjs --check
node --test experiments/v04-arena2036/scripts/model.test.mjs
node tools/building-kit/kit.mjs check arena2036
```

The optional grey build writes to ignored `output/arena2036-grey`. Uses existing shared frame, prism, folded-volume, beam, mesh collector and GLB writer helpers unchanged. Source GLBs outside this experiment are unchanged.

## Geometry evidence and placement

- Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert). Source: `assets/world/campus/chunks/c_2031_21598/buildings.json`, object `DEBW_522JR00002C`, eight wall faces, one flat ground ring and one flat roof ring. LoD2 envelope about 129.5 × 46.4 × 16.15 m, base 7.89 m and top 24.04 m. Origin `[-11,0,-536]`, rotation `-3.868°`, fitted local rectangle x -64.56 to 64.85, z -22.77 to 23.34 m; source deviations from the fitted rectangle are centimetric. West and east recesses at ground are photo-derived estimates, not measured footprints. The main body keeps the source bottom height; the modeled highest roof surfaces remain at 24.04 m plus low roof equipment.
- Published [DBZ architectural article](https://www.dbz.de/artikel/dbz_ARENA2036_Universitaet_Stuttgart-3084219.html): architect HENN, construction April 2015–December 2016, central hall with shed roofs; prismatic aluminum-composite outer skin, recessed eastern lobby below textile sunshades, western delivery incision, upper office-area glazing on north side. The article establishes that the large long-side letter graphics are an artwork, **not included** here. Exact current external facade measurements were not found.
- [P1 DBZ longitudinal section](https://www.dbz.de/imgs/1/2/5/3/2/1/7/AT_3_Schnitt_651_130-bcd4c7ab2fd205f3.jpg) and [P2 DBZ ground plan](https://www.dbz.de/imgs/1/2/5/3/2/1/7/AT_3_Grundriss_632_276-5ac008c4fba6e306.jpg) show the long near-rectangular plan and seven upward shed slopes, each followed by a high flat half-bay. Measured from the small published section relative to the source envelope, positions are approximate: pitch 12.8 m, rise 3.4 m, slope ~28°, the first valley after the west flat end (~21.3 m). Last upper crest flows into the flat east end. The LoD2 roof is only a single flat proxy, so the documented sawtooth valleys intentionally sit below the LoD2 top; no continuous eaves are added.
- [P3 DBZ east entrance](https://www.dbz.de/imgs/1/2/5/3/2/1/7/1230_N64_800_536-87fdc557890f2815.jpg) shows white framed angled textile sails over the upper office glazing, clear lower lobby and sign field. [P4 DBZ south](https://www.dbz.de/imgs/1/2/5/3/2/1/7/1230_N66_800_543-8857611a034695c4.jpg) shows the tall folded aluminum skin and continuous dark mullioned ground ribbon. [P5 DBZ west](https://www.dbz.de/imgs/1/2/5/3/2/1/7/1230_N65_800_547-081af4097a29bb48.jpg) shows the large diagonally incised delivery face. DBZ credits photos to HG Esch/HENN. [P6 Wölz north/east](https://metallbau-woelz.de/media/Referenzen/Stuttgart/arena2036/Arena2036-Stuttgart-Vaihingen-Aluminium-Fenster.jpg) and [P7 Wölz north glazing](https://metallbau-woelz.de/media/Referenzen/Stuttgart/arena2036/arena2036-Schaufenster-Automobilzukunft.jpg) confirm two dark horizontal north ribbons separated by a silver strip and plain upper faceted panels. All seven original links were directly viewed; reference redistribution permissions are not established, so no reference imagery is included. Roof arrays and planted flat roof colour bands are also visible in the committed LGL orthophoto; precise equipment counts or materials not surveyed.

## Five recognizable landmarks

1. **Seven sawtooth shed slopes** (near/far): true roof geometry, 12.8 m pitch, 3.4 m rise, 6.39 m slope run (~28°) per tooth as estimated from the section, high flat crests, genuinely flat east/west ends. Individual roof equipment is not exhaustively reconstructed. Small dark arrays and three simplified planted bands reproduce the aerial colour zones only.
2. **Silver folded aluminium upper hall and west end**: near real closed triangular vertical folded ribs, approximately 0.65 m pitch/depth 0.14 m, alternately tinted silver/slightly darker aluminium faces. Folds follow each roof segment, never bridge the vertical shed drops. No artwork/graphic lettering. Far uses the same silver colour, silhouette, sparse short-west folds and two material draws; exact reflectance/stereo shadows are not surveyed.
3. **East upper textile sails and recessed lobby**: 18 estimated repeated white angled framed textile panels, dark glazing behind genuine gaps, existing white/silver shared material (not a physical PTFE transmission simulation). Lower lobby wall recessed 1.65 m from source east plane, transparent-looking shared glazing and mullions; blank northern sign field, no invented text. Far includes simplified white panels and glazing without individual fine frames.
4. **Long south and north dark glass ribbons**: continuous south ground ribbon, near mullions at ~2.6 m spacing; north two continuous ribbons (lower and upper) separated by silver middle band with plain aluminium end sections. Window heights and mullion intervals visually inferred; no claimed complete sash count. Far retains dark horizontal band placements and colour zones.
5. **West delivery incision**: actual wedge overhang and physically set-back silver delivery face, 1.25 m estimated recess and inclined soffit from 12.25 to 15.9 m in model datum, vertical fine upper ribbing and restrained closed delivery-door seams below, no west windows. It is not a playable/loading passage; actual clearance and gate operation not claimed.

## Verification

- Near 9,036 triangles / 4 material draws / 606,220 bytes. Far 720 triangles / 2 draws / 52,012 bytes. Zero embedded pictures or textures; shared materials only.
- Kit numerical checks: 28 mesh + 8 world passes, zero waivers; best roof position shift (0,0), 23,736 / 23,828 roof cells covered (99.6%), mean roof height difference 0.62 m (documented sawtooth, whereas LoD2 is flat), modeled uppermost point 24.13 m including small rooftop arrays. Far and near bounds differ by at most 0.14 m. Foundation minimum 0.19 m in the kit; denser independent 698 samples give 0.177 m minimum; no threshold weakening.
- Seven Node model tests exercise byte identity, all kit mesh/world checks, actual exported seven-slope ray profiles at three depths per LOD, flat ends, foundation, the continuous southern band and divided northern bands, actual vertical folded faces, 18 sails with physical gaps over glass, recessed lobby/blank sign area, and the windowless west incision.
- Not checked: survey-level roof pitch/height offsets, exact facade panel dimensions/counts and reflective/transmission properties, complete roof installation survey, inaccessible interiors, loading gate operation, legal access, physical-device mobile/actual GPU performance. Exact roof clerestory construction is not reconstructed. Camera-fit comparison with original photographs is not automated; the synthetic previews are for exterior review, not photo reproductions.

## Game integration

- Registry: 90 m desktop / 55 m mobile switch, deferred GLB fetch, compressed near 129,046 B and far 10,921 B. Only the stated LoD2 body is replaced. Single car-height wall outline; near/far alpha and geometry use opaque non-lamp wall frames, textile shades and solar frames. No lower rib protrudes into the open east lobby.
- Independent geometry/lifecycle/pose/real-car collision tests: nine pass, including actual near/far wall probes, original fallback difference, open east/west full vehicle-width approaches. A 34,001-point audit per LOD found zero mismatches; narrow recessed probes are not claimed car-width routes.
- Desktop and emulated phone: four near/far/fallback visible-draw tests pass. Pinned OSM full furniture regeneration and deterministic check are byte-identical to base (no added omissions or moves).
