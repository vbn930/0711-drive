# IWZ II — Pfaffenwaldring 7

Independently authored exterior candidate, not an architectural survey. Uses three committed LGL LoD2 bodies (modified, dl-de/by-2-0) and visual reference evidence. No photo, artwork, logo or new texture is embedded or redistributed. The existing runtime manifest registration and collider data are unchanged.

## Reproduce
```sh
node experiments/v04-iwz2/scripts/build.mjs --grey
node experiments/v04-iwz2/scripts/build.mjs
node experiments/v04-iwz2/scripts/build.mjs --check
node --test experiments/v04-iwz2/scripts/model.test.mjs
node experiments/v04-iwz1/scripts/build.mjs --check
node tools/building-kit/kit.mjs verify iwz2
```
The grey step outputs simplified closed clay masses into ignored `output/iwz2-grey`; no finished GLB is overwritten. Final outputs are deterministic. Common IWZ facade parts are now in `tools/building-kit/parts/iwz-facade.js` (strip windows, shared floor/band helper, stair glazing, balcony, pipes, concrete-fin helper, shared slab edges). IWZ I uses the same helper with unchanged defaults; the fin shape is IWZ I-specific and not duplicated at IWZ II without evidence.

## Source and placement
- [University accessibility listing](https://www.uni-stuttgart.de/universitaet/unser-campus/barriere-informationen/Ingenieurwissenschaftliches-Zentrum-IWZ-II/) confirms four storeys and entrances.
- [Historical combined PWR 7/9 program](https://www.ub.uni-stuttgart.de/ubs/campus/stationen/vaihingen/nord/info_station_v2.html) confirms Z plan, precast construction and 27 cm slabs, gravel/washed concrete flat roof, historic railway signals on the eastern side. Exact signal design, count and coordinates are not known.
- [P1 facade photo](https://www.iabp.uni-stuttgart.de/img/Pfaff7.JPG) shows pronounced pale slab edges, external blinds covering the upper glass, thin horizontal metal slats, guardrails and paired silver rods. [P2 overview](https://www.uni-stuttgart.de/dez1/hkom/relaunch/universitaet/unser-campus/img/vaihingen-gebaeudeansicht/Pfaffenwaldring7_01.jpg) shows four ribbon rows and tall pale concrete cores. [P3 entrance](https://www.uni-stuttgart.de/dez1/hkom/relaunch/universitaet/unser-campus/img/vaihingen-hauseingaenge/Pfaffenwaldring7_02.jpg) and [P4 mixed Lernstraße](https://www.ub.uni-stuttgart.de/ubs/campus/stationen/vaihingen/nord/bild/imagev01.jpg) support the door/glazed core motifs. [P5 octagonal hall](https://www.ub.uni-stuttgart.de/ubs/campus/stationen/vaihingen/nord/bild/imagev03.jpg) shows windowless chamfered concrete, horizontal formwork seam. The accessible photos do not establish complete elevations or exact window pitches; visual usefulness/license assessed separately. Image redistribution permission was not established; no source photo is in the repository.
- LGL ground polygons in c_2031_21597, seven masses and 10 roof surfaces of Qc0B plus QyZu and QyMq hall candidates. Origin [-148,0,-295], rotation -3.868°. Orthogonal plan dimensions rounded from original ground polygons in the shared IWZ grid. Roof elevations 16.31, 24.37, 27.43, 27.55, 28.37 and 32.44 m use source envelope, flattened instead of modeling surveyed roof pitch. Hall roofs 14.20 and 14.66 m. DGM-buried base 3.40 m. QyJT southern body left unchanged (membership uncertain), QyCg/QyM7 belong to IWZ I and are excluded. Hall numbers not assigned.

## Photo landmark checklist
1. Irregular Z body and stepped wings: **present** in both LODs from LoD2. Door/roof detail is estimated.
2. Tall rectangular concrete cores with narrow vertical glazing and stepped crowns: **present** in both. Plain concrete on shoulder faces; near uses segmented central field only.
3. Pale projecting slab belts, shutters, silver rods/rails: **present** near; Slab edges use a 62 cm apparent facade fascia (including trim, not a change to the documented 27 cm structural slab). Slatted blinds and windows remain byte-identical. Both photo-supported long faces in the southeast court have rails and paired rods; unobserved faces have no invented metal fittings. The far model now carries the same projecting, pale fascia geometry and palette at identical heights; slim rods/rails and individual window blades are omitted in the far model.
4. Two low windowless chamfered lecture halls with horizontal seam: **present** near; far keeps windowless clean silhouettes. Membership probable, specific numbering uncertain.
5. Historic rail signals: **not placed**. Existence confirmed, count/type/coordinate unknown; no invented infrastructure.

Near south café glazing and east automatic glazing shown as visual portals, not a hollow interior or vehicle route. Actual placement and dimensions inferred; unobstructed north/west images unavailable. Individual sash counts, exact blind colors, pipe pairs and dimensions are not surveyed. The southwest/northwest wing faces and upper obscured spine spans are not confirmed by an assignable image; keep those hardware-free rather than treating P1's frontal crop or P4/P5 historical views as GPS evidence. No copied source-image textures.

## Verification
- Closed gray and final meshes; shared materials only.
- Candidate collider tile outlines cover seven rectangular model components and the two hall footprints; original nine target rings separately retained. Adjacent LoD2 footprints remain in probes. East planar candidate clearance >=5.84 m, north candidate blocked in source and model; neither asserts actual/legal road access.
- Numeric validation uses production committed LGL/DGM source and kit mesh/closed-component, alignment and foundation checks. Final GPU, actual collision registration, full real-world browser screens and mobile frame budgets are coordinator review, not claimed.


## IWZ II visual revision (photo proportions and matched LOD colour)

P1 native 2000×1328 central facade fascia edges approximate y139/174,
389/431, 691/746 and 1073/1139 px. The first three thickness/pitch ratios
35/257, 42/315, 55/393 = .136/.133/.140. Model wing storey = 4.5925 m,
thus apparent fascia ≈0.61–0.64 m; use 0.62 m instead of 0.44 m.
This is outer fascia (not structural thickness). Visible underside seam to
window-head alternative gives approximate perspective-dependent projection
0.14–0.28 storey (0.65–1.29 m); keep the long return close to the prior
1.24 m, now 1.30 m, short 1.04→1.12 m. P2's southeast court view associates
the long central-spine east face and east-wing south face with visible
paired rods/rails and tall end cores. P1 and P3 confirm the motif but do not
establish an additional cardinal pose. The exact rod count and location
are estimates; four/five paired positions span the two evidenced faces.
No structural plan, LoD2 IDs, collider, placement, switch distance,
window or blind geometry, near window alpha, or far tower glow-face
geometry/alpha changed. Global near and far model bounds are exactly
unchanged. No additional glowing faces or material classes are introduced.

Far ribbon source colours begin with an exact visible-area mean of
the existing near window/blind/frame rectangles including wall gaps.
An IWZ-II-only per-side response correction then accounts for the shared
glass/opaque material reflection, illumination and texture response:
matching albedo alone did not match rendered colours. Measured from the
same actual software-WebGL views before/after, representative strips and
tower glazing (Euclidean difference of mean display RGB 0–255; not a
per-pixel identity claim):

| Side | Ribbon before → after | Tower before → after | Wall before → after | Fascia before → after |
|---|---:|---:|---:|---:|
| N | 19.23 → 2.52 | 33.50 → 0.32 | 0 → 0 | 164.83 → 0 |
| S | 24.34 → 2.85 | 20.46 → 0.08 | 0.76 → 0.76 | 1.66 → 3.23 |
| E | 29.41 → 1.01 | 25.85 → 0.30 | 0 → 0 | 4.28 → 5.24 |
| W | 21.86 → 3.11 | 11.07 → 0.26 | 0 → 0 | 119.30 → 0 |

Old far had no projecting fascia, so its same-pixel fascia comparison
can be a background/edge sample. Current near/far belt front geometry,
material and vertex colour are identical; shadows and edge coverage can
differ in rendered pixels. Window metrics are representative fixed ROIs,
not exhaustive photometry or exposure-normalized comparisons to the
reference photographs. Close P1 assumed-frontal ribbon ROI 25.80→5.62.
Far ribbon remains non-emissive, consistent with the earlier distant model;
no new glow is used to conceal the night LOD difference.

Near 23,368→21,340 triangles, 5→4 draws, raw GLB 1,456,080→1,329,180 B.
Far 714→1,014 triangles, 2 draws unchanged, raw GLB 57,012→75,612 B.
No pictures/texture additions. Photo comparison evidence held separately:
P1 estimated south-wing frontal camera fit to guessed fascia anchors RMS
5.31/max 7.24 px, camera above terrain 1.46 m; P2 southeast oblique pose
approximation RMS 53.37/max 79.60 px, above terrain 1.82 m. P2 is not a
calibrated photo match. Exact photo poses and unseen faces, physical
hardware performance, survey measurements and redistribution rights
not checked. Real night photography not provided; night render paired with
the daylight reference for orientation only.

## Contact and fascia-color correction (IWZFIX round 1)

The same contact implementation as IWZ I now seats railing posts in the
slab and overlaps rails with posts, seats the paired rods against the
fascia and anchors their angled return into a DGM-safe belt. P1 (IABP
University Stuttgart facade reference cited above) confirms elevated lower
returns; the observed P2 court faces and original low-building geometry,
all colliders, positions, switch distances, window geometry/alpha and
night-emitting areas remain unchanged.

The slab front and underside share a warmer grey local precast tint
`#b7b2a1 → #d2bea8` in both LODs (no change to other models or shared
materials). This is an appearance estimate from the P1 daytime photo,
not a measured calibrated color. The continuous DGM/collider regression
is zero violations on both LODs, before and after. The stricter emitted
solid-contact audit rejects 101/105 original components (6abf441);
after, all 105 satisfy their required attachments. Exact minimum metal
height above modeled terrain on south/east is 3.148/2.683 → 5.788/3.726 m;
other faces have no modeled metal.

Five fixed representative P1 sunlit fascia patch medians, at the same
approximate photo-matched camera, gave median sRGB 138/137/120 →
159/147/128 (near and far identical). The real photo patches give
225/208/180: absolute exposure is different, but RGB-sum normalized
fractions move from .3494/.3468/.3038 to .3664/.3387/.2949
(reference .3670/.3393/.2936). This documents relative hue, not absolute
brightness or calibrated reflectance.
