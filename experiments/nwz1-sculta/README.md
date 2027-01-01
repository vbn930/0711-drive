# NWZ I at Pfaffenwaldring 55

Standalone Sculta 0.6.0 model of DEBW_5221000QfQm, with a separate distant variant. The preview places it beside the finished library (DEBW_5221000Qyf4) and NWZ II. The collision proposal remains illustrative.

| Model | Triangles | Draw calls | Bytes |
|---|---:|---:|---:|
| Near | 29,682 | 6 | 1,720,540 |
| Far | 1,478 | 2 | 87,556 |

Both GLBs reference shared materials and embed zero textures. The near model has seven uninterrupted end galleries, recessed stairs at both ends, seven framed window rows and a plain wall above. A low slotted plant box, silver elbows and masts distinguish the roof. The far model simplifies the gallery profile, stairs, frames and plant details.

## Build and inspect

Set `SCULTA` to the Sculta 0.6.0 executable and run from the repository root.

```sh
node experiments/nwz1-sculta/build-models.mjs
node experiments/nwz1-sculta/build-models.mjs --check
node experiments/nwz1-sculta/verify.mjs
```

Update `validation.json` with `verify.mjs --write` after rebuilding. Sculta checks source solids. The verifier checks the packed meshes for closed, consistently oriented geometry and enforces the triangle and draw-call limits. Two Windows rebuilds matched the checked-in GLBs byte for byte.

Start the campus preview server, then write screenshots to a directory outside the repository.

```sh
node node_modules/vite/bin/vite.js --config experiments/v04-library/vite.config.mjs --port 4217
node experiments/nwz1-sculta/screenshots.mjs <output-directory>
```

The 30 and 100 m views clear nearby LoD2 buildings from the sightline. The photo comparisons, overhead, night and far views retain campus context.

## Placement and estimates

Place at world `(-332, 0, -56.5)`, yaw `-3.8682499°`, scale 1. Sculta uses metres, Z-up; GLB uses Y-up. The tower retains the LoD2-aligned 127.9 m length and 49.3 m main roof edge. The upper plant reaches 55.92 m before the estimated masts.

A fit to the 2015 north crop gives a pitch close to 4 m. The model uses an estimated 4.08 m pitch and raises the first gallery deck to 20.35 m. The top gallery deck sits 4.47 m below the roof edge. The estimated open-storey deck and soffit are 14.65 and 19.50 m. The north podium joins the library at its west return, with an estimated roof step between the two. The terrain, podium and join are previewed at game coordinates. Exact roof fittings, stair treads, window subdivisions and the lower wings remain simplified. See [metadata.json](metadata.json) for the photo fit, dimensions and source links.

Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert). Photos were used for reference only.
