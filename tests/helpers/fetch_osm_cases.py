"""Black-box safety cases for scripts/world/fetch-osm.py, run by Vitest."""

from __future__ import annotations

import gzip
import importlib.util
import json
import os
import shutil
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


def pin_document(raw: bytes, extra: dict | None = None) -> bytes:
    import hashlib

    doc = {
        "acquisitionUrl": "https://example.invalid/old",
        "fetchedAtUtc": "2000-01-01T00:00:00Z",
        "rawXmlBytes": len(raw),
        "rawXmlSha256": hashlib.sha256(raw).hexdigest().upper(),
        "bounds": {"west": 0, "south": 0, "east": 0, "north": 0},
        "license": "ODbL 1.0",
        "attribution": "© OpenStreetMap contributors",
        "rawXmlPath": "data/osm/campus-raw.osm.xml",
    }
    if extra:
        doc.update(extra)
    return (json.dumps(doc, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def seed_pin(root: Path, old: bytes, *, with_cache: bool):
    base = root / "seed"
    local_dir, cache_dir = base / "local", base / "cache"
    local_dir.mkdir(parents=True, exist_ok=True)
    cache_dir.mkdir(parents=True, exist_ok=True)
    module = load_module()
    local = local_dir / "campus-raw.osm.xml"
    cache = cache_dir / "campus-v04-east-raw.osm.xml"
    source = base / "SOURCE.json"
    archive = local.with_name(local.name + ".gz")
    local.write_bytes(old)
    archive.write_bytes(module.deterministic_gzip(old))
    source.write_bytes(pin_document(old))
    if with_cache:
        cache.write_bytes(old)
    install_paths(module, local, cache, source)
    return base, module, local, cache, source, archive


def case_record_pin_refresh(root: Path):
    old = b"old pinned raw xml bytes"
    new = (b"<osm version=\"0.6\">refreshed mocked extract \xc3\xa4</osm>\n" * 17)
    base, module, local, cache, source, archive = seed_pin(root, old, with_cache=False)
    old_archive = archive.read_bytes()
    old_source = source.read_bytes()
    module.download = lambda _url, target: stage_download(target, new)
    assert run_main(module, ["--record-pin"]) == 0
    expected_sha = __import__("hashlib").sha256(new).hexdigest().upper()
    updated = json.loads(source.read_text(encoding="utf-8"))
    assert local.read_bytes() == new
    assert cache.read_bytes() == new
    assert archive.read_bytes() == module.deterministic_gzip(new)
    assert archive.read_bytes() != old_archive
    assert archive.read_bytes()[:10].hex() == "1f8b08000000000002ff"
    assert gzip.decompress(archive.read_bytes()) == new
    assert updated["rawXmlBytes"] == len(new)
    assert updated["rawXmlSha256"] == expected_sha
    assert updated["bounds"] == module.V03_BOUNDS
    assert updated["acquisitionUrl"] == module.V03_URL
    assert updated["license"] == "ODbL 1.0"
    assert updated["attribution"] == "© OpenStreetMap contributors"
    assert updated["fetchedAtUtc"] != "2000-01-01T00:00:00Z"
    assert leftovers(base, base / "local", base / "cache") == [], leftovers(base, base / "local", base / "cache")

    # A fresh checkout containing only the staged archive + SOURCE materializes
    # the pinned local/cache copies offline (download is forbidden here).
    fresh = root / "fresh"
    fresh_world = fresh / "scripts" / "world"
    fresh_osm = fresh / "data" / "osm"
    fresh_world.mkdir(parents=True)
    fresh_osm.mkdir(parents=True)
    shutil.copy2(SCRIPT, fresh_world / SCRIPT.name)
    shutil.copy2(SCRIPT.parent / "osm_cache.py", fresh_world / "osm_cache.py")
    shutil.copy2(archive, fresh_osm / "campus-raw.osm.xml.gz")
    shutil.copy2(source, fresh_osm / "SOURCE.json")
    fresh_cache_dir = root / "fresh-cache"
    fresh_local = fresh_osm / "campus-raw.osm.xml"
    fresh_cache = fresh_cache_dir / "osm" / "campus-v04-east-raw.osm.xml"
    assert not fresh_local.exists() and not fresh_cache.exists()
    fresh_script = fresh_world / SCRIPT.name
    probe = (
        "import importlib.util, sys\n"
        "spec=importlib.util.spec_from_file_location('fetch_osm_fresh', sys.argv[1])\n"
        "module=importlib.util.module_from_spec(spec); spec.loader.exec_module(module)\n"
        "def offline(*_args, **_kwargs):\n"
        "    raise RuntimeError('network disabled in fresh-checkout test')\n"
        "module.download=offline\n"
        "sys.argv=['fetch-osm.py']\n"
        "raise SystemExit(module.main())\n"
    )
    env = {**os.environ, "VD_GEODATA_CACHE": str(fresh_cache_dir)}
    result = subprocess.run(
        [sys.executable, "-I", "-X", "utf8", "-c", probe, str(fresh_script)],
        capture_output=True,
        text=True,
        env=env,
    )
    assert result.returncode == 0, (result.stdout, result.stderr)
    assert "downloading" not in result.stdout
    assert "campus-raw.osm.xml.gz" in result.stdout
    assert fresh_local.read_bytes() == new
    assert fresh_cache.read_bytes() == new
    assert leftovers(fresh_osm, fresh_cache_dir / "osm") == []


def case_record_pin_transaction(root: Path):
    old = b"old pinned raw xml bytes"
    new = b"new bytes for transaction rollback test"

    # Commit failure after archive + local were replaced: rollback every target.
    base, module, local, cache, source, archive = seed_pin(root / "commit-fail", old, with_cache=False)
    old_archive, old_source = archive.read_bytes(), source.read_bytes()
    module.download = lambda _url, target: stage_download(target, new)
    real_replace = os.replace
    calls = {"n": 0}

    def fail_third_replace(src, dst):
        calls["n"] += 1
        if calls["n"] == 3:
            raise OSError("injected replace failure")
        return real_replace(src, dst)

    os.replace = fail_third_replace
    try:
        status = run_main(module, ["--record-pin"])
    finally:
        os.replace = real_replace
    assert status == 1, status
    assert local.read_bytes() == old
    assert not cache.exists()
    assert archive.read_bytes() == old_archive
    assert source.read_bytes() == old_source
    assert leftovers(base, base / "local", base / "cache") == [], leftovers(base, base / "local", base / "cache")

    # Staging failure on the second target: no target may be published.
    base, module, local, cache, source, archive = seed_pin(root / "stage-fail", old, with_cache=False)
    old_archive, old_source = archive.read_bytes(), source.read_bytes()
    module.download = lambda _url, target: stage_download(target, new)
    real_temp_path = module._temp_path
    calls = {"n": 0}

    def fail_second_temp(parent, name, suffix):
        calls["n"] += 1
        if calls["n"] == 2:
            raise OSError("injected staging failure")
        return real_temp_path(parent, name, suffix)

    module._temp_path = fail_second_temp
    status = run_main(module, ["--record-pin"])
    assert status == 1, status
    assert local.read_bytes() == old
    assert not cache.exists()
    assert archive.read_bytes() == old_archive
    assert source.read_bytes() == old_source
    assert leftovers(base, base / "local", base / "cache") == [], leftovers(base, base / "local", base / "cache")

    # Archive build failure before staging: staged download is cleaned and nothing changes.
    base, module, local, cache, source, archive = seed_pin(root / "archive-fail", old, with_cache=False)
    old_archive, old_source = archive.read_bytes(), source.read_bytes()
    module.download = lambda _url, target: stage_download(target, new)

    def fail_gzip(_data):
        raise OSError("injected archive failure")

    module.deterministic_gzip = fail_gzip
    status = run_main(module, ["--record-pin"])
    assert status == 1, status
    assert local.read_bytes() == old
    assert not cache.exists()
    assert archive.read_bytes() == old_archive
    assert source.read_bytes() == old_source
    assert leftovers(base, base / "local", base / "cache") == [], leftovers(base, base / "local", base / "cache")


def case_record_pin_staging_interrupt(root: Path):
    old = b"old pinned raw xml bytes"
    new = b"new bytes for staging interrupt test"
    base, module, local, cache, source, archive = seed_pin(root / "staging-interrupt", old, with_cache=False)
    old_archive, old_source = archive.read_bytes(), source.read_bytes()
    module.download = lambda _url, target: stage_download(target, new)
    real_write_bytes = Path.write_bytes
    calls = {"n": 0}

    def interrupt_second_txn_write(path, data):
        if path.name.endswith(".txn"):
            calls["n"] += 1
            if calls["n"] == 2:
                raise KeyboardInterrupt("injected staging interrupt")
        return real_write_bytes(path, data)

    Path.write_bytes = interrupt_second_txn_write
    try:
        try:
            run_main(module, ["--record-pin"])
        except KeyboardInterrupt as error:
            assert str(error) == "injected staging interrupt", str(error)
        else:
            raise AssertionError("expected KeyboardInterrupt during staging")
    finally:
        Path.write_bytes = real_write_bytes
    assert calls["n"] == 2, calls
    assert local.read_bytes() == old
    assert not cache.exists()
    assert archive.read_bytes() == old_archive
    assert source.read_bytes() == old_source
    assert leftovers(base, base / "local", base / "cache") == [], leftovers(base, base / "local", base / "cache")


def case_record_pin_commit_interrupt(root: Path):
    old = b"old pinned raw xml bytes"
    new = b"new bytes for commit interrupt test"
    base, module, local, cache, source, archive = seed_pin(root / "commit-interrupt", old, with_cache=False)
    old_archive, old_source = archive.read_bytes(), source.read_bytes()
    module.download = lambda _url, target: stage_download(target, new)
    real_replace = os.replace
    calls = {"n": 0}

    def interrupt_second_replace(src, dst):
        calls["n"] += 1
        if calls["n"] == 2:
            raise KeyboardInterrupt("injected commit interrupt")
        return real_replace(src, dst)

    os.replace = interrupt_second_replace
    try:
        try:
            run_main(module, ["--record-pin"])
        except KeyboardInterrupt as error:
            assert str(error) == "injected commit interrupt", str(error)
        else:
            raise AssertionError("expected KeyboardInterrupt during commit")
    finally:
        os.replace = real_replace
    assert calls["n"] == 2, calls
    assert local.read_bytes() == old
    assert not cache.exists()
    assert archive.read_bytes() == old_archive
    assert source.read_bytes() == old_source
    assert leftovers(base, base / "local", base / "cache") == [], leftovers(base, base / "local", base / "cache")

    # Interrupt immediately after os.replace returns: the just-replaced target
    # must still roll back even before it is appended to `committed`.
    base, module, local, cache, source, archive = seed_pin(root / "commit-interrupt-after", old, with_cache=False)
    old_archive, old_source = archive.read_bytes(), source.read_bytes()
    module.download = lambda _url, target: stage_download(target, new)
    calls = {"n": 0}

    def interrupt_after_second_replace(src, dst):
        calls["n"] += 1
        real_replace(src, dst)
        if calls["n"] == 2:
            raise KeyboardInterrupt("injected post-replace interrupt")

    os.replace = interrupt_after_second_replace
    try:
        try:
            run_main(module, ["--record-pin"])
        except KeyboardInterrupt as error:
            assert str(error) == "injected post-replace interrupt", str(error)
        else:
            raise AssertionError("expected KeyboardInterrupt after replace")
    finally:
        os.replace = real_replace
    assert calls["n"] == 2, calls
    assert local.read_bytes() == old
    assert not cache.exists()
    assert archive.read_bytes() == old_archive
    assert source.read_bytes() == old_source
    assert leftovers(base, base / "local", base / "cache") == [], leftovers(base, base / "local", base / "cache")


def case_record_pin_link_interrupt(root: Path):
    old = b"old pinned raw xml bytes"
    new = b"new bytes for post-link interrupt test"
    base, module, local, cache, source, archive = seed_pin(root / "link-interrupt", old, with_cache=False)
    old_archive, old_source = archive.read_bytes(), source.read_bytes()
    module.download = lambda _url, target: stage_download(target, new)
    real_link = os.link
    calls = {"n": 0}

    def interrupt_after_link(src, dst):
        calls["n"] += 1
        real_link(src, dst)
        raise KeyboardInterrupt("injected post-link interrupt")

    os.link = interrupt_after_link
    try:
        try:
            run_main(module, ["--record-pin"])
        except KeyboardInterrupt as error:
            assert str(error) == "injected post-link interrupt", str(error)
        else:
            raise AssertionError("expected KeyboardInterrupt after os.link")
    finally:
        os.link = real_link
    assert calls["n"] == 1, calls
    assert local.read_bytes() == old
    assert not cache.exists()
    assert archive.read_bytes() == old_archive
    assert source.read_bytes() == old_source
    assert leftovers(base, base / "local", base / "cache") == [], leftovers(base, base / "local", base / "cache")

    # The restored old pin must load offline from the bundled archive.
    local.unlink()

    def no_download(*_args, **_kwargs):
        raise AssertionError("offline load attempted a download")

    module.download = no_download
    assert run_main(module, []) == 0
    assert local.read_bytes() == old
    assert cache.read_bytes() == old
    assert leftovers(base, base / "local", base / "cache") == [], leftovers(base, base / "local", base / "cache")


def case_record_pin_racing_cache(root: Path):
    old = b"old pinned raw xml bytes"
    new = b"new bytes for racing cache test"
    base, module, local, cache, source, archive = seed_pin(root / "racing-cache", old, with_cache=False)
    old_archive, old_source = archive.read_bytes(), source.read_bytes()
    module.download = lambda _url, target: stage_download(target, new)
    real_link = os.link
    real_replace = os.replace
    identity = base / "racing-identity"
    calls = {"link": 0, "replace": 0}

    def race_cache_then_exists(src, dst):
        calls["link"] += 1
        target = Path(dst)
        target.write_bytes(Path(src).read_bytes())
        real_link(dst, identity)
        raise FileExistsError("racing cache already exists")

    def interrupt_second_replace(src, dst):
        calls["replace"] += 1
        if calls["replace"] == 2:
            raise KeyboardInterrupt("injected interrupt after racing cache")
        return real_replace(src, dst)

    os.link = race_cache_then_exists
    os.replace = interrupt_second_replace
    try:
        try:
            run_main(module, ["--record-pin"])
        except KeyboardInterrupt as error:
            assert str(error) == "injected interrupt after racing cache", str(error)
        else:
            raise AssertionError("expected KeyboardInterrupt during commit")
    finally:
        os.link = real_link
        os.replace = real_replace
    assert calls == {"link": 1, "replace": 2}, calls
    assert cache.is_file() and cache.read_bytes() == new
    assert os.path.samefile(cache, identity)
    assert local.read_bytes() == old
    assert archive.read_bytes() == old_archive
    assert source.read_bytes() == old_source
    assert leftovers(base, base / "local", base / "cache") == [], leftovers(base, base / "local", base / "cache")


def case_record_pin_temp_creation_interrupt(root: Path):
    old = b"old pinned raw xml bytes"
    new = b"new bytes for temp creation interrupt test"
    base, module, local, cache, source, archive = seed_pin(root / "temp-after-create", old, with_cache=False)
    old_archive, old_source = archive.read_bytes(), source.read_bytes()
    foreign_txn = base / "cache" / ".campus-v04-east-raw.osm.xml.other-run.txn"
    foreign_txn.write_bytes(b"owned by another run")
    module.download = lambda _url, target: stage_download(target, new)
    real_temp_path = module._temp_path
    calls = {"n": 0}

    def interrupt_after_temp(parent, name, suffix):
        path = real_temp_path(parent, name, suffix)
        calls["n"] += 1
        if calls["n"] == 1:
            raise KeyboardInterrupt("injected post-temp-creation interrupt")
        return path

    module._temp_path = interrupt_after_temp
    try:
        try:
            run_main(module, ["--record-pin"])
        except KeyboardInterrupt as error:
            assert str(error) == "injected post-temp-creation interrupt", str(error)
        else:
            raise AssertionError("expected KeyboardInterrupt after temp creation")
    finally:
        module._temp_path = real_temp_path
    assert calls["n"] == 1, calls
    assert local.read_bytes() == old
    assert not cache.exists()
    assert archive.read_bytes() == old_archive
    assert source.read_bytes() == old_source
    assert leftovers(base, base / "local", base / "cache") == [foreign_txn.name], leftovers(base, base / "local", base / "cache")
    assert foreign_txn.read_bytes() == b"owned by another run"

    # Interrupt inside _temp_path after mkstemp/os.close created the file.
    base, module, local, cache, source, archive = seed_pin(root / "temp-close-interrupt", old, with_cache=False)
    old_archive, old_source = archive.read_bytes(), source.read_bytes()
    pre_staged = stage_download(local, new)
    module.download = lambda _url, _target: pre_staged
    real_close = os.close
    closed = {"n": 0}

    def interrupt_after_close(fd):
        real_close(fd)
        closed["n"] += 1
        if closed["n"] == 1:
            raise KeyboardInterrupt("injected temp close interrupt")

    os.close = interrupt_after_close
    try:
        try:
            run_main(module, ["--record-pin"])
        except KeyboardInterrupt as error:
            assert str(error) == "injected temp close interrupt", str(error)
        else:
            raise AssertionError("expected KeyboardInterrupt during temp close")
    finally:
        os.close = real_close
    assert closed["n"] == 1, closed
    assert local.read_bytes() == old
    assert not cache.exists()
    assert archive.read_bytes() == old_archive
    assert source.read_bytes() == old_source
    assert leftovers(base, base / "local", base / "cache") == [], leftovers(base, base / "local", base / "cache")


def case_bundled_archive(root: Path):
    archive_source = REPO_ROOT / "data/osm/campus-raw.osm.xml.gz"
    source_source = REPO_ROOT / "data/osm/SOURCE.json"
    # Valid bundled archive materializes verified local and cache copies offline.
    good = root / "good"
    local_dir, cache_dir = good / "local", good / "cache"
    local_dir.mkdir(parents=True)
    cache_dir.mkdir(parents=True)
    local = local_dir / "campus-raw.osm.xml"
    cache = cache_dir / "campus-v04-east-raw.osm.xml"
    source = good / "SOURCE.json"
    shutil.copy2(archive_source, local.with_name(local.name + ".gz"))
    shutil.copy2(source_source, source)
    module = load_module()
    install_paths(module, local, cache, source)
    assert run_main(module, []) == 0
    expected = gzip.decompress(archive_source.read_bytes())
    assert local.read_bytes() == expected
    assert cache.read_bytes() == expected
    assert leftovers(local_dir, cache_dir) == []
    # Corrupt bundled archive fails closed without touching existing local/cache files.
    bad = root / "bad"
    local_dir, cache_dir = bad / "local", bad / "cache"
    local_dir.mkdir(parents=True)
    cache_dir.mkdir(parents=True)
    local = local_dir / "campus-raw.osm.xml"
    cache = cache_dir / "campus-v04-east-raw.osm.xml"
    local.write_bytes(b"existing local")
    cache.write_bytes(b"existing cache")
    local.with_name(local.name + ".gz").write_bytes(b"not gzip")
    source = bad / "SOURCE.json"
    shutil.copy2(source_source, source)
    module = load_module()
    install_paths(module, local, cache, source)
    assert run_main(module, []) == 1
    assert local.read_bytes() == b"existing local"
    assert cache.read_bytes() == b"existing cache"
    assert leftovers(local_dir, cache_dir) == []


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
    elif scenario == "record-pin-refresh":
        case_record_pin_refresh(root)
    elif scenario == "record-pin-transaction":
        case_record_pin_transaction(root)
    elif scenario == "record-pin-staging-interrupt":
        case_record_pin_staging_interrupt(root)
    elif scenario == "record-pin-commit-interrupt":
        case_record_pin_commit_interrupt(root)
    elif scenario == "record-pin-link-interrupt":
        case_record_pin_link_interrupt(root)
    elif scenario == "record-pin-racing-cache":
        case_record_pin_racing_cache(root)
    elif scenario == "record-pin-temp-creation-interrupt":
        case_record_pin_temp_creation_interrupt(root)
    elif scenario == "concurrent":
        case_concurrent(root)
    elif scenario == "bundled-archive":
        case_bundled_archive(root)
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
