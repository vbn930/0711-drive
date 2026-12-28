# Vaihingen Drive

**Vaihingen Drive**는 독일 슈투트가르트 대학교 바이힝엔 캠퍼스(**Universität Stuttgart — Campus Vaihingen**)를 배경으로 한 오리지널 로우폴리 3D 싱글플레이 자유 주행 브라우저 게임입니다.

- **주행 가능 도로**: OpenStreetMap 실측 노드 그래프 기반 **약 2,502 m 캠퍼스 순환 루프**(Pfaffenwaldring + Universitätsstraße, 양방향 주행 가능) 및 **약 188 m Allmandring 진입로**(회차 공간 및 `motor_vehicle=no` 차단기 포함)
- **주요 랜드마크**: Internationales Zentrum (Pfaffenwaldring 60), Universität S-Bahn 출입구 및 버스 정류장, Informatik (Universitätsstraße 38), Naturwissenschaftliches Zentrum II (Pfaffenwaldring 57), Hörsaalzentrum / Audimax, Pfaffenwald 숲, Haus der Studierenden (Pfaffenwaldring 5c)
- **오프라인 로컬 번들**: 실행 시 외부 지도 API나 외부 네트워크 요청 없이 100% 로컬 정적 번들로 동작합니다.

---

## 조작법 (Controls)

| 동작 | 키보드 |
|---|---|
| 가속 (전진) | `W` 또는 `↑` |
| 제동 / 정지 후 후진 | `S` 또는 `↓` |
| 좌 / 우 조향 | `A` / `D` 또는 `←` / `→` |
| 사이드브레이크 / 드리프트 | `Space` |
| 근처 주차 차량 탑승/교체 (정차 시) | `E` |
| 안전 위치(또는 시작점) 복구 | `R` |
| 일시정지 / 재개 | `Esc` |

- 전진 최고 속도: **55 km/h**, 후진 최고 속도: **15 km/h**
- 캠퍼스 곳곳에 주차된 차량(**노을 쿠페**, **민트 컴팩트**, **해바라기 SUV**, **제비꽃 쿠페**) 근처에 정차하면 한국어 안내(`[E] <차량명> 탑승`)가 표시되며 `E` 키로 갈아탈 수 있습니다. 이전에 타던 차량은 그 자리에 주차 상태로 남아 다시 탑승할 수 있습니다.
- 창 포커스 이탈(Alt+Tab, 탭 전환 등) 시 자동으로 일시정지되며, 재개 시 키를 다시 눌러야 가속됩니다.

---

## Windows 로컬 실행 방법 (Quick Start)

1. Node.js LTS(`node`, `npm.cmd`)가 PATH에 있거나, 저장소 내부 `.tools\node-*` 포터블 툴체인을 사용할 수 있습니다.
2. 파워셸에서 원클릭 실행:

```powershell
.\start-vaihingen-drive.ps1
```

또는 수동 명령어 실행:

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run preview -- --host 127.0.0.1 --port 4173 --strictPort
```

브라우저에서 `http://127.0.0.1:4173` 을 열면 메뉴 대기 없이 바로 시작 위치(Universitätsstraße 버스 정류장 인근 갓길)에서 주행할 수 있습니다.

---

## 테스트 및 빌드 명령어 (Commands)

```powershell
# 로컬 OSM 추출 데이터로부터 캠퍼스 맵 번들(src/data/campus-map.json) 재생성
npm.cmd run map:build

# 결정론적 차량 물리·타이밍·경로 연속성 단위 테스트 (Vitest)
npm.cmd run test

# TypeScript 검사 + Vite 프로덕션 빌드
npm.cmd run build

# 프로덕션 프리뷰 서버 실행
npm.cmd run preview -- --host 127.0.0.1 --port 4173 --strictPort

# 실제 브라우저 키보드 주행·충돌·복구·성능 E2E 테스트 (Playwright)
npm.cmd run test:e2e -- --project=chrome
npm.cmd run test:e2e -- --project=msedge
```

---

## 지도 데이터 출처 및 라이선스 (Attribution)

- 지도 지오메트리(도로, 건물 외곽선, 숲, 대중교통 정류장, 차단기 위치)는 OpenStreetMap 데이터에서 추출되었습니다: **© OpenStreetMap contributors** ([https://www.openstreetmap.org/copyright](https://www.openstreetmap.org/copyright)), **ODbL 1.0**.
- 원본 추출 메타데이터 및 ODbL 고지는 `data/osm/SOURCE.json`, `data/osm/ODbL-NOTICE.md`, `data/osm/campus-extract.json`에 포함되어 있습니다.
- 모든 3D 차량 모델, 로우폴리 랜드마크, 재질, 물리 엔진 및 UI 코드는 오리지널 제작물이며, 저작권이 있는 외부 에셋·음악·iPhone LiDAR/스캔 데이터는 일체 사용하지 않았습니다.

## 현재 제한 사항 (Current Limitations)

- 첫 번째 솔로 릴리스는 **무음(Silent)** 이며 멀티플레이어·네트워크·계정·백엔드는 포함되지 않습니다.
- AI 교통 차량 및 보행자는 포함되지 않은 자유 주행(Free Drive) 모드입니다.
- 게임 플레이 영역은 검증된 캠퍼스 순환 루프(2,502 m)와 Allmandring 진입로(188 m, 차단기 전 회차 공간)로 제한되며, 외부 고속도로 진입로 및 비허용 분기점은 시각적·물리적 차단기로 마감되어 있습니다.
