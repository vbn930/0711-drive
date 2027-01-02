# Building kit

One tool set for every building model. A new building needs one config file, no copied scripts. It works for Sculta, JavaScript and generator models, because it starts from the finished GLB files.

**A tool report never replaces looking at the full-size pictures.** The kit measures; it cannot tell whether a building looks right. Open every picture at full size before calling a building done.

## Add a building

1. Build the near and far GLB with your own script. The script needs a `--check` option that rebuilds in memory, compares the bytes and writes nothing.
2. Copy the closest file in `buildings/` to `buildings/<id>.json` and change it.
3. `node tools/building-kit/kit.mjs view <id>` to place cameras (turn the view with the mouse, then copy the camera line from the lower right corner), then `check <id>`.
4. Read `output/building-kit/<id>/report.md`, then look at every picture through `pictures.html`.

| Key | Meaning |
| --- | --- |
| `id`, `name`, `kind` | file name, display name, `sculta`, `parts` or `generator` |
| `lod2` | ids of the LoD2 bodies the model replaces |
| `near`, `far`, `position`, `rotationDeg` | GLB files and their place in the game world, as three.js `rotation.y` in degrees |
| `axesDeg` | direction of the building axes for views and photo points, if it differs from `rotationDeg` |
| `build`, `tests`, `needsSculta` | commands as lists of words, `build` without `--check` |
| `views` | own cameras in building axes: `eye`, `look`, `fov`, optional `times`, `neighbours`, `ground`. A standard name such as `west-10` replaces that camera |
| `photos` | per photo: file name, size, at least 4 marked points with a start camera, or a fixed `camera`, or `fromCard` |
| `limits` | only lower than the project limits (near 30,000 triangles, 8 draw calls, 2 MB; far 1,500 and 2) |
| `closed`, `flatNormals`, `ground` | extra checks this model must pass: no open edges, flat faces, foundation below the terrain; `ground` is `{ points, bottom }` or disjoint `{ rings, bottom }` |
| `accepted` | a reason for a wanted difference from LoD2. Nothing else can be accepted |
| `with`, `glow`, `lamps`, `lampFingerprint` | other configured buildings to show, night lights, and the per-LOD glow fingerprint (`areaM2`, `triangles`, `hash`) with a named part and a reason for its light |

## Commands

`node tools/building-kit/kit.mjs` followed by:

- `list`, `view <id>`
- `shots <id|all>`: 10, 30 and 100 m on four sides, above, night, far next to near, then your own views. `--only west` for a part, `--grey` without materials
- `photos <id|all> --photos <folder> --photo-out <folder>`: photo, model and blend side by side. Both folders must lie outside every Git checkout; the kit refuses others
- `verify <id|all>`: triangles, draw calls, size, zero-area triangles, normals, flicker, holes, embedded pictures, place and size against LoD2, rebuild, own tests
- `check <id|all>`: all of it, with a report. Exit code 1 if anything failed

Results are `pass`, `fail`, `accepted` (with the reason) or `not checked`. A check that could not run is listed as not checked, never as passed. The hole check casts 3,000 rays from outside, so it can miss a small hole.

`verify` checks alpha-driven glow on `window_frame`, `metal_panel` and `glass_roof`. The per-LOD fingerprint uses triangle positions rounded to 1 mm, material and vertex alpha. Changes to approved glow, including removing every glowing face, require a new fingerprint. Review the glowing geometry, then run `node tools/building-kit/approve-lamps.mjs <id> --approve --part "..." --reason "..."`. Approval cannot exceed 25% of the model surface or the independent LoD2 wall-and-roof envelope limit. The envelope limits are 10% for ETI’s intermittent window ribbons, 5% for IWZ I’s south-facing blind sections, 18% for IWZ II’s larger window ribbons and 25% by default. Near/far colour compares each side using shell chroma, brightness and window share. Model checks also report opposite coplanar faces inside each far model; existing pairs are declared with place and area in `tools/building-kit/presentation-known.json`, not hidden. Game-scene checks run separately with `npm run tool -- check scene [<id>|all]`.

A building on another branch: `copy <id> <branch or commit>` unpacks that commit into `.copies/` and notes it in `roots.local.json` (both ignored by Git). The copy is fixed: run `copy` again after new commits. Remove the entry once the branch is merged. The same file can name `"sculta": "<path of sculta.exe>"`. The kit waits while `0711-quiet.lock` in the temp folder protects a measurement.

## Refine a building

`node tools/building-kit/kit.mjs refine <id> [--photos <folder>] [--out <folder outside Git>] [--before <model dir or git ref>] [--review <file>]` runs the connected refinement flow and writes `refine.json` and a short `report.md` outside Git. `--review` names a different review file than the default `evidence/<id>.review.json`. `refine queue` prints the order, state, failed round count and next building. ETI and ZVE are listed as photo comparison missing only while their building config has no photos; the line is derived from the configs and clears when photos exist. Round counts live in `output/building-kit/refine-state.json` (ignored by Git; override with `BUILDING_KIT_REFINE_STATE=<file>`). After two failed fix rounds (`failedRounds: 2`) the building state becomes `STOPPED_NEEDS_OWNER`; the queue stops at it instead of silently continuing, and a third round exits 1. The owner resets it by setting `failedRounds: 0` and `state: "PENDING"` (or removing the building entry) in that state file. A `COMPLETE` run resets `failedRounds` to 0.

Steps and who does what:

1. **Evidence** (`tools/building-kit/evidence/<id>.json`, public metadata only):
   ```json
   {
     "id": "mensa", "author": "Name", "authorRef": "worker:author-ref",
     "sources": [{
       "id": "sw", "kind": "photo", "file": "z_sw.jpg", "link": "https://...",
       "author": "unknown", "license": "view-only", "date": "unknown",
       "facing": "south-west", "faces": ["south", "west"],
       "sha256": "<64 hex of the private local file>",
       "evidenceClass": "verified_fitted_camera_overlay"
     }],
     "faces": { "north": { "status": "estimated", "note": "..." },
                "west": { "status": "not_found", "searched": "what was searched" } },
     "photos": { "sw": {
       "source": "sw", "width": 1700, "height": 1100,
       "start": { "eye": [-35, 0, 55], "look": [-21.68, 5.96, 28.79], "fov": 57 },
       "fit":   [{ "feature": "corner", "point": [-21.7, 33.7, 2.8], "pixel": [667, 126] }],
       "check": [{ "feature": "roof edge", "face": "south", "point": [-11.79, 14.15, 34.4], "pixel": [1246, 261], "tolerancePx": 20 }]
     } },
     "drawings": [],
     "drawingSearch": { "status": "not_found", "searched": "which drawing archives/pages were searched" },
     "differences": []
   }
   ```
   A photo point is exactly `{ feature, point, pixel }` (plus optional `face` on check points and optional `tolerancePx`). `point` is `[x, y, z]` in building axes, `pixel` is `[u, v]` in the photo. `fit` and `check` are separate lists with at least four fit points; a check point may not reuse a fit point. The building config `buildings/<id>.json` must declare matching `photos` keys (same names as the evidence `photos`); an unconfigured photo is an error. Sources list kind (`photo | plan | section | elevation | orthophoto`), public link, author, licence or `view-only`, date or `unknown`, facing, covered faces, drawing `scale.state`, private file name and SHA-256; Google Maps/Street View hosts (`google.*`, `maps.google.*`, `streetview.google.*`, `g.co`, `goo.gl`, `maps.app.goo.gl`) are rejected. Photos stay outside every Git checkout.
2. **Photo comparison**: fit cameras from `fit` points only, compare the photo/model/blend with the existing limits (`FIT` RMS 12 px, max 20 px, eye 0.8-3 m), then measure the separate `check` points on the model (surface tolerance 0.35 m). A missing photo folder, unconfigured photo, hash mismatch, failed fit or unrun check is never a pass.
3. **Drawing comparison** (`lib/drawings.mjs`, full record comment at its top): record `{ id, kind, view: { origin, u, v }, mirror, scale, anchors, features }`; scale states `printed` (ratio + full `pageMm` + `imagePx`), `bar` or `dimension` (points + metres), or `none` (reference only, must carry no other scale field). Optional scale `enlargement` is drawing pixels per original scan pixel; reading errors are counted in original scan pixels (`readingErrorPx * enlargement`). Scale uncertainty grows with the measured length; short bars or enlargement that make a feature uncertain return `not_checked`. The maximum caller `toleranceM` is **0.25 m** (the largest tolerance used by the existing kit defaults/tests, also used by the annex check); a larger value is always `not_checked`, never pass. Nearly collinear anchors are invalid; competing edges in the search range are ambiguous; an opening/width must be one continuous opening or solid; outline edges must cover the marked extent; rejected alignment names the worst anchors, lists every feature `not_checked` and writes a diagnostic SVG; degenerate triangles are skipped and counted in `modelStats`; an unscaled record without anchors/features is `reference_only`. A configured drawing that fails or is not checked stays in the verdict; no drawing is declared with `drawingSearch: { status: "not_found", searched: "..." }` (or `drawings: { status: "not_found", searched }`) and stays visible in the report. Example drawing record:
   ```json
   { "id": "plan", "kind": "plan", "face": "all", "sourceId": "plan-src",
     "view": { "origin": [0, 0, 0], "u": [1, 0, 0], "v": [0, 0, 1] }, "mirror": false,
     "scale": { "state": "bar", "points": [[0, 0], [1000, 0]], "metres": 10, "enlargement": 1 },
     "anchors": [{ "image": [200, 200], "model": [2, 0, -2] }],
     "features": [{ "id": "east_edge", "kind": "outline_edge", "points": [[1000, 0], [1000, 1000]], "toleranceM": 0.15, "readingErrorPx": 0.5, "searchM": 1 }] }
   ```
4. **Difference list**: generated from check-point and drawing residuals plus agent entries:
   ```json
   { "feature": "wall", "face": "north", "sourceIds": ["sw"], "sizePx": 12.3,
     "sizeM": 0.4, "sizeNote": "why metres are unavailable when sizeM is null",
     "class": "fix | estimated | no_source", "state": "open | fixed | accepted", "reason": "needed when accepted" }
   ```
   Every difference needs `sizePx` or `sizeM` or a nonempty `sizeNote`; `sizeM: null` needs a nonempty `sizeNote`; `fix` needs a source, `accepted` needs a reason. A failing drawing resolves to its source (explicit `sourceId`, a source with the same id, or the only drawing source). **An agent** edits the model for `fix` entries and records decisions for ambiguous evidence.
5. **Model checks and re-comparison**: the existing verify checks run unchanged; with `--before` the same cameras report each check point as improved, stayed or worsened. A worsened or newly failing point fails the run; a bad `--before` error is shown in the report.
6. **Independent review** (`evidence/<id>.review.json` or `--review <file>`):
   ```json
   { "id": "mensa", "reviewer": "Other Person", "reviewerRef": "worker:reviewer-1 or PR #25",
     "verdict": "accepted",
     "sha256": { "near": "<sha>", "far": "<sha>", "evidence": "<sha>" } }
   ```
   The exact fields are `{ id, reviewer, reviewerRef, verdict, sha256: { near, far, evidence } }` where `sha256` is an object with `near`, `far` and `evidence` SHA-256 strings. `verdict` must be explicitly `accepted` (or `approved`); `reviewerRef` is the reviewer's worker, dispatch or PR reference and must differ from the evidence `authorRef`; the reviewer name must differ from the author after normalising case, spaces, punctuation and parenthesised suffixes, including contained names. Any later change to the model files or evidence file makes the review stale. Identity matching is only a guard: **the coordinator still checks the reviewer identity by eye**. **A reviewer other than the author** checks sources, fits, residuals and limits.
7. **Verdicts**: `COMPLETE` (exit 0), `NEEDS_FIX` (exit 1), `INCOMPLETE` (exit 2, listing the exact missing stage). `COMPLETE` is impossible while any stage is `not_checked` (including model checks through the programmatic API); a documented `not_found` drawing is allowed but visible. `queue` chooses the next building. **An agent** does model edits and first-pass photo/drawing checks; **humans or a separate reviewer** decide ambiguous evidence and approve the review.

## Parts

`parts/` holds the building parts of the Mensa and the Internationales Zentrum: band walls, bent bands, glass grids, columns, slab edges, sawtooth roof, rooflights, screens, stair, truss, chimney, road bridge, folded volume. Import them from `parts/index.js`; the drawing frame is in `frame.js`, the GLB writer in `glb-writer.js`. A part used by a second building belongs here, with a test. Changing a part must leave the bytes of every finished building the same: run `verify all`.

Tests: `node --test tools/building-kit/test/*.test.mjs`

A report is **INCOMPLETE** whenever any check is not checked, a difference is accepted rather than passed, or no check actually passed. Missing GLBs are not checked; a failed check is FAIL. A command with no executed checks exits 2; verify can exit 0 with explicitly incomplete optional checks, so inspect the report rather than exit code alone. A partial/aborted run invalidates its old report before browser startup. The visual quality of screenshots is always not checked until humans inspect them. Photo calibration checks camera geometry, not resemblance.

The LoD2 gross-coverage floor (50% before the existing 97% criterion), upward base discrepancy (2 m), and far/near disparity (3 m outer bounds and 1 m horizontal centre) cannot be waived with an accepted reason. Foundation bottom is in model-local Y (plus position.y), and the terrain uses the game mesh's triangular interpolation; missing samples fail. Known scene entries must still fail: a stale entry on a passing or absent check, an unknown building or a stale sample inside a failing check fails. These are geometry sanity checks, not a proof of exact foundation contact.

For an explicitly installed alternative Chromium, set `BUILDING_KIT_CHROMIUM` to the executable path; to use software WebGL set `BUILDING_KIT_SOFTWARE_GL=1`. Default uses Chrome. Software results are not physical-GPU performance evidence.
