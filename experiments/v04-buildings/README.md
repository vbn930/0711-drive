# Shared facade materials and the Informatik building (v0.4 pilot, stage 1)

A standalone test. It shows Informatik (Universitätsstraße 38), the earlier NWZ II pilot and ordinary LoD2 houses with
one shared set of materials. Nothing here is used by the game yet.

**No photograph is used as a texture.** Every texture is drawn by `scripts/build-materials.mjs` from formulas with fixed
seeds. No texture or model file was downloaded. Photos were only looked at and measured; they are listed as links in `sources.json`.

## Commands

Run from the repository root with Node 26 on the PATH and `npm ci` done.

```
npx vite --config experiments/v04-buildings/vite.config.mjs             # comparison page
node experiments/v04-buildings/scripts/build-materials.mjs [--check]    # textures and library.json
node experiments/v04-buildings/scripts/build-models.mjs [--check]       # all four GLBs, needs Sculta 0.6.0
node experiments/v04-buildings/scripts/verify.mjs                       # needs the page running, writes verify.json
node experiments/v04-buildings/scripts/screenshots.mjs <folder> [part of a name]   # needs the page running
```

Page: http://127.0.0.1:4191/experiments/v04-buildings/viewer/index.html

`--check` rebuilds and compares byte for byte. Unpack Sculta 0.6.0 into `.tools/sculta-0.6.0/` (ignored by Git) or point
the `SCULTA` variable at the program; the archive checksum is in `sources.json`. The buttons on the page can also be set
in the address: `mode=row|campus|station`, `time=day|sunset|night`, `lod=near|far`, `ground=aerial|made`, `roof=aerial|made`, `trees=on|off`,
`houses=lighter|now` (lighter is the default). The S-Bahn station is described in `../v04-station/README.md`.

## Budgets

| | Triangles | Draw calls | File | Limit |
| --- | --- | --- | --- | --- |
| `informatik.glb` | 28,742 | 6 | 1.69 MB | 30,000 / 8 / 2 MB |
| `informatik-far.glb` | 308 | 2 | 0.02 MB | 1,500 / 2 |
| `nwz2.glb` | 29,982 | 6 | 1.66 MB | 30,000 / 8 / 2 MB |
| `nwz2-far.glb` | 1,428 | 2 | 0.08 MB | 1,500 / 2 |

Texture memory with mipmaps, uncompressed: the whole shared set takes 18.7 MiB (19.4 % of the 96 MiB mobile total), 17 files,
1.01 MB to download. It is paid once. A building adds no texture of its own. A near model uses 6 of the shared textures
(6.0 MiB), a distant model 3 (4.0 MiB). The small drawn sky for reflections adds 0.7 MB. The page counts bytes from the
texture sizes; it does not read them from the graphics driver.

## Colour table

All building and ground textures have 128 pixels per metre. The GLBs name a material (`extras.sharedMaterial`) and carry
texture coordinates in tiles; the page attaches the material. A model may tint a material with vertex colours.
Colours are sRGB averages of the finished texture.

| Material | Used for | Colour | Tile (m) | Roughness | Metalness | Reflection |
| --- | --- | --- | --- | --- | --- | --- |
| concrete | raw concrete walls, slabs, walls in the open | #a8a39a | 4 | 0.9 | 0 | 0 |
| concrete_precast | smooth light precast parts, balconies | #d9d5ce | 4 | 0.8 | 0 | 0 |
| metal_panel | silver-grey steel or aluminium elements | #cccdcf | 4 | 0.42 | 0.35 | 0.9 |
| metal_corrugated | trapezoidal sheet on halls | #b3b7bb | 2 | 0.5 | 0.35 | 0.8 |
| stone | sawn stone slabs 1.0 x 0.5 m | #c5baa4 | 4 | 0.8 | 0 | 0 |
| brick | brick, 25 x 8.3 cm courses | #965b4c | 4 | 0.92 | 0 | 0 |
| wood | vertical boards 12.5 cm | #946b44 | 2 | 0.78 | 0 | 0 |
| render | plastered walls | #e2ded4 | 4 | 0.92 | 0 | 0 |
| glass | all window panes; weak irregular colour variation | #808d89 | 2 | 0.07 | 0.62 | 1 |
| glass_roof | see-through roof glass, half transparent, seen from both sides; the glass picture again | #808d89 | 2 | 0.12 | 0 | 0.8 |
| window_frame | frames, painted metal, roof covers; coloured by tint | #e0e2e2 | 2 | 0.5 | 0.1 | 0.5 |
| roof_green | planted flat roof | #67654e | 4 | 0.98 | 0 | 0 |
| roof_gravel | gravel and bitumen flat roof | #8e867e | 4 | 0.97 | 0 | 0 |
| asphalt | ground: roads and parking | #787776 | 4 | 0.95 | 0 | 0 |
| paving | ground: concrete slabs 50 x 25 cm | #a39b92 | 4 | 0.93 | 0 | 0 |
| grass | ground: lawn | #697351 | 4 | 1 | 0 | 0 |
| far_windows | distant models only: drawn window rhythms | #818a88 | - | 0.4 | 0.3 | 0.6 |

Night glow: on `window_frame`, `metal_panel` and `glass_roof` a vertex alpha below 1 makes the surface glow in its own colour.
It is off by day and needs no light source. Informatik and NWZ II have alpha 1 there and do not change.

On glass, the alpha value of a vertex is the brightness of that window at night. It is not transparency.

## Position

Metres, x east and y north of the building, z above 450 m NHN; the GLB is Y-up.

| | World position | Rotation about Y | LoD2 building it replaces |
| --- | --- | --- | --- |
| Informatik | (−196.17, 0, −95.41), south-west corner | −3.9° | `DEBW_5221000QfxH` |
| NWZ II | (−403.33, 0, −102.67) | −3.868249938728538° | `DEBW_5221000Qfvo` |

## Informatik: confirmed and assumed

**From LGL data:** footprint 67.93 × 79.89 m, base 3.33 m, top 15.81 m, terrain. The model walls agree with LoD2 within 0.03 m.
Four covered courtyards, planted roof, gravel strips and two roof hatches come from the orthophoto.

**Measured in or seen on photos:** three storeys with silver-grey panels, 2.40 m facade module, window and panel widths,
windows shifted from floor to floor, storey heights, glass corners, north and south entrances in the centre with column
sign and three visible north yellow bollards (INF04; south unchanged), narrow windows on the west side with three wide ones at each end.

**Assumed:**
- **The east face is an estimate.** No open photo shows it. It is the west face turned round.
- The south face is the north face turned by 180°. One photo of the south and the floor plans support this.
- The north-east and south-east corners follow the two corners seen on photos.
- Window sills between the high north and the low south ground are interpolated.
- The order of windows at the south end of the west face comes from a small 2002 photo.
- Which ventilation flaps are open, the shade of each pane and the lit windows are random with a fixed seed.
- The courtyard covers are about 2 m higher than the roof, estimated from shadows. Their material and the hatch heights are unknown.
- INFGLASS: the north vestibule's full fitted-image envelope was 539–610 px (INF04, ±15 px); a 5.2 m wide, 0.76 m projecting glazed assembly follows that outline. Projection is not a surveyed width/depth: INF06 shows the other entrance but its clearance fails the camera-fit gate, and LoD2 has no vestibule. The 0.76 m depth is a small estimate. The three visible north bollards and blank grey slab are repositioned by the fitted photograph; depth and slab identity remain uncertain. The existing south entrance and the vent flaps are unchanged. The pinned OSM footway 455293172 has a nominal 2 m clear corridor alongside the vestibule (actual footway width is untagged); the connected 22923356 and 517920611 remain clear of the new geometry. Seven generated cycle racks from OSM nodes 10537669277/10537669278 would otherwise be rejected by the new vestibule/board collision; their source fixes relocate them 0.20–1.61 m to estimated free positions, preserving every ID, heading, node and total count (871 placements, 243 cycle racks). Rack hulls leave the same nominal footway corridor (minimum 1.08 m from centerline); their new positions are not surveyed.

**Differs from LoD2:** LoD2 has four narrow open slots and no covers, so the covers reach 17.67 m instead of 15.81 m.
An aerial photo from 2003 shows the courtyards open; the present orthophoto shows them covered.

## Light and ground on the page

- Day light, tone mapping, exposure and fog are the values of `src/main.ts`. The game has no sunset or night; both are proposals.
- Ground and roof "aerial" is the orthophoto the game uses. "Made" is the shared materials near Informatik and the
  orthophoto further away. The made areas were traced from the orthophoto; ground under trees is assumed to be lawn.

## Before this could go into the game

- Switch Informatik to the distant model at 150 m or closer (0.2 % flickering pixels there, 1.2 % at 200 m) and NWZ II at 300 m or closer (0.25 %).
- The existing `replacements` entry of the campus manifest hides a LoD2 building; the page uses it without a code change.
  The slab of `DEBW_5221000QyPy` still runs through the north end of NWZ II.
- Colliders still follow LoD2. The Informatik outline fits, but its courtyard slots are not open any more, and column signs
  and bollards have none. The LoD2 tower of NWZ II is 9 m too long in the south.
- The game needs a loader for these GLBs, the shared material library and the small reflection sky.
- The detailed campus view with shadows and trees draws 307,361 triangles, more than the 250,000 allowed on mobile. The distant models bring it to 193,385.

## Sources

Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert). © OpenStreetMap contributors (ODbL) for the game's road and tree data.
Details are in `sources.json`.
