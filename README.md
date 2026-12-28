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

1. Node.js를 준비합니다(18 이상). 다음 중 하나면 됩니다.
   - 포터블: Windows x64 `.zip` 배포판을 저장소의 `.tools\`에 풀어 `.tools\node-v26.15.1-win-x64\node.exe` 형태가 되게 합니다.
   - 설치형: [Node.js LTS](https://nodejs.org/)를 설치합니다.
2. 파일 탐색기에서 **`start-vaihingen-drive.cmd`를 더블클릭**합니다. PowerShell 실행 정책을 바꾸거나 우회할 필요가 없습니다.
3. 처음 한 번은 패키지를 설치합니다(인터넷 연결 필요). 그다음 현재 소스로 새로 빌드하고, 서버 응답을 확인한 뒤 브라우저를 자동으로 엽니다. 메뉴 대기 없이 시작 위치(Universitätsstraße 버스 정류장 인근 갓길)에서 바로 주행할 수 있습니다.
4. 게임을 하는 동안 검은 창을 열어 두고, 끝나면 창을 닫습니다.

- 서버는 이 PC에서만 접속할 수 있는 `127.0.0.1`에 열립니다. 주소는 창에 `준비 완료: http://127.0.0.1:<포트>/`로 표시됩니다.
- 기본 포트 4173이 사용 중이면 4174부터 차례로 빈 포트를 찾습니다(최대 20개).
- Node.js 탐색 순서: 환경 변수 `VAIHINGEN_NODE_DIR`(`node.exe`가 있는 폴더) → `.tools\node-*` → PATH → `Program Files\nodejs`.
- 설치나 빌드가 실패하면 예전 빌드를 실행하지 않고, 오류를 보여준 채 창이 유지됩니다.

옵션은 명령줄에서 지정합니다. `--port <번호>`(시작 포트), `--dev`(개발 서버), `--no-open`(브라우저 열지 않음).

```powershell
.\start-vaihingen-drive.cmd --port 4300
```

PowerShell 스크립트 실행을 이미 허용한 환경에서는 `.\start-vaihingen-drive.ps1 -Port 4300`(`-Dev` 선택)도 같은 런처를 실행합니다.

---

## 테스트 및 빌드 명령어 (Commands)

Node.js가 PATH에 없고 포터블 툴체인만 있다면, 먼저 현재 PowerShell 창의 PATH에 추가합니다.

```powershell
$env:PATH = "$PWD\.tools\node-v26.15.1-win-x64;$env:PATH"
```

```powershell
# 패키지 설치
npm.cmd ci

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
