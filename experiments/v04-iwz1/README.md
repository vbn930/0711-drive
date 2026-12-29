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
