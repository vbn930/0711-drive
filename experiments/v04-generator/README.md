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

To keep the existing full-tour budget when the HFT replacement is present, explicitly unphotographed elevations use planar framed/glazed continuations rather than detailed reveal/trim geometry. The photographed-facing near edge tuples and window layout are exactly unchanged (regression checks all 16 visible-facing edges); the six original surveyed ground components, estimated roof heights, placement, collider shapes, materials and bay pitch are unchanged. Hidden far wall tint is matched to the near material on the 10A estimated continuation only. This does not claim that unseen architecture was photographed.

No source photo, crop, or proprietary texture is stored. Original public reference metadata/links and evidence status are in the cards. The generated renders are model-only; approximate camera direction is not an independent fitted photo-camera proof. Unseen elevations, exact construction materials, complete bridge span, precise real window pitch, and original roof form at 10A remain estimated/NC.
