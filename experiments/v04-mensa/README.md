# Mensa Vaihingen, built by hand from reusable parts

Pfaffenwaldring 45, LoD2 `DEBW_5221000Qycz`. The building is assembled in `src/mensa.js` from small parts in `src/parts/`. All sizes come from `data/mensa.json`, where each value is marked `confirmed` or `estimated` with its source. Mesh builder, GLB writer and materials are the ones from `../v04-generator`; there is no new texture. The game takes the packed models and the colliders from here (`scripts/buildings/build-buildings.mjs`).

| | Triangles | Draw calls | File |
|---|---|---|---|
| Near | 25,688 of 30,000 | 6 of 8 | `glb/mensa.glb` |
| Far | 1,488 of 1,500 | 2 of 2 | `glb/mensa-far.glb` |

`glb/mensa.json` holds the world position, the collision outlines (columns and prisms with a lower and upper height), `ground` (the part of them that a car can touch, used by the game) and `opening`: the free road space under the building, 4.79 m clear above the highest point of the road (estimated, about ±0.15 m).

## Commands

```sh
node experiments/v04-mensa/scripts/build.mjs            # write the models
node experiments/v04-mensa/scripts/build.mjs --check    # build again and compare byte for byte
node --test experiments/v04-mensa/test/*.test.mjs
```

Reference photos were only looked at and are not in the repository.

## Using a part

```js
import { MeshCollector } from '../v04-generator/src/mesh-builder.js';
import { makeFrame, paint, sideFrame } from './src/frame.js';
import { ribbonWindow } from './src/parts/index.js';

const mesh = new MeshCollector(), building = makeFrame(0, 0, 0.07); // origin x, z and angle in radians
const south = sideFrame(building, 'S', 0, 20);                      // wall frame, left end seen from outside
ribbonWindow(mesh, south, { line: [[0, 0], [12, 0]], sill: 0.9, head: 2.3, module: 1.2, glass: paint('glass', '#737f84'), frame: paint('window_frame'), panel: paint('concrete_precast') });
const model = mesh.finalize();
```

In a frame, `u` runs along the wall, `d` outwards and `y` up. A generator wall edge has the same form. Lengths are metres, angles are radians. `paint(material, hex, glow)` picks a shared material and a tint; for glass, `glow` is the brightness at night.

## Parts

"Could use" is a proposal from the shape of the building, not a checked plan.

| Part | Main parameters | Limits | Could use |
|---|---|---|---|
| `columnRow` | `at` (list of positions, any spacing; `along(start, pitch, count)` makes an even one), `d`, `size`, `section` square or round, `sides`, `y0` number or function of u, `y1` | upright only; returns colliders | Internationales Zentrum, HdM main building, any building on columns |
| `slabEdge` | `u0 u1 d0 d1`, `top`, `thickness` (0.18), `edge` = `{kind: 'railing' or 'upstand', height, …}` | rectangle, level | terraces and balconies, lecture halls |
| `railing` | `u0 u1 d`, `y0 y1` (may slope), `height`, `posts`, `rails` | straight run | everywhere |
| `projectingBand` | `line` (points u, d), `depth`, `top` and `thickness` as one number or one per point | needs clean bends; very sharp ones give long corners | NWZ I, Internationales Zentrum |
| `ribbonWindow` | `line`, `sill` and `head` as one number or one per point, `module`, `mullion`, `closed(index)` | head not below sill; both may meet in a point; surface only, build the wall behind it | NWZ I, Internationales Zentrum, HdM |
| `concreteWall` | `length`, `y0 y1`, `thick`, `jointsU`, `jointsY`, `joint` | flat, no openings; joints are 6 mm strips | NWZ I, lecture halls |
| `bandWall` | `length`, `y0 y1`, `openings` (`u0 u1 y0 y1 panes`), `reveal` | straight wall, openings must not overlap | institute buildings |
| `glassGrid` | `length`, `bays`, `levels`, `column`, `beamHeight`, `depth`, `ends`, `fill(bay, level)` = glass, wall, open or none, `panes` | equal bays, straight wall; put `recess` behind open bays | HdM main building, glass halls |
| `recess` | `u0 u1 d0 d1 y0 y1`, `closed` sides | box shape; only the inside faces | loggias and entrances |
| `rooflightField` | `cell`, `steps` (height per cell), `base`, `step`, `post`, `fascia` | square grid, equal step height | only this building so far |
| `sawtoothRoof` | `pitch`, `teeth` (1 or 0 each), `depth`, `rise`, `up`, `flat`, `down`, `glassAt`, `panes` | `up + flat + down` must fit into `pitch`; straight ends | workshops and labs with north light |
| `zigzagTruss` | `u0 u1`, `bays`, `y0 y1`, `chord`, `web`, `width`, `bottomChord` | straight, equal bays | halls with visible girders |
| `roadBridge` | `u0 u1 d0 d1`, `soffit`, `top`, `road`, `roadY`, `pitch`, `size`, `minClear` (4.5) | refuses columns on the road and a low clear height; straight road | footbridges and passages |
| `outsideStair` | `u0 y0` to `u1 y1`, `d0 d1`, `kind` steel or concrete, `riser`, `railHeight`, `sideWall` | one straight flight, at most 50° | HdM, NWZ I escape stairs with few storeys |
| `chimney` | `u d`, `size`, `y0 y1`, `footTop`, `footGrow` | rectangular, no taper; returns its collider | heating plant |
| `finRow` | `u0`, `count`, `pitch`, `width`, `thick`, `turn` | upright fins | sun-shaded facades |
| `blockScreen` | `u0 u1 y0 y1`, `module`, `bar`, `depth` | square holes; about 12 triangles per bar | garden walls |

`projectingBand`, `ribbonWindow`, `concreteWall` and round columns are not used by the Mensa. They were written for the next buildings, are covered by the tests, and have not been compared with a photo yet.

## Known gaps

- **Plain because no photo shows it:** kitchen east wall, hall north wall below the dining level. The west and south sides of the road span repeat the bays seen on the north face.
- **Estimated:** kitchen ground floor and lowest windows, span underside, column size beside the road (0.3 m), terrace heights, all stairs, block wall, colours.
- **East terrace:** the laser heights (DOM1) show that its edge really stands about 4 m above the garden. It goes on at two places. The footbridge at the south-east corner is confirmed. Its solid bank fills in up to where the campus terrain (DGM1, smoother than the real edge) reaches 4.2 m. The deck at the north-east corner is confirmed too, but ends at the neighbouring LoD2 pavilion, which covers its further course. Posts below the north edge, railings and the bollards at the plaza are estimated. The game drives on the terrain only, so the footbridge is closed to cars.
- **Simplified:** cafeteria teeth are straight at the hall end (hipped in reality), glass is not see-through, the block wall has fewer corners. Pergola plants, sun blinds, lamps, shop signs and the seats inside are left out.

Data: LGL, www.lgl-bw.de, dl-de/by-2-0 (LoD2, DOM1, DOP20, changed). © OpenStreetMap contributors (ODbL).
