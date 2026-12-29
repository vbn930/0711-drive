# Zentrum für Virtuelles Engineering (ZVE) – exterior model experiment

Standalone near/far meshes for **DEBW_52230000Bkv** in `c_2028_21594`. No runtime registration or new textures. All materials are shared building-kit names; no original photograph, trademark, sign text, or visual source image is embedded. The geometry is hand-built from the LGL LoD2 outline, DGM terrain, and architectural photo references. LGL data: dl-de/by-2-0 (modified), see repository notices.

## Evidence and bounds

- **Confirmed source geometry:** chunk origin (-1000, 0, 250); model origin (-932, 0, 420), yaw 0°. Source bounding dimensions 52.54 × 45.29 m; source base -0.91, crest 21.99 (game Y; about 449.09 and 471.99 m NHN); one curved ground ring and two simplified sloping roof polygons. The outline retains curved vertices and shared diagonal chord; simplification uses at most 0.13 m plan chord tolerance on the primary curve and 0.12 m on wing. Existing terrain remains unchanged. Model base -1.35 m; all perimeter samples buried at least 0.53 m. No invented detailed mound landscape.
- **Confirmed architecture:** rounded four-storey upper block transitioning to straight/formal edges; low elongated two-storey east connector adjoining older IAO; white aluminium envelope and alternating glazing and coloured aluminium panels; entrance approached via ramp. Real roof tiers and connection matter, while the two-polygon LoD2 roof is simplified.
- **Estimated geometry:** main flat interior roof at Y20.1 surrounded by source-aligned folded upper cap up to 21.99. Middle flat roof Y17.1 and low flat east roof Y9.1 connected by two sloped bands. These are geometric compromises, not measured elevations. The far roof silhouette shares near geometry. Source outline/top remain aligned (kit best shift zero; average roof height difference 0.60 m; 100% source roof-cell coverage). Reducing the fold width further produced a -1.5 m kit best-shift failure; no waiver or threshold change was applied.
- **Estimated façade:** four recessed curved window ribbons on the primary mass, visually estimated sill/head levels, 1.48 m nominal tilted modules and wider coloured side returns. Blue/cyan, grey and amber vary within rows; no solid colour floor. Predominantly white shell and spandrel bands. The brief's roughly 32% glass-to-wall ratio is a visual target, not a measured site area; exact module counts, window ratio, finish hues, and colour sequence are **not found**. Upper north/unseen surfaces are simplified, not asserted as exact.
- **Estimated entrance:** central east indentation, tall glazing capped by white overhang, diagonal white shell, curved revolving-door envelope, connected paved landing, ramp and adjoining steps/railings. The precise entrance position, ramp run/grade, accessibility compliance and dimensions are **not checked**; the short model approach is illustrative, and reaches the repo DGM grade. Actual operation and interiors are not modeled. Dark triangular horizontal louvers on the folded middle tier are reference-informed approximations; exact slat count/dimensions not found. The main and mid-tier roof are flat internally; the extent and inclination of the folded transition remain estimated owing to source simplification.
- Concrete retaining plinth follows sampled local terrain around the main/east footprint; green mound is existing DGM/ground surface. Exact retaining wall levels and landscaping are not surveyed.

## References (viewing only, not redistribution authorization)

- [UNStudio project](https://www.unstudio.com/projects/further/centre-for-virtual-engineering/) — architect; project description and directly inspected curved façade image: white wrap, sawtooth windows, blue/amber/grey variation, lower sloped envelope.
- [BauNetz Wissen – electrical](https://www.baunetzwissen.de/elektro/objekte/buero-gewerbe/zentrum-fuer-virtuelles-engineering-zve-in-stuttgart-3023103/gallery-1/4) — project/gallery text, four-storey mass, two-storey connection, ramp from Nobelstraße, sandwich elements. Photos credited to Christian Richters/Fraunhofer/UNStudio/AS Plan; no reproduction grant assumed.
- [B+K structural engineers](https://bksi.de/de/projekte/neubau-zentrum-fuer-virtuelles-engineering-stuttgart) — project and directly inspected [rounded mass](https://bksi.de/sites/default/files/2022-11/ZVE%20Slide%201.jpg) and [window detail](https://bksi.de/sites/default/files/2023-01/Slide%207.jpg); confirmed deep coloured aluminium returns, curved ribbon.
- [DBZ architectural photo](https://www.dbz.de/imgs/102440804_c237b27f20.jpg) — directly inspected: distinct intermediate/low tiers, sweeping white shell, triangular dark horizontal louver inset, two-storey east glazing. Photo copyright not cleared.
- [Bundesbau BW entrance image](https://www.bundesbau-bw.de/fileadmin/user_upload/Bundesbau/Projekte/Betriebsleitung/Zentrum_fuer_Virtuelles_Engineering_fuer_das_Fraunhofer-Institut_fuer_Arbeitswirtschaft_und_Organisation__Stuttgart/BL_FraunhoferInstitut_AO_Stuttgart_Content3.jpg) — directly inspected: recessed curved revolving-glass entry below folded white canopy and paved approach. Exact geo/size not measured.
- [Schüco manufacturer project image](https://www.schueco.com/resource/blob/81138/2a6a5d59f8e73135c13e4480adb262b4/3082a01-data.jpg) — coordinator's direct photo observation of wide coloured sawtooth returns and grass mound. No image reproduced.
- Coordinator-supplied Mapillary pkeys [503612392698103](https://www.mapillary.com/app/?pKey=503612392698103), [1647230489781954](https://www.mapillary.com/app/?pKey=1647230489781954), [1135963364702269](https://www.mapillary.com/app/?pKey=1135963364702269), [24570129015973620](https://www.mapillary.com/app/?pKey=24570129015973620), [5206185779424956](https://www.mapillary.com/app/?pKey=5206185779424956) — viewer and direct thumbnail returned inaccessible/503 in this environment, **not checked**. Coordinator identifies CC BY-SA 4.0; license not independently verified. No coordinates extracted.

## Build and verification

```sh
node experiments/v04-zve/scripts/build.mjs
node experiments/v04-zve/scripts/build.mjs --check
node --test experiments/v04-zve/scripts/model.test.mjs
node tools/building-kit/kit.mjs check zve
```

| LOD | Triangles | Draw calls | Bytes | Embedded images/textures |
|---|---:|---:|---:|---:|
| Near | 11,050 | 4 | 716,256 | 0 / 0 |
| Far | 1,490 | 2 | 98,092 | 0 / 0 |

7 deterministic local tests pass. Building kit: 41 pass, 0 fail, 0 accepted exceptions, 2 not checked, 25 synthetic renders (headless software GL). Automated photo comparison and visual-quality adjudication remain not checked; reference-photo redistribution is not authorized. Independently ray-tested flat roof tiers, all four main ribbons at both LODs, low wing glazing, continuous descending ramp-to-door landing, foundation burial, deterministic bytes, limits, and all strict geometric/world criteria. Near/far source bounds differ by at most 0.54 m. Existing GLB/GLB.gz unchanged. Game integration, real GPU, real mobile/Windows performance not checked.
