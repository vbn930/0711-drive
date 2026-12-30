# B190 — ILEK / lightweight-structures tent, Pfaffenwaldring 14

An original, approximate exterior for the game, derived from the exact game-source body `DEBW_5221000R0R4` in chunk `c_2033_21598`. World anchor `[292,0,-520]`, zero rotation. Not a surveyed architectural reconstruction or a structural form-finding simulation.

## Evidence and uncertainty

| Source | What it establishes | Attribution / use |
|---|---|---|
| [Pjt56 NW photo](https://commons.wikimedia.org/wiki/File:UniStuttgart-IL-pjt1.jpg), 2018-03-30, 4256×2832, camera tagged 48.748831, 9.112319; 24 mm EXIF | Dark slate curved silhouette, lobe tips, leaning full-height glass, thin grey mullions, paired struts and ground anchors | Pjt56, CC BY-SA 4.0; visual reference only, no copied pixels in model |
| [Pjt56 E photo](https://commons.wikimedia.org/wiki/File:UniStuttgart-IL-pjt2.jpg), 2018-03-30 EXIF, 4246×3796 | Tapered acrylic eye with bright grid, dark roof, brown entrance frame, multiple external guy cables and anchor. The source appears stitched; no calibrated single-camera projection assumed | Pjt56, CC BY-SA 4.0; visual reference only |
| [University of Stuttgart campus guide](https://www.ub.uni-stuttgart.de/ubs/campus/stationen/vaihingen/nord/info_station_r2.html), [section Fig. 1](https://www.ub.uni-stuttgart.de/ubs/campus/stationen/vaihingen/nord/bild/imagen1.jpg) | Curved cable net, central steel pylon, perimeter supports, insulated single-storey glazing and transparent acrylic eye; confirms a covered connection to the separately built workshop, containing utility/storage areas | University of Stuttgart; undated online guide, drawing unscaled, view-only; no reproduction |
| [ILEK service/tent tour](https://www.ilek.uni-stuttgart.de/institut/service/) | 1966 trial roof 460 m², moved 1968, pylon diameter 42 cm | University of Stuttgart ILEK; online, view-only |
| [Architectural Design, April 1968, printed p.182 (PDF p.61)](https://www.usmodernist.org/ADUK/ADUK-1968-04.pdf#page=61) | Historical trial building about 30 m long, 17 m high; not a current measured exterior survey | Architectural Design, archived issue; view-only |
| [Frei Otto IL17 exhibition catalogue, PDF p.30](https://cdnc.heyzine.com/files/uploaded/v3/91e2cebca57105e068ee7bad49e7f1d0fff19343.pdf#page=30) | 1968 institute stated length 32 m, width 26 m, area 460 m², 17 m mast, 1 high support and 12 perimeter anchors, acrylic eye | Catalogue / IL17, [Frei Otto bibliography](https://www.freiotto.com/Autor.html), view-only |
| [Rathscheck renovation](https://www.rathscheck.de/projekte/ilek-stuttgart/) | 1993 roof renewal in natural dark slate, replacement of old artificial shingles | Rathscheck, view-only |
| [Archiweb additional views](https://www.archiweb.cz/en/b/institut-lehkych-plochych-nosniku-na-technicke-univerzite-ve-stuttgartu) | Qualitative S, N and W visual context | Archiweb, view-only; source photography not copied |
| LGL LoD2/DGM1/DOP20 as pinned in this project's campus delivery | Scalloped body outline, narrow NE connection, approximate tip/eye location from ortho, terrain contact | Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert) |

Confirmed: roof form and slate finish, 17m historical mast reference, 420mm pylon reference, 12 perimeter supports, glazed/slanted wall, acrylic eye facing east, covered workshop link. The game base terrain at roof centre is about 6.6m; source LoD2 roof proxy tops out at 11.57m (5.251m measured height), so the genuine tent roof reaches about 23.6m in the game frame. The kit's standard, per-model LoD2 height difference is accepted with this explicit source rationale; all unchanged hard geometry limits remain in force.

Estimated: exact tip position, roof curvature (smooth concave radial height function, not structural analysis), eave height around 10.1m, glazed foot inset 9%, material shades, eye opening shape/grid, entrance frame dimensions, support spacing and exterior cable anchor placement from photos, 9.6m game-frame connector roof height and opaque finish. The LoD2 NE arm is retained as a simplified enclosed covered connector; its exact contemporary facades/roof details are not found. The adjacent workshop body DEBW_5221000QzqC is not replaced: the connector and its footprint share two source edges (11.528m total), with 0m² plan overlap measured by triangulation. Placement screening still labels the retained contact not checked, rather than certifying an intentional wall junction. No interior, exact entrance hardware, plaque/brand logos, exact glass reflectance, tile size, construction details, precise roof profile or present as-built mast survey claimed.

## Placement, LODs, collision

Both exports have the same silhouette and cover the mapped shape. The 239-point source plan contains the main tent and covered link; radial perimeter samples retain the twelve lobes, and the link uses representative source vertices with slight overlap to avoid a crack. The roof is matte using existing rough `roof_gravel` tinted slate, not a bespoke slate texture. Existing `glass` and `metal_panel` represent glazing and near mullions. No owned/embedded texture and no custom alpha-driven glowing faces. The runtime's shared glass brightness uses a conservative approximate vertex alpha of 0.10 for the facade and 0.035 for the acrylic eye at both LODs; actual ILEK night-light evidence was not found. Near/far delivered night projection is checked. Both LODs use a clipped eye material boundary across fixed polar roof cells to avoid a stair-stepped aperture; the near entry has an estimated brown double frame visible in Pjt56's E photo. The simplified far model uses just two shared materials. No design-specific text/logos.

The generated `glb/game-colliders.json` contains the occupied tent and link; the tent collider lies on the actual leaning glass plane at approximately car height instead of its narrower plinth. The twelve exterior anchor pads and an explicitly clipped low cable band cover accessible parts of supports; the cable collider stops before the high roofward segment. The site terrain sets foundation contact; buried link bottom 5.99m, body bottom 6.05m. No road/passage relocation. At runtime the original body is replaced only once valid assets load; `fetchAfterStart:true` and `farCollisionSafe:false` preserve fallback and avoid blocking startup.

## Camera comparisons

First pass used grey materials, including a seven-landmark NW fit attempt (see `photo-fit-attempt.json`). The kit rejected it: 119.08px RMS, 178.37px maximum against 12/20px; estimated point registrations and camera elevation do not meet the limits. A final solver-only retry on the refined geometry was also rejected (132.4/196.74 px RMS/max); no calibrated fit is claimed. Final NW and E cameras are by-eye approximations with standing clearance; E stitched source is qualitative only. Photo references and comparison composites are outside Git and not included in the public evidence archive. The reference links credit Pjt56, CC BY-SA 4.0. The evidence images themselves are original model renders only. Real trees, foreground furniture and interiors are not the B190 exterior model.

## Reproduce

```sh
node experiments/v04-ilek/scripts/build.mjs
node experiments/v04-ilek/scripts/build.mjs --check
node --test experiments/v04-ilek/scripts/model.test.mjs
node scripts/buildings/build-buildings.mjs --check
node scripts/scene-checks.mjs ilek
node tools/building-kit/kit.mjs check ilek --photos <outside-checkout-ref-folder> --photo-out <outside-checkout-output-folder>
```

Per-draw-call closedness in the kit is not applicable because the watertight envelope spans materials and separate decorative rods overlap at joints. The separate model regression verifies two closed, consistently oriented occupied envelope components across the shared-material seams; the kit's exterior ray-hole, flicker, zero-area and triangle checks are still required.

### Decoded delivery budget follow-up

The B190-only indexing pass shares only identical stored POSITION, TEXCOORD_0, normalized NORMAL and COLOR_0 vertices within each material; it preserves every triangle corner, material, winding, vertex attribute and exact original collision bytes. The deterministic model test expands both indexed and original triangle streams and checks exact equality; the unindexed baseline is hash-pinned to the original PR. No new quantization, simplification, texture, shared helper or limit change.

| LOD | Original decoded delivered GLB | Indexed decoded delivered GLB | Original gzip | Indexed gzip |
|---|---:|---:|---:|---:|
| near | 1,227,668 | 815,252 | 355,583 | 306,337 |
| far (including runtime night projection) | 140,676 | 115,868 | 43,992 | 41,096 |

Decoded savings 437,224 bytes, gzip savings 52,142 bytes. Source far GLB 137,272 -> 112,464 bytes; delivery adds the same 3,404-byte projection data. The rendered triangle/draw counts remain 13,598/3 near, 1,496/2 far.
