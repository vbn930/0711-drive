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
| `closed`, `flatNormals`, `ground` | extra checks this model must pass: no open edges, flat faces, foundation below the terrain |
| `accepted` | a reason for a wanted difference from LoD2. Nothing else can be accepted |
| `with`, `glow`, `lamps` | other configured buildings to show, and night light |

## Commands

`node tools/building-kit/kit.mjs` followed by:

- `list`, `view <id>`
- `shots <id|all>`: 10, 30 and 100 m on four sides, above, night, far next to near, then your own views. `--only west` for a part, `--grey` without materials
- `photos <id|all> --photos <folder> --photo-out <folder>`: photo, model and blend side by side. Both folders must lie outside every Git checkout; the kit refuses others
- `verify <id|all>`: triangles, draw calls, size, zero-area triangles, normals, flicker, holes, embedded pictures, place and size against LoD2, rebuild, own tests
- `check <id|all>`: all of it, with a report. Exit code 1 if anything failed

Results are `pass`, `fail`, `accepted` (with the reason) or `not checked`. A check that could not run is listed as not checked, never as passed. The hole check casts 3,000 rays from outside, so it can miss a small hole.

A building on another branch: `copy <id> <branch or commit>` unpacks that commit into `.copies/` and notes it in `roots.local.json` (both ignored by Git). The copy is fixed: run `copy` again after new commits. Remove the entry once the branch is merged. The same file can name `"sculta": "<path of sculta.exe>"`. The kit waits while `0711-quiet.lock` in the temp folder protects a measurement.

## Parts

`parts/` holds the building parts of the Mensa and the Internationales Zentrum: band walls, bent bands, glass grids, columns, slab edges, sawtooth roof, rooflights, screens, stair, truss, chimney, road bridge, folded volume. Import them from `parts/index.js`; the drawing frame is in `frame.js`, the GLB writer in `glb-writer.js`. A part used by a second building belongs here, with a test. Changing a part must leave the bytes of every finished building the same: run `verify all`.

Tests: `node --test tools/building-kit/test/*.test.mjs`
