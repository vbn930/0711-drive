# Long-frame trace (Windows 11)

목표: v0.4의 실제 긴 `requestAnimationFrame` 간격(>50 ms)이 어떤 작업과 겹치는지 확인합니다. 게임 코드 변경 없이 Playwright + Chrome DevTools Protocol(CDP)의 원시 trace를 기록합니다. 이 도구는 프레임 hitch 진단용이고 GPU benchmark 또는 FPS 보증이 아닙니다.

## Windows 11에서 실행

저장소 루트의 PowerShell에서 (기존 Node.js/npm, 설치된 Chrome 또는 Edge 사용):

```powershell
npm.cmd ci
npm.cmd run build
node scripts/trace-long-frames.mjs --browser chrome --runs 2 --out output/long-frames-chrome
node scripts/trace-long-frames.mjs --browser msedge --runs 2 --out output/long-frames-edge
```

기본 `--runs 2`는 **traced 2회 + untraced 2회**의 비교이며 각 60초, 1280×720, DPR=1, desktop headless, quality `auto`입니다. 기존 budget test의 loop를 키보드 입력으로 따라 속도 목표 10 m/s; pair 1은 untraced → traced, pair 2는 traced → untraced 순서이며 매번 새 브라우저를 사용합니다. GPU 강제 플래그는 추가하지 않습니다. 실제 품질 레벨 시작/종료 값도 비교합니다. 각 브라우저에서 같은 설정을 유지하고, 다른 GPU 작업/Chrome 창을 닫고 전원 모드를 같게 유지하세요. 실제 사용자의 디스플레이 상태에 가까운 headed 실행은 두 조건 모두 `--headed`를 사용하고, 고정 품질 비교는 어느 한 조건에만 적용하지 말고 동일하게 `--quality high`/`medium`/`low`를 선택합니다. 먼저 60초 기본 실행을 완료합니다.

다른 로컬 서버에서 이미 게임을 띄웠다면 `--url http://127.0.0.1:4189/`처럼 정확한 URL을 전달할 수 있습니다. `--url`이 없으면 기존 `dist`를 사용하여 자동으로 production preview를 실행합니다. 기본 자동 preview 포트는 4175입니다. 테스트 포트의 다른 작업과 충돌하지 않게 하십시오. `--out`은 **새 폴더**여야 하고 기존 실행 결과를 덮어쓰지 않습니다. 실제 Chromium 경로를 명시하는 `--executable <path>`는 채널 브라우저와 혼동하지 말고 환경 검증에만 쓰세요. `--duration 5`는 도구 동작 확인용 짧은 smoke이며 60초 주행 데이터와 비교하면 안 됩니다.

```powershell
# 짧게 실행해 파일/브라우저 설정 확인 (성능 기준 아님)
node scripts/trace-long-frames.mjs --browser chrome --runs 1 --duration 5 --out output/long-frames-short

# 독립적인 80 ms 의도적 JavaScript stall 재현. 게임 페이지가 아닌 내부 synthetic HTML만 사용합니다.
node scripts/trace-long-frames-smoke.mjs --channel chrome --out output/trace-smoke
```

`trace-long-frames-smoke.mjs`는 실제 CDP JSON, RAF 타임스탬프와 stall 실행 시간, 분석 JSON을 저장하고 50 ms 초과 RAF 간격과 script 분류가 있는지 확인합니다. 오류가 나도 먼저 기록된 원시 증거를 보존합니다. 별도의 설치 Chromium이 필요한 CI에서는 `--executable "C:\\path\\to\\chrome.exe"` 또는 `PLAYWRIGHT_CHROMIUM_EXECUTABLE` 환경 변수를 사용합니다.

## 결과 읽기

- 상위 폴더의 `runs.json`은 전체 설정·실행 상태·pair 비교(중앙값, p99, max 차이·비율, 이동거리 차이)를, `analysis.json`은 자동 실행된 analyzer 결과를 담습니다. 각 `run-01-untraced/`, `run-01-traced/` 같은 하위 폴더에 원시 증거가 있습니다.
- 각 traced run의 `trace.json.gz`: Chrome/Edge DevTools Performance에서 Load profile (또는 Perfetto 호환 뷰어)로 열 수 있는 CDP 원본. `frames.json`은 RAF 끝 타임스탬프, performance.now(), 구간 ms, trace sync mark, network 완료 이벤트, 설정/요약을 담습니다. untraced counterpart는 같은 RAF 측정을 하되 CDP trace를 기록하지 않습니다. 통계에서 둘을 섞지 마십시오.
- Analyzer CLI를 원시 run 폴더 또는 여러 run을 포함한 상위 폴더에 다시 실행합니다. 예: `node scripts/trace-long-frames-analysis.mjs output/long-frames-chrome --out output/long-frames-chrome-reanalysis`.
- `longFrames` 항목은 50 ms를 **초과한** 구간별 `durationMs`, `breakdownMs` (`script`, `gc`, `model_parse`, `texture_upload`, `shader_compile`, `gpu_wait`, `unknown`), `mainThreadEvidence`, `otherThreadEvidence`, `networkCompletions`, `dominantCategory`를 제공합니다. runner의 `frames.json`/`runs.json`에서 p50/p95/p99/max, analyzer에서 >50 ms count, traced/untraced 차이와 actual quality를 함께 비교해 tracing 오버헤드를 확인합니다. 한 번만 나타난 분류(`one_run_only`)와 여러 번 관찰된 분류(`repeated_across_runs`)를 구분합니다. 이것도 같은 정확한 원인이라는 보증은 아닙니다. 하나의 우연한 최대값은 원인 확정으로 보고하지 마십시오.
- 반복 실행에서 같은 hitch 구간, URL/모델, trace event가 겹치는지 보고 원시 trace에서 자세한 타임라인을 확인합니다. trace의 timestamp와 페이지 performance clock은 기준점이 다르므로 sync mark를 사용합니다. sync가 없거나 thread 식별이 불확실할 때 `unknown`은 정상적인 결과입니다.

## 한계와 원인 분류

RAF 간격은 디스플레이가 실제로 제시한 프레임 시간 또는 GPU timer query가 아닙니다. trace event overlap은 인과관계 증명이 아니며, 중첩된 이벤트를 더하면 같은 시간 구간을 중복 계산합니다. main thread와 worker/GPU 등 다른 thread는 동시 실행 가능하므로 thread 간 시간을 합쳐 프레임 시간이라고 해석하지 마십시오. `networkCompletions`는 전송 완료 시점과의 상관관계이지 파싱/업로드 hitch의 증명은 아닙니다. V8/Chromium 버전 및 활성 trace 카테고리에 따라 이벤트 이름과 정보량이 달라집니다. 앱 직접 계측이 없으면 GLTF parse / texture upload / shader compile을 일반 `FunctionCall` 또는 `RunTask`에서 분리할 수 없습니다. 확실하지 않은 원인은 unknown/script로 남겨둡니다.

물리 Windows GPU에서의 GPU blocking, driver shader compile, GPU wait은 헤드리스 software renderer에서 검증되지 않습니다. Chromium 141/SwiftShader나 CI에서 나온 수치는 Windows의 Chrome/Edge 결과를 대체하지 않습니다. Chrome trace 자체의 overhead, cache 상태, headless/refresh, 브라우저 OS 스케줄링이 frame 간격에 영향을 줍니다. 이 synthetic smoke는 오직 **실제 trace 취득과 analyzer가 의도적 main-thread 작업을 식별하는 것**을 검증하며 게임의 병목 원인을 검증하지 않습니다. raw trace 파일에 로컬 URL/리소스 경로가 들어갈 수 있으므로 외부 공유 전 검토하세요.

## 선택적인 게임 계측 위치 (아직 적용하지 않음)

현재 런타임은 수정하지 않았습니다. 임의의 custom User Timing 이름은 analyzer에서 CPU 원인 분류하지 않으며 DevTools 타임라인에서 단계 경계를 살펴보기 위한 보조 근거로만 사용합니다. 후속 디버그 브랜치에서만, 예를 들어 `performance.mark()`/`performance.measure()`의 start/end/names를 넣을 수 있습니다. 병렬 로드가 겹치므로 `buildingId`, LOD 및 sequence를 포함하고 finally에서 종료 마크를 보장합니다. 실제 작업/단계별 이름을 쓰고 장기간 async wall-time을 모두 CPU execution으로 간주하지 마세요.

- `src/buildings3d/layer.ts`의 `loadModel()`에서 `await unpack(res)`와 `loader.parseAsync(...)`를 별도로 구분합니다. 모델 파싱 + promise completion 구간을 분리하면 response completion, 압축해제, GLTF object construction을 더 정확하게 대조할 수 있습니다.
- `src/world3d/materials.ts`의 `createGpuPreparer()` → `uploadTexture()` / `renderer.initTexture(texture)` 앞뒤; `uploadObjects()`에서 `renderer.compile()` / material map `initTexture()` / hidden 1×1 `renderer.render()`를 분리. `src/world3d/streamer.ts`의 prepare queue step 및 `src/buildings3d/layer.ts`의 모델/ground upload caller에는 chunk/building ID를 포함합니다. 이는 CPU-side submit/return latency이지 GPU 완료 시간은 아닙니다.
- `src/app/shaderWarmup.ts`의 `warmupSceneShaders()` (`renderer.compileAsync`, fallback `renderer.compile`, shadow-pass `renderer.render`); startup loading overlay와 실제 주행 중 shader link를 구분합니다. `compileAsync`를 기다린 wall-time과 synchronous compile을 혼합하지 마십시오.

계측을 추가한 경우 동일한 route/설정/브라우저로 instrumented/uninstrumented run을 비교해 instrumentation overhead까지 확인합니다. 본 도구는 로컬 trace와 원시 데이터만 처리합니다.

## Budget and callback timing

Compare the budget against `gameFrameStats.maxMs`. The app samples its own
animation loop while unpaused. `gameLongFrameMaximum` reports its maximum
over 50 ms without assigning it a timestamp. The game hook exposes aggregate
statistics. The independent RAF observer can miss samples at the capture
boundaries, and its summaries include callbacks while the game is paused.

RAF timestamps are browser frame timestamps shared across callbacks in a
rendering opportunity. A callback can start after its timestamp, and the next
frame timestamp can precede the end of the delayed work. The separate
`callbackSummary` and `callbackLongFrames` use elapsed time between observer
callback entries, with trace attribution over that wall-clock window. The two
sets of intervals can overlap and should be read independently.

## Trace size and scheduling evidence

The runner writes compressed Chromium traces as `trace.json.gz`. The analyzer
streams both that format and older `trace.json` captures. It first reads clock
markers and thread metadata, then keeps slices that overlap long RAF or
callback-entry intervals, plus synchronous begin/end boundaries for pairing.

For each aligned interval, `rawSlicesByThread` lists up to five slices per
process/thread ranked by overlap. It includes IDs, names, original starts and
lengths in trace microseconds, and flags for GPU-process and compositor groups.
Slices can overlap or nest. `mainThreadTaskCoverage` measures the union of
recorded task spans. An interval outside those spans only tells us that the
trace shows no renderer-main task there. Host samples in `frames.json` and
`analysis.json` record system-wide CPU utilization and free memory at about
one-second intervals during the drive. The initial CPU sample is a baseline.

## Display guard

Windows stalls the graphics path while the display is off, so frame times
measured then are not valid. `scripts/display-guard.mjs` holds a
`SetThreadExecutionState` request for the length of a run and records the
display state every second plus standby events. It changes no power setting,
and the request ends with the process. The trace tool uses one guard per run and
stores the result as `display` in `frames.json` and `runs.json`. A run with the
display off, a standby event or missing evidence is reported as `INVALID` and
makes the command fail. The frame-time tests in `tests/e2e/budgets.spec.ts` use
the `displayGuard` fixture and fail with `INVALID MEASUREMENT` in the same cases.

```powershell
# Is the display on now?
node scripts/display-guard.mjs
# Guard any other measurement. --wake first wakes the display with a one-pixel mouse move.
node scripts/display-guard.mjs --wake -- node scripts/trace-long-frames.mjs --out output/long-frames-awake
```

In Node code: `const guard = await startDisplayGuard()`, check
`guard.displayOn`, measure, then require `(await guard.stop()).valid`.

## Quiet lock

A measuring guard (`startDisplayGuard()`, the `displayGuard` fixture, the trace
tool, or `display-guard.mjs -- command`) takes `%TEMP%/0711-quiet.lock`
(`holder=`, `until=`, at most 20 minutes) and refuses to start while someone
else's lock holds. Guards inside a guarded command join that lock. Every 3
seconds it lists processes: Playwright, Vitest, Blender and automated browsers
that do not belong to the run make it invalid. An ordinary open browser is logged
and invalidates only above a quarter of one CPU core. A process that lives less
than 3 seconds can be missed, and other GPU programs are not seen. The lock is
removed at the end, also when the run fails or its parent is killed.
