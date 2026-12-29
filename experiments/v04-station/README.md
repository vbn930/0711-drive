# S-Bahn station Universität and its bus stops (v0.4 pilot)

A standalone test, shown on the comparison page of `../v04-buildings`. The game does not use it yet.
It contains the north plaza, the south exits A and B, the bus stops Universität (both directions) and
Universität (Schleife) 1 to 3, and **a real opening in the game's ground**.

No photo is used as a texture and none is stored here. The models use the shared drawn materials; no texture was added.

## Commands

Run from the repository root with Node 26 and `npm ci` done.

```
npx vite --config experiments/v04-buildings/vite.config.mjs                  # page, then choose "S-Bahn station"
node experiments/v04-station/scripts/build-station.mjs [--check]             # the 13 GLBs; --check compares byte for byte
node experiments/v04-station/scripts/test-opening.mjs                        # cut, driving and placing tests, no browser
node experiments/v04-station/scripts/verify.mjs                              # needs the page; writes verify.json
node experiments/v04-station/scripts/see-through.mjs                         # needs the page; looks for sky showing through the openings
node experiments/v04-station/scripts/screenshots.mjs <folder> [key=value]    # needs the page
```

Address: `http://127.0.0.1:4191/experiments/v04-buildings/viewer/index.html?mode=station&view=photo-se`.
More options: `openings=on|off`, `colliders=on|off` (red fences), `houses=lighter|now`, `profile=desktop|mobile`, and those of the other scenes.
The defaults are what the owner chose: opening cut, lighter houses with lit windows at night, the drawn H and S signs.

## Budgets

| Model | Triangles | Draw calls | File | Limit |
| --- | --- | --- | --- | --- |
| plaza | 15,580 | 8 | 0.86 MB | 30,000 / 8 / 2 MB |
| plaza-far | 1,491 | 2 | 0.09 MB | 1,500 / 2 |
| exit-a | 818 | 7 | 0.04 MB | 3,000 |
| exit-b | 1,122 | 7 | 0.06 MB | 3,000 |
| shelter (2 copies) | 836 | 3 | 0.04 MB | 3,000 |
| shelter-west | 200 | 2 | 0.02 MB | 3,000 |
| stop-post (5), display (2), vitrine, bus-marking (8) | 144, 56, 40, 153 | 2, 3, 2, 1 | under 0.01 MB each | 3,000 |
| barrier, loop-wall, pavement | 1,068, 288, 1,144 | 3, 2, 1 | 0.07, 0.02, 0.08 MB | 3,000 |

Copies are drawn instanced. The whole station adds 51 draw calls near, 31 with the far plaza, to the page's scene (63 without it), shadow pass included, in the view `south-30`. The worst views are under "Integration".
Texture memory: nothing new; the shared set stays at 18.7 MiB. `glass_roof` reuses the glass picture.

## Files

- `lib/layout.mjs`: every position, opening, collision line and ground shape. Models, page and tests all read it.
- `lib/opening.mjs`: cuts convex rings out of a triangle mesh. No dependency.
- `lib/lod2-fix.mjs`: corrected roofs for two LoD2 buildings behind the stops (see below).
- `lib/road-joints.mjs`: fills the wedge that the game's road layer leaves open where two roads meet at a bend.
- `lib/mesh.mjs`, `lib/heights.mjs`: GLB writer and the game's terrain heights in Node.
- `viewer/station.js`, `viewer/views.js`: the layer and the cameras for the page.

## Where the shapes come from

Position and size come from OpenStreetMap and the LGL orthophoto (DOP20). Photos gave shape, colour and heights.
Positions stored with the Mapillary photos are not used as positions of anything built.
One exception in method: the kiosk, parapet, tubes and inner stairs are hidden under the roof in the orthophoto. They were
placed by crossing sight lines from eight panoramas. The cameras were first lined up with the columns, whose places come from the
orthophoto, and the crossing points agree within a few decimetres.
At the plaza OpenStreetMap lies 1.4 m west and 2.75 m north of the orthophoto; the orthophoto was followed.

**From maps:** roof radius 12.95 m, 16 spokes, plaza radius, lift towers, flue, hedge, trench, service stair, ventilation
grating, both exits, noise barrier line and its 4 m height, number of steps (22), stop positions, BUS markings.

**Measured in photos:** roof heights (outer ring 4.35 m, crest 5.5 m, columns 7.05 m; inner rings the same from the south-west and the
east), kiosk with its leaning glass front, parapet, wall with the S, tubes, railings, wall heights of the exits, sign sizes.

**Estimated or assumed:**
- Depth of the plaza, 3.52 m: 22 steps from the map times an assumed 16 cm.
- Lift towers 7.4 m high; their doors and the thin glass canopy.
- The western corners of the kiosk are the eastern ones mirrored; its roof edge is 3.05 m high.
- The outline of the paving under the two stops. The photos show paving there, the exact edge is not visible.
- BUS markings: moved 0.75 to 5 m sideways so that they lie fully on the game's road, which has no bus bays.
- Everything below the plaza floor and behind the exits is only a dark surface.
- Depth of the service stair (2.95 m), and the size of the concrete landing with its two flights. The landing is right beside
  the plaza, so it is included.
- Place of the two southern shelters along the barrier (trees hide them from above), shelter size, panes and bench of the
  western shelter.
- Loop position 2 was moved 0.9 m off the game's road, which is wider there than in reality.
- Which lamps, notice cases, displays and signs glow at night, and how bright the lit underside of the roof is.

- Step lines of the two corrected roofs, read from a 1 m grid and the orthophoto. One terrace is 14.05 instead of the measured 14.3,
  so that the facade picture ends on its white band.

**Left out on purpose:** adverts and shop names, display and timetable text, campus sign boards (another task), a small
octagonal pavilion near loop position 1 (seen from above only), and bicycles.
The only written words are "Universität" (seen on the shelter), "BUS", "H" and "S".

**Trademark point:** the green S and the H are simple drawings made with the font that comes with three.js, not copies of a
logo file. The S-Bahn sign is still a protected mark. This has to be decided before publication.

## The tent behind the west stop

The brown, tent-like surface was no part of the shelter. The official LoD2 data draws flat, stepped roofs as one large ramp, and
the game drapes the orthophoto over it. The game shows the same.

| LoD2 id | Tile | What was wrong | Now |
| --- | --- | --- | --- |
| `DEBW_5221000QfQm` (Pfaffenwaldring 55) | `c_2030_21596` | Surface 42: a 53 m wide ramp from 9.4 to 17.0 m; the tower's southern front 8 m too far south | Flat terraces at 9.8, 14.05 and 17.1 m, roof box, front moved back |
| `DEBW_5221000Qxpc` (Pfaffenwaldring 53) | `c_2031_21596` | Surfaces 15 and 52: steep tilted planes over the lecture halls | One slightly tilted hall roof and four lower flat ones |

Heights are world heights (NHN − 450 m) from the LGL surface model DOM1. **Do not hide these ids in the game**: the first one
contains the 53 to 56 m tower. Replace the surfaces with `fixLod2`. Other LoD2 roofs near the station have the same fault to a smaller
degree (seen: `DEBW_5221000Qyf4`, `DEBW_5221000QyG2`, `DEBW_5221000QyCg`, `DEBW_5221000Qyxs`); they were not changed.

## The opening

The game's terrain has no pit here. `cutOpenings` splits the ground triangles exactly on the ring lines and removes the inside.

| | Result |
| --- | --- |
| Openings | plaza, plaza trench, service stair, exit A, exit B: 787.21 m² together |
| Tiles | two: the plaza centre is 1.85 m west of the border between `c_2030_21596` and `c_2031_21596` |
| Ground left inside | none at detail steps 1 and 4; removed area equals ring area; new edge points lie on the old ground |
| Road meshes | not touched by any opening |
| Cost | 382 triangles split, about 20 to 40 ms once for both tiles at full detail, 4 to 12 ms at the coarse step |
| Driving | 1,040 runs at up to 55 km/h, forwards, backwards and sliding: none got in |
| Same runs without collision lines | 191 of 261 got in |
| Placing a car | 200 searches started inside an opening: no answer inside |
| Trees or houses inside an opening | none |

A car cannot fall: the physics reads the height grid, which stays level across the hole. Without collision lines it would
float across. The grid must therefore stay as it is, and the lines alone must keep cars out.
The far model was checked too: from 360 cameras looking down, at most 3 of 240,000 pixels show sky (`see-through.mjs`).
Stairs have no railing at their head, so an invisible line closes them. The paved northern part of the plaza is solid
and can be driven on. The ground shapes are needed as well: with lines only, 38 of 200 searches put the car into the pit.

### Integration

The game code was not touched. Files and functions to change:

| Game file | What |
| --- | --- |
| `src/world3d/streamer.ts` | `cutOpenings` after both calls of `buildTerrainGeometry` (first build and change of detail step); `fixLod2` on the tile's buildings before `buildChunkBuildingGeometries` |
| `src/main.ts` | `collision.add(COLLIDERS)` and `collision.addFootprints(FOOTPRINTS)` beside the existing calls; `runtime.addLayer(...)` for the station |
| `src/layers/` (new file) | A `ChunkLayer` made from `viewer/station.js`, with the near/far switch and a cut-off at the fog distance |
| `src/layers/propsLayer.ts`, `createPropsLayer` | Leave out the two S-Bahn boxes (OSM 873822141, 873822147), the two "Universität" stops and their colliders (`sbahn:<id>`, `bus:<id>`) |
| `src/layers/roadLayer.ts`, `createRoadLayer` | Fill the joints of two road ends as in `fillJoints`; best for every bend, not only near the station |
| `src/world3d/materials.ts`, `createFacadeMaterialLibrary` | Lighter facades and lit windows (`../v04-buildings/viewer/houses.js`), about 25 lines, and one value for the night light |
| Shared materials | `../v04-buildings/viewer/shared-materials.js` with see-through glass and the night glow by vertex alpha. No light source is added |

**Opening and collision**
1. Store the rings of `OPENINGS` per tile, in tile coordinates. Both plaza tiles carry the plaza ring. The 3 m skirts on the tile border
   run through the plaza and are cut by the same function.
2. The height grid does not change. The car physics keeps reading level ground, so the collision lines alone keep cars out.
3. Collision lines and ground shapes are added once at the start and never streamed, so loading tiles cannot open a gap.
4. The station model must be ready before a cut tile is shown, or the sky appears in the hole. If it fails to load, keep the uncut ground.
5. Cutting takes about 20 to 40 ms for both tiles on this PC. Do it in the preparation step or store the cut mesh.

**Expected cost** (largest of nine views, `profiles` in `verify.json`; station = scene with it minus scene without it)

| Profile | Plaza | Station draw calls | Station triangles | Page scene draw calls | Page scene triangles | Game limit |
| --- | --- | --- | --- | --- | --- | --- |
| Desktop, with shadows | near | 79 | 47,501 | 171 | 390,735 | 200 / 500,000 |
| Desktop, with shadows | far | 67 | 19,651 | 144 | 273,083 | 200 / 500,000 |
| Mobile, no shadows | near | 41 | 23,993 | 95 | 214,604 | 120 / 250,000 |
| Mobile, no shadows | far | 36 | 10,080 | 82 | 174,751 | 120 / 250,000 |

The page scene has no cars and no game props (signs, barriers). In the far rows Informatik and NWZ II are far models too.

**Far model on mobile** (a proposal, not tried on a phone): far plaza from 60 m on, back to near below 50 m; always far on the quality
level "low" and while a fast travel is loading. On desktop the 150 m of the other models is enough.
On mobile the draw calls are the tight limit, not the triangles, and the far plaza saves only about 5 of them: the stops, exits, barrier
and paving make up the rest. If the full game exceeds 120, merge these small models by material or hide the stops beyond about 120 m.

**Roads:** the noise barrier crosses a game path near (−183, −13) for about 1.5 m. The game has no bus bays, so the BUS markings were
moved onto its lane. With real bays they belong back at their mapped places.

Not tested: streaming in and out while driving, phones, the chase camera under the roof (it has no collision with models), parked cars.

## Houses

`houses=lighter` is the default. It changes only the game's facade materials, on this page: half the saturation, slightly lighter, and lit
windows at night by window position. No texture and no draw call is added. In the game this is one shader addition in
`src/world3d/materials.ts` (about 25 lines) and one value for the night light. On this PC the frame time did not change
measurably. Facades without a window picture (plain plaster, brick, metal) get no lit windows.
