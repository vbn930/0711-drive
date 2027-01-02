# Evidence-card building generator trial

Imported reusable generator, validator, card loader, LoD2 extraction and pure-JS tests from `v0.4-generator-review` (`61e07a9`). The existing shared mesh collector, GLB writer and palette remain the common path used by other models (e.g. Mensa). No historical GLBs/viewer/photo data imported; the only historical card is the synthetic overhang test.

## Production build
From repository root (Node 24+):
```
node experiments/v04-generator/scripts/make-building.mjs experiments/v04-generator/cards/ifsw-43.json
node experiments/v04-generator/scripts/make-all.mjs
node experiments/v04-generator/scripts/make-all.mjs --check
node --test experiments/v04-generator/test/*.test.mjs
node scripts/buildings/build-buildings.mjs
```
The three trial IDs are `ifsw-43`, `allmandring-10a`, and `luftfahrt-2`. Output GLBs and generated collider descriptions are under `glb/`. Game packing uses the standard registry and shared procedural material library. The source and packed models have no embedded photographs or official logos. `--check` compares exact bytes without writing. `--report /path/outside/repo.json` captures the timed single-card build.

## Evidence contract
Only pitch-derived trials use `evidence.schema = photo-bay-evidence/1`. Every facade has estimated bay pitch and source, not a counted full-wall total. The generator processes each actual LoD2 edge (after geometric simplification), with count `max(1, round(lengthM / bayWidthM))`. The fitted spacing is length/count and is exported per edge to the generated collider JSON. Contextual visible-minimum counts never populate `faces.*.bays`; a trial card with such a manual total fails validation. Unphotographed sides use the plain estimated continuation. A card describes visually inferred materials/colours, not a calibrated or cadastral material survey.

Multipart 10A uses six separately specified LoD2 ground components and approximate flat stepped roof heights; an automatic starter still refuses unknown multipart geometry rather than silently dropping components. The gameplay LoD2 and terrain are decoded with the existing shared index/gradient codecs and actual triangular terrain sampling. Trial shell geometry uses clipped seams, closed foundation/roof surfaces, nonoverlapping geometric panel joints and a two-draw far approximation, retaining the existing near/far/byte limits.

To keep the existing full-tour budget when the HFT replacement is present, explicitly unphotographed elevations use planar framed/glazed continuations rather than detailed reveal/trim geometry. In that initial continuation optimization, the photographed-facing edge-emission tuples and window layout are exactly unchanged (regression compares all 16 visible-facing edges with the unsimplified continuation); the six original surveyed ground components, estimated roof heights, placement, collider shapes, materials and bay pitch are unchanged. Hidden far wall tint is matched to the near material on the estimated continuation. This does not claim that unseen architecture was photographed.

No source photo, crop, or proprietary texture is stored. Original public reference metadata/links and evidence status are in the cards. The generated renders are model-only; approximate camera direction is not an independent fitted photo-camera proof. Unseen elevations, exact construction materials, complete bridge span, precise real window pitch, and original roof form at 10A remain estimated/NC.

## Wall-junction and appearance correction
The wall generator now conforms the edges of its emitted vertical wall
triangles before exact tuple indexing. It looks for a vertex strictly inside
an edge in stored coordinates **and** a genuinely collinear overlapping
adjacent triangle edge, either on the opposite coplanar side or across a
crease. Roof/reveal faces can supply crease evidence; roofs/soffits are not
target wall triangles. Internal triangulation diagonals and nearby recessed or
overlay surfaces are excluded. Subdivision retains existing corners, winding,
materials and linearly interpolated attributes; no tolerance/gate is raised.
A bounded fixed-point check catches residual wall junctions. The same
read-only detector can audit the complete registered near/far inventory:

```
node experiments/v04-generator/scripts/audit-wall-junctions.mjs
```

All generated glass and roof-glass meshes use fixed center texel UV (0.5, 0.5),
following SPORTZ4's 28B solution, with the existing shared reflective material
unchanged. The PWR27 wall target is warm grey #c0b9ad using existing
concrete_precast as an approximate exposed-aggregate visual proxy; the
full-height photographed west-face ribs use #d0c8bc, nominal width 0.15m.
10A's neutral slate-like target is #606069 and the photographed north/east
pale base is clipped into existing wall polygons at the estimated
0.36m ground-relative line; no overlay, changed footprint or added unseen
base. Shared material/texture bytes and all other registered building models
are untouched.

PWR27's public pinned OSM way 519096133 provides the exact connecting bridge
plan (card evidence), but the complete span extends to local z=-49.8775m.
The current accepted plan minimum is -30.65m with 0.6m tolerance, and the
LoD2 outline allows only 1.5m beyond the source footprint minimum -29.25m.
The full span would violate both checks by 18.6275m and 19.1275m respectively,
independent of elevation. The OSM level tags do not establish slab underside,
thickness or supports. Existing small estimated local canopy is retained;
no guessed span or gate changes. A separately scoped bridge model and
independent vertical/clearance evidence are needed.
