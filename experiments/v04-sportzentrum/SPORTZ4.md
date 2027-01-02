# SPORTZ4 — final 28B appearance refinement

Starting draft PR 27 exact head `060d5cb10ab6f2a1bc58162d865b998a9f774023`. Coordinator approved the SPORTZ3 plan, notch, pyramid, roof overhang and canopy; this round changes their appearance/detail only. The source layout, origin, rotation, hall footprint, main roof heights, pyramid centre/width/45° rotation/floor/eave/apex, canopy outline/roof height, door sill/top/transom and all three named eye cameras are unchanged. Existing SPORTZ2 photo FIT remains **FAIL**, no new camera solution or held-out recalibration. Both official 28B photos remain visual references only; no source photo pixels, texture, Google imagery, logos, new grass bed or curb are distributed. The screenshots use the exact unchanged SPORTZ3 named render cameras, all 1.65m terrain-relative eye. No new texture/shared material/shader, or limit change.

## Seven requested appearance points

| Point | Result | Explanation |
|---|---|---|
| 1 Frame colour | Done | 28B painted frames changed from sRGB `#3c716e` to `#80bcb6` light turquoise. Shared `window_frame` texture mean #e0e2e2; linear tint RGBA `[0.289588518, 0.661236364, 0.615080505,1]`, packed normalized u8 approximately `[74,169,157,255]`. The white/grey door metal and steel roof supports retain their material colour. All other buildings' frame tint unchanged. |
| 2 Flat glass | Partly | Ripple is eliminated from every actual solid 28B glass front: the old shared `glass.png` formula explicitly draws `sin(x*2π*8)*7` + x-only noise; 256² texture measured 0 vertical variation, x FFT dominant bin16/2m, 8 cycles/m. It is not bent mesh or a normal map. 28B glass + pyramid glass_roof now sample constant `(0.5,0.5)` (bilinear mean RGB128/142/138), so unchanged shared texture has no repeating UV pattern on these surfaces. Smooth opaque reflective façade glass and translucent pyramid preserved; an exact clear view into real interior is NC (solid collision walls, no interior survey); no shared material/shader change. 28/28F still have original texture UVs. |
| 3 Glazing grid | Done | Tall corner panes approximately 1m wide with 4 thin horizontal row bars (20/40/60/80% height). Entrance wing ~1m pane divisions, level low rail y6.05, door/slip rail y7.45 and transom row y8.60; trim bottom follows actual DGM rather than tallest panel endpoint. Door cuts subdivide only the actual front detail and omit underlying redundant glazing. Added fine bars near-only; far retains coarse pane module and outline. |
| 4 Ducts | Done | Both original centre positions and the two absolute pipe top Y values (8.20/9.08) retained; assignments switched so smaller is camera-left in fixed P1. Visible 90° circular elbow radius .57/.69m (r=.29/.36), added .36/.42m horizontal straight outlet, equivalent centreline extension .93/1.11m, aim -20°/-30° relative local +u; near 24 sides, 7-segment elbow, recess/rim. Foot flare extends radius by .09m integrated with smooth tube. Existing pipe centre positions unchanged; orientations and detail dimensions estimated. |
| 5 Shared base | Done | One existing footprint pad raised top y5.94→6.23; 0.65m physical thickness extends below terrain, measured DGM range under pad 5.680–5.817, exposed concrete 0.413–0.550m (~0.5m). Height-bounded collider, no invisible full-height slab wall, both pipes sit on same block. |
| 6 Roof edge brackets | Done | Actual light steel full-depth tapered sections to 15mm inside fascia: tall overhang .85m projection (bracket extends .835m) and wing .76m projection (.745m). Thicker near wall, lower/longer than former stubs, separate from brown timber soffit. Main roof plan/heights unchanged. |
| 7 Door/paving/plinth | Partly | Solid glass bottoms now follow DGM +.075m with thin continuous plinth trim rather than per-wall maximum; level 0.42m deep supported landing at existing door sill y5.05, exact top/side triangle colliders; no triangular floating ramp wedge. DGM elevation across landing corner points 4.471–4.975, so exposed step varies 0.075–0.579m; actual photograph shows near-level paving but can't flatten measured terrain or alter accepted sill without unsupported terrain remeshing. No invented measured curb, grass bed, or accessibility claim. |

## Reproduction and isolation

`node experiments/v04-sportzentrum/scripts/build.mjs [--check]`; `node --test experiments/v04-sportzentrum/scripts/model.test.mjs`; `node --test experiments/v04-sportzentrum/scripts/runtime.test.mjs`; `node experiments/v04-sportzentrum/scripts/render-entrance-views.mjs <external output>` uses unchanged `sportz3-p1`, `sportz3-p2`, `sportz3-40m` named cameras.

Actual model tests previous 12 unchanged and two additions: independent actual solid-glass faces from prior 12 28B source wall segments, constant texel UV verified and old tiled UV mutation rejected; isolated 28F shell and canopy GLB before/after hashes exact near `9c79f0eb0f0a8d511f6f73b14041a59ecfa32205dfd9d0ca850013066ecaa823` (93964B), far `0813cf84b197a9d2139dc77c61b4f57624fc5ee7a3c25639ab372094aa6549b8` (7140B). Both institute GLBs byte-identical near `8457ddc09530ef33692717c13a4bcdb5b9799e7fe5bfb71c45c7c41034d73c78`, far `772493a54ed1644696b19ec9f7aa4d3798fcb5bea75333ba590bebafdee1953c`. Layout source, named camera config, shared library/texture, 28/28F generation and original source/photo marks unchanged. Actual near GLB glass triangle normals planar, no new material. No reference photo files embedded.

## Model size (before→after)

| Model | Before triangles / draws / bytes | After triangles / draws / bytes |
|---|---:|---:|
| preview near | 6018 / 5 / 498084 | 6730 / 5 / 562612 |
| preview far | 1000 / 1 / 83096 | 1104 / 1 / 92456 |
| 28 institute near | 1064 / 3 / 99532 | unchanged |
| 28 institute far | 212 / 1 / 20572 | unchanged |
| 28B/28F near | 4954 / 5 / 402316 | 5666 / 5 / 466844 |
| 28B/28F far | 788 / 1 / 64016 | 892 / 1 / 73376 |
| Combined actual runtime near | 6018 / 8 / 501848 | 6730 / 8 / 566376 |
| Combined actual runtime far | 1000 / 2 / 84588 | 1104 / 2 / 93948 |

Unchanged maxima combined 30000/1500 near/far triangles; 8/2 draws, 2 MiB raw bound; hall within individual 20000/1100. No new embedded images/textures/materials. Packed hall near 91,358→105,523B, far 17,713→20,143B; institute unchanged 22,224/6,095B, total all four 137,390→153,985B (+16,595B). Full local model tests 14/14, registered runtime 4/4, dedicated actual geometry acceptance 4/4: 2,459 road segments per entry, 0 road crossings, 0/627 institute and 0/1,646 hall reachable surface misses, 0 reverse misses, 278/662 support samples. Exact union asset packing/CI tests and hosted run reported separately. Three actual generated kit images show smooth glass, lighter frames, clear elbow/foot flare and level threshold support. P1/40m annex/institute remain unchanged, including their original louvred texture. Render-only approximate viewing, historical photo FIT FAIL; unseen interior/real grade/absolute as-built member dimensions, watertightness on this open multipart model, real Windows/Edge/phone/GPU frame-time NC.
