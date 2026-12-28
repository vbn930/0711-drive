# Campus Vaihingen 실측 지오데이터 3D 독립 뷰어 인수 보고

- 브랜치: `campus-geodata` (base `fd03fb6a05d841b718d8a40cc4af7a601930dfe0`)
- 뷰어 구현·검증 커밋: `d0340e02e5764f61f06f086b55b015538e4142df` (`HEAD`는 이 인수 보고서를 담은 커밋)
- 변경 범위: `experiments/campus/` 전용 (`git diff --stat fd03fb6a -- . ':!experiments/campus'` 비어 있음, 기존 게임 코드 무변경, `4174` 프리뷰 서버 무간섭, push/merge/게시 없음)

## 1. 구현 요약

`experiments/campus/CONTRACT.md` (`campus-tile/0.1`)와 `TEST_PLAN.md` 계약을 따르는 독립 Three.js 3D 뷰어를 `experiments/campus/viewer/`에 구현했습니다.

- **청크 스트리밍 & LOD (`src/streamer.ts`)**: 250 m UTM 청크 19개를 카메라 기준 히스테리시스(데스크톱 로드 350 m / 해제 450 m, 모바일 320 m / 430 m)로 동적 로드·해제하고, 근거리 stride 1(2.5 m) / 원거리·Top Map stride 4(10 m) 전환 및 3 m 스커트로 이음새 틈을 방지합니다. 해제 시 geometry/material/texture를 `dispose()`합니다.
- **실측 지형 & 지붕 드레이핑 (`src/terrain.ts`, `src/buildings.ts`)**: DGM1 `terrain.i16`(SW–NE 대각 삼각분할, 18.18 m 루프 기복)과 LoD2 건물(구멍 포함 삼각분할, 퇴화 면 < 0.05 m² 스킵, 청크별 `roofTexture.boundsLocal` UV로 청크 외곽 돌출 지붕 드레이프)을 렌더링합니다.
- **하이브리드 외벽 & 통과 구간 (`src/materials.ts`, `src/buildings.ts`)**: 공개 웹 배포 방침에 따라 `CC0 1.0` 텍스처 6종(`fixtures/textures/`)과 건물별 틴트·접지 AO를 적용하고(`CC BY-SA`·Street View 자산 미포함, 외부 요청 0건), Pfaffenwaldring 45(`DEBW_5221000Qycz`) 도로 통과부는 지형 + 가정 통과고 4.5 m 아래 벽면을 절개해 통로를 개방했습니다.
- **랜드마크·비교·조작 (`src/bookmarks.ts`, `src/comparison.ts`, `src/main.ts`, `src/ui.ts`)**:
  - 빠른 이동 북마크(키 `1–8`) 및 클릭/탭 가능한 3D 투영 랜드마크 마커: Spawn, NWZ I/II(56.5/56.9 m), Informatik U38(12.5 m), PWR 45 Underpass, Mensa, IZ(10.7 m), HdS(22.7 m), Top Map(북쪽 위 직교 투영).
  - PC Orbit + **눈높이 1.8 m 자유 시점(`V`)** + **2.5 km 루프 투어 재생(`T`)** + 읽기 전용 게임 비교 모드(`C`, `src/data/campus-map.json` 아핀 변환으로 "Informatik" 224.6 m 오차 및 NWZ 높이 차 표시).
  - 모바일 터치 조작(1손가락 회전, 2손가락 핀치 줌·이동, `touch-action: none`, 44×44 px 이상 터치 버튼, `DPR ≤ 1.5`, `ortho_1250` 비활성, 접이식 메뉴).
  - 하단 상시 출처 바(`Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert) · © OpenStreetMap contributors`) 및 `Credits` 모달(LGL, OSM, CC0 텍스처, 검증된 CC0 / CC BY 4.0 Commons 사진 출처 명시).

## 2. 수정 및 추가 파일

- `experiments/campus/.gitignore` (`viewer/node_modules/`, `viewer/dist/`, `viewer/test-results/`, `viewer/playwright-report/` 제외 추가)
- `experiments/campus/viewer/` (독립 패키지, 설정, 소스 11개, 단위/E2E 테스트 2개):
  - `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `playwright.config.ts`, `index.html`
  - `src/{types,coords,terrain,loader,buildings,materials,streamer,bookmarks,comparison,ui,main}.ts`, `src/styles.css`
  - `tests/unit/viewer.test.ts`, `tests/e2e/viewer.spec.ts`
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

# 2) 뷰어 타입체크·빌드, Vitest 단위 테스트(U1–U7), Playwright E2E(데스크톱 + 모바일 에뮬레이션)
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
| 빌드 (`tsc --noEmit && vite build`) | **통과** | 695 ms, 번들 `550.82 kB` (gzip `143.92 kB`) |
| 단위 테스트 (`vitest run`, U1–U7) | **12/12 통과** | 좌표 왕복 < 1 mm, 지형 이음새/SW–NE 보간, 게임→world spawn < 0.1 m, 구멍 삼각분할·퇴화면 스킵·PWR45 통과부 절개, 19청크 전체 지붕 UV [0,1], 외벽 규칙, 스키마 거부·404 탄력 로드 |
| E2E 데스크톱 (`desktop-chrome` 1280×720) | **통과** | 콘솔 오류 0, 페이지 오류 0, 외부 요청 0, WebGL context lost/restored 복구 확인 |
| E2E 모바일 (**에뮬레이션**, `390×844` 터치) | **통과** | 콘솔/페이지/외부 오류 0, `ortho_1250` 요청 0건, 터치 드래그 카메라 이동(138.39 m, 페이지 스크롤 0), `844×390`·`360×640` 캔버스 일치 및 출처 바 미잘림 확인 |

### 4.3 주요 측정치 (`experiments/campus/reports/viewer_metrics.json`)

| 항목 | 데스크톱 (1280×720, Spawn / NWZ / Top) | 모바일 **에뮬레이션** (390×844, NWZ) | 계약 예산 |
|---|---|---|---|
| 로드 청크 수 | 11 / 11 / 19 (전체 19) | 11 / 19 | 동적 스트리밍 |
| 루프 투어 중 청크 로드·해제 | 9–12청크 유지 (`geometries` 37–69, `textures` 20–29) | — | 누수 없음 |
| 첫 프레임 (`firstFrameMs`) | 468.6 ms | 635.3 ms | ≤ 2 s / ≤ 5 s |
| 누적 전송량 (`transferBytes`) | 3.62 MB (Spawn/NWZ) / 5.42 MB (Top 전체) | 3.44 MB (`ortho_1250` 0건) | ≤ 6 MB |
| Draw Calls | 47 / 43 / 94 | 27 | ≤ 200 / ≤ 120 |
| Triangles | 148.1k / 204.3k / 56.6k | 139.8k | ≤ 500k / ≤ 250k |
| GPU 텍스처 추정치 (`W×H×4×4/3`) | 48.8 MB / 48.8 MB / 69.4 MB | 41.9 MB | ≤ 150 MB / ≤ 96 MB |
| 프레임 시간 (p50 / p95, headless) | 9.1–9.2 ms / 12.6–12.8 ms (~110 / 79 fps) | 9.1 ms / 14.2 ms (~110 / 70 fps) | 참고치(에뮬레이션) |
| 콘솔·페이지·외부 요청 오류 | 0 / 0 / 0 | 0 / 0 / 0 | 0 |

## 5. 검증 스크린샷 경로

- 데스크톱 직교 전체 지도 (S1, `overlay_loop.jpg` 정합): `experiments/campus/reports/viewer_desktop_top.png`
- 데스크톱 NWZ I/II 조감 (S2, 56.5/56.9 m 타워·옥상 드레이프): `experiments/campus/reports/viewer_desktop_nwz.png`
- 데스크톱 눈높이 1.8 m 시점 (NWZ): `experiments/campus/reports/viewer_desktop_street_nwz.png`
- 데스크톱 Universitätsstraße 38 Informatik (중정 구멍·옥상 드레이프): `experiments/campus/reports/viewer_desktop_u38.png`
- 데스크톱 Pfaffenwaldring 45 통과 구간 (S4, 4.5 m 개방 통로): `experiments/campus/reports/viewer_desktop_underpass.png`
- 데스크톱 게임 비교 모드 (S5, NWZ 높이 차·Informatik 오차 호): `experiments/campus/reports/viewer_desktop_compare.png`
- 모바일 에뮬레이션 세로 (`390×844`): `experiments/campus/reports/viewer_mobile_nwz.png`
- 모바일 에뮬레이션 가로 (`844×390`, S6 출처 바): `experiments/campus/reports/viewer_mobile_landscape.png`

## 6. 남은 한계 및 주의 사항

1. **실기기 모바일 미검증 (T4 미실행)**: 모바일 검증은 Playwright Chromium 에뮬레이션(`390×844`, `844×390`, `360×640`)으로만 수행했습니다. 실제 Android Chrome / iOS Safari 기기의 GPU 성능, 발열, 메모리 상한, 주소창 축소/노치 동작은 아직 측정하지 않았으며 headless FPS 수치는 실기기 성능 근거로 쓰지 않습니다.
2. **통과 구간 높이 가정**: Pfaffenwaldring 45 통과고 `4.5 m`는 실측값이 아닌 가정치입니다.
3. **외벽 텍스처 한계**: 공개 라이선스(`CC0`) 창문 텍스처(`glass_ribbon`, `glass_curtain`, `punched_brick`)는 절차 생성물이며, U38 실사 외벽 사진은 Commons에서 확보되지 않았습니다. 검증된 CC0 / CC BY 4.0 랜드마크 사진 후보의 정면 보정 텍스처 베이크(CONTRACT A4)는 추후 선택 단계로 남아 있습니다.
4. **지리 확장 일반화**: 현재 파일럿 청크는 LGL 2 km 셀 `507-5398` 기준 19청크이며, 뷰어는 임의의 `campus-tile/0.1` 매니페스트를 스트리밍할 수 있으나 타 셀 확장 시 데이터 스크립트 일반화(CONTRACT A1)가 선행되어야 합니다.
