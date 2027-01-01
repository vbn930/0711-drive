# Internationales Zentrum

This hand-built 0711 Drive experiment replaces the LoD2 volume for Pfaffenwaldring 60 in its viewer. It includes a level concrete band over the glazed storey, an upper storey whose east edge is turned in plan, two eastern glazed bands, the recessed garden storey and entrance, the north IZ panel, the outdoor stair and a pedestrian truss bridge.

The origin is the northeast LoD2 corner in chunk c_2030_21596. Local u follows the long eastern wall south, local d runs west, and y is measured above 450 m NHN. LGL LoD2 confirms the 62.9 x 27.6 x 10.66 m envelope and the approximate 77-degree bearing. LGL DOM1 laser heights confirm two level roofs, 11.2 and 14.3 m, and the turned east edge of the upper one; the sloping lines in the photos are perspective. Slab heights, the ribbon corner, the garden storey corner and the column come from one camera solution for both photos. Colours, letters, stair and bridge dimensions are estimates. The ground floor extends below the packed DGM1 terrain. Full west and south elevations and the roof surface are kept plain because the references give incomplete coverage.

## Run

```sh
node experiments/v04-iz/scripts/build.mjs
node experiments/v04-iz/scripts/build.mjs --check
npx vite --config experiments/v04-iz/vite.config.mjs
```

Open [the trial viewer](http://127.0.0.1:4197/experiments/v04-iz/viewer/index.html). Use the model toggle to inspect either level of detail and the grey shading toggle to inspect the volumes.

```sh
node experiments/v04-iz/scripts/shots.mjs <output-folder>
node experiments/v04-iz/scripts/compare.mjs <reference-folder> <output-folder-outside-repo>
npx vitest run --config experiments/v04-iz/vitest.config.mjs
```

The comparison takes the architect's 1500 x 1000 east/north photo as `2.jpg` and the AKBW 1200 x 400 east/south photo as `3.jpg`. The two photo point sets are visible corners marked at full resolution. `--grey` renders the current model in clay. Reference photos stay outside Git. [Architect's northeast photo](https://www.dzpa.de/wp-content/uploads/rp-neubau-iz-vaihingen-strassenansicht-2.jpg), [AKBW southeast photo](https://www.akbw.de/fileadmin/objdb/images/1018_p.jpg).

## Reuse and integration

- Used Mensa's `columnRow`, `ribbonWindow`, `outsideStair`, `slabEdge`, `railing` and `zigzagTruss` unchanged, along with its local frames, boxes and beams. Used closed concrete backing volumes behind the ribbon part.
- Added `foldedVolume` in this experiment for a continuous roof and soffit between skewed sections. Mensa's `projectingBand` extrudes a narrow profile and could not close the full roof or cover the varying depth. `roadBridge` assumes a vehicle opening with support columns and was unsuitable for the footbridge.
- The GLBs use shared materials and contain no embedded textures. `glb/iz.json` supplies simple collision outlines in model-local game-aligned coordinates. Add the listed world position when integrating them. Gameplay activation, distance switching and collision hookup remain outside this experiment.
- The far model retains both concrete slabs and the turned upper storey, glass bands, IZ lettering, stair profile and the bridge deck. It drops the individual mullions, columns, rails and truss.

### Game collision integration

The static 2D experiment collision proposal is not sufficient for the stair,
rising terrain and pedestrian bridge. `node experiments/v04-iz/scripts/build-colliders.mjs`
generates `glb/game-colliders.json` from the unchanged near GLB and the actual
DGM1 cell vertices; `--check` compares the generated source without writes.
The lower storey uses its plan outline. The 1,405 selected surface triangles
are clipped in physics to the car-height band relative to actual terrain;
six explicitly bounded solid interior volumes prevent spawning inside walls.
The far GLB omits some column/rail/truss geometry: farCollisionSafe is false.
Use the coherent LoD2 fallback inside the interaction range while near is unavailable.
The bridge and stair extend the interaction bounds. No roof or GLB change is made.
