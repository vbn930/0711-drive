# WeatherEffects: renderer-only candidate

Base revision `2dd9a2f8ae31b3aee32fdffe3581060e8b6893d4`. No dependency or change to existing game sources. Does not fetch weather or alter car physics. The synthetic demo is separate; all production wiring below remains for integration.

## API and implementation
```ts
const weather = createWeatherEffects(scene, { quality: 3 });
weather.set({ kind: 'rain', intensity: 0.8 });
weather.update(dtSec, camera.position);
weather.setQuality(2);
weather.dispose();
```
`set` is event-driven; valid kinds clear/cloudy/fog/rain/snow. Levels 0–3, intensity clamped 0–1. Exponential transitions settle ~95% in 3 s, not abrupt state switches. Rain/snow may overlap during crossfade. Linear THREE.Fog is reused (same type and color object, no variant change); mix weather distance with quality base; strong fog closes around 42 m. Clouds/rain/snow produce progressively slight or moderate haze. No separate sky geometry/weather texture.

Two instanced indexed quads, two triangles per instance, max two transparent single-pass draws. Max counts rain/snow: 400/200, 650/300, 950/450, 1400/600 (0–3); worst crossfade 4000 triangles. Static seeded typed arrays are created once, camera position and bounded phase vectors are mutated in place. Each seed is a fixed world-periodic point plus analytical drift (rain falls 16 m/s, snow 1.25 m/s). Camera location only selects the representative within a 28×20×28 m local volume, so acceleration does not carry the point field along. Fade at outer edges and near the lens; particles outside opaque geometry still obey normal depth testing. No per-frame particles/arrays/geometries/closures created by this module; renderer internals and optional shelter callback are outside that claim.

Rain and snow are transparent procedural shapes with depth test, no depth write or new texture. They are illustrative, not physically simulated; no accumulating snow, wet roads, splashes, particle collisions, wipers or headlight scattering.

## Cheap cover
Optional `isSheltered(camera)` callback is sampled ~10 Hz, effect fades out/in around the camera. Use an XZ grid or preclassified roof polygons/bridge decks with each cell's underside Y (not just building footprint), test the camera height. Keep the table as preallocated typed arrays. In tunnels/outside transition this suppresses nearby precipitation but also rain seen outside from an indoor camera; no exact per-particle shelter. For stronger fidelity use a small static nearby cover-box array in GPU uniforms or a coarse precomputed world-height mask; avoid raycasting for each of 2000 particles or a full per-frame render pass. The demo has a simple bridge predicate. Roof/camera cover on actual campus not measured.

## Suggested game integration (base file line references)
1. `src/main.ts:202–207` constructs scene, background and linear Fog. Instantiate **after** attaching them; register `weather.dispose()` at line 210 alongside preparer cleanup. Do not assign new scene.fog on weather changes.
2. `src/main.ts:228–239` `setTimeOfDay` already sets background and fog color, hemisphere and sun, window and reflection presets through runtime.setLight. Immediately after these updates call `weather.setBackgroundBase(background)` and `weather.setLight(time === 'night' ? .42 : 1)`. The module only shifts background toward the established fog color; it does not overwrite that color or the day/night materials. `src/app/timeOfDay.ts:21–43` defines actual palettes.
3. `src/main.ts:244–255` applyQuality: **replace** direct assignments at 252–253 with `weather.setFogBase(spec.fogNearM,spec.fogFarM)`; add `weather.setQuality(spec.level)`. Leave `runtime.setViewDistanceScale` intact. `src/app/quality.ts:82–91` bounds fogFar by loaded chunks; weather never extends that bound.
4. `src/main.ts:477–492`: before leaving loading, `await weather.prepare(renderer,cam.camera)` after spawn camera is set, alongside the existing warmup. This toggles both actual instanced meshes visible with zero alpha during compilation, uses compileAsync with fallback, restores visibility. To prime GPU buffer uploads as well, do a real loading-screen render with weather geometry visible/alpha 0 (renderer-dependent; no visual exposure) before the game becomes playable. Avoid adding dummy non-instanced material proxies to warmup; keep actual instance attributes. Driver/context changes can still cause compilation; test real GPU.
5. On weather feed change use `weather.set`. At render loop `src/main.ts:559,575–580` call `weather.update(sim.paused || document.hidden ? 0 : dtSec, cam.camera.position)` after camera update and before renderer.render. No per-frame object literal. The effect caps dt at .25 s.
6. Horizon apron is ordinary MeshStandardMaterial, `src/world3d/horizon.ts:14–16,199–205` and mounted at `src/world3d/index.ts:214–219`. Existing fog naturally affects it; weather's background blend aligns distant color while leaving the mesh and streaming alone.

## Reproduce / verify
```sh
npm run build
npx vitest run tests/unit/weatherEffects.test.ts
npm test
npm run dev -- --host 127.0.0.1
# open http://127.0.0.1:5173/src/weatherEffects/demo.html
# optional 6 screenshots and draw/triangle/compile smoke checks:
node src/weatherEffects/capture.mjs http://127.0.0.1:5173 output/weather-effects
```
The demo lets you choose all weather types, intensity, day/night, quality, and a 28m/s drive along the synthetic road and under a bridge. Captures are synthetic functional smoke tests, not campus/real-GPU benchmarks.

## Verification on the exact base
- Typecheck + Vite build pass. New unit suite 7/7 pass. Full Vitest 460 passed, 2 failed, 1 skipped (463 total); both failures are unchanged OSM regeneration tests that require absent original raw OSM XML, not weather failures.
- Chromium software WebGL smoke, same renderer after prewarm: clear 226 draws/2712 triangles, rain 227/5512 (+1/+2800), snow 227/3912 (+1/+1200), fog 226/2712 (+0/+0); rain→snow overlap 228/6712 (+2/+4000). Shader program inventory stayed 2→2→2, no console/page errors across six modes and crossfade. This tests program counts only, not hardware driver time or actual mobile FPS. Screenshots supplied separately.
