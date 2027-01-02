# NWZ II modelled with Sculta (pilot)

A standalone test: one university building, NWZ II (Pfaffenwaldring 57), written as a
[Sculta](https://github.com/wrong-nebula/sculta) 0.6.0 script. The near and far GLBs are delivered by the shared building packer.

NWZ II was chosen over NWZ I because the open photos cover it best: one CC BY 4.0 photo shows the whole west
facade almost straight on, a second one shows the north end and the roof. No open photo found shows NWZ I as completely.

The model uses the shared materials of the v0.4 pilot and **no photo texture**. The first version had windows cut from a
photo; that texture and its scripts are gone.

| | Detailed `glb/nwz2.glb` | Distant `glb/nwz2-far.glb` | Limits (detailed / distant) |
| --- | --- | --- | --- |
| Triangles | 29,982 | 1,472 | 30,000 / 1,500 |
| Draw calls | 6 | 2 | 8 / 2 |
| File | 1,661,624 B | 89,264 B | 2 MB / no limit |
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
- The remaining east window-axis rhythm outside the two shafts repeats the west; continuous glass runs retain the existing mullion axes. Exact east pane colors, sash types, shaft slit detail and individual mechanical fittings are not decidable from the available rejected camera comparisons.
- The south end mirrors the north end.
- The lower two window rows of the west wing repeat the top row.
- The north escape stair recess remains approximately 2 m deep; diagonal flights, landings and doors are visible, but individual tread/rail details and door details are simplified. The south stair/recess is unchanged.
- The open storey is shown glazed all round, including the south bay.
- Which windows are lit at night, and the shade of each pane, is random with a fixed seed.
- The low halls have no windows, because no open photo shows them.
- The link hall has a flat roof halfway between the two LoD2 slopes; duct routes are approximate.

**Missing:** the main east entrance on the plaza side. The [official accessibility page](https://www.uni-stuttgart.de/universitaet/unser-campus/barriere-informationen/Naturwissenschaftliches-Zentrum-II/) identifies the attached photograph NW2-15 as the main entry and states that it sits on the east ramp. [OSM node 9903647121](https://www.openstreetmap.org/node/9903647121) (main, part of building way 23691949), and covered [footway 1080484231](https://www.openstreetmap.org/way/1080484231), locate it at approximate GLB local (24.25, −82.03) on the east façade, extending to (35.50, −81.90). The retained neighbouring LoD2 mass DEBW_5221000Qyeq is a solid at this location (x 23.30–30.01, z −86.71..−77.81, ground −0.25 to roof 14.20 m). The entrance would be hidden and the covered approach obstructed; the confirmed task scope prohibits cutting that mass. Thus the place is proved, but the blue door/glazing/canopy/post are **not possible within scope**. A separate authorised corridor survey/trim with safe ramp elevation and widths is required. Neither the retained mass nor its collider/footpath has been changed.

## NWZ2FIX: photographed north and east faces

**Camera evidence.** The original PHOTOCMP2 NW2-07 selected reading is
`width-original/length-original/level+0/far-balcony-level+1`. Its eight fit
marks give RMS 5.97 / max 9.46 px. Fixed checks C1 (gallery apex) 5.82 px,
C2 (north-end narrow glazing) 10.67 px, C4 (support bracket) 3.10 px, and
C3 (upper-right corner of the dark roof plant housing) 73.98 px. C3 is the
isolated failed holdout, making the pose **a measuring aid, not accepted
calibration** (standing clearance 19.93 m at the game terrain, source raised
roof viewpoint; shift correction not independently confirmed). No marks or
camera changed. C3 guided the housing correction and its fixed-aid reprojection is now 1.21 px (not independent validation afterwards). NW2-14 is an approximate visual reference,
not an accepted camera; no exact dimensions are inferred from it.

**North (near detail).** The source GLB already included diagonal north flights
and an open 2.1 m recess. The prior generic kit screenshot displayed an
overlapping dark glazed neighbour: the kit does not apply the existing runtime
trim of DEBW_5221000QyPy (x 8.4–14.9, y 0–48, z −86.95..−85.10). The actual
base GLB ray sees a flight at local x11.3, y20.75, z−85.7. That runtime trim is
unchanged. Removed only the north dark slit glass behind those open flights,
added an inset door and landing per floor and extended the top flight to
46.62 m (2 cm above the 46.60 m terrace, no coplanar flicker). The measured-aid
north window lies about x 5.0–7.3, height about 2 m. The existing x 5.1–7.4
opening and seven 4 m-pitch levels are preserved; a light frame/transom was
added. Flight, door and landing details are estimated from appearance, not an
accessibility representation. The production browser runtime test (with the existing trim, actual loaded near model) confirms all 14 first-hit lines to the seven flights and seven doors return the NWZ II metal mesh, not a retained LoD2 face. The distant north end keeps its original
flat recessed-bay approximation; the detailed stair portrayal is near-only.

**East shaft plan and roof caps.** Exact building LoD2 surfaces for
DEBW_5221000Qfvo from chunk c_2030_21596 and its 0.20 m LGL orthophoto support
the two east-edge shaft caps. In the photo NW2-14 the long face spans roughly
x pixels 451–1835; two parallel gallery lines at (455,510)→(1835,258) and
(451,747)→(1824,890) give an approximate vanishing x ≈ −373 px. A one-dimensional
cross-ratio along the known 118.9 m tower length (not a calibrated camera)
places the shaft stripes x≈984–1078 and x≈625–674 at local z≈−49.8..−42.3 and
−8.2..−0.9 respectively; uncertainties at least ±3 m from pixel/line reading
and perspective. Orthophoto and the actual LoD2 roof parts locate the shafts
more reliably than this rough photo estimate. Adopt these independent
LoD2-based ranges, not the photo-only apparent positions:

| feature | actual LoD2 cap bounds (local GLB x / z / y metres) | adopted near model, estimated body |
| --- | --- | --- |
| North/east shaft | x 22.36–23.29; z −51.55..−45.55; y 53.71–53.95 | x 22.36–23.40, z unchanged; from podium y14.25 to 53.85 |
| South/east shaft | x 22.33–23.21; z −8.38..−2.27; y 52.66–52.82 | x 22.36–23.40, z unchanged; from podium y14.25 to 52.75 |

The roof cap plan extents are **measured from the supplied LoD2 data**, checked
against the orthophoto. The shaft body depth (about 1.04 m within the existing
tower wall) and podium start are **estimated**, not surveyed wall dimensions.
The shaft gaps remove the east window band, frame and gallery ledge portions
behind them in the near model; far gallery ledges are interrupted too.
No shaft reaches ground. The surveyed tower footprint, ground colliders,
seven gallery levels, level elevations, west face and southern end design
are retained. Narrow shaft slit-window sizes/positions remain not decidable.

**North roof plant.** Inverse projection on the existing north housing plane
z −80.6 gives C3 around x3.58/y51.25 rather than old x6.7/y51.3: roughly 3.1 m
horizontal discrepancy conditional on that plane, not a calibrated dimension.
The other front corner at (1949,515) projects to x≈7.27; LGL orthophoto gives
housing x≈3.7–7.4, z≈−80.6..−73.4. The revised dark housing is x3.6–7.3,
z−80.6..−73.6, y46.66–51.3 (estimated ±0.5–1 m). The light plant housing to
the east (left in the photo) is x11.0–21.8, z−84.2..−81.7, y46.68–50.4;
the bent silver duct uses a compact folded shape x9.35–10.45,
z−83.1..−74.0, y47.7–52.2. These are **estimated** from measuring-aid photo
appearance and orthophoto plan (±1–2 m); exact duct route and machinery are
not decidable. The housing and elevated shafts also appear in far geometry
with 2.5 cm surface separation to avoid a coincident exterior. The north roof
housing corner C3 is checked by a source-grounded real-mesh regression, not
advertised as a post-edit independent photo gate.

**Budget and geometry.** No global mesh decimation was used. The first QEM
experiment was rejected because it changed retained geometry. The NWZ-II-only
shared packer combines independently closed components with the same shared
material before ordinary tuple packing, keeping 6 near and 2 far draws.
The three remaining east glass runs per level retain existing near mullion
axes. Distant separate roof/housing/window components overlap their hidden
supporting solids by 1–2 cm rather than sharing coplanar opposite faces;
exterior tops, levels, footprint and materials retained. The former 80 frozen
far opposite coplanar pairs are eliminated; its stale NWZ II exemption is
removed, not broadened. No new material, photo texture, logo, or source image.
New offline mesh tests are in `scripts/model.test.mjs`, registered in the
building kit and CI regeneration. Exact original meshes fail all five tests;
revised meshes pass all five. Original/final retained external south/west ray parity below the roof: near 4,500/13,419 and far 5,508/13,419 retained hits, zero misses and material changes, coordinate/color differences at numerical-zero precision. Packed gzip bytes near 370,948→370,359; far 22,665→22,597.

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
