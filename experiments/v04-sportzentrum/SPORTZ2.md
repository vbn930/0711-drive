# SPORTZ2: one joint solve, retained-model decision

**Historical analysis at the SPORTZ2 head, superseded in geometry only by [SPORTZ3](SPORTZ3.md).** Its FIT failure, frozen marks, original numerical results, and rejected calibration remain valid records; no new camera fit was attempted.

Exact starting head `b3ca47d2e49d746053a21d41d0af77986eed7c94`. **No geometry/registration/packed asset or acceptance limit changed.** The branch retains the three original masses, prior approximate accessory positions and all previous tests. The one-round photo solve does not establish a placement. OSM shows a plausible and clearly better mapped horizontal plan, but applying that plan under the same joint cameras worsens both old-fit-anchor diagnostics; it was not adopted. No unsupported door, canopy, or duct position or height was forced.

## Frozen inputs and joint search
14 new disjoint checks (7 per photo), native 2000×1333 images, frozen in commit `1d61520`, SHA256 `74a8443668a1c6088bfb9d5b1b085163680b5df2c7c7e94916ce46702652ed68`. Source photographs inspected locally only; no source pixels, photo blends, Google imagery, or photo-derived texture distributed. The two photos provide a visible P1 hall roof corner/adjacent eave edges, but the physical source identity is uncertain. P2 has no uniquely visible metric surveyed corner: both ends of a long roof lip are obscured/off-frame, pyramid apex/right base hidden. Use finite projected line-segment distances, not invented 3D point correspondences. Camera axes/perspective match the kit. Both eyes constrained outside raw LoD2 ground solids, height 0.8–3m against existing DGM, raw surveyed source edges only. Pyramid center, orientation, width, eave/roof rise, base offset and two camera poses/intrinsics are unknown; door rectangle/plane offset also unknown (not a metric anchor).
Fixed old-fit-only batch `b569b51`: 48 discrete hypotheses (two source roof corners, both edge directions, two P2 raw roof edges, three relative square faces, fixed versus diagnostic free door-plane depth), 4 starts each, 192 attempts, no second round, no aerial/OSM/new-check values in objective. All attempts saved in `source/joint-solve-results.json`. **0 accepted** at RMS≤12px, max≤20px and standing/exterior constraints.

| Photo | Joint point+line RMS / max px | Point-only numerical RMS / max px | Actual framebuffer RMS / max px | Exact DGM eye clearance m |
|---|---:|---:|---:|---:|
| 28B_01.jpg | 15.37 / 33.12 | 20.40 / 33.12 | 20.47 / 32.89 | 0.799999128 |
| 28B_02.jpg | 11.14 / 20.45 | 12.16 / 20.45 | 12.13 / 20.35 | 0.928541020 |
Actual framebuffer point marks agree with numerical projection within unchanged kit tolerance; both fail photo FIT. P1 exact DGM eye clearance is marginally below the strict lower bound (0.799999128m, numerical interpolation/rounding scale); no waiver. P2 actual eye 0.928541m; both camera FOVs unusually wide (91.59° / 97.02°) in best failed candidate. These are candidate camera/point projections, not reconstructed model visibility or likeness.

## Candidate values and uncertainty (not solved places)
- Best failed candidate: high roof4 NE corner / P2 raw north roof1 eave / adjacent square face −90° / free door-plane depth. Pyramid local centre (15.441, 1.093), world (-1014.590, 248.537), rotation 59.85°, width 3.322m, floor/eave/apex 6.065/8.568/12.688m. **Rejected**. Centre 3.80m from retained old, 3.80m from OSM, 3.37m from LGL aerial mark.
- Door diagnostic candidate local bottom centre (9.042, 6.156, 0.114), world XZ (-1021.062, 248.625); width 1.740m, height 2.036m, free plane offset 2.839m from actual raw north wall. Rejected: not an independently surveyed wall/door position, and inconsistent with OSM entrance node. No ducts or canopy heights/columns are jointly observed; their 3D locations are NC, not arbitrarily fitted.
- Scaled Jacobian rank 25/26, last singular value 5.77e-09; non-identifiable direction. Four physically exterior solutions within 1.5× best failed cost span local centre u 11.924–15.446m, v 1.082–3.899m, width 3.314–5.386m, rotation 40.79–59.85°, door centre u 2.488–9.119m, offset 1.227–3.000m. Descriptive failed-solution spread, not a statistical confidence interval. No valid unique photo solution.

## Independent top view
Game LGL DOP20 tiles `c_2027_21595` / `c_2027_21594` (0.48828125 m/pixel) show cyan glass cross/roof patch at approximate world **(-1017.334, 250.488)**, ±1.5m visual/georegistration uncertainty, near the old centre by 0.57m. Roof partly tree/shadow obscured, size only rough 4–6m, orientation not resolved reliably from enlarged native pixels. No aerial crop published. Pinned OSM raw snapshot 2026-12-30 11:49:32Z SHA256 `ccb8486fa82897b803ceb9664492ea95291c1b34bb4dff21f9fed0176173c9bc`: [way 1541449106](https://www.openstreetmap.org/way/1541449106) specifically `roof:shape=pyramidal`, `roof:material=glass`; centre **(-1017.732,250.679)**, sides 3.914–3.988m, axes ~45° relative hall. OSM centre only 0.32m from old and 0.44m from aerial mark. Old model square 5m axis-aligned is likely wrong orientation/size, despite close centre. [Roof way 1541449105](https://www.openstreetmap.org/way/1541449105) is a skewed covered walk polygon, corroborated visually in existing aerial; [hall entrance node 14032231226](https://www.openstreetmap.org/node/14032231226) local (3.274,-0.957) differs by ~1.8m from surveyed LoD2 north facade local v≈-2.7. OSM has no measured height or ducts. Source: Datenquelle LGL, dl-de/by-2-0 (Daten verändert); © OpenStreetMap contributors (ODbL 1.0). Community mapping, not survey accuracy. Numeric source plan and provenance in `source/joint-topview.json`.

## Plan decision before opening new holdouts
Use same best failed joint cameras and same physical square face nearest candidate orientation modulo 90°, compare old model with one OSM-supported plan (centre local 11.989,2.688; width 3.95m; 45°; all prior heights unchanged). Criterion predeclared: combined old FIT-anchor RMS must not worsen; no individual view RMS increase >20px. This is a fixed-camera diagnostic, not refitting either photo. No new check pixels read.

| Photo | Old model old-fit anchor RMS px | OSM-plan diagnostic RMS px |
|---|---:|---:|
| 28B_01.jpg | 112.42 | 133.41 |
| 28B_02.jpg | 376.71 | 481.35 |
| Combined | 247.21 | 313.06 |
**Rejected**: worsens both views under fixed cameras; no geometry changed. The OSM plan itself is useful independent evidence for a future measured survey, but these failed joint cameras cannot justify changing accessory locations now. Canopy plan is mapped but photos do not independently establish its height/post layout; door plane and ducts remain uncertain. No geometry/clearance/budget check or source mass changed.

## Old and new frozen check tables
All errors in native px, no point moved or dropped. Old points previously influenced prior model/fit, so historical and fixed-camera values are diagnostics only. New marks frozen before one-round solver; no new mark used in selection or plan decision. “NC” means no supported 3D correspondence or behind the actual fixed camera. Numeric values marked NC correspondence are conditional only. Since no geometry was changed, before and after retained model projections are identical. These large errors are evidence of failure, not independently accepted calibration.

### 28B_01.jpg — 7 historical checks
| Landmark ID | Native pixel | Original per-point error | Prior post-adjustment | Fixed retained before/after | Failed joint candidate |
|---|---:|---:|---:|---:|---:|
| pyr-front-first-mullion-eave | (704, 523) | 5.05 | 5.05 | 97.96 / 97.96 | 18.88 |
| pyr-front-center-mullion-eave | (793, 526) | 16.60 | 16.60 | 91.49 / 91.49 | 24.84 |
| pyr-front-third-mullion-eave | (919, 531) | 14.42 | 14.42 | 116.27 / 116.27 | 21.70 |
| pyr-front-first-mullion-base | (697, 879) | 3.48 | 3.48 | 46.32 / 46.32 | 18.18 |
| pyr-front-center-mullion-base | (785, 878) | 16.30 | 16.30 | 51.00 / 51.00 | 33.34 |
| hall-roof-ne-corner | (503, 318) | 53.87 | 53.87 | 13.11 / 13.11 | 13.11 |
| hall-tall-duct-outlet | (265, 505) | 158.57 | 158.57 | 90.78 / 90.78 | NC |

### 28B_01.jpg — 7 new independent checks
| Landmark ID | Native pixel | Fixed retained before/after | Failed joint candidate | Mapping status |
|---|---:|---:|---:|---|
| p1-pyr-front-third-mullion-base | (909, 873) | 88.50 / 88.50 | 8.42 | five-bay/crossbar model assumption, not measured frame geometry |
| p1-pyr-front-fourth-mullion-base | (998, 870) | 89.06 / 89.06 | 11.98 | five-bay/crossbar model assumption, not measured frame geometry |
| p1-pyr-front-left-crossbar | (601, 616) | 178.65 / 178.65 | 63.03 | five-bay/crossbar model assumption, not measured frame geometry |
| p1-hall-glazed-wall-corner-base | (587, 800) | 241.08 / 241.08 | 241.08 | NC correspondence: conditional projection of chosen raw hall roof corner to DGM ground; actual wall may be inset under overhang; numeric projection conditional only, excluded from RMS |
| p1-tall-duct-foot | (293, 737) | 281.47 / 281.47 | NC | existing approximate duct base center; candidate NC |
| p1-short-duct-mouth | (156, 564) | 193.61 / 193.61 | NC | leftmost projected cap lip of exact retained tube ring; depth not surveyed; candidate NC |
| p1-canopy-visible-roof-tip | (1309, 530) | NC / NC | NC | NC: canopy corner identity uncertain from oblique image; neither height nor post/roof corner was joint-solved; retained NC (ambiguous/behind camera); candidate NC |
Numeric independent diagnostic subsets retained 5/7 RMS 181.32 max 281.47; failed candidate 3/7 RMS 37.36 max 63.03. These are not accepted FIT measurements because joint calibration failed; off-screen/projected-only and NC items remain explicit in numeric JSON.

### 28B_02.jpg — 7 historical checks
| Landmark ID | Native pixel | Original per-point error | Prior post-adjustment | Fixed retained before/after | Failed joint candidate |
|---|---:|---:|---:|---:|---:|
| door-center-top | (1430, 449) | 1.61 | 1.63 | NC / NC | 8.48 |
| door-center-bottom | (1428, 817) | 2.92 | 2.94 | NC / NC | 5.90 |
| door-transom-left-top | (1250, 348) | 9.11 | 9.12 | NC / NC | NC |
| door-transom-right-top | (1640, 284) | 27.97 | 27.98 | NC / NC | NC |
| pyr-front-left-eave | (472, 463) | 357.53 | 110.99 | 269.23 / 269.23 | 15.19 |
| pyr-front-left-base | (466, 755) | 350.72 | 102.12 | 233.02 / 233.02 | 20.45 |
| entry-left-column-foot | (1170, 790) | 30.09 | 99.85 | NC / NC | NC |

### 28B_02.jpg — 7 new independent checks
| Landmark ID | Native pixel | Fixed retained before/after | Failed joint candidate | Mapping status |
|---|---:|---:|---:|---|
| p2-pyr-first-mullion-base | (550, 751) | 238.08 / 238.08 | 16.91 | five-bay/crossbar model assumption, not measured frame geometry |
| p2-pyr-third-mullion-eave | (739, 481) | 335.32 / 335.32 | 15.97 | five-bay/crossbar model assumption, not measured frame geometry |
| p2-pyr-center-crossbar | (632, 554) | 276.20 / 276.20 | 37.88 | five-bay/crossbar model assumption, not measured frame geometry |
| p2-door-left-handle-center | (1406, 650) | NC / NC | NC | leftmost projected retained handle center; prior approximate size; retained NC (ambiguous/behind camera); candidate NC |
| p2-door-right-handle-center | (1449, 650) | NC / NC | NC | rightmost projected retained handle center; prior approximate size; retained NC (ambiguous/behind camera); candidate NC |
| p2-canopy-far-left-post-foot | (808, 770) | NC / NC | NC | leftmost projected hall-side support foot among positive-depth retained posts; correspondence approximate or NC if not enough visible-depth supports; retained NC (ambiguous/behind camera); candidate NC |
| p2-canopy-right-post-foot | (1744, 813) | NC / NC | NC | rightmost projected hall-side support foot among positive-depth retained posts; correspondence approximate or NC if not enough visible-depth supports; retained NC (ambiguous/behind camera); candidate NC |
Numeric independent diagnostic subsets retained 3/7 RMS 286.01 max 335.32; failed candidate 3/7 RMS 25.66 max 37.88. These are not accepted FIT measurements because joint calibration failed; off-screen/projected-only and NC items remain explicit in numeric JSON.

## Same camera generated-only evidence
Fixed joint cameras rendered twice against exact retained GLB. Byte-identical 2000×1333 PNGs (before / after), not two different geometries:
- Camera 1 `ae7c53b6f0c60cd12424cc6bd09c7dda45aefe636752ca797de04ac062b828c2`
- Camera 2 `9e57054354c06bddf6c47fecee802b43a7aeca8dd6a66c7f3dea0d878e7783f3`
In first generated view the hall corner projects plausibly but occludes left part of the pyramid and relative eaves/ducts differ. In second view the old pyramid is too close/large and the double door is outside the visible camera direction. This is the visual failure, not a photo-validated placement. Standard before views and fixed-camera same-view images only supplied separately; no reference images or photo blends.

## Reproduce
Optional analysis-only numerical tools: `node scripts/export-joint-source.mjs <outside-Git-folder>` from this experiment (full path if repo root), `python scripts/joint-solve.py <folder> <output-json>` (NumPy 2.2.6, SciPy 1.15.3, Shapely 2.1.2), `python scripts/joint-plan-diagnostic.py` and `python scripts/joint-check-report.py` from repository/experiment paths (read frozen committed results), `node scripts/render-joint-views.mjs <result-json> <outside-Git-folder>` using configured Chromium. No runtime dependency or live network required. Rerunning solver reproduces the one fixed family, not a request for iterative tuning.

NC: exact surveyed image-corner identity, camera intrinsics/exposure/actual camera locations, roof/door/canopy/duct 3D placement and height, source photo likeness; real GPU/Windows/phone FPS and photos on unobserved facades also NC. No asset license changed and no new textures.

## Unchanged-model verification

- Exact starting head `b3ca47d2e49d746053a21d41d0af77986eed7c94` hosted Review checks run `53204675755` completed **8/8 success** before this analysis follow-up. Analysis-only files added; no changed GLBs, packed model files, collider sources, acceptance fixtures, source mass geometry or shared runtime code.
- `node experiments/v04-sportzentrum/scripts/build.mjs --check`: deterministic unchanged six GLBs and split collider outputs. Combined runtime near 4804 triangles / 8 draws / 407692 bytes, far 698 / 2 / 62112; unchanged original combined limits 30000/8/2MiB and 1500/2.
- Existing model + runtime test entrypoints: **13 pass / 0 fail / 0 NC** (9 model, 4 runtime), two split scene checks each **3/3 pass**: 2459 road segments each, no crossings, zero reachable wall/collider limit failures, foundation supports 278/683, minimum depths 3.14/0.90m respectively.
- Exact `node scripts/buildings/build-buildings.mjs --check`: all 52 files match. `node scripts/ci/run.mjs build`: **4 pass / 0 fail / 0 NC** (npm ci, typecheck/build, world license, manifest).
- Unchanged building kit `verify sportzentrum`: **42 pass / 0 fail / 3 NC** (closed-surface checks near/far not required by existing config, picture/photo check omitted by verify because separately executed fixed-camera renders). Actual camera projection FIT intentionally **failed**, not represented as a kit pass. No warnings in fixed-camera renderer. All 14 new check pixels programmatically confirmed disjoint from prior and current fit pixels.
