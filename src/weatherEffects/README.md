# Campus weather and Stuttgart time

The production renderer creates one WeatherEffects instance after attaching the
existing linear fog/background. Manual presets and solar/forecast settings are
owned by `src/app/liveTime.ts`, `src/app/liveWeather.ts` and
`src/ui/weatherControls.ts`. The forecast is opt-in and in memory; only the
settings are persisted. The public Open-Meteo endpoint is for non-commercial usage; review the provider terms before commercial distribution (https://open-meteo.com/en/docs). The local/test session is fixed day/clear by default
and cannot issue forecast requests. Weather never changes simulation physics.

## Rendering and budgets

- Desktop: seeded instanced rain/snow quads, at most two draws / 4,000 triangles
  during a crossfade. Mobile: one mixed instanced draw, at most 1,000 quads /
  2,000 triangles even during crossfade. Clear/cloud/fog have no particle draws.
- An 18×16×18 m world-periodic field follows the view without carrying particles
  along with the camera. Streaks lengthen with speed, with capped integration
  across long frames. Camera-facing quads depth-test normally; no particle texture.
- Cloud cover tints sky and fog, dims sunlight and shadows; existing asphalt,
  paving and roof/material uniforms supply wet darkening, roughness and selective
  snow tint without a pass, reflection render, or added geometry.
- The vertex shader tests particle centers and billboard corner/long-axis endpoints against actual Mensa passage/deck,
  station near/far roof rings and service stair, IZ bridge spans, and the newly merged ETI near/far passage lining (cover bit 16). Coordinates
  and heights come from model geometry; a compact world-space region lookup is
  only active while the associated model is shown. It does not pretend that a
  building's entire footprint is dry. A billboard whose sampled corners or long-axis
  endpoints intersect the covered volume is suppressed as a whole; this conservative
  edge rule removes visible rain tips crossing a soffit, with no extra geometry/pass.
- The three static reflected sky textures and all particle shader variants are
  prepared during loading. Later time/weather changes exchange cached maps and
  update uniform values; no PMREM regeneration on a known sky transition.

## Tests

`tests/unit/weatherEffects.test.ts` covers transition, quality, cover flags,
speed, allocation and mobile count. `tests/unit/liveTime.test.ts` compares four
independent sunrise/sunset dates. `tests/unit/liveWeather.test.ts` tests WMO
codes, input values, clock anomalies, polling and stale/expiry boundaries.
`tests/e2e/weather.spec.ts` runs the real campus states, captures screenshots,
checks WebGL program links, shared lamp glow, absolute phone/startup budgets, phone draw/triangle increments, offline fallback, and blocks
external requests. The synthetic demo remains a module-level diagnostic only.

No real-GPU timing or phone FPS claim follows from a software renderer test.
