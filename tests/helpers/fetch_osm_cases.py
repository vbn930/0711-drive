"""Black-box safety cases for scripts/world/fetch-osm.py, run by Vitest."""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
SCRIPT = REPO_ROOT / "scripts" / "world" / "fetch-osm.py"


def load_module():
    spec = importlib.util.spec_from_file_location("fetch_osm_under_test", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def write_source(path: Path, expected: bytes) -> bytes:
    import hashlib

    data = json.dumps(
        {
            "rawXmlBytes": len(expected),
            "rawXmlSha256": hashlib.sha256(expected).hexdigest().upper(),
        },
        indent=2,
    ).encode()
    path.write_bytes(data)
    return data


def leftovers(*dirs: Path) -> list[str]:
    out = []
    for directory in dirs:
        if directory.is_dir():
            out.extend(sorted(p.name for p in directory.iterdir() if p.name.startswith(".")))
    return out


def install_paths(module, local: Path, cache: Path, source: Path):
    module.LOCAL_RAW_XML = local
    module.SOURCE_PATH = source
    module.cache_osm_path = lambda: cache


def run_main(module, argv: list[str]) -> int:
    saved = sys.argv
    sys.argv = ["fetch-osm.py", *argv]
    try:
        return module.main()
    finally:
        sys.argv = saved


def stage_download(path: Path, data: bytes) -> Path:
    fd, raw = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".part", dir=str(path.parent))
    os.close(fd)
    staged = Path(raw)
    staged.write_bytes(data)
    return staged


def case_failed_download(root: Path, record_pin: bool):
    for label, pin in (("normal", False), ("record", True)):
        base = root / label
        local_dir = base / "local"
        cache_dir = base / "cache"
        local_dir.mkdir(parents=True)
        cache_dir.mkdir(parents=True)
        module = load_module()
        local = local_dir / "campus-raw.osm.xml"
        cache = cache_dir / "campus-v04-east-raw.osm.xml"
        source = base / "SOURCE.json"
        local.write_bytes(b"existing local")
        cache.write_bytes(b"existing cache")
        source_before = write_source(source, b"expected bytes")
        install_paths(module, local, cache, source)

        def fail(*_args, **_kwargs):
            raise OSError("simulated network failure")

        module.urllib.request.urlopen = fail
        status = run_main(module, ["--record-pin"] if pin else [])
        assert status == 1, (label, status)
        assert local.read_bytes() == b"existing local"
        assert cache.read_bytes() == b"existing cache"
        assert source.read_bytes() == source_before
        assert leftovers(local_dir, cache_dir) == [], leftovers(local_dir, cache_dir)


def case_wrong_hash(root: Path):
    local_dir = root / "local"
    cache_dir = root / "cache"
    local_dir.mkdir(parents=True)
    cache_dir.mkdir(parents=True)
    module = load_module()
    local = local_dir / "campus-raw.osm.xml"
    cache = cache_dir / "campus-v04-east-raw.osm.xml"
    source = root / "SOURCE.json"
    local.write_bytes(b"existing local")
    cache.write_bytes(b"existing cache")
    source_before = write_source(source, b"expected bytes")
    install_paths(module, local, cache, source)
    module.download = lambda _url, target: stage_download(target, b"wrong downloaded bytes")
    status = run_main(module, [])
    assert status == 1, status
    assert local.read_bytes() == b"existing local"
    assert cache.read_bytes() == b"existing cache"
    assert source.read_bytes() == source_before
    assert leftovers(local_dir, cache_dir) == [], leftovers(local_dir, cache_dir)


def case_record_pin_cache_refusal(root: Path):
    local_dir = root / "local"
    cache_dir = root / "cache"
    local_dir.mkdir(parents=True)
    cache_dir.mkdir(parents=True)
    module = load_module()
    local = local_dir / "campus-raw.osm.xml"
    cache = cache_dir / "campus-v04-east-raw.osm.xml"
    source = root / "SOURCE.json"
    local.write_bytes(b"existing local")
    cache.write_bytes(b"existing cache")
    source_before = write_source(source, b"expected bytes")
    install_paths(module, local, cache, source)
    module.download = lambda _url, target: stage_download(target, b"new downloaded bytes")
    status = run_main(module, ["--record-pin"])
    assert status == 1, status
    assert local.read_bytes() == b"existing local"
    assert cache.read_bytes() == b"existing cache"
    assert source.read_bytes() == source_before
    assert leftovers(local_dir, cache_dir) == [], leftovers(local_dir, cache_dir)


def copy_once(source: Path, cache: Path):
    module = load_module()
    ok = module.copy_to_cache(source, cache)
    sys.exit(0 if ok else 1)


def case_concurrent(root: Path):
    for round_index, same in enumerate((False, True)):
        base = root / f"round{round_index}"
        base.mkdir(parents=True)
        a = base / "a.xml"
        b = base / "b.xml"
        payload_a = (b"A" * 65536) + b"winner-a"
        payload_b = payload_a if same else (b"B" * 65536) + b"winner-b"
        a.write_bytes(payload_a)
        b.write_bytes(payload_b)
        cache = base / "shared" / "campus-v04-east-raw.osm.xml"
        start_at = time.time() + 0.7
        procs = [
            subprocess.Popen(
                [sys.executable, str(Path(__file__).resolve()), "copy-once", str(src), str(cache), repr(start_at)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            for src in (a, b)
        ]
        results = [(p.wait(), p.stdout.read(), p.stderr.read()) for p in procs]
        statuses = sorted(code for code, _out, _err in results)
        if same:
            assert statuses == [0, 0], results
            assert cache.read_bytes() == payload_a
        else:
            assert statuses == [0, 1], results
            final = cache.read_bytes()
            assert final in (payload_a, payload_b), (len(final), final[:20])
            winner = 0 if final == payload_a else 1
            assert results[winner][0] == 0, results
        assert leftovers(cache.parent) == [], leftovers(cache.parent)


def main():
    scenario = sys.argv[1]
    root = Path(sys.argv[2])
    if scenario == "failed-download":
        case_failed_download(root, False)
    elif scenario == "wrong-hash":
        case_wrong_hash(root)
    elif scenario == "record-pin-cache-refusal":
        case_record_pin_cache_refusal(root)
    elif scenario == "concurrent":
        case_concurrent(root)
    elif scenario == "copy-once":
        source, cache, start_at = Path(sys.argv[2]), Path(sys.argv[3]), float(sys.argv[4])
        wait = start_at - time.time()
        if wait > 0:
            time.sleep(wait)
        copy_once(source, cache)
    else:
        raise SystemExit(f"unknown scenario {scenario}")
    print(f"OK {scenario}")


if __name__ == "__main__":
    main()
