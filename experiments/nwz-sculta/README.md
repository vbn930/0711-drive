# NWZ II modelled with Sculta (pilot)

A standalone test: one university building, NWZ II (Pfaffenwaldring 57), written as a
[Sculta](https://github.com/wrong-nebula/sculta) 0.6.0 script. Nothing here is used by the game.

NWZ II was chosen over NWZ I because the open photos cover it best: one CC BY 4.0 photo shows the whole west
facade almost straight on, a second one shows the north end and the roof. No open photo found shows NWZ I as completely.

The model uses the shared materials of the v0.4 pilot and **no photo texture**. The first version had windows cut from a
photo; that texture and its scripts are gone.

| | Detailed `glb/nwz2.glb` | Distant `glb/nwz2-far.glb` | Limits (detailed / distant) |
| --- | --- | --- | --- |
| Triangles | 29,982 | 1,428 | 30,000 / 1,500 |
| Draw calls | 6 | 2 | 8 / 2 |
| File | 1.66 MB | 0.08 MB | 2 MB / no limit |
| Own texture memory | 0 | 0 | no limit |

The materials, build script, checks and comparison page are in `experiments/v04-buildings`; see its README for the commands.

## Coordinates

The script uses metres with x to the east and y to the north *of the tower*, and z as height above 450 m NHN.
The origin is the west facade line. The GLB is Y-up. To place it in the game world: position (−403.33, 0, −102.67),
rotation about Y of −3.868249938728538°.

## What is real and what is assumed

**From LGL data:** footprint, orientation, base height, outlines of the roof levels, low halls, penthouse height,
podium height, stair tower position, roof plan.

**Measured in the photos:** storey heights, 2.385 m window module, columns, balcony section and brackets,
podium and west wing windows, upper penthouse, glasshouse, chimneys, roof gantry, plant box, north end wall with
escape stair and slit windows, vehicle passage, silver ducts.

**Assumed:**
- The east facade repeats the west windows. Only the position of its blank panel comes from a photo.
- The south end mirrors the north end.
- The lower two window rows of the west wing repeat the top row.
- The escape stair recess is 2 m deep.
- The open storey is shown glazed all round, including the south bay.
- Which windows are lit at night, and the shade of each pane, is random with a fixed seed.
- The low halls have no windows, because no open photo shows them.
- The link hall has a flat roof halfway between the two LoD2 slopes; duct routes are approximate.

**Missing:** the main entrance on the plaza side. No open photo shows it, so it was left out rather than invented.

## Where the model differs from LoD2 by more than 0.5 m

The outer wall footprint and base agree within 0.15 m. The balconies reach 1.3 m beyond the walls; LoD2 has none.

| Place | Model | LoD2 | Reason |
| --- | --- | --- | --- |
| Glasshouse ridge / chimneys / gantry | 59.0 / 60.1 / 61.2 m | 56.4 m | Both photos give 58.8–59.4 m for the ridge. LoD2 lays one sloping plane over the glasshouse and has no chimneys. |
| North roof terrace | 46.7 m | 51.2 m | LoD2 extends the penthouse over the open terrace. |
| South link | 14.3 m | 45.4 m | LoD2 makes the tower 9 m too long. The orthophoto and the photo show where it ends. |
| Tower south terrace | 46.7 m | 47.5 m | The parapet is at 47.0 m; LoD2 has one slightly sloping plane. |
| Middle hall | 9.8 m | 11.0 m | LoD2 turns the ducts on the roof into a gable. |
| Link hall | 18.4 m | 19.1 m | Flat roof assumed, see above. |

Heights are above 450 m NHN. The base is at −0.51 m.

## Before this could go into the game

- Switch to the distant version at 300 m or closer. With the game's camera (near plane 0.25 m) the detailed model is clean up to
  300 m, but 2–5 cm offsets start to flicker from 400 m (0.9 % of its pixels). The distant version is clean at all
  tested distances up to 400 m.
- LoD2 building `DEBW_5221000QyPy` has a slab that runs through the north end wall. The game would have to hide it; the v0.4 page does not.
- Colliders still follow the LoD2 tower, which is 9 m too long in the south.

## Sources and licences

Details, links and checksums are in `sources.json`.

- Measured only: Julian Herzog, "V57 Universität Stuttgart", CC BY 4.0.
- Measured only: Julian Herzog, "Pfaffenwaldring 55 57 Universität Stuttgart 2015 01", CC BY 4.0.
- Looked at only: Martin Hahn, Landappbw 97885 1819, CC0.
- Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert). Footprint, heights and terrain.
