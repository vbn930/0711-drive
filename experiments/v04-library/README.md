# Universitätsbibliothek (Pfaffenwaldring 55) — v0.4 Trial

Standalone trial testing (1) whether COLMAP 4.2.1 sparse reconstruction from existing open street-level and campus photos helps measure a complex building, and (2) a standalone Sculta 0.6.0 model of Universitätsbibliothek (`DEBW_5221000Qyf4`, OSM relation `1524005`) using the shared procedural material library from `experiments/v04-buildings/materials/`.

**No photograph is used as a texture, and no photo or photo-derived file is stored in the repository.** All reference photos are listed as links in `sources.json`.

## Commands

Run from the repository root with Node 26 on the PATH:

```
npx vite --config experiments/v04-library/vite.config.mjs                    # comparison page (port 4192)
node experiments/v04-library/scripts/build-models.mjs [--check]              # near + far GLB (needs Sculta 0.6.0)
node experiments/v04-library/scripts/verify.mjs                              # measures budgets, writes verify.json
node experiments/v04-library/scripts/screenshots.mjs <folder> [filter]       # renders comparison views
```

Page: http://127.0.0.1:4192/experiments/v04-library/viewer/index.html

## Budgets

| Model | Triangles | Draw calls | File | Limit |
| --- | --- | --- | --- | --- |
| `library.glb` | 14,836 | 8 | 0.70 MB | 30,000 / 8 / 2 MB |
| `library-far.glb` | 1,252 | 2 | 0.06 MB | 1,500 / 2 |

Uses 8 materials from the existing shared material set (`concrete_precast`, `glass`, `window_frame`, `roof_gravel`, `metal_panel`, `grass`, `paving`, `render`), adding 0 new textures.

## Position

Origin `(-303.204, 0, -135.419)` in campus world coordinates, rotated `-3.9027°` about Y, replacing LoD2 `DEBW_5221000Qyf4` (which combines the library wings and the joined Hörsaal V55).

## Confirmed vs estimated

- **Confirmed (LoD2 / LGL orthophoto / DGM1):** total footprint (`44.21 × 47.16 m`), north wing (`28.85 × 8.99 m`, roof `16.16 m`), plaza level (`5.08 m`), inner courtyard (`15.3 × 15.1 m`), flush join with NWZ I (`DEBW_5221000QfQm`) on the west, joined Hörsaal V55 (`25.37 m` copper-green hipped roof) on the south, SE annex (`16.07 m`), raised north lawn trapezoid.
- **Measured in reference photos fitted to LoD2:** soffit height (`3.75 m` above plaza), two white-framed ribbon window bands (`1.42 m` and `1.45 m`), spandrel/parapet bands (`1.60 / 1.62 / 1.24 m`), `1.803 m` panel/window module, `0.55 m` square concrete columns at `5.41 m` pitch, `2.8 m` colonnade overhang (`4.5 m` entrance recess), two cobalt-blue cylindrical revolving doors (`2.0 m` dia × `2.5 m`), `"Universitätsbibliothek"` white lettering, NE open concrete deck & footbridge, disc-shaped lamps.
- **Estimated:** west wing continuation behind NWZ I (no photo of W face), south V55 facade details (Mapillary S-side photos had bad GPS in a residential street), interior courtyard wall details, small window reveal depths (`~0.10 m`), exact door-mat radius and lamp spacing.

## Sources

Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert). © OpenStreetMap contributors (ODbL). Reference photo links and tool checksums are in `sources.json`.
