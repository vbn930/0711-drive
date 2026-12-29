# Street furniture integration

Standalone procedural meter-scale meshes. No new textures, dependencies or changes to existing runtime files. Positive Y is up, origin is bottom centre; heading is Three Y yaw in radians (+Z turns toward +X). The sign face is +Z, the bench faces +Z, road lamp arm and bin front +X, U-rack along X. U-rack 0.90 m width, 0.90 m height, 0.048 m tube, 1.0 m spacing is a placement rule. Curb (0.12 m) and sculptures intentionally excluded.

Use `createStreetFurnitureSector([{kind, lod:'near', x, y, z, heading}])`, mount `sector.root` in the relevant chunk scene; obtain height and heading from authoritative world data; split rows by kind and chosen LOD. At unload or LOD rebuild call `sector.dispose()` before replacing/removing the group. Hook later in `src/layers/propsLayer.ts` when it owns the sector, then wire its load/update/unload lifecycle in `src/main.ts` as needed. Do not mount both LODs for the same object. LOD policy/streaming and placements are left to integration. Counts are base color-pass instance triangles and draw calls; shadows/postprocessing may increase actual GPU draws. Each occupied kind+LOD batch is one InstancedMesh and all batches share one vertex-color MeshStandardMaterial per sector. Empty sectors allocate no geometry/material; 17 draws with every kind at one LOD, at most 34 if both LODs are represented. Mobile total budget 120 draws / 250,000 triangles is not guaranteed by this module alone. Aggregate actual loaded-sector counts at runtime.

| Kind | Near triangles | Far triangles |
|---|---:|---:|
| Road lamp |72|14|
| Pedestrian lamp |80|16|
| Sphere bollard |78|18|
| Post bollard |56|12|
| U-cycle rack |60|14|
| Bench |100|24|
| Bin |56|14|
| Concrete block |60|12|
| Sign 205 |21|11|
| Sign 206 |76|20|
| Sign 240 |80|20|
| Sign 260 |62|20|
| Sign 239 |76|20|
| Sign 250 |66|20|
| Sign 274.1 |76|20|
| Sign 301 |25|15|
| Sign 314 |30|18|

Far limits are 1/4 of category near budgets (not necessarily 1/4 of a sparse near mesh's actual count). Far pictograms are simplified to silhouettes/color regions; signs are stylized untextured models, not exact regulatory graphics. Night preview is static Three.js lighting, not tested with game headlights, emissive lamps, retroreflection, actual mobile GPU, shadow performance or game-wide budget. No world placements or collider changes.
