# IWZ II — Pfaffenwaldring 7

Independently authored exterior candidate, not an architectural survey. Uses three committed LGL LoD2 bodies (modified, dl-de/by-2-0) and visual reference evidence. No photo, artwork, logo or new texture is embedded or redistributed. No production runtime registration.

## Reproduce
```sh
node experiments/v04-iwz2/scripts/build.mjs --grey
node experiments/v04-iwz2/scripts/build.mjs
node experiments/v04-iwz2/scripts/build.mjs --check
node --test experiments/v04-iwz2/scripts/model.test.mjs
node experiments/v04-iwz1/scripts/build.mjs --check
node tools/building-kit/kit.mjs verify iwz2
```
The grey step outputs simplified closed clay masses into ignored `output/iwz2-grey`; no finished GLB is overwritten. Final outputs are deterministic. Common IWZ facade parts are now in `tools/building-kit/parts/iwz-facade.js` (strip windows, shared floor/band helper, stair glazing, balcony, pipes, concrete-fin helper, shared slab edges). IWZ I sources use this exact helper with unchanged defaults; original GLBs remain byte-for-byte identical; the fin shape is IWZ I-specific and not duplicated at IWZ II without evidence.

## Source and placement
- [University accessibility listing](https://www.uni-stuttgart.de/universitaet/unser-campus/barriere-informationen/Ingenieurwissenschaftliches-Zentrum-IWZ-II/) confirms four storeys and entrances.
- [Historical combined PWR 7/9 program](https://www.ub.uni-stuttgart.de/ubs/campus/stationen/vaihingen/nord/info_station_v2.html) confirms Z plan, precast construction and 27 cm slabs, gravel/washed concrete flat roof, historic railway signals on the eastern side. Exact signal design, count and coordinates are not known.
- [P1 facade photo](https://www.iabp.uni-stuttgart.de/img/Pfaff7.JPG) shows pronounced pale slab edges, external blinds covering the upper glass, thin horizontal metal slats, guardrails and paired silver rods. [P2 overview](https://www.uni-stuttgart.de/dez1/hkom/relaunch/universitaet/unser-campus/img/vaihingen-gebaeudeansicht/Pfaffenwaldring7_01.jpg) shows four ribbon rows and tall pale concrete cores. [P3 entrance](https://www.uni-stuttgart.de/dez1/hkom/relaunch/universitaet/unser-campus/img/vaihingen-hauseingaenge/Pfaffenwaldring7_02.jpg) and [P4 mixed Lernstraße](https://www.ub.uni-stuttgart.de/ubs/campus/stationen/vaihingen/nord/bild/imagev01.jpg) support the door/glazed core motifs. [P5 octagonal hall](https://www.ub.uni-stuttgart.de/ubs/campus/stationen/vaihingen/nord/bild/imagev03.jpg) shows windowless chamfered concrete, horizontal formwork seam. The accessible photos do not establish complete elevations or exact window pitches; visual usefulness/license assessed separately.
- LGL ground polygons in c_2031_21597, seven masses and 10 roof surfaces of Qc0B plus QyZu and QyMq hall candidates. Origin [-148,0,-295], rotation -3.868°. Orthogonal plan dimensions rounded from original ground polygons in the shared IWZ grid. Roof elevations 16.31, 24.37, 27.43, 27.55, 28.37 and 32.44 m use source envelope, flattened instead of modeling surveyed roof pitch. Hall roofs 14.20 and 14.66 m. DGM-buried base 3.40 m. QyJT southern body left unchanged (membership uncertain), QyCg/QyM7 belong to IWZ I and are excluded. Hall numbers not assigned.

## Photo landmark checklist
1. Irregular Z body and stepped wings: **present** in both LODs from LoD2. Door/roof detail is estimated.
2. Tall rectangular concrete cores with narrow vertical glazing and stepped crowns: **present** in both. Plain concrete on shoulder faces; near uses segmented central field only.
3. Pale projecting slab belts, shutters, silver rods/rails: **present** near; 27 cm slab thickness documentary, band heights and spacing approximate. Slatted blind panels leave glass visible, rail/rod detail placed on one long wing face (photo compass uncertain). Far uses identical ribbon class and floor-band y, no tower stripes; thin details omitted.
4. Two low windowless chamfered lecture halls with horizontal seam: **present** near; far keeps windowless clean silhouettes. Membership probable, specific numbering uncertain.
5. Historic rail signals: **not placed**. Existence confirmed, count/type/coordinate unknown; no invented infrastructure.

Near south café glazing and east automatic glazing shown as visual portals, not a hollow interior or vehicle route. Actual placement and dimensions inferred; unobstructed north/west images unavailable. Individual sash counts, exact blind colors, pipe pairs and dimensions are not surveyed. No copied source-image textures.

## Verification
- Closed gray and final meshes; shared materials only.
- Candidate collider tile outlines cover seven rectangular model components and the two hall footprints; original nine target rings separately retained. Adjacent LoD2 footprints remain in probes. East planar candidate clearance >=5.84 m, north candidate blocked in source and model; neither asserts actual/legal road access.
- No change to production manifests or IWZ I GLBs. Numeric validation uses production committed LGL/DGM source and kit mesh/closed-component, alignment and foundation checks. Final GPU, actual collision registration, full real-world browser screens and mobile frame budgets are coordinator review, not claimed.
