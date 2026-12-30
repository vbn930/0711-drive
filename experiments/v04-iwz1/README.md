# IWZ I — independently authored approximation

Pfaffenwaldring 9, Universität Stuttgart. Model built from five committed LGL LoD2 body footprints and official visual references, not a reconstruction from textures or a survey. No original photos, logos, or artwork are embedded or redistributed. Historical slab thickness 27cm and five official storeys are documentary evidence; all individual window pitches, precise roof levels, door sizes, pipe positions, facade orientations other than south, etc. are model estimates.

## Reproduce

From repository root:
```sh
node experiments/v04-iwz1/scripts/build.mjs
node experiments/v04-iwz1/scripts/build.mjs --check
node --test experiments/v04-iwz1/scripts/model.test.mjs
node tools/building-kit/kit.mjs check iwz1
```

The build produces the two GLBs and candidate collider JSON. `--check` rebuilds in memory, compares all three without writes, ignoring CRLF versus LF only for the generated collider JSON. `--grey` generates only initial clay masses under gitignored `output/iwz1-grey/`, never overwrites finished GLBs. Common parts used: frame/box/plate/beam/prismAlongD, slabEdge, existing MeshCollector and GLB writer. Core is a rectangular height-field union with shared edge subdivisions: only outer surfaces, no coincident interior tile faces. Hall is a simplified footprint prism. Near façades use closed shared glass/frame/slab pieces; far uses much fewer height-field cuts plus sparse ribbon and tower glazing. No new dependency or public runtime registration.

Axes and local origin [-216.07,0,-330.78], rotation −3.868° around Y (building card estimated campus axes). LGL dl-de/by-2-0 modified, repository five parts `DEBW_5221000Qxic`, `DEBW_5221000Qxtn`, `DEBW_5221000QyCg`, `DEBW_5221000QyM7`, `DEBW_5221000Qybu`. Source data attribution retained in viewer. OSM relation 1524004; existing fallback collider records are copied geometrically (coordinates transformed) for comparison, not changed in production.

## Design evidence — links only

- [University accessibility building listing](https://www.uni-stuttgart.de/universitaet/unser-campus/barriere-informationen/Ingenieurwissenschaftliches-Zentrum-IWZ-I/): confirmed address, storeys, south and west entrances.
- [Official P1 south oblique](https://www.uni-stuttgart.de/universitaet/unser-campus/img/vaihingen-gebaeudeansicht/Pfaffenwaldring9_02.jpg): projecting slabs, ribbons, vertical stair glazing, paired services, white gabled entrance. P1 shows 3 complete upper dark strips plus ground glazing; other storeys not all visible. No artwork or logo included.
- [Official P4 corner image, alternate official crop](https://www.verbund.uni-stuttgart.de/maschinenbau/img/startseite/20200831_PWR9_016.jpg?__scale=w:720,h:397,cx:56,cy:132,cw:1444,ch:654): tall concrete tower and narrow central glass strip. Exact compass orientation uncertain.
- [Historical combined PWR7/9 program](https://www.ub.uni-stuttgart.de/ubs/campus/stationen/vaihingen/nord/info_station_v2.html): flat gravel roof and precast slab thickness 27 cm; shared program, individual architect unknown.
- [Historical shared diagram](https://www.ub.uni-stuttgart.de/ubs/campus/stationen/vaihingen/nord/bild/imagev02.jpg), [energy certificate](https://www.uni-stuttgart.de/universitaet/profil/nachhaltigkeit/energie/energieausweise/doc/Energieausweis_EnEV_2013_Pfaffenwald_09.pdf#page=1): year 1977, 30,629 m² net; exact scaled architectural plan unavailable.

## South facade refinement

P1-informed approximations: faceted glazed stair enclosure with horizontal metal divisions, three clipped tall concrete panels with recessed narrow glazing and seam lines, dark ribbons with varied blinds, deeper balcony slab edges with railings and pipes, and a relocated adjacent-wing entrance canopy. Far ribbons are painted on the closed core surface with shared edge subdivisions, using the near facade classification and identical floor bands. Stair/service towers retain only a single glass strip, not horizontal glazing. The shared concrete material is tinted cooler for distant ribbons; true glass reflectance cannot be identical without a third draw. The model approximates the photo, not measured window counts or a literal survey.

## Placement and collisions

The candidate local outline set is the exact orthogonal model core partition (tiles, faceted stair, three concrete panel footprints and low hall), 23 outlines, not the original fallback silhouette. The original 14 target footprints are in the same data separately. Collision boundaries do not use window/glass/slab detail or simulate internal door paths. West road into a recessed entrance has sampled planar clearance, but no confirmed car access or overhead clearance. No additional drive route or tunnel is introduced. Candidate collision and model data require explicit production integration review separately.

No textures included; shared materials only. The roof color uses a dark concrete-precast tint rather than a separate gravel material to keep the core closed and far within two draw calls. Thin sealed glass panels are visual, not functional transparent interiors. Unknown facades simplified by repeated mass rhythm without signage or artwork; no architectural survey claimed.

## IWZ I visual revision — photo-observed parts only

The front-south P1 photograph (2000×1333 px, source link above) shows a pale
fascia and dark underside, while the official historical note's 27 cm
dimension is a **structural slab thickness**, not a survey of the visible
fascia. Approximate pixel measurements at x≈700: fascia 34–38 px between its
top/underside edges and storey pitch 216–220 px, an apparent ratio
0.155–0.176. Visible underside projected another 24–36 px at comparable
columns. An approximate single-view fit to eight marked projected roof/slab
edge endpoints (nominal model-storey heights, unknown camera intrinsics and
partially occluded endpoints) yielded 14.8 px reprojection RMS, roughly
57° vertical field of view, and a depth/height range about 0.20–0.33 across
the measurable underside intervals. The modeled projection adopts 0.30 of
storey height at the conservative wide end of this estimate, 1.28–1.33 m
on the observed wings; the pale visible fascia is capped at 0.57 m or 0.14
of storey height, and the roof-end slab stays below the unchanged roof
height. These are **photo-informed appearance estimates**, not structural
dimensions. The new pale slab paint uses the existing precast material,
not a new texture or a shared material change.

P1 south face is local z=72.5, x=−33.4…−5: its glazing tower and white canopy
also occur in the [IKFF official frontage image](https://www.ikff.uni-stuttgart.de/img/IKFF-Gebaeude_Sommer.jpg).
[P4 full official image](https://www.verbund.uni-stuttgart.de/maschinenbau/img/startseite/20200831_PWR9_016.jpg)
shows the recognizable south tower from the opposite oblique direction
and the right-hand east court/connecting wing. The approximate same-angle
model arrangement matches the three distinct mass roles, with the photo's
tower form and precise optics not surveyed. The photo-observed detail
placement is restricted to these six local ribbon spans:
- P1 south: z=72.5, x=−33.4…−5.
- P4 east court: x=11.2, z=43.6…56.7, 56.7…65.3, 65.3…72.4.
- P4 cross wing south: z=43.6, x=11.2…23.9, 23.9…32.8.

All six now have silver external paired rods, guardrails and pale slab
projection; rods start above the adjoining low roof where the facade is
partially obscured. Near north/west/other unregistered spans retain their
legacy depth/geometry without speculative added rods or rails. P4 exact
compass/camera calibration and other wing faces not checked beyond these
visually matched landmarks. No new glowing face: new metal vertex alpha
is exactly 1 under the existing shader, and the near glass and all
window-frame/blind vertices, indices, normals, UVs and colors are unchanged.
The far existing glazing shape/indices/alpha also remain unchanged.
The far core retains two material draws and original geometry; its locally
painted ribbons and between-storey gaps use the same nominal wall palette
and a closer, direction-dependent approximation to the reflected near
glass and visible pale/shadowed bands. The far tower texture's tint is
adjusted only in this building. The far painted opaque ribbons retain their
existing non-emissive behaviour, so the existing night LOD glow difference
cannot disappear without adding new glowing faces; no such change was made.

Original near and far local bounding envelopes, every collision outline,
transform, and switch distances remain exactly as before. Nominal model-only
near 25,472→27,116 triangles, 5→5 draws, 1,590,684→1,692,620 B GLB,
272,757→291,594 B gzip (level 9); far 1,400→1,400 triangles, 2→2 draws,
112,936→112,936 B GLB, 23,870→23,942 B gzip. Strict shape and unchanged
window/far-window alpha regression probes are included in the model tests.

Daytime near/far colour fit is approximate, not a texture reproduction.
A 0.15 m orthographic source-triangle raster above local y=5.3 picks
outward visible triangles and combines their quantized vertex tint with
each shared material's nominal mean in linear-light then converts to
sRGB. Actual material category mean near/far RGB channel MAE (0–255),
before→after:

| Direction | Wall | Slab gap | Window ribbon/trim |
|---|---:|---:|---:|
| South | 1.73→2.53 | 17.99→0.23 | 24.12→16.97 |
| East | 0.30→0.44 | 17.99→12.25 | 38.06→15.85 |
| West | 0.08→0.08 | 17.99→0.19 | 30.93→25.01 |
| North | 0.01→0.01 | 17.99→0.44 | 36.65→15.96 |

Actual same-pose building-kit SwiftShader frame common-visible-building-mask
day near/far whole-building mean RGB Euclidean difference, and pixel-wise
channel MAE, are shown separately below. Differences include changed
geometry, material texture, light, shadow and simplification, not a
colorimeter result. Pixel MAE on the south increases slightly with the real
slab projection/occlusion and distant texture pattern even while mean
colour and band/window material fit improve. Photographs are not in the
repository.

| Direction | Mean RGB distance, day | Pixel RGB MAE, day | Pixel RGB MAE, night |
|---|---:|---:|---:|
| South | 11.17→10.17 | 17.75→18.86 | 52.96→53.43 |
| East | 35.25→10.60 | 28.85→20.82 | 60.19→62.60 |
| West | 15.04→10.18 | 15.00→14.88 | 55.01→55.71 |
| North | 19.92→4.15 | 16.85→10.93 | 72.12→73.70 |

Night near/far mismatch thus remains explicit rather than claiming exact
night parity; no shared light/material shaders changed.

## Collision/contact correction (IWZFIX round 1)

P1 (University Stuttgart accessibility, Pfaffenwaldring 9 photo cited above)
shows that the silver pairs terminate above the entrance and turn inward.
They no longer use a constant ground datum: the first suitable fascia is
chosen from the actual storey belts using a conservative upper bound of
the runtime DGM triangles under each observed facade. The paired rods
overlap the fascia by 13 mm, their angled feet enter the fascia by 80 mm,
the guardrail posts penetrate the slab by 10 mm, and rails overlap posts
by 7 mm. These are gameplay model joint estimates, not measured hardware.

The same P1 photo shows a white ground-reaching entrance enclosure.
Its previous non-colliding projection also violated the 0.40 m rule;
it now has one separate 2.90 × 0.89 m local enclosure footprint and matching
near/far visible geometry. The original 23 wall polygons, all routes,
both local bounding envelopes, placement and LOD switch distances remain
unchanged. The far core's old filled-in recess approximations likewise
extended up to 1.74 m outside the wall colliders; the far lower masses
now follow the modeled walls. One existing far east stair pane moves
1.05 m inward to its wall, retaining its dimensions, all colors, UVs
(including the night-window shader hash phase) and alpha values. All other far panes and every near glass/blind/frame
triangle remain unchanged. Closed far geometry remains within 1,500 tris
by triangulating the shared underside loops and exact boundary strips.

The independent decoded-mesh regression clips every potential low triangle
against the actual runtime 2.5 m DGM cell halves, then to the 0–2.5 m
above-ground interval. It uses a distance-to-collider Lipschitz bound and
recursive subdivision to certify the 0.40 m threshold, failing closed at an
unresolved sub-mm threshold case. It applies to both rendered LODs. A
separate test uses actual bar OBB intersections and strict triangle/OBB
clipping to verify every rod, hook, rail and post: hooks must contact both
rod and concrete, posts concrete and rails. At exact previous 6abf441,
334 near and 199 far clipped pieces failed and 178/182 metal components
had missing required contacts; current figures are zero for all three.
Exact minimum metal height above ground on the south/east observed faces
is 1.192/1.378 → 3.551/3.885 m; other sides have no modeled metal.
