"""Differential probe for the Python chunk buildings codec (stdlib only)."""
import json, math, pathlib, sys

repo = pathlib.Path(sys.argv[1])
cases_path = pathlib.Path(sys.argv[2])
sys.path.insert(0, str(repo / 'scripts/world'))
import buildings_codec as bc

cases = json.loads(cases_path.read_text(encoding='utf-8'))
out = {'tokenProbes': {}, 'numberFormat': {}, 'writerRejects': {}}

for name, text in cases['tokenProbes'].items():
    entry = {}
    try:
        doc = bc.parse_buildings_json(text)
        expanded = bc.decode_buildings_payload(doc)
        entry['accepted'] = True
        if isinstance(expanded, dict) and expanded.get('buildings'):
            building = expanded['buildings'][0]
            surface = building['surfaces'][0]
            entry['kind'] = surface['kind']
            ring = surface['rings'][0]
            entry['ring'] = ring
            if 'vertices' in building and building.get('id') is None:
                entry['firstRingNegativeZero'] = bool(ring and math.copysign(1.0, ring[0]) < 0)
        if name == 'signed_zero_vertex':
            ring = expanded['buildings'][0]['surfaces'][0]['rings'][0]
            entry['firstRingNegativeZero'] = bool(math.copysign(1.0, ring[0]) < 0)
    except Exception as error:
        entry['accepted'] = False
        entry['errorType'] = type(error).__name__
        entry['error'] = str(error)
    out['tokenProbes'][name] = entry

for token in cases['numberTokens']:
    value = bc.parse_buildings_json('[' + token + ']')[0]
    try:
        out['numberFormat'][token] = {'ok': True, 'text': bc._number_text(value)}
    except Exception as error:
        out['numberFormat'][token] = {'ok': False, 'errorType': type(error).__name__, 'error': str(error)}

values = {
    'nan': float('nan'),
    'inf': float('inf'),
    '-inf': float('-inf'),
    'huge_int': 10 ** 400,
}
for name in cases['writerRejectValues']:
    try:
        text = bc._number_text(values[name])
        out['writerRejects'][name] = {'rejected': False, 'text': text}
    except Exception as error:
        out['writerRejects'][name] = {'rejected': True, 'errorType': type(error).__name__, 'error': str(error)}

# Encoder and decoder must reject non-finite metadata without crashing.
encode_probe = {'schema': 'campus-tile/0.2', 'chunk': 'x', 'buildings': [{
    'id': 'x', 'addresses': [], 'function': None, 'measuredHeight': None, 'baseY': float('inf'),
    'surfaces': [{'kind': 'ground', 'rings': [[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0]]}],
}]}
try:
    bc.encode_buildings_payload(encode_probe)
    out['encoderRejectsNonFiniteMetadata'] = False
except Exception as error:
    out['encoderRejectsNonFiniteMetadata'] = {'rejected': True, 'errorType': type(error).__name__, 'error': str(error)}

print(json.dumps(out))
