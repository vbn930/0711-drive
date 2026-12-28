# Campus Vaihingen 실측 지오데이터 3D 독립 뷰어 인수 보고

- 브랜치: `campus-geodata` (base `fd03fb6a05d841b718d8a40cc4af7a601930dfe0`)
- 초기 구현 커밋: `d0340e02e5764f61f06f086b55b015538e4142df` → 초기 인수 문서: `9fa7ef045ab929bb19802b340312bddea0633987` → `HEAD`는 코드 리뷰 M1–M5 수정·검증 및 본 보고서 갱신 커밋
- 변경 범위: `experiments/campus/` 전용 (`git diff --stat fd03fb6a -- . ':!experiments/campus'` 비어 있음, 기존 게임 코드 무변경, `4174` 프리뷰 서버 무간섭, push/merge/게시 없음)

## 1. 구현 요약 및 코드 리뷰(M1–M5) 반영 사항

`experiments/campus/CONTRACT.md` (`campus-tile/0.1`)와 `TEST_PLAN.md` 계약을 따르는 독립 Three.js 3D 뷰어를 `experiments/campus/viewer/`에 구현하고, 독립 코드 리뷰의 Medium 항목 M1–M5를 모두 반영했습니다.

- **청크 스트리밍 & 비동기 수명주기 (`src/streamer.ts`, M1 반영)**:
  - 250 m UTM 청크 19개를 카메라 기준 히스테리시스(데스크톱 로드 350 m / 해제 450 m, 모바일 320 m / 430 m)로 동적 로드·해제하고, 근거리 stride 1(2.5 m) / 원거리·Top Map stride 4(10 m) 및 3 m 스커트로 이음새 틈을 방지합니다.
  - 단조 증가 `generation`·로드별 `token`과 `Promise.allSettled`를 도입해 `setProfile` 전환(`desktop → mobile` 중 `ortho_1250.jpg` 마운트 방지), `disposeAll()` 중 완료된 비동기 응답 폐기, 부분 실패 시 이미 로드된 `THREE.Texture` 즉시 `.dispose()`, 급격한 이탈·복귀 시 진행 중 요청 재사용(uncancel)을 보장합니다.
- **실측 지형, 지붕 드레이핑 & 통과 구간 (`src/terrain.ts`, `src/buildings.ts`, M3 반영)**:
  - DGM1 `terrain.i16`(SW–NE 대각 삼각분할, 18.18 m 루프 기복)과 LoD2 건물(구멍 포함 삼각분할, 퇴화 면 < 0.05 m² 스킵, 청크별 `roofTexture.boundsLocal` UV)을 렌더링합니다.
  - Pfaffenwaldring 45(`DEBW_5221000Qycz`) 도로 통과부는 도로 축 ±5 m 안에서 실제로 `terrainY + 4.5 m` 통과고 아래로 내려오는 벽면만 절개하며, 통과고 위에 위치한 상부 경사·다정점 파사드 벽면 4개(`surf#58, #62, #72, #109`)는 원본 폴리곤 그대로 보존합니다.
- **비교 모드 동적 지형 정합 (`src/comparison.ts`, `src/main.ts`, M2 반영)**:
  - `ChunkStreamer.onChunksChanged` 콜백을 구독해 비교 모드가 켜진 상태에서 새 청크가 로드되면 비교 레이어를 재생성·해제합니다. 기존 Spawn 폴백(`2.91 m`)에 고정되던 북측 건물 `106957055`의 높이가 청크 로드 즉시 실측 DGM1(`16.18 m`)으로 갱신됩니다(최대 13.27 m 수직 오차 해소).
- **조작, 뷰포트(`100dvh`), 마커 & S5 비교 구도 (`src/main.ts`, `src/bookmarks.ts`, `src/styles.css`, `vite.config.ts`, M4·M5 반영)**:
  - 루프 투어 정지(`setTour(false)`) 시 카메라 전방으로 `OrbitControls.target`을 동기화해 정지 직후 카메라 스냅백을 제거했습니다(실측 드리프트 `0.001 m`).
  - `#app`에 `ResizeObserver`를 부착해 `canvas.clientWidth`/`canvas.clientHeight`(`100dvh`) 기준으로 WebGL 렌더러와 2D 마커 투영을 갱신하고, 마커 좌우 가장자리 클램핑과 `(pointer: coarse)` 44×44 px 터치 타깃, 가로모드 `.attribution-bar` 좌우 정렬, `vite.config.ts`의 `decodeURIComponent` 400 방어 처리를 추가했습니다.
  - `compare` 전용 조감 북마크를 추가해 S5 비교 스크린샷 한 프레임 안에 게임 `"Informatik"`(Ammonitenweg 11 적색 프리즘·마커)과 실제 `Informatik`(Universitätsstraße 38), 224.6 m 오차 호, NWZ 높이 차가 모두 선명하게 보이도록 했습니다.
- **공개 웹 배포 및 출처 표기 (`src/materials.ts`, `src/ui.ts`)**:
  - `dl-de/by-2-0`(LGL), `ODbL 1.0`(OSM), `CC0 1.0`(ambientCG/Poly Haven 외벽 6종) 자산만 번들·로드하며 `CC BY-SA`(Panoramax/Mapillary)·Google Street View 자산 및 실행 중 외부 네트워크 요청은 0건입니다. 하단 상시 출처 바와 `Credits` 모달에 모든 출처와 검증된 `CC0` / `CC BY 4.0` 랜드마크 사진 후보를 명시합니다.

## 2. 수정 및 추가 파일

- `experiments/campus/.gitignore` (`viewer/node_modules/`, `viewer/dist/`, `viewer/test-results/`, `viewer/playwright-report/` 제외)
- `experiments/campus/viewer/`:
  - 설정: `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `playwright.config.ts`, `index.html`
  - 소스: `src/{types,coords,terrain,loader,buildings,materials,streamer,bookmarks,comparison,ui,main}.ts`, `src/styles.css`
  - 테스트: `tests/unit/viewer.test.ts`, `tests/e2e/viewer.spec.ts`
- `experiments/campus/reports/`:
  - `viewer_metrics.json`
  - `viewer_desktop_top.png`, `viewer_desktop_nwz.png`, `viewer_desktop_street_nwz.png`, `viewer_desktop_u38.png`, `viewer_desktop_underpass.png`, `viewer_desktop_compare.png`
  - `viewer_mobile_nwz.png`, `viewer_mobile_landscape.png`
- `experiments/campus/VIEWER-HANDOFF.ko.md` (본 문서)

## 3. 로컬 실행 방법 (포트 4180)

이 머신에서는 `node`가 기본 PATH에 없으므로 포터블 Node 경로를 앞에 추가해 실행합니다(PowerShell에서는 `npm.cmd` 사용).

```powershell
$env:PATH = "C:\Users\vbn93\orca\workspaces\vaihingen-drive\solo-drive\.tools\node-v26.15.1-win-x64;$env:PATH"
Set-Location C:\Users\vbn93\orca\workspaces\vaihingen-drive\campus-geodata\experiments\campus\viewer
npm.cmd run build
npm.cmd run preview
```

- 접속 URL: **http://127.0.0.1:4180/** (`4174` solo-drive 서버와 분리된 전용 포트)
- 개발 서버: `npm.cmd run dev` (동일하게 `http://127.0.0.1:4180/`)

## 4. 검증 명령 및 실측 결과

### 4.1 실행 명령

```powershell
# 1) 기존 파일럿 데이터 무결성 확인
uv run --no-project --with-requirements experiments/campus/requirements.txt python -I -X utf8 experiments/campus/scripts/validate_pilot.py

# 2) 뷰어 타입체크·빌드, Vitest 단위 테스트(U1–U7 + M1–M3), Playwright E2E(데스크톱 1920x1080 + 모바일 에뮬레이션)
$env:PATH = "C:\Users\vbn93\orca\workspaces\vaihingen-drive\solo-drive\.tools\node-v26.15.1-win-x64;$env:PATH"
Set-Location experiments/campus/viewer
npm.cmd run build
npm.cmd test
npm.cmd run test:e2e
```

### 4.2 테스트 통과 현황

| 단계 | 결과 | 세부 내용 |
|---|---|---|
| 데이터 무결성 (`validate_pilot.py`) | **358/358 통과** | 19청크, 29 이음새, 681동, 디스크 4.57 MB 유지 |
| 빌드 (`tsc --noEmit && vite build`) | **통과** | 744 ms, 번들 `553.64 kB` (gzip `144.96 kB`) |
| 단위 테스트 (`vitest run`, U1–U7 + M1–M3) | **18/18 통과** | U1–U7(12건) + M1 비동기 레이스/부분 실패 텍스처 해제/`disposeAll`/빠른 복귀(4건) + M2 비교 지형 갱신(1건) + M3 상부 파사드 보존(1건) |
| E2E 데스크톱 (`desktop-chrome`, **1920×1080**) | **통과** | 콘솔/페이지/외부 요청 0건, S5 양쪽 Informatik 마커 프레임 내 확인, M2 `106957055` baseY `2.91 m → 16.18 m` 갱신, M4 투어 정지 드리프트 `0.001 m`, E6 루프 스트리밍, E7 WebGL context 복구 |
| E2E 모바일 (**에뮬레이션**, `390×844` 터치) | **통과** | 콘솔/페이지/외부 오류 0건, `ortho_1250` 요청 0건, 터치 드래그 카메라 이동(`141.84 m`, 페이지 스크롤 0), `Credits` 모달 탭 열기/닫기, `844×390`·`360×640` 캔버스 일치 및 출처 바 미잘림 |
| E2E iPhone 14 WebKit (`TEST_PLAN` T3) | **미실행 (호스트 바이너리 미설치)** | `playwright.config.ts`에 조건부 프로젝트로 등록했으나 이 호스트에 `C:\Users\vbn93\AppData\Local\ms-playwright\webkit-2227\Playwright.exe`가 설치되어 있지 않아 자동 생략됨 |

### 4.3 주요 측정치 (`experiments/campus/reports/viewer_metrics.json`, MiB = ÷ 1,048,576 통일)

| 항목 | 데스크톱 (1920×1080, Spawn / NWZ / Top) | 모바일 **에뮬레이션** (390×844, NWZ) | 계약 예산 |
|---|---|---|---|
| 로드 청크 수 | 11 / 11 / 19 (전체 19) | 11 / 19 | 동적 스트리밍 |
| 루프 투어 중 청크 로드·해제 | 9–12청크 (`geometries` 38–69, `textures` 20–29) | — | 누수 없음 |
| 첫 프레임 (`firstFrameMs`) | 535.0 ms | 364.9 ms | ≤ 2 s / ≤ 5 s |
| 누적 전송량 (`transferBytes`, MiB) | 3.62 MiB / 3.62 MiB / 5.42 MiB | 3.44 MiB (`ortho_1250` 0건) | ≤ 6 MiB |
| Draw Calls | 47 / 43 / 94 | 27 | ≤ 200 / ≤ 120 |
| Triangles | 148.1k / 204.3k / 56.6k | 139.8k | ≤ 500k / ≤ 250k |
| GPU 텍스처 추정치 (`W×H×4×4/3`, MiB, HUD 일치) | 46.5 MiB / 46.5 MiB / 66.2 MiB | 39.9 MiB | ≤ 150 MiB / ≤ 96 MiB |
| 프레임 시간 (p50 / p95, headless) | 8.3 ms / 14.0–28.5 ms (~120 / 35–71 fps) | 10.7 ms / 14.8 ms (~93 / 68 fps) | 참고치(에뮬레이션) |
| 콘솔·페이지·외부 요청 오류 | 0 / 0 / 0 | 0 / 0 / 0 | 0 |

## 5. 검증 스크린샷 경로

- 데스크톱 직교 전체 지도 (S1, `overlay_loop.jpg` 정합, 1920×1080): `experiments/campus/reports/viewer_desktop_top.png`
- 데스크톱 NWZ I/II 조감 (S2, 56.5/56.9 m 타워·옥상 드레이프): `experiments/campus/reports/viewer_desktop_nwz.png`
- 데스크톱 눈높이 1.8 m 시점 (NWZ): `experiments/campus/reports/viewer_desktop_street_nwz.png`
- 데스크톱 Universitätsstraße 38 Informatik (중정 구멍·옥상 드레이프): `experiments/campus/reports/viewer_desktop_u38.png`
- 데스크톱 Pfaffenwaldring 45 통과 구간 (S4, 4.5 m 개방 통로): `experiments/campus/reports/viewer_desktop_underpass.png`
- 데스크톱 게임 비교 모드 (S5, 게임 "Informatik" Ammonitenweg 11 + 실제 U38 + 224.6 m 호 + NWZ 높이 차 동시 프레임): `experiments/campus/reports/viewer_desktop_compare.png`
- 모바일 에뮬레이션 세로 (`390×844`): `experiments/campus/reports/viewer_mobile_nwz.png`
- 모바일 에뮬레이션 가로 (`844×390`, S6 출처 바): `experiments/campus/reports/viewer_mobile_landscape.png`

## 6. 남은 한계 및 주의 사항

1. **실기기 모바일 미검증 (T4) 및 WebKit 미설치 (T3 일부)**: 모바일 E2E는 Playwright Chromium 에뮬레이션(`390×844`, `844×390`, `360×640`)만 실행했습니다. `iPhone 14 (WebKit)` 프로젝트는 이 호스트에 Playwright WebKit 바이너리(`webkit-2227`)가 없어 실행하지 못했으며(`npx playwright install webkit` 후 실행 가능), 실제 Android Chrome / iOS Safari 기기의 GPU 성능·발열·메모리·주소창 축소/노치 동작은 아직 미검증입니다.
2. **통과 구간 높이 가정**: Pfaffenwaldring 45 통과고 `4.5 m`는 실측값이 아닌 가정치입니다.
3. **외벽 텍스처 한계**: 공개 라이선스(`CC0`) 창문 텍스처(`glass_ribbon`, `glass_curtain`, `punched_brick`)는 절차 생성물이며, U38 실사 외벽 사진은 Commons에서 확보되지 않았습니다. 검증된 CC0 / CC BY 4.0 랜드마크 사진 후보의 정면 보정 텍스처 베이크(CONTRACT A4)는 추후 선택 단계로 남아 있습니다.
4. **지리 확장 및 정적 배포 패키징**: 현재 파일럿 청크는 LGL 2 km 셀 `507-5398` 기준 19청크이며, 타 셀 확장 전 데이터 스크립트 일반화(CONTRACT A1)가 필요합니다. 또한 현재 `/data/*`는 Vite dev/preview 미들웨어로 제공되므로 정적 웹 호스팅 시 `fixtures/` 복사 또는 정적 마운트가 필요합니다.
