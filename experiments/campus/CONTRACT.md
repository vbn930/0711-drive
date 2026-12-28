# 구현 계약: Campus Vaihingen 로컬 Three.js 시각화 (campus-tile/0.1)

대상 독자는 Project Implementer입니다. 여기의 수치 중 "실측"은 이 디렉터리의 `reports/`에서 나온 값이고, "목표"는 아직 측정하지 않은 제안값입니다.

## 1. 범위

- 만드는 것: `experiments/campus/viewer/`의 **독립 뷰어**. 실제 지형, LoD2 건물, 정사영상을 보여주고 현재 게임 지도와 비교합니다.
- 만들지 않는 것: 현재 게임(`src/`, `data/`, `tests/`)의 수정, 차량 물리 통합, 배포.
- 텍스처 방침(오너 결정, 하이브리드): 지면과 지붕은 DOP20 드레이프, 일반 외벽은 CC0 타일 텍스처, 일부 랜드마크만 공개 라이선스 사진. 직접 촬영과 Google 지도·Street View 수집은 하지 않습니다.

## 2. 작업 분리

두 작업은 `schema/campus-tile.schema.json`만 공유하고 서로 병렬로 진행할 수 있습니다.

| | A. 데이터 처리 | B. 뷰어 |
|---|---|---|
| 소유 경로 | `scripts/`, `schema/`, `fixtures/`, `sources.json`, `reports/` | `viewer/` |
| 입력 | LGL 원본 캐시 | `fixtures/pilot/`, `fixtures/textures/`, 스키마 (Python 불필요) |
| 샘플 경로 | 아래 3절 | `fixtures/pilot/manifest.json`에서 시작 |

**스키마 변경 규칙:** 선택 필드 추가는 `campus-tile/0.1`을 유지합니다. 필드 의미, 단위, 인코딩을 바꾸면 `0.2`로 올리고 A가 픽스처와 `validate_pilot.py`를 함께 갱신합니다. B는 모르는 버전이면 로딩을 거부합니다.

### A 작업 목록

- A1. 셀 하나(507-5398)로 고정된 `TILE_KEYS`와 `sources.json`을 셀 목록으로 일반화 (지리 확장의 선행 작업)
- A2. 통과 구간(5.6절)을 데이터에서 미리 잘라내기
- A3. 필요해지면 삼각분할된 바이너리(glTF 등)와 압축 텍스처(KTX2) 출력
- A4. 랜드마크 외벽 사진의 정면 보정(수동 단계, 5.4절의 라이선스 조건 준수)

### B 작업 목록

- V1. 매니페스트 로더와 청크 스트리밍
- V2. 지형 메시, DOP20 드레이프, LOD와 스커트
- V3. 지붕과 벽의 삼각분할, UV, 외벽 텍스처 규칙
- V4. 통과 구간 처리
- V5. 랜드마크 라벨, 고정 카메라 북마크
- V6. 현재 게임 비교 모드
- V7. 터치 조작, 뷰포트, 성능 계측 API
- V8. 화면 내 출처 표기

**도구:** 루트와 같은 버전(three 0.174.0, vite 6.2.2, typescript 5.8.2, vitest 3.0.9, @playwright/test 1.57.0)을 `viewer/package.json`에 고정합니다. 이 머신에서는 Bash와 PowerShell의 PATH에서 `node`가 실행되지 않았습니다. 착수 전에 확인이 필요합니다.

## 3. 타일셋 형식

```
fixtures/pilot/
  manifest.json            좌표 기준, 19개 청크 목록, 파일별 bytes/sha256
  route.json               루프(101점), 진입로, spawn, gameToWorld, passThrough  (world 좌표, ODbL)
  landmarks.json           주소로 확인한 랜드마크 6곳
  chunks/c_{ix}_{iy}/
    terrain.i16            101x101 int16 little-endian, 간격 2.5 m
    buildings.json         건물별 ground/wall/roof 폴리곤 (첫 ring 외곽, 나머지 구멍)
    ortho_512.jpg          청크 정사각형, 0.488 m/px
    ortho_1250.jpg         c_2030_21596만, 원본 0.2 m/px (NWZ)
    ortho_roof.jpg         지붕이 청크 밖으로 나갈 때만
fixtures/textures/
  textures.json            CC0 텍스처 6종의 출처, 체크섬, 반복 크기, 적용 규칙
  *.jpg                    512x512 컬러맵
```

청크는 `ix = floor(E/250)`, `iy = floor(N/250)`로 정한 UTM 절대 색인입니다. 영역을 넓혀도 기존 ID는 바뀌지 않습니다. 건물은 발자국 면적중심이 속한 청크 하나에만 들어갑니다.

## 4. 좌표계

- 원본: EPSG:25832 (ETRS89 / UTM 32N), 높이 DHHN2016 NHN, 단위 m
- world (Three.js, 오른손 좌표계, Y up):
  `x = E − 508000`, `y = H − 450`, `z = 5399000 − N` (x 동, z 남)
- 청크 local: 원점은 청크의 **북서** 모서리. `x` 동 0..250, `z` 남 0..250. 메시 위치는 `chunk.worldPosition`
- 게임 좌표 → world: `route.json`의 `gameToWorld` 아핀 변환 (최대 잔차 0.044 m, 실측)

게임의 위경도 근사식과 world 좌표는 축척과 회전이 약간 다릅니다. 평행이동만으로 맞추지 마십시오. 또한 OSM(WGS84)에서 ETRS89로 바꿀 때 null 변환을 썼으므로, 게임 경로와 LGL 레이어 사이에는 1 m 안팎의 불확실성이 있습니다. LGL 레이어끼리는 해당하지 않습니다.

## 5. 지오메트리와 텍스처 규칙

### 5.1 지형

- `y = int16 * scale + offset` (scale 0.01). 행 0이 북쪽, 열 0이 서쪽
- 셀 대각선은 **SW–NE** (three.js `PlaneGeometry` 기본값). 높이 조회도 같은 삼각형 보간을 씁니다. 셀 내부 좌표 `fx`(동), `fz`(남):
  - `fx + fz ≤ 1`: `NW + fx(NE−NW) + fz(SW−NW)`
  - 그 외: `SE + (1−fx)(SW−SE) + (1−fz)(NE−SE)`
- 인접 청크의 경계 정점은 값이 같습니다(29개 이음새 검증). LOD stride는 1, 4를 권장합니다(2.5 m, 10 m). LOD가 다른 경계에는 3 m 스커트를 둡니다.
- UV (`flipY` 기본값 기준): `u = x/250`, `v = 1 − z/250`. 텍스처는 `ClampToEdgeWrapping`, sRGB

### 5.2 삼각분할

Newell 법선을 구해 주축을 버리고 2D로 투영한 뒤 `THREE.ShapeUtils.triangulateShape`로 구멍까지 처리합니다. 삼각형 방향이 법선과 일치하는지 확인하십시오. 원본의 외곽선 방향은 바깥을 향합니다(지붕 1920/1920, 바닥 1215/1215 실측). **면적 0.05 m² 미만의 퇴화 면 274개**는 건너뜁니다. `ground` 면은 렌더링하지 않습니다.

### 5.3 지붕 UV

`roofTexture.boundsLocal = [x0, z0, x1, z1]`에 대해 `u = (x−x0)/(x1−x0)`, `v = 1 − (z−z0)/(z1−z0)`. 지붕 73/673개가 자기 청크를 벗어나며 최대 55 m입니다(실측). `ortho_512.jpg`의 UV를 지붕에 그대로 쓰면 늘어납니다.

정합 실측(`reports/drape.json`): 지붕 외곽선 표본 121,609개의 최적 이동량은 동 0.0 m, 북 0.2 m(1픽셀)입니다. (+1.4, −1.0) m 어긋나게 한 대조군은 (−1.4, +1.2)로 검출됩니다. 별도 보정은 넣지 않습니다.

드레이프의 한계:
- 정사영상은 위에서 본 모습이라 수관과 지붕이 그 아래 지면에도 칠해집니다. 루프 중심선에서 식생색 비율은 1.7%입니다(색상 휴리스틱).
- 2026-05-24 촬영(잎이 있는 계절)이며, 공사 현장 등은 LoD2(2025년 기준)와 다를 수 있습니다.

### 5.4 벽과 외벽 텍스처

- UV(미터 기반): 수평 법선 `n`, `t = up × n`일 때 `u = dot(p, t) / repeatW`, `v = (y − baseY) / repeatH`. `RepeatWrapping`
- 선택 순서: `textures.json`의 `rules.landmarkOverrides`(LoD2 id) → `rules.byFunction`(ALKIS 용도 코드 접두어, `minHeight`)
- OSM 태그로는 외장재를 정하지 않습니다. 루프 내부 129개 건물 중 `building:material` 5.4%, `building:colour` 16.3%, `facade:*` 0%, `building:levels` 60.5%(실측). `building:colour`는 색 틴트 보조로만 씁니다.
- **창문이 있는 CC0 텍스처는 절차 생성물**(ambientCG `PBRProcedural`)입니다. 사진 스캔 CC0는 창문 없는 벽재뿐입니다. "실사 기반" 요구는 유리 외벽에서는 충족되지 않습니다.
- 높이 25 m 초과 NWZ 타워의 실제 외관은 수평 차양과 띠창이라 `Facade006`은 근사치입니다.

### 5.5 랜드마크 사진 (선택 단계)

후보와 저작자는 `reports/photo_candidates.json`에 있습니다. 사진 파일은 저장소에 넣지 않았습니다.

| 라이선스 | 텍스처 사용 | 조건 |
|---|---|---|
| CC0 | 가능 | 조건 없음 (출처 기록 권장) |
| CC BY 4.0 | 가능 | 저작자, 라이선스, 수정 사실 표기 |
| CC BY-SA (Commons 일부, Panoramax, Mapillary) | **기본 사용 안 함** | 파생 텍스처도 같은 라이선스로 배포해야 함. 오너 승인이 있을 때만 별도 파일로 분리 |

SA 자료는 재질을 고르기 위한 참고용으로만 봅니다. 사진의 사람과 번호판은 잘라내거나 가립니다. 원본은 비스듬한 원경이라 정면 보정이 필요합니다.

### 5.6 통과 구간

Pfaffenwaldring은 Pfaffenwaldring 45(Mensa 연결부) 아래를 지납니다. OSM `covered=colonnade`, Commons 사진, LoD2 발자국이 일치합니다. LoD2 솔리드는 지면까지 내려와 도로를 막습니다. `route.json.passThrough`의 건물은 루프 중심선에서 좌우 `corridorHalfWidthM` 안의 벽을 지형 + `assumedClearanceM` 아래에서 잘라냅니다. **4.5 m는 측정값이 아닌 가정**입니다.

## 6. 로딩과 확장

- 시작: `manifest` → `route`/`landmarks` → 카메라에 가까운 청크 순
- 목표: 로드 반경 350 m, 해제 450 m(히스테리시스). 250 m 안은 stride 1, 그 밖은 stride 4
- 해제할 때 geometry, material, texture를 `dispose()`합니다.
- world 좌표가 ±5 km를 넘게 확장되면 원점 재설정(floating origin)을 도입합니다. 현재 범위(약 1 km)에는 필요 없습니다.
- 모든 경로는 매니페스트 기준 상대 경로이고, 실행 중 외부 요청은 없어야 합니다.

## 7. 모바일과 뷰포트

- `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`
- 캔버스는 `100dvh`, `env(safe-area-inset-*)` 반영, `touch-action: none`
- 터치: 한 손가락 회전, 두 손가락 핀치 줌과 이동, 탭으로 랜드마크 선택. 경로 따라가기 재생 버튼. 버튼은 44×44 CSS px 이상
- 마우스/키보드: OrbitControls 기본 조작, 숫자 키로 북마크
- `devicePixelRatio` 상한: 데스크톱 2, 모바일 1.5
- `resize`와 `orientationchange` 처리, `webglcontextlost`/`restored` 처리, 탭이 숨겨지면 렌더 중지
- 모바일 프로파일에서는 `ortho_1250`을 쓰지 않습니다.

## 8. 현재 게임과 비교

`src/data/campus-map.json`은 **읽기만** 합니다. 아핀 변환으로 게임의 건물, 도로, spawn을 겹쳐 보여주고 켜고 끌 수 있게 합니다.

| 항목 | 현재 게임 | 실측 (LGL) |
|---|---|---|
| 지면 | 평면 | 루프 기복 18.18 m, 20 m 구간 최대 경사 6.1% |
| NWZ I / II 높이 | 27 / 32 m | 56.5 / 56.9 m |
| "Informatik" 위치 | Ammonitenweg 11 주택 (94 m²) | Universitätsstraße 38 (5,428 m²), 224.6 m 떨어짐 |
| 건물 중심 일치 | 389동 | 330동이 5 m 이내, 중앙값 0.66 m |
| 루프 길이 | 2502.4 m | UTM 2504.4 m |

NWZ는 중심점도 28~32 m 다르지만, 게임(OSM)과 LoD2의 건물 구획 범위가 달라서입니다. 좌표 오류로 해석하지 마십시오.

## 9. 성능 예산과 계측

파일럿 실측: 19청크, 681동, 벽·지붕 29,688 삼각형, 지형 380,000 삼각형(stride 1), 전송 2.74 MB(지형·건물 gzip + JPEG), 텍스처 GPU 54 MB(전 청크), 외벽 텍스처 0.3 MB.

| 지표 | 데스크톱 목표 | 모바일 목표 |
|---|---|---|
| 첫 화면까지(로컬 서버, 에뮬레이션) | ≤ 2 s | ≤ 5 s |
| 전체 전송량 | ≤ 6 MB | ≤ 6 MB |
| draw call | ≤ 200 | ≤ 120 |
| 삼각형 | ≤ 500k | ≤ 250k |
| GPU 텍스처 | ≤ 150 MB | ≤ 96 MB |
| 프레임 (p50) | ≥ 55 fps | ≥ 30 fps (실기기) |

draw call을 맞추려면 청크마다 지붕은 하나, 벽은 텍스처 키별 하나로 병합합니다. 뷰어는 다음을 노출합니다.

```ts
window.__campus = {
  ready: Promise<void>,
  stats(): { chunksLoaded, drawCalls, triangles, textures, geometries,
             transferBytes, firstFrameMs, fpsP50, fpsP5, contextLost },
  setView(bookmark: 'spawn' | 'nwz' | 'underpass' | 'iz' | 'u38' | 'top'): void,
}
```

`drawCalls`와 `triangles`는 `renderer.info.render`, 전송량은 `PerformanceResourceTiming`에서 얻습니다. GPU 메모리는 브라우저에서 직접 잴 수 없으므로 `너비×높이×4×4/3` 추정치임을 명시합니다.

## 10. 화면 표기 (필수)

항상 보이거나 한 번의 탭으로 열리는 곳에 표시합니다.

> Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert) · © OpenStreetMap contributors

사진을 쓰면 `ATTRIBUTION.md` 형식의 저작자 목록을 추가합니다.
