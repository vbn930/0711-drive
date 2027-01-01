# East Class A B001 — P+R Österfeld, Zusestraße 30

A source-grounded procedural exterior replacement of parking garage LoD2 body `DEBW_5221000QlGh` in chunk `c_2033_21593`. Assets use only two existing shared materials (`concrete`, `metal_corrugated`); no per-building images, external logos, fictional signage or invented roof plant. GLBs are regenerated in memory by the same generator, and delivered by the shared building delivery script.

## Geometry, sources, and confidence

| Detail | Confidence / basis |
|---|---|
| Location, orientation, outline | Confirmed from LGL LoD2 in the pinned east-map chunk (game origin E508000/N5399000, height origin 450 m NHN); local origin (347.20,0,714.73), axis 44.772°. Simplified collinear vertices and source-derived main ~90.7×31m, stepped lower SE wing ~30.7×40.2m, small NE projection. [OSM way 9243212](https://www.openstreetmap.org/way/9243212) version 25 (10 Aug 2025) independently agrees with plan; its NW long side is 91.3m; SE steps ~60.2m +31.0m. OSM identifies building=parking and six levels; exact floor configuration not found. No original OSM file committed. |
| Heights | LoD2 ground -13.53m relative / 436.47m NHN; high proxy roof -2.68 / 447.32m, lower wing -6.31 / 443.69m, NE projection -3.32 / 446.68m. Flat high deck with small roof truss/overrun to measured crest, three externally visible bands, not six invented floors. Internal split decks/ramp elevations not found. |
| Roof | DOP20 in the committed east tile visually confirms dark main roof, long pale central strip (implemented as shallow strip; its material/height estimated), pale lower wing, and small extension. Photos show inclined roof outriggers; repeat spacing and exact section sizes estimated. No invented mechanical plant. |
| Visible façades | SE-facing long façade and short return from 1993 photo: turquoise-like posts and repeated X bracing, pale vertical corrugated panels, recessed/open upper parking-deck bays with horizontal slab/parapet edges and bars. The 1993 near-end photo shows a truss, dark lower fine mesh and vertical panels. Near models use thin geometry for braces/mesh; far simplifies bars/columns and retains large panels, roof step, braces and voids with the same two materials. No surveyed bay count found. NW roadside is deliberately plain, no inferred decorated façade. |
| Ground and vehicle access | Exact game DGM1 mesh sampled; foundation base -14.12 buried. Pinned east-map road data contains a closed parking aisle and two SW access leads into the building. A full LoD2 solid blocked ten source crossing segments; replaced by source-backed SW drive portals, open interior ground level with approximate supports away from the mapped aisle, segmented peripheral wall colliders and consistent near/far geometry. Portal widths, the visible dark mesh backing and wall thickness are gameplay estimates; actual garage entrance/exit direction, barrier hardware, parking bays and interior routing/elevations not found. No inventory or detailed unseen interior asserted. |
| Night | No verified light positions/pattern; no glow in either LOD, no new lighting or material. OSM lit tag does not establish exact fixture layout. |

## Photo references — viewing only unless explicitly licensed

- [Zeitsprung Stuttgart / Österfeld (Haltestelle)](https://zeitsprung-stuttgart.de/einzelansicht-zeitsprung/oesterfeld-02/) (Verein Historisches Vaihingen a.d.F. / Sammlung Rolf Haid; historic view shortly before April 1993 completion per page, comparison Nov 2023 per source investigation). The garage is visible at upper left in historical frame; modern frame vegetation obscures the garage. All photographer rights reserved; no photos in Git.
- [Zeitsprung Stuttgart / Österfeld (Parkhaus)](https://zeitsprung-stuttgart.de/einzelansicht-zeitsprung/oesterfeld-03/) (same collection; opening 1993 and Nov 2023 comparison). Near cropped end, roof truss, pale corrugation, slab/parapet edge and fine lower mesh; modern framing heavily occluded. Viewing only.
- [Karlo, Oesterfeld.jpg](https://commons.wikimedia.org/wiki/File:Oesterfeld.jpg), 14 Apr 2008, public domain, distant station view with garage partially visible. Not a complete façade survey.
- LGL Baden-Württemberg (Datenquelle: LGL, www.lgl-bw.de, [dl-de/by-2-0](https://www.govdata.de/dl-de/by-2-0), Daten verändert), pinned east campus `manifest.json` source checksums: LoD2 geometry, DGM1 terrain, DOP20 orthophoto. © OpenStreetMap contributors, ODbL 1.0, used for road/footprint corroboration only.

### Photo-fit limitations

The historic rail shot cuts off the main long façade at the image edge and only one uncertain return plane supplies candidate landmarks. The 2023 rail photo has no visible garage landmarks; 1993/2023 near-end images are cropped and/or obscured by trees, and 2008 is distant and partly obscured. Four tentative 1993 return-plane points were tried under two corner identities. RMS/max 3.11/3.43px with viewpoint outside the available terrain, and 1.16/1.25px with viewpoint 16.94m below ground. Both rejected: a low pixel residual does not resolve a wrong pose or uncertain corner identification. No independent marked noncoplanar landmarks or geotags were found. The four comparison images are explicitly approximate cameras, not accepted FIT results, and no fit error is claimed for them. Grey first then colour; comparison sources and rendered blends stay outside Git. Background lacks the station/camera terrain outside the map and historical scene, so compare only the building. No source pixels used as textures.

## Verification

```sh
node experiments/v04-east-b001/scripts/build.mjs
node experiments/v04-east-b001/scripts/build.mjs --check
node --test experiments/v04-east-b001/scripts/model.test.mjs
node scripts/buildings/build-buildings.mjs --check
node scripts/scene-checks.mjs east-b001
node tools/building-kit/kit.mjs check east-b001
npm run build
npm test
```

Project budgets unchanged: near ≤30,000 triangles, ≤8 draws, ≤2MB; far ≤1,500 triangles and ≤2 draws. Registered runtime near/far loads after startup, same source and scene placement. Tests require all mesh sanity and source coverage checks, night parity, deterministic source output, actual scene passage, wall/collider and ground contact. A negative-control full outline must fail the road crossing check. Actual physical garage operation, true portal dimensions or interior layout, physical-hardware FPS, exact photo geotags and real night appearance remain not checked. No source photo or image texture is distributed.

| Final geometry | Near | Far |
|---|---:|---:|
| Triangles | 11,528 | 1,500 |
| Draw calls | 2 | 2 |
| Raw GLB bytes | 729,524 | 108,556 |
| Delivered gzip bytes | 128,418 | 22,489 |
| Owned textures | 0 | 0 |

LoD2 overlap and footprint coverage 100% (16,223 grid cells, approximately 4,056 m²); best shift 0m; high model crest -2.70m vs LoD2 -2.68m, near/far box max gap 0.02m. Both LODs have closed components, zero invalid normals/degenerate or duplicate triangles, flicker, sampled back-face holes or far opposite coplanar faces. Near/far shell colour distance 0.017 (limit 0.020). Scene: 10 crossing road segments clear for 2.04m ×1.70m vehicle; 0/3,782 reachable near wall samples or reverse collider samples above 0.40m tolerance; 655 contact samples per LOD with no gaps, min 0.29m burial. These checks cover gameplay geometry, not structural engineering/real vehicle clearance.

### Runtime regression

The existing west-campus unload test formerly ended at `(100,700)`; after the eastern building is registered that position legitimately streams `east-b001: far`. The unchanged exact `{}` assertion was reproduced red before moving its destination to `(-1400,-1100)` in the NW forest tile `c_2026_21600` (zero LoD2 buildings; nearest registered model chunk is 1,081.67m away, beyond the 450m desktop unload radius). The original west model switching/hysteresis and complete unload assertions remain unchanged. The separate `east B001 late fetch, near/far and unmount` browser test checks no initial GLB request, both real delivered model URLs, far→near→far and then complete unmount. It can be run with the existing Playwright production configuration; it is an explicit additional local test outside the existing software CI allowlist, not a change to the CI partition or its time limits.

### X-brace connection correction

Review found that the diagonal members terminated short of the rails/posts in both LODs. Both ends now extend into actual vertical post shells at each braced bay boundary, with depth-staggered crossing members. Far retains seven previously omitted brace-boundary posts and drops three redundant intermediate posts from the unphotographed roadside (long NW indices 4 and 8, SW index 2); all far end posts, continuous horizontal rails, panel rhythm and roof outriggers remain. No road-side diagonal or roof outrigger uses those removed posts. Near triangles unchanged; far 1,468 → 1,500, within the original limit. The regression reads the actual GLB's edge-connected shells, recognises exactly 13 X bays in each LOD, and tests both ends of each beam against a separate narrow, full-height vertical metal post using ray parity. Old GLBs fail 52/52 unsupported cap centres per LOD; corrected GLBs pass 0/52. This is visual model attachment, not a structural engineering analysis. The kit includes two fixed close-up viewpoints for same-camera comparison.

Separate unchanged off-road NE clearance caveat: at local (91,19), world (425.18,664.13), the deck underside is −9.60m and DGM terrain −11.09079m, clearance 1.49079m, below the 1.70m car box; nearest mapped road centreline 8.829m away. Not a mapped drive passage. Terrain, footprint, slab geometry and colliders remain untouched by the brace patch; the ten mapped crossing segments are still tested independently. No claim of clearance throughout the actual garage.
