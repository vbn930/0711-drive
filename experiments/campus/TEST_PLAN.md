# 테스트 계획

모든 명령은 저장소 루트에서 실행합니다. Windows Git Bash 기준이며 [uv](https://docs.astral.sh/uv/)가 필요합니다.

```bash
run() { uv run --no-project --with-requirements experiments/campus/requirements.txt python -I -X utf8 "$@"; }
```

## T0. 데이터 (구현 및 실행 완료)

| ID | 명령 | 통과 기준 | 2026-12-28 결과 |
|---|---|---|---|
| D1 | `run experiments/campus/scripts/fetch.py` | 고정한 크기·SHA-256 일치 | 빈 캐시에서 3개 파일 통과 |
| D2 | `run experiments/campus/scripts/fetch.py --verify-only` | 네트워크 없이 일치 | 통과 |
| D3 | `run experiments/campus/scripts/inspect_sources.py` | CRS, 단위, 축, 높이 기준, nodata, 범위 | 45/45 |
| D4 | `run experiments/campus/scripts/build_pilot.py` | 픽스처 생성, 통과 구간 목록 불변 | 19청크, 681동 |
| D5 | `run experiments/campus/scripts/validate_pilot.py` | 스키마, 체크섬, 이음새, 법선, 랜드마크 (원본 불필요) | 통과 |
| D6 | `... validate_pilot.py --against-source --rebuild` | DGM 오차 ≤ 6 mm, 재빌드 바이트 동일 | 360/360, 최대 5 mm, 78개 파일 중 차이 0 |
| D7 | `run experiments/campus/scripts/check_drape.py` | 전체 지붕 이동량 각 축 ≤ 0.4 m, 대조군 검출 | 0.0 / 0.2 m, 검출 |
| D8 | 손상 테스트: `terrain.i16` 사본의 1바이트 변조 | 검증 실패 | 체크섬과 이음새 2건 실패(exit 1) |

`probe_hybrid.py osm|textures|photos`는 캐시가 있으면 외부에 다시 질의하지 않습니다. `--refresh`를 주면 다시 질의하며, OSM·Commons·Panoramax는 내용이 바뀔 수 있습니다.

LGL이 타일을 갱신하면 D1이 실패합니다. 새 체크섬을 고정하기 전에 D3과 D7을 다시 통과시켜야 합니다. 원본 타일은 저장소에 없으므로, 갱신 후에는 지금과 같은 원본을 다시 받지 못할 수 있습니다.

## T1. 뷰어 단위 테스트 (Vitest, 구현 예정)

| ID | 내용 | 통과 기준 |
|---|---|---|
| U1 | 청크 local ↔ world ↔ UTM 왕복 | 오차 < 1 mm |
| U2 | `terrain.i16` 디코드, 높이 조회 | 청크 경계 양쪽 값 동일, 메시 삼각형과 일치 |
| U3 | 게임 → world 아핀 변환 | spawn 오차 < 0.1 m |
| U4 | 삼각분할 | 구멍 있는 면 처리, 퇴화 면 건너뜀, NaN 없음, 법선 방향 유지 |
| U5 | UV | 지붕 UV가 [0,1] 안, 지형 UV의 북/남이 뒤집히지 않음 |
| U6 | 외벽 규칙 | NWZ → `glass_ribbon`, 주거 → `punched_brick`, 모르는 코드 → 기본값 |
| U7 | 로더 | 알 수 없는 schema 버전 거부, 청크 404 때 나머지 계속 표시 |

## T2. 시각 검증 (Playwright 스크린샷)

고정 북마크: `spawn`, `nwz`(world x −340, z −98), `underpass`(x −451, z −274), `iz`(x −490, z −18), `u38`(x −160, z −133), `top`(직교 투영).

| ID | 통과 기준 |
|---|---|
| S1 | `top` 화면이 `reports/overlay_loop.jpg`와 방향·배치가 일치 (북이 위, 좌우 반전 없음) |
| S2 | NWZ 두 타워가 주변보다 뚜렷이 높고 지붕에 옥상 영상이 입혀짐 |
| S3 | 청크 경계에 틈이나 텍스처 어긋남 없음 |
| S4 | `underpass`에서 도로 위가 뚫려 있음 |
| S5 | 비교 모드에서 게임 "Informatik"과 U38의 차이가 보임 |
| S6 | 출처 표기가 잘리지 않음 (360×640, 844×390 포함) |

## T3. 브라우저 E2E: **에뮬레이션**

Playwright 프로젝트: Desktop Chrome 1920×1080, Pixel 7(Chromium), iPhone 14(WebKit), 각 세로·가로.

| ID | 통과 기준 |
|---|---|
| E1 | `__campus.ready` 완료, 콘솔 오류 0 |
| E2 | 외부 출처 요청 0 |
| E3 | 터치 제스처로 카메라 이동, 페이지 스크롤·확대 없음 |
| E4 | 회전/리사이즈 뒤 캔버스가 뷰포트와 일치 |
| E5 | CONTRACT 9절의 draw call, 삼각형, 전송량 예산 |
| E6 | 루프 따라가기 1바퀴 동안 로드/해제를 반복해도 `geometries`/`textures`가 상한 안 |
| E7 | 컨텍스트 손실을 강제한 뒤 복구 |

에뮬레이션은 화면 크기, DPR, 터치 이벤트만 흉내 냅니다. **GPU 성능, 발열, 메모리 한계, iOS Safari의 동작은 검증하지 않습니다.** Playwright WebKit은 iOS Safari가 아니며, headless 환경의 fps는 성능 근거로 쓰지 않습니다.

## T4. 실기기 (수동, 아직 아무것도 실행하지 않음)

오너 또는 담당자가 로컬 네트워크의 미리보기 서버에 접속해 수행합니다. 대상: Android Chrome 1대, iPhone Safari 1대, 데스크톱 1대. (iPhone의 LiDAR 스캔은 이 프로젝트 범위가 아닙니다.)

| ID | 절차 | 통과 기준 |
|---|---|---|
| R1 | 캐시를 비우고 첫 로딩 측정 | 모바일 ≤ 8 s (Wi-Fi) |
| R2 | 루프 따라가기 3바퀴, `stats()` 기록 | p50 ≥ 30 fps, p5 ≥ 20 fps |
| R3 | 10분 연속 사용 | 탭 새로고침·크래시 없음 |
| R4 | 세로/가로 전환, 주소창 접힘, 노치 | 조작 UI가 가려지지 않음 |
| R5 | 백그라운드 전환 뒤 복귀 | 화면 복구 |

기록 항목: 기기, OS, 브라우저 버전, 화면 크기, DPR, `stats()` JSON.

## 인수 조건 요약

1. T0 전부 통과
2. T1, T2 통과
3. T3 통과 (보고서에 "에뮬레이션"으로 표기)
4. T4를 실행했거나, 실행하지 않았다면 "실기기 미검증"으로 명시
5. `git diff --stat <base> -- . ':!experiments/campus'`가 비어 있음 (기존 게임 무변경)
