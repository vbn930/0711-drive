# 출처와 라이선스

## 저장소에 포함된 파생 데이터

### LGL Baden-Württemberg Open GeoData

- 적용: `fixtures/pilot/` 의 지형, 건물, 정사영상, `landmarks.json`, `reports/overlay_*.jpg`
- 라이선스: [Datenlizenz Deutschland – Namensnennung – Version 2.0](https://www.govdata.de/dl-de/by-2-0)
- 표기 문구: **Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0**
- 변경 사항: 잘라내기, 2.5 m 재표본화, 지역 좌표로 변환, 리사이즈와 JPEG 압축, 지붕·벽 폴리곤 추출
- 원본: DGM1, LoD2, DOP20 (셀 507-5398). URL과 체크섬은 `sources.json`
- 근거: 포털의 [이용 고지](https://opengeodata.lgl-bw.de/assets/config/local/odp-disclaimer-desktop.html)와 각 압축 파일의 `GOVDATA-Datenlizenz_Deutschland.pdf`

### OpenStreetMap

- 적용: `fixtures/pilot/route.json`의 경로 평면 좌표, `landmarks.json`의 OSM 교차 확인 값, `reports/comparison.json`, `reports/osm_facade_coverage.json`, 오버레이의 경로선
- **© OpenStreetMap contributors**, [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)

### CC0 텍스처 (`fixtures/textures/`)

[ambientCG](https://docs.ambientcg.com/license/)와 [Poly Haven](https://polyhaven.com/license) 모두 CC0 1.0입니다. 표기 의무는 없으며 출처를 기록해 둡니다. 자산별 URL과 체크섬은 `textures.json`에 있습니다.

| 파일 | 자산 | 제작 방식 |
|---|---|---|
| `glass_ribbon.jpg` | ambientCG [Facade006](https://ambientcg.com/a/Facade006) | 절차 생성 |
| `glass_curtain.jpg` | ambientCG [Facade001](https://ambientcg.com/a/Facade001) | 절차 생성 |
| `punched_brick.jpg` | ambientCG [Facade018A](https://ambientcg.com/a/Facade018A) | 절차 생성 |
| `facade_tiles.jpg` | Poly Haven [rectangular_facade_tiles](https://polyhaven.com/a/rectangular_facade_tiles) | 사진 스캔 |
| `red_brick.jpg` | Poly Haven [red_brick_plaster_patch_02](https://polyhaven.com/a/red_brick_plaster_patch_02) | 사진 스캔 |
| `metal_cladding.jpg` | Poly Haven [corrugated_iron](https://polyhaven.com/a/corrugated_iron) | 사진 스캔 |

## 저장소에 포함하지 않은 사진 후보

`reports/photo_candidates.json`에 파일별 저작자, 라이선스, 표기 문구, SHA-1을 기록했습니다. 사용하게 되면 다음 형식으로 표기합니다.

> «파일 제목» – 저작자, 라이선스(링크), Wikimedia Commons(파일 페이지 링크). 잘라내고 원근을 보정함.

CC BY-SA 자료(일부 Commons 파일, Panoramax, Mapillary)는 동일조건변경허락이 파생 텍스처에 적용되므로 기본적으로 쓰지 않습니다.

## 사용하지 않은 것

Google 지도/Street View, 도시 3D 뷰어 자산, DOP10, 유료 자료, 직접 촬영본, iPhone 스캔.
