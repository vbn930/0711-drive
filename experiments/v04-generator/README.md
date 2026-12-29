# v0.4 Building Generator

Pure-JS procedural building generator, validator, presets, and CLI pipeline for Vaihingen Drive v0.4. Uses only the shared procedural materials in `experiments/v04-buildings/materials/` — **no photograph is stored in the repo or used as a texture**.

## Quick Start: Add a Building in 4 Steps

1. **Draft a starter card from LoD2 + DGM1 terrain** (never invents confirmed values):
   ```powershell
   node experiments/v04-generator/scripts/draft-card.mjs <LoD2_ID> --preset punched_concrete --id my-building --name-ko "건물 이름" --out experiments/v04-generator/cards/my-building.json
   ```
2. **Edit the card** using reference photos (mark confirmed facts `"confirmed"`, visual guesses `"estimated"`, unseen parts `"not_found"`).
3. **Validate, build GLBs, check watertightness, and capture shots** in one command:
   ```powershell
   node experiments/v04-generator/scripts/make-building.mjs experiments/v04-generator/cards/my-building.json --no-shots
   # With comparison server running on port 4192, add --shots <outDir> --compare-photo <localPhotoPath>
   ```
4. **Rebuild all cards + `glb/index.json` summary table** (or `--check` for byte-for-byte determinism):
   ```powershell
   node experiments/v04-generator/scripts/make-all.mjs
   node experiments/v04-generator/scripts/make-all.mjs --check
   ```

## Commands

Run from the repository root with Node 26 on PATH. Install dependencies with `npm ci`.
To build an existing card with the checked-in campus data:

```powershell
node experiments/v04-generator/scripts/make-building.mjs experiments/v04-generator/cards/informatik.json --no-shots
```

Drafting, validation, GLB generation, determinism checks, and the viewer use
checked-in data. Render-only captures need a running viewer and Google Chrome.
Fitted photo comparisons also require a local reference image and matching
calibration supplied in the card. The ETI II and HdM cards ship without
photo calibration.

```powershell
node experiments/v04-generator/scripts/make-all.mjs [--check]          # build all cards + glb/index.json
node experiments/v04-generator/scripts/make-building.mjs <card.json>   # single-building pipeline
node experiments/v04-generator/scripts/draft-card.mjs <LoD2_ID>        # starter card from LoD2 + terrain
node --test --test-concurrency=1 experiments/v04-generator/test/generator.test.mjs experiments/v04-generator/test/photo-frame.test.mjs # includes Chrome viewer test
npx.cmd vite --config experiments/v04-generator/vite.config.mjs        # comparison viewer on http://127.0.0.1:4192/experiments/v04-generator/viewer/index.html
```

## Card Fields, Presets & Series

- **Provenance**: Every value uses `{ "value": ..., "status": "confirmed" | "estimated" | "not_found" }`.
- **Presets** (`"preset": "<name>"`):
  - `dormitory_plaster` — warm beige render, punched two-sash windows, white frames, green flat roof.
  - `institute_ribbon` — horizontal corrugated silver metal, continuous ribbon bands, transom rail + grouped white screens.
  - `punched_concrete` — light grey precast concrete, square/rectangular punched windows, flat gravel roof.
  - `metal_panel` — silver-grey metal panels with subtle joints, full-height windows, open/closed vent flaps.
- **Series inheritance**: Sibling buildings can set `"extends": "./allmandring-26e.json"` and override only `id`, `name`, `address`, `lod2Ids`, and any differing fields.
- **Big Shape (`volumes`)**: Optional array of `{ id, outline, bottomY, topY, storeys?, wall?, roof?, faces?, columns?, cuts? }` for overhangs on columns (with closed undersides and car-height-only colliders), stepped heights, and real 3D recessed entrance cuts. Omit `volumes` to extrude the LoD2 footprint directly.
- **Reusable entrance options**: `door: "metal_glass" | "recessed_glass" | "glass_double" | "solid"`, terrain-following `ramp` with sloped railings, `canopy`, and `objects` (`bollard`, `stele` with colliders).

## Common Mistakes
- **Window crossing a floor band**: `head` on `punched`/`band` windows must be `<= storeyHeight - bandHeight` (validator rejects overlaps).
- **Forgetting `textureOrientation: "horizontal"`**: `metal_corrugated` defaults to vertical ribs; set `"horizontal"` for horizontal ribbed cladding.
- **Putting a local photo inside the repo**: Reference photos belong only in private `DOC/` folders and are passed to `--compare-photo` at capture time.

A fitted comparison requires annotated `photoFit.correspondences` and the original photo dimensions. The comparison shows the solver and framebuffer RMS in source pixels. It rejects a projection mismatch above 1 px, a measured RMS above 12 px or a worst mark above 20 px. Set `fitDistortion` for a photo that needs radial rectification. A window mark may be a box for a whole opening or `{ "box": [left, top, right, bottom], "bandSegment": true }` for a visible section of a longer ribbon.

An entrance can specify `paintedNumber` with provenance-wrapped `text`, `colour`, `side`, `heightAboveGround`, and `letterHeight` fields. Text accepts up to eight capital letters or digits. Left and right are relative to someone facing the entrance. Heights are in metres and the ground height refers to the baseline. The optional `jambGap` defaults to 0.22 m. Lettering uses the existing façade material with coloured near-model geometry.

## Credits
Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert). © OpenStreetMap contributors (ODbL).
