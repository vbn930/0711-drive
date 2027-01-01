# Campus Vaihingen 실측 데이터 실험

Universität Stuttgart Campus Vaihingen의 LGL 공식 Open GeoData(DGM1, LoD2, DOP20)를 받아 검증하고, 250 m 청크 파일럿으로 가공합니다. 현재 게임 코드는 변경하지 않습니다.

- [REPORT.ko.md](REPORT.ko.md): 결과 보고
- [CONTRACT.md](CONTRACT.md): 뷰어와 데이터 처리의 구현 계약
- [TEST_PLAN.md](TEST_PLAN.md): 테스트와 인수 조건
- [ATTRIBUTION.md](ATTRIBUTION.md): 출처와 라이선스

## 재현

저장소 루트에서 실행합니다 (uv 필요, 약 305 MB 다운로드).

```bash
run() { uv run --no-project --with-requirements experiments/campus/requirements.txt python -I -X utf8 "$@"; }
run experiments/campus/scripts/fetch.py
run experiments/campus/scripts/inspect_sources.py
run experiments/campus/scripts/build_pilot.py
run experiments/campus/scripts/validate_pilot.py --against-source --rebuild
run experiments/campus/scripts/check_drape.py
```

원본 캐시는 `%USERPROFILE%\.cache\vaihingen-drive-geodata\`이며 `VD_GEODATA_CACHE`로 바꿀 수 있습니다.

## 구성

| 경로 | 내용 |
|---|---|
| `sources.json` | 원본 URL, 크기, SHA-256, 라이선스 |
| `scripts/` | 다운로드, 점검, 파일럿 생성, 검증, 드레이프 정합, 하이브리드 조사 |
| `schema/` | 데이터 처리와 뷰어가 공유하는 JSON Schema |
| `fixtures/pilot/` | 실데이터 파일럿 19청크 (약 4.6 MB) |
| `fixtures/textures/` | CC0 외벽 텍스처 6종 (약 0.3 MB) |
| `reports/` | 점검·비교·정합·속성·사진 조사 결과와 오버레이 이미지 |
