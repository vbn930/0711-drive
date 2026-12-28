# Campus Vaihingen 실측 데이터 추출 보고 (2026-12-28)

- 브랜치: `campus-geodata` (base `41f96ff9da5d70d416514706091a1d4df90e7665`), HEAD는 이 파일을 담은 커밋
- 작업 경로: `C:\Users\vbn93\orca\workspaces\vaihingen-drive\campus-geodata\experiments\campus\`
- 변경 범위: `experiments/campus/`만. 게임 코드 무변경, push·merge·게시 없음

## 1. 결론

LGL 공식 Open GeoData에서 DGM1, LoD2, DOP20을 모두 받았고 빠진 레이어는 없습니다. 게임 루프 전체(약 2.5 km)와 Allmandring 진입로가 2 km 셀 하나(507-5398) 안에 있습니다. 뷰어는 아직 만들지 않았습니다.

## 2. 원본

캐시: `C:\Users\vbn93\.cache\vaihingen-drive-geodata\` (`raw\<dataset>\` 압축, `extracted\<dataset>\` 해제). 저장소에는 넣지 않았습니다.

| 파일 | bytes | SHA-256 |
|---|---:|---|
| `dgm1_32_507_5398_2_bw.zip` | 13,174,494 | `115cffc65cc685144b9453635c217a14224a08e5e85f025010212c208903ad22` |
| `LoD2_32_507_5398_2_bw.zip` | 8,108,267 | `de63b8192ae01a560e2442213dbd08e4bb6373e4377ce791578c0e13d6ba73f5` |
| `dop20rgb_32_507_5398_2_bw.zip` | 283,685,125 | `b7645f813b0f8d02d9c7d739a14e68f566529440547faa92d3107351942dec6b` |

- URL: `https://opengeodata.lgl-bw.de/data/{dgm|lod2|dop20}/<파일명>`
- URL 규칙 확인: 포털의 `assets/config/local/odp-products.json`과 2 km 격자 벡터타일(`tiles/vts/2x2Gitter/12/2151/1411.pbf`)
- 라이선스: dl-de/by-2-0. 표기 **"Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0"**

## 3. 점검 결과 (45/45 통과, `reports/inspection.json`)

| 항목 | 확인 내용 |
|---|---|
| 좌표계 | EPSG:25832, 축 (E, N, H), 단위 m |
| 높이 | DHHN2016 NHN. LoD2 바닥 − DGM 중앙값 −0.025 m, 3,174동 중 97.4%가 ±1 m |
| DGM1 | 1 m, 픽셀 중심(x.5), 1 km 타일 4장 각 1,000,000점, 결측 0. 셀 전체 348.56~471.71 m. 측량 2016-04-03, 갱신 2023-02-10, 정확도 0.15 m |
| DOP20 | 0.2 m, 5000×5000 RGB LZW 4장, 2026-05-24 촬영 TrueDOP. 흰색 배경 화소 0. **GeoTIFF에 GeoKey가 없어** CRS는 동봉 CSV에서 확인 |
| LoD2 | CityGML 1.0, `urn:adv:crs:ETRS89_UTM32*DE_DHHN2016_NH`. 건물 3,223, 부속 1,675, 주소 있음 3,138. 면: 바닥 4,616 / 벽 36,986 / 지붕 7,405 / closure 3,867 |
| 루프 | 지형 447.44~465.62 m(기복 18.18 m), 20 m 구간 최대 경사 6.1% |

## 4. 확인 가능한 랜드마크

| 랜드마크 | LoD2 id | 위도, 경도 | 높이 | 교차 확인 |
|---|---|---|---:|---|
| NWZ I, Pfaffenwaldring 55 | `DEBW_5221000QfQm` | 48.744853, 9.104757 | 56.5 m | Commons 사진에 타워 2동 |
| NWZ II, Pfaffenwaldring 57 | `DEBW_5221000Qfvo` | 48.744849, 9.103652 | 56.9 m | 위와 같음 |
| Universitätsstraße 38 | `DEBW_5221000QfxH` | 48.745164, 9.106651 | 12.5 m | 정사영상 오버레이 |
| Internationales Zentrum, PWR 60 | `DEBW_5221000Qh4s` | 48.744136, 9.102156 | 10.7 m | OSM 중심과 0.1 m |
| Haus der Studierenden, PWR 5C | `DEBW_52211z0001w` | 48.746545, 9.107743 | 22.7 m | OSM 중심과 0.6 m |

눈으로 확인: `reports/overlay_loop.jpg`, `reports/overlay_nwz.jpg`

## 5. 현재 게임과의 차이

- **"Informatik" 표기 오류 확인:** 게임의 해당 건물은 Ammonitenweg 11 주택(94 m²)입니다. 실제 Universitätsstraße 38(5,428 m²)은 224.6 m 떨어져 있습니다.
- NWZ I / II 높이: 게임 27 / 32 m, 실측 56.5 / 56.9 m
- 지면: 게임은 평면, 실제 루프는 18 m 기복
- 위치는 대체로 정확합니다. 게임 건물 389동 중 330동이 LoD2 중심에서 5 m 이내(중앙값 0.66 m)
- **통과 구간:** Pfaffenwaldring이 Pfaffenwaldring 45 아래를 지납니다. LoD2를 그대로 쓰면 도로가 막힙니다.

## 6. 하이브리드 텍스처링 점검 (범위 추가분)

| 점검 | 결과 |
|---|---|
| 드레이프 정합 | 지붕 최적 이동량 동 0.0 / 북 0.2 m. 대조군(+1.4, −1.0)은 (−1.4, +1.2)로 검출. 지형·건물 높이 일치는 3절 |
| 지붕 UV | 73/673동이 청크 밖(최대 55 m) → 청크별 `roofTexture` 경계로 해결 |
| OSM 속성 (루프 내부 129동) | levels 60.5%, colour 16.3%, material 5.4%, `facade:*` 0%, `roof:shape` 31.0% |
| OSM 속성 (bbox 621동) | levels 75.4%, colour 9.2%, material 1.3%, `facade:*` 0%, `roof:shape` 63.0% |
| CC0 텍스처 | 6종 512 px, 0.3 MB. 창문형은 절차 생성뿐이고 사진 스캔은 벽재뿐 |
| 사진: NWZ | CC BY 4.0 2장, CC0 1장, CC BY-SA 3.0 1장 |
| 사진: Mensa / IZ / Sternwarte / Raumfahrtzentrum | CC BY 4.0 각 1장 (Mensa는 CC0 1장 추가) |
| 사진: Universitätsstraße 38 | **Commons에서 찾지 못함** |
| Panoramax | Mensa 통과부 43장, PWR 47 36장, U38 1장, NWZ·IZ 0장. 전부 2025년 360°, CC BY-SA 4.0 |
| Mapillary | 접근 토큰이 필요해 **조회하지 않음**. 라이선스는 CC BY-SA |

권장: 텍스처에는 CC0와 CC BY만 씁니다. 표기 형식은 `ATTRIBUTION.md`, 파일별 저작자는 `reports/photo_candidates.json`에 있습니다.

## 7. 파일럿 산출물

19청크(250 m), 681동, 13,473면, 지형 2.5 m, 디스크 4.57 MB, 전송 추정 2.74 MB. 샘플: `fixtures/pilot/manifest.json`, `fixtures/pilot/chunks/c_2030_21596/`

## 8. 명령과 결과

```bash
run() { uv run --no-project --with-requirements experiments/campus/requirements.txt python -I -X utf8 "$@"; }
run experiments/campus/scripts/fetch.py                  # 빈 캐시에서 3개 다운로드, 체크섬 일치
run experiments/campus/scripts/inspect_sources.py        # 45/45 checks passed
run experiments/campus/scripts/build_pilot.py            # 19 chunks, 681 buildings, 13473 surfaces
run experiments/campus/scripts/validate_pilot.py --against-source --rebuild
                                                         # 360 passed, 0 failed, 재빌드 차이 0
run experiments/campus/scripts/check_drape.py
run experiments/campus/scripts/probe_hybrid.py osm       # textures, photos 도 동일
```

## 9. 남은 것과 한계

- 뷰어 미구현. 브라우저 렌더링, 성능, 모바일은 **에뮬레이션과 실기기 모두 미검증**
- CONTRACT의 성능 수치 중 "목표"는 측정값이 아닙니다.
- 통과 높이 4.5 m는 가정입니다.
- U38 외벽 사진 없음, Mapillary 미조회
- 창문 있는 실사 CC0 텍스처를 확보하지 못했습니다. ambientCG와 Poly Haven만 확인했습니다.
- 스크립트는 셀 507-5398에 고정되어 있어 확장 전에 일반화가 필요합니다.
- LGL이 타일을 갱신하면 고정한 원본을 다시 받지 못할 수 있습니다. 캐시를 보존하십시오.
- 이 머신의 셸 PATH에서 `node`가 실행되지 않았습니다. 뷰어 작업 전에 확인이 필요합니다.
- 현재 게임의 테스트는 게임 코드를 바꾸지 않아 실행하지 않았습니다.
