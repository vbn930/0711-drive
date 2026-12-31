"""Lightweight regression for the real road-bed contact-audit building read path."""
import contextlib, hashlib, importlib.util, io, json, pathlib, shutil, struct, sys, tempfile

repo = pathlib.Path(sys.argv[1]).resolve()
sys.path.insert(0, str(repo / 'scripts/world'))
import buildings_codec as bc

script = repo / 'scripts/world/check-road-bed-contacts.py'
spec = importlib.util.spec_from_file_location('road_bed_contacts_under_test', script)
module = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(module)

LEGACY = {
    'schema': 'campus-tile/0.2',
    'chunk': 'c_0_0',
    'buildings': [{
        'id': 'FIXTURE',
        'addresses': ['Contact 1'],
        'function': None,
        'measuredHeight': 5,
        'baseY': 0,
        'surfaces': [{
            'kind': 'ground',
            'rings': [[2.0, 1.0, 2.0, 8.0, 1.0, 2.0, 8.0, 1.0, 8.0, 2.0, 1.0, 8.0]],
        }],
    }],
}

def make_fixture(root: pathlib.Path, compact: bool) -> tuple[pathlib.Path, pathlib.Path, bytes]:
    world = root / 'assets/world'
    campus = world / 'campus'
    chunk_dir = campus / 'chunks/c_0_0'
    for folder in [chunk_dir, world / 'buildings', world / 'signs', world / 'station']:
        folder.mkdir(parents=True, exist_ok=True)
    raw = struct.pack('<9h', *([0] * 9))
    final = struct.pack('<9h', *([100] * 9))
    payload = bc.encode_buildings_payload(LEGACY) if compact else LEGACY
    text = bc.dumps_buildings_json(payload) if compact else json.dumps(LEGACY, ensure_ascii=False, separators=(',', ':')) + '\n'
    (chunk_dir / 'buildings.json').write_text(text, encoding='utf-8', newline='\n')
    (campus / 'heights.bin').write_bytes(final)
    manifest = {
        'schema': 'campus-tile/0.2',
        'chunkSize': 10,
        'heightsPack': {
            'file': 'heights.bin', 'encoding': 'int16-le', 'chunkCount': 1,
            'gridWidth': 3, 'gridHeight': 3, 'spacing': 5.0, 'scale': 0.01, 'offset': 0.0,
            'chunkOrder': ['c_0_0'], 'bytes': len(final), 'sha256': hashlib.sha256(final).hexdigest(),
        },
        'chunks': [{
            'id': 'c_0_0', 'worldPosition': [0, 0, 0],
            'terrain': {
                'file': 'heights.bin', 'byteOffset': 0, 'encoding': 'int16-le',
                'width': 3, 'height': 3, 'spacing': 5.0, 'bytes': len(final), 'scale': 0.01, 'offset': 0.0,
                'minY': 1.0, 'maxY': 1.0, 'sha256': hashlib.sha256(final).hexdigest(),
            },
            'buildings': {'file': 'chunks/c_0_0/buildings.json', 'count': 1, 'surfaces': 1, 'bytes': len(text.encode()), 'sha256': hashlib.sha256(text.encode()).hexdigest()},
            'roofTexture': {'file': 'chunks/c_0_0/ortho_512.jpg', 'boundsLocal': [0, 0, 10, 10], 'width': 512, 'height': 512, 'bytes': 0, 'sha256': '0' * 64},
            'ortho': [{'file': 'chunks/c_0_0/ortho_512.jpg', 'size': 512, 'metresPerPixel': 0.1, 'bytes': 0, 'sha256': '0' * 64}],
        }],
    }
    (campus / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False) + '\n', encoding='utf-8', newline='\n')
    (campus / 'route.json').write_text(json.dumps({'gameToWorld': {}, 'loop': [[5, 0, 5]], 'spur': [], 'passThrough': []}) + '\n', encoding='utf-8', newline='\n')
    (world / 'vegetation.json').write_text(json.dumps({'chunks': {}}) + '\n', encoding='utf-8', newline='\n')
    (world / 'street-furniture.json').write_text(json.dumps({'zones': {}}) + '\n', encoding='utf-8', newline='\n')
    (world / 'signs/signs.json').write_text(json.dumps({'signs': []}) + '\n', encoding='utf-8', newline='\n')
    (world / 'buildings/buildings.json').write_text(json.dumps({'buildings': []}) + '\n', encoding='utf-8', newline='\n')
    (world / 'station/station.json').write_text(json.dumps({'parts': []}) + '\n', encoding='utf-8', newline='\n')
    return world, campus, raw

def run_format(root: pathlib.Path, compact: bool, out: pathlib.Path) -> dict:
    world, campus, raw = make_fixture(root, compact)
    module.ROOT = root
    module.WORLD = world
    module.CAMPUS = campus
    module.reference_packs = lambda: (raw, raw)
    old_argv = sys.argv
    sys.argv = ['check-road-bed-contacts.py', '--out', str(out)]
    try:
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                module.main()
            ok = True
            error = None
        except BaseException as exc:
            ok = False
            error = f'{type(exc).__name__}: {exc}'
    finally:
        sys.argv = old_argv
    files = {}
    if ok:
        for name in ['moved-anchors.csv', 'buildings-contact.csv', 'summary.json']:
            data = (out / name).read_bytes()
            files[name] = {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
        summary = json.loads((out / 'summary.json').read_text(encoding='utf-8'))
        assert summary['buildingsChecked'] == 1 and summary['buildingGroundSamples'] > 0, summary
    return {'format': 'compact' if compact else 'legacy', 'ok': ok, 'error': error, 'files': files}

with tempfile.TemporaryDirectory(prefix='road-bed-contacts-fixture-') as temp:
    base = pathlib.Path(temp)
    legacy = run_format(base / 'legacy', False, base / 'legacy-out')
    compact = run_format(base / 'compact', True, base / 'compact-out')
    identical = legacy['ok'] and compact['ok'] and legacy['files'] == compact['files']
    print(json.dumps({'legacy': legacy, 'compact': compact, 'reportFilesIdentical': identical}))
