# Street furniture integration

Standalone procedural metre-scale meshes (`src/streetFurniture/`), runtime chunk layer (`src/streetFurniture/layer.ts`), and precomputed OSM placement asset (`assets/world/street-furniture.json`, schema `campus-street-furniture/0.1`, ODbL 1.0). No new textures or external dependencies.

## Coordinate & model conventions

- Positive Y is up, origin is bottom centre (`y = 0` at ground level); `heading` is Three.js Y yaw in radians (`+Z` turns toward `+X`).
- Sign face and bench seat face `+Z`; road lamp arm and bin body extend toward `+X`; U-cycle rack lies along `X` (0.90 m × 0.90 m, 0.048 m tube, 1.0 m row spacing).
- Traffic sign plates sit at `z = 0.040..0.050 m` (10 mm clear of the 0.030 m pole radius) with non-overlapping border rings and `0.012 m` foreground layer spacing, verified flicker-free across 2–80 m with the game camera (`PerspectiveCamera(58, aspect, 0.25, 750)`). Round signs (`240`, `260`, `239`, `250`, and the `30` circle in `274.1`) use 16 sides near and 8 sides far.
- Lamp lenses (`roadLamp` and `pedestrianLamp`, near and far) carry per-vertex `emissiveMask = 1` (all other vertices `0`). Call `setStreetFurnitureNightGlow(level)` with `level` in `[0, 1]` to glow only lamp lenses via one shared uniform (`uLampGlow`) with no real light sources and no extra draw calls.
- Curbs (0.12 m) and campus sculptures are not in the prepared asset. At run time `createStreetFurnitureLayer` appends the four placed sculpture rows from `src/sculptures/placements.ts` (the fifth, `sculptureBalance`, is authored but not placed). Their four closed base footprints and 28 base-wall segment colliders are registered as static layer geometry before physics, independent of LOD and chunk residency.

## Batching, sharing & disposal

- `createStreetFurnitureSector(placements)` merges all static furniture in a zone (the 17 prepared-asset kinds plus the 5 sculpture kinds, both LODs — 22 kinds in total) into **one `THREE.Mesh`** (**1 draw call per non-empty zone**, `0` when empty).
- Source template shapes (`getSharedStreetFurnitureGeometry`) and the vertex-colored `MeshStandardMaterial` (`getSharedStreetFurnitureMaterial`) are cached and shared across all zones.
- Calling `sector.dispose()` detaches `sector.root` and disposes only that zone's merged `BufferGeometry`, leaving the shared material and source templates intact so repeated chunk mounts/unmounts do not leak GPU geometries or shader programs.

## Triangle counts per instance

| Kind | Near triangles | Far triangles |
|---|---:|---:|
| Road lamp | 64 | 16 |
| Pedestrian lamp | 72 | 16 |
| Sphere bollard | 78 | 18 |
| Post bollard | 56 | 12 |
| U-cycle rack | 60 | 14 |
| Bench | 100 | 24 |
| Bin | 56 | 14 |
| Concrete block | 60 | 12 |
| Sign 205 (Yield) | 26 | 15 |
| Sign 206 (Stop) | 102 | 20 |
| Sign 240 (Shared foot/cycle) | 130 | 20 |
| Sign 260 (No motor vehicles) | 151 | 36 |
| Sign 239 (Footpath) | 92 | 20 |
| Sign 250 (No vehicles) | 104 | 36 |
| Sign 274.1 (30 zone) | 122 | 34 |
| Sign 301 (Priority) | 30 | 19 |
| Sign 314 (Parking) | 32 | 20 |

Near budgets: 60–100 triangles for objects, 160 for signs (far budgets 1/4 of category near limits: 14–24 objects, 40 signs).

## Precomputed placement asset (`assets/world/street-furniture.json`)

- Built deterministically from the pinned OSM XML (`data/osm/SOURCE.json`) by `node scripts/build-street-furniture.mjs` (`--check` verifies identical bytes across two consecutive runs).
- Contains **797 placements across 42 of the 56 chunks** (145 road lamps, 72 pedestrian lamps, 90 benches, 60 bins, 34 post bollards, 256 cycle racks, 140 traffic signs). Every entry includes bilinear DGM1 terrain `y`, `heading`, and `headingEstimated` (false when taken from an OSM `direction` tag, true when estimated from the nearest road).
- Excludes road lanes (97 nodes nudged onto clear verges; 20 bollards and 4 blocked nodes omitted), LoD2 + hand-made building footprints (12 omitted, including 1 bench near Mensa), and S-Bahn Universität / bus-stop station areas + `station.json` footprints/colliders (16 omitted).

## Recommended view-distance & LOD policy

Zones are culled at the profile view distance and merged to one draw call each; within a visible zone, each placement picks its own near/far LOD from its distance to the camera, so one 250 m chunk does not force every prop to near detail:
- **Mobile**: lamps and signs stay visible to **120 m** with near LOD within **55 m**; compact ground props (racks, benches, bins, bollards, blocks) have **80 m** view and **28 m** near LOD. Near the S-Bahn plaza this draws 4 zones with ~4,000 triangles (was 15,212 with zone-wide near LOD).
- **Desktop**: view distance **220 m**, near LOD within **80 m** for all kinds (4–6 draws near the plaza).

## Runtime integration (wired in `src/streetFurniture/layer.ts` & `src/main.ts`)

1. **Asset fetch (`src/main.ts` -> `DriveApp.boot()`)**: fetches `${assetBase}derived/street-furniture.json` via `createStreetFurnitureLayer(assetBase, runtime.heights, profile)` inside `Promise.all([...])` with `adoptBootResource` and graceful fallback.
2. **Chunk layer (`src/streetFurniture/layer.ts`)**: mounted via `runtime.addLayer(streetFurniture.layer)`; `streetFurniture.update(x, z, viewDistanceScale)` runs in `snapView()` and `tick()`, culling zones beyond `120 m` (mobile) / `220 m` (desktop) and choosing per-placement near/far LOD at `55 m` / `80 m` (compact ground props `28 m` / `80 m` mobile/desktop, mobile view `80 m`), chosen from a 4 m camera grid cell with a 1 m boundary margin and a 16 m teleport snap so border jitter does not rebuild while teleported poses stay deterministic. Rebuilds reuse prepared world-space geometry per placement and LOD.
3. **Shader warmup (`src/main.ts` -> `warmupSceneShaders(...)`)**: registers `streetFurniture.warmupMaterials` (`getSharedStreetFurnitureMaterial()`).
4. **Night lighting (`src/main.ts` -> `setTimeOfDay()`)**: calls `setStreetFurnitureNightGlow(light.windows > 0 ? 1 : 0)`.
5. **Lightweight colliders (`src/main.ts` -> `collision.add(streetFurniture.colliders)`)**: registers 251 physical `CircleCollider`s for vertical poles and bollards (`roadLamp`: 0.12 m, `pedestrianLamp`: 0.10 m, `postBollard`: 0.10 m, `sphereBollard`: 0.22 m). Benches, bins, cycle racks, and signs remain pass-through.
