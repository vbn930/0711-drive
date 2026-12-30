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

## Parts

`parts/` holds the building parts of the Mensa and the Internationales Zentrum: band walls, bent bands, glass grids, columns, slab edges, sawtooth roof, rooflights, screens, stair, truss, chimney, road bridge, folded volume. Import them from `parts/index.js`; the drawing frame is in `frame.js`, the GLB writer in `glb-writer.js`. A part used by a second building belongs here, with a test. Changing a part must leave the bytes of every finished building the same: run `verify all`.

Tests: `node --test tools/building-kit/test/*.test.mjs`

A report is **INCOMPLETE** whenever any check is not checked, a difference is accepted rather than passed, or no check actually passed. Missing GLBs are not checked; a failed check is FAIL. A command with no executed checks exits 2; verify can exit 0 with explicitly incomplete optional checks, so inspect the report rather than exit code alone. A partial/aborted run invalidates its old report before browser startup. The visual quality of screenshots is always not checked until humans inspect them. Photo calibration checks camera geometry, not resemblance.

The LoD2 gross-coverage floor (50% before the existing 97% criterion), upward base discrepancy (2 m), and far/near disparity (3 m outer bounds and 1 m horizontal centre) cannot be waived with an accepted reason. Foundation bottom is in model-local Y (plus position.y), and the terrain uses the game mesh's triangular interpolation; missing samples fail. Known scene entries must still fail: a stale entry on a passing or absent check, an unknown building or a stale sample inside a failing check fails. These are geometry sanity checks, not a proof of exact foundation contact.

For an explicitly installed alternative Chromium, set `BUILDING_KIT_CHROMIUM` to the executable path; to use software WebGL set `BUILDING_KIT_SOFTWARE_GL=1`. Default uses Chrome. Software results are not physical-GPU performance evidence.
