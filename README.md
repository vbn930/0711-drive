# 0711 Drive 0.4

**0711 Drive**는 독일 슈투트가르트 대학교 바이힝엔 캠퍼스(**Universität Stuttgart — Campus Vaihingen**)를 배경으로 한 3D 싱글플레이 자유 주행 브라우저 게임입니다. WebGL2를 지원하는 브라우저가 필요합니다.

- **주행 가능 도로**: OpenStreetMap 실측 노드 그래프 기반 **약 2,502 m 캠퍼스 순환 루프**(Pfaffenwaldring + Universitätsstraße, 양방향 주행 가능) 및 **약 188 m Allmandring 진입로**(회차 공간 및 `motor_vehicle=no` 차단기 포함)
- **주요 랜드마크**: Internationales Zentrum (Pfaffenwaldring 60), Universität S-Bahn 출입구 및 버스 정류장, Informatik (Universitätsstraße 38), Naturwissenschaftliches Zentrum II (Pfaffenwaldring 57), Hörsaalzentrum / Audimax, Pfaffenwald 숲, Haus der Studierenden (Pfaffenwaldring 5c)
- **자유 주행**: 도로 밖 잔디와 경사면도 달릴 수 있습니다. 250 m 크기의 64개 타일에서 지형, LoD2 건물 1,653동, 나무 5,500그루가 차량 주변에 로드됩니다. 충돌과 높이 판정은 시작할 때 캠퍼스 전체를 준비합니다.
- **탐험**: 14개 구역과 7개 장소, 총 21개 배너 구역에 진입하면 이름이 표시됩니다. 빠른 이동 메뉴에서 14개 목적지 중 하나를 선택하세요. 8번을 선택한 후 직진하면 Pfaffenwaldring 45 통로를 지납니다.
- **로컬 실행**: 실행 중 지도, 이미지, 모델을 모두 같은 서버에서 읽습니다. 정적 호스팅 시 `dist/` 전체를 하위 경로에 그대로 복사할 수 있습니다.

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
| 추적 / 보닛 시점 전환, 자유 시점 | `C`, 마우스 드래그 |
| 빠른 이동 | `T` 후 `1`–`9` 또는 목적지 클릭 |
| 일시정지 / 재개 | `Esc` |

- 전진 최고 속도: **55 km/h**, 후진 최고 속도: **15 km/h**
- 캠퍼스 곳곳에 주차된 차량(**노을 쿠페**, **민트 컴팩트**, **해바라기 SUV**, **제비꽃 쿠페**) 근처에 정차하면 한국어 안내(`[E] <차량명> 탑승`)가 표시되며 `E` 키로 갈아탈 수 있습니다. 이전에 타던 차량은 그 자리에 주차 상태로 남아 다시 탑승할 수 있습니다.
- 창 포커스 이탈(Alt+Tab, 탭 전환 등) 시 자동으로 일시정지되며, 재개 시 키를 다시 눌러야 가속됩니다.
- 터치 화면에서는 왼쪽 화살표로 조향하면서 오른쪽 GAS 또는 BRAKE를 누릅니다. 화면을 드래그해 둘러보거나 E, R, CAM, MAP, II 버튼을 사용하세요. 터치 전용 사이드브레이크는 없습니다. 터치 UI는 `?touch=1`, 모바일 그래픽은 `?profile=mobile`로 강제할 수 있습니다.

---

## Windows 로컬 실행 방법 (Quick Start)

1. Node.js를 준비합니다(18 이상). 다음 중 하나면 됩니다.
   - 포터블: Windows x64 `.zip` 배포판을 저장소의 `.tools\`에 풀어 `.tools\node-v26.15.1-win-x64\node.exe` 형태가 되게 합니다.
   - 설치형: [Node.js LTS](https://nodejs.org/)를 설치합니다.
2. 파일 탐색기에서 **`start-0711-drive.cmd`를 더블클릭**합니다. 기존 바로가기용 `start-vaihingen-drive.cmd`도 같은 런처를 실행합니다.
3. 처음 한 번은 패키지를 설치합니다(인터넷 연결 필요). 그다음 현재 소스로 새로 빌드하고, 서버 응답을 확인한 뒤 브라우저를 자동으로 엽니다. 메뉴 대기 없이 시작 위치(Universitätsstraße 버스 정류장 인근 갓길)에서 바로 주행할 수 있습니다.
4. 게임을 하는 동안 검은 창을 열어 두고, 끝나면 창을 닫습니다.

- 서버는 이 PC에서만 접속할 수 있는 `127.0.0.1`에 열립니다. 주소는 창에 `준비 완료: http://127.0.0.1:<포트>/`로 표시됩니다.
- 기본 포트 4173이 사용 중이면 4174부터 차례로 빈 포트를 찾습니다(최대 20개).
- Node.js 탐색 순서: 환경 변수 `VAIHINGEN_NODE_DIR`(`node.exe`가 있는 폴더) → `.tools\node-*` → PATH → `Program Files\nodejs`.
- 설치나 빌드가 실패하면 예전 빌드를 실행하지 않고, 오류를 보여준 채 창이 유지됩니다.

옵션은 명령줄에서 지정합니다. `--port <번호>`(시작 포트), `--dev`(개발 서버), `--no-open`(브라우저 열지 않음).

```powershell
.\start-0711-drive.cmd --port 4173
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

# 단위 및 실제 지형 통합 테스트 (아래 원본 XML 준비)
npm.cmd run test

# TypeScript 검사 + Vite 프로덕션 빌드
npm.cmd run build
node scripts/check-world-licenses.mjs

# 설치된 Chrome 및 Edge로 주행, 터치 에뮬레이션, 성능 테스트 (포트 4175)
npm.cmd run test:e2e

# 개발 서버
npm.cmd run dev -- --host 127.0.0.1 --port 4173 --strictPort
```

게임 실행과 빌드는 저장소에 포함된 가공 데이터를 사용합니다. 식생 재현 테스트와 식생 재생성에는 `data/osm/SOURCE.json`에 기록된 SHA-256과 일치하는 원본이 필요합니다. 고정된 원본 XML은 `data/osm/campus-raw.osm.xml.gz`로 저장소에 포함되어 있으며 `python -I -X utf8 scripts/world/fetch-osm.py`가 SHA-256을 검증한 뒤 `data/osm/campus-raw.osm.xml`(Git 무시)에 원자적으로 복사합니다. `--verify-only`로 기존 로컬/캐시 사본을 검증할 수 있고, 다른 경로의 파일을 쓰려면 `OSM_RAW_XML` 환경 변수로 지정하세요.

표지판은 별도 OSM XML 스냅숏(기준 SHA-256: `assets/world/signs/signs.json`의 `sources.osmXmlSha256`)과 비공개 표지판 조사 JSON이 필요합니다. 두 원본이 있을 때 `node scripts/build-signs.mjs --signs <campus-signs.json> --osm <signs.osm> --check`로 바이트 단위 재현 여부를 검증할 수 있습니다. 원본 OSM 스냅숏을 의도적으로 바꾸는 경우에만 `--update-osm`을 사용하세요. 일반 실행은 기존 해시와 다른 XML을 거부하며, `--check`는 파일을 변경하지 않습니다.

데이터를 다시 만들려면 도로 지도는 `npm.cmd run map:build`, 건물 충돌선은 `node scripts/build-colliders.mjs`, 식생은 `node scripts/build-vegetation.mjs`를 실행합니다. Chrome만 설치된 경우 브라우저 검사는 `npm.cmd run test:e2e -- --project=chrome`으로 실행합니다. 결과와 스크린샷은 `output/playwright/`에 저장됩니다.

### 손으로 만든 건물과 바닥 추가

Informatik, NWZ II, Mensa와 만든 바닥은 모두 `assets/world/buildings/buildings.json` 한 파일로 정합니다. 건물이나 바닥 구역을 더할 때 코드는 바꾸지 않습니다.

1. `buildings[]`에 항목을 더합니다: 원본 GLB 폴더(`source`), 상세/먼 모델, 위치와 회전, 청크, 숨길 LoD2 ID, 전환 거리(데스크톱/모바일), 충돌 외곽선. 모델 빌드가 충돌선도 만들면 `colliderSource`에 그 파일을 적습니다(Mensa). `creditName`은 `index.html`과 `assets/world/ODbL-NOTICE.md`의 출처 문장에도 있어야 하며 라이선스 검사가 확인합니다. `budgetSpots`(선택)는 브라우저 예산 검사가 재는 자리입니다. 재질은 GLB 안의 이름으로 공용 세트에서 찾습니다.
2. 바닥은 `ground[]`에 다각형으로 더합니다. 도로가 지나는 주차장은 `lot: true`로 표시합니다.
3. `node scripts/buildings/build-buildings.mjs`를 실행하면 모델, 재질, 바닥 마스크와 파일 목록을 다시 만듭니다. `--check`는 비교만 합니다.

Mensa 모델은 `node experiments/v04-mensa/scripts/build.mjs`로 만듭니다(`--check`는 비교만).

모델 파일을 읽지 못하면 원래 LoD2 건물이 그대로 보입니다.

### S-Bahn역과 정류장

역은 `assets/world/station/station.json` 한 파일로 정합니다: 땅의 구멍, 충돌선, 모델 위치와 전환 거리, LoD2 지붕 보정. 이 파일과 모델은 `experiments/v04-station`에서 `node scripts/station/build-station.mjs`로 만들며 `--check`는 비교만 합니다. 땅은 해당 모델이 화면에 있을 때만 열리고, 모델을 읽지 못하면 닫힌 채로 남습니다. 충돌선은 처음부터 끝까지 있습니다.

게임은 낮으로 시작합니다. 주소 뒤에 `?time=night`를 붙이면 밤으로 시작하고, 창문과 역의 조명이 켜집니다.

---

## 지도 데이터 출처 및 라이선스 (Attribution)

- 지도 지오메트리(도로, 건물 외곽선, 숲, 대중교통 정류장, 차단기 위치)는 OpenStreetMap 데이터에서 추출되었습니다: **© OpenStreetMap contributors** ([https://www.openstreetmap.org/copyright](https://www.openstreetmap.org/copyright)), **ODbL 1.0**.
- 원본 추출 메타데이터 및 ODbL 고지는 `data/osm/SOURCE.json`, `data/osm/ODbL-NOTICE.md`, `data/osm/campus-extract.json`에 포함되어 있습니다.
- **Datenquelle: LGL, www.lgl-bw.de, [dl-de/by-2-0](https://www.govdata.de/dl-de/by-2-0) (Daten verändert)**. DGM1 지형을 2.5 m 간격으로 재표본화하고 LoD2 건물을 변환해 충돌선을 만들었습니다. DOP20 정사영상은 잘라서 JPEG로 압축했습니다. 원본과 체크섬은 [manifest.json](experiments/campus/fixtures/pilot/manifest.json)에 있습니다.
- 건물 외벽은 ambientCG와 Poly Haven의 [CC0 1.0 텍스처 6종](experiments/campus/fixtures/textures/textures.json)을 512 px로 축소해 사용합니다. OSM 나무와 가로수 데이터를 사용하고 숲 내부는 절차적으로 채웠습니다. 게임의 Credits에서 지도와 나무 데이터를 내려받을 수 있습니다. [가공 데이터 고지](assets/world/ODbL-NOTICE.md)를 참조하세요.
- Informatik, NWZ II, Mensa의 모델, 재질, 바닥 마스크는 직접 만들었으며 사진 텍스처를 쓰지 않습니다. 외곽선, 높이, 바닥 구역은 LGL LoD2, DGM1, DOM1, DOP20에서 쟀습니다(dl-de/by-2-0, Daten verändert). 파일별 라이선스와 체크섬은 [buildings.json](assets/world/buildings/buildings.json)에 있습니다.
- S-Bahn역과 정류장의 모델도 직접 만들었으며 사진 텍스처를 쓰지 않습니다. 위치는 OpenStreetMap(ODbL 1.0), 크기와 높이는 LGL DGM1, DOM1, DOP20, LoD2에서 가져왔습니다. 자세한 내용은 [station.json](assets/world/station/station.json)에 있습니다.

## 현재 제한 사항 (Current Limitations)

- v0.4 솔로 릴리스는 **무음(Silent)** 이며 멀티플레이어·계정·백엔드와 일반 네트워크 기능은 포함되지 않습니다. 수동 날씨가 기본이며, 사용자가 선택적으로 켜는 **Live forecast**만 고정 캠퍼스 좌표(48.75° N, 9.10° E)로 Open-Meteo에 현재 날씨를 요청합니다(IP가 Open-Meteo로 전송되며 개인 위치 정보는 사용하지 않음).
- AI 교통 차량 및 보행자는 포함되지 않은 자유 주행(Free Drive) 모드입니다.
- 타일 가장자리와 급경사는 막혀 있습니다. 지형에는 계단과 교량이 단순화되어 있고 정사영상에 차량이나 그림자가 남아 있습니다. Pfaffenwaldring 45의 통과 높이는 4.5 m로 가정했습니다. 다른 건물의 아케이드와 일부 안뜰은 막혀 있습니다.
- 모바일 검증은 데스크톱 Chrome 터치 에뮬레이션으로 진행했습니다. 실제 휴대폰과 iOS Safari의 성능 및 화면 배치는 별도 확인이 필요합니다.
