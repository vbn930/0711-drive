# Street furniture integration

Standalone procedural metre-scale meshes (`src/streetFurniture/`) and precomputed OSM placement asset (`assets/world/street-furniture.json`, schema `campus-street-furniture/0.1`, ODbL 1.0). No new textures, external dependencies, or runtime edits yet.

## Coordinate & model conventions

- Positive Y is up, origin is bottom centre (`y = 0` at ground level); `heading` is Three.js Y yaw in radians (`+Z` turns toward `+X`).
- Sign face and bench seat face `+Z`; road lamp arm and bin body extend toward `+X`; U-cycle rack lies along `X` (0.90 m × 0.90 m, 0.048 m tube, 1.0 m row spacing).
- Traffic sign plates sit at `z = 0.040..0.050 m` (10 mm clear of the 0.030 m pole radius) with non-overlapping border rings and `0.012 m` foreground layer spacing, verified flicker-free across 2–80 m with the game camera (`PerspectiveCamera(58, aspect, 0.25, 750)`). Round signs (`240`, `260`, `239`, `250`, and the `30` circle in `274.1`) use 16 sides near and 8 sides far.
- Lamp lenses (`roadLamp` and `pedestrianLamp`, near and far) carry per-vertex `emissiveMask = 1` (all other vertices `0`). Call `setStreetFurnitureNightGlow(level)` with `level` in `[0, 1]` to glow only lamp lenses via one shared uniform (`uLampGlow`) with no real light sources and no extra draw calls.
- Curbs (0.12 m) and campus sculptures are intentionally excluded.

## Batching, sharing & disposal

- `createStreetFurnitureSector(placements)` merges all static furniture in a zone (across all 17 kinds and both LODs) into **one `THREE.Mesh`** (**1 draw call per non-empty zone**, `0` when empty).
- Source template shapes (`getSharedStreetFurnitureGeometry`) and the vertex-colored `MeshStandardMaterial` (`getSharedStreetFurnitureMaterial`) are cached and shared across all zones.
- Calling `sector.dispose()` detaches `sector.root` and disposes only that zone's merged `BufferGeometry`, leaving the shared material and source templates intact so repeated chunk mounts/unmounts do not leak GPU geometries or shader programs.

## Triangle counts per instance

| Kind | Near triangles | Far triangles |
|---|---:|---:|
| Road lamp | 72 | 16 |
| Pedestrian lamp | 80 | 16 |
| Sphere bollard | 78 | 18 |
| Post bollard | 56 | 12 |
| U-cycle rack | 60 | 14 |
| Bench | 100 | 24 |
| Bin | 56 | 14 |
| Concrete block | 60 | 12 |
| Sign 205 (Yield) | 26 | 15 |
| Sign 206 (Stop) | 102 | 20 |
| Sign 240 (Shared foot/cycle) | 96 | 20 |
| Sign 260 (No motor vehicles) | 120 | 36 |
| Sign 239 (Footpath) | 92 | 20 |
| Sign 250 (No vehicles) | 104 | 36 |
| Sign 274.1 (30 zone) | 122 | 34 |
| Sign 301 (Priority) | 30 | 19 |
| Sign 314 (Parking) | 32 | 20 |

Near budgets: 60–100 triangles for objects, 160 for signs (far budgets 1/4 of category near limits: 14–24 objects, 40 signs).

## Precomputed placement asset (`assets/world/street-furniture.json`)

- Built deterministically from the pinned OSM XML (`data/osm/SOURCE.json`) by `node scripts/build-street-furniture.mjs` (`--check` verifies identical bytes across two consecutive runs).
- Contains **798 placements across 42 of the 56 chunks** (145 road lamps, 72 pedestrian lamps, 91 benches, 60 bins, 34 post bollards, 256 cycle racks, 140 traffic signs). Every entry includes bilinear DGM1 terrain `y`, `heading`, and `headingEstimated` (false when taken from an OSM `direction` tag, true when estimated from the nearest road).
- Excludes road lanes (97 nodes nudged onto clear verges; 20 bollards and 4 blocked nodes omitted), LoD2 building footprints (11 omitted), and S-Bahn Universität / bus-stop station areas (16 omitted).

## Recommended view-distance & LOD policy

On mobile (baseline 97 draw calls / 217,578 triangles before the S-Bahn station, target ceiling 120 draw calls / 250,000 triangles):
- **Mobile**: view distance **120 m** (mount only zones within 120 m of the camera -> at most **4 zones = +4 draw calls** near the plaza; near LOD within 55 m, far LOD 55–120 m -> ~2,300–7,900 triangles).
- **Desktop**: view distance **220 m** (near LOD within 80 m, far LOD 80–220 m -> 4–6 draw calls near the plaza).

## Exact later hook points (not wired yet)

1. **Asset fetch (`src/main.ts` -> `DriveApp.boot()`)**: fetch `${assetBase}derived/street-furniture.json` inside the `Promise.all([...])` block alongside `createVegetation`, `loadCampusRoads`, and `createSignsLayer` (lines 166–170).
2. **Chunk layer ownership (`src/layers/propsLayer.ts` -> `createPropsLayer()` or a sibling `src/streetFurniture/layer.ts` implementing `ChunkLayer`)**:
   - In `mount(chunk)`: look up `asset.zones[chunk.id]`, build the sector with `createStreetFurnitureSector(...)` at the chosen LOD, and attach `sector.root` to the chunk group (or return it from a dedicated `ChunkLayer` added via `runtime.addLayer(...)` at `src/main.ts` lines 177–181).
   - In `update(x, z, viewDistanceScale)` (called in `DriveApp.boot()` `tick()` right next to `signs.update(...)` at `src/main.ts` line 521): toggle zone visibility beyond the profile view distance (`120 m` mobile / `220 m` desktop × `viewDistanceScale`) and rebuild a zone's sector (`oldSector.dispose()` before replacing) only when it crosses the near/far hysteresis band.
   - In `unmount(chunkId)` and `dispose()`: call `sector.dispose()`.
3. **Shader warmup (`src/main.ts` -> `warmupSceneShaders(...)`, lines 458–466)**: include `{ material: getSharedStreetFurnitureMaterial() }` in `extraMaterials` (or expose it on `props.warmupMaterials`) so the custom `emissiveMask` shader compiles behind the loading screen.
4. **Night lighting (`src/main.ts` / live-weather lighting hook)**: call `setStreetFurnitureNightGlow(nightFactor)` (`0` day -> `1` night) whenever time-of-day lighting updates.
5. **Colliders**: none required initially (matching `src/signs/signsLayer.ts`); if solid bollard/lamp colliders are wanted later, register `CircleCollider`s in `collision.add(...)` at `src/main.ts` lines 227–230.
