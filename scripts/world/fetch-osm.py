"""Fetch or verify the pinned v0.3 OpenStreetMap raw XML extract.

Standard library only. Writes to data/osm/campus-raw.osm.xml (git-ignored)
and mirrors a copy to the local geodata cache. Without a local/cache copy it
verifies and materializes the tracked bundled archive offline. `--record-pin`
downloads the live extract and transactionally updates SOURCE.json, the
bundled archive, the local copy and the shared cache; it is single-writer
maintenance and must not overlap another `--record-pin` process. Ordinary
in-process errors and KeyboardInterrupt clean staged files and roll back
committed targets before returning/re-raising; hard kills or power loss are
not crash-atomic and may require rerunning verification/refresh.

  python -I -X utf8 scripts/world/fetch-osm.py --verify-only
  python -I -X utf8 scripts/world/fetch-osm.py --record-pin
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import os
import shutil
import sys
import tempfile
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from osm_cache import cache_osm_path  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
SOURCE_PATH = REPO_ROOT / "data" / "osm" / "SOURCE.json"
LOCAL_RAW_XML = REPO_ROOT / "data" / "osm" / "campus-raw.osm.xml"

V03_BOUNDS = {
    "west": 9.0870,
    "south": 48.7363,
    "east": 9.1170,
    "north": 48.7561,
}
V03_URL = (
    "https://api.openstreetmap.org/api/0.6/map?"
    f"bbox={V03_BOUNDS['west']},{V03_BOUNDS['south']},{V03_BOUNDS['east']},{V03_BOUNDS['north']}"
)
USER_AGENT = "campus-geodata-builder/0.3"


def sha256_upper(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest().upper()


_RUN_TOKEN = f"{os.getpid()}-{os.urandom(8).hex()}"


def _remove_owned_temps(parent: Path, name: str, suffix: str) -> None:
    """Remove only temps carrying this run's token, never another run's files."""
    prefix = f".{name}.{_RUN_TOKEN}."
    try:
        for path in parent.iterdir():
            if path.name.startswith(prefix) and path.name.endswith(suffix):
                try:
                    path.unlink(missing_ok=True)
                except OSError:
                    pass
    except OSError:
        pass


def _temp_path(parent: Path, name: str, suffix: str) -> Path:
    parent.mkdir(parents=True, exist_ok=True)
    try:
        fd, raw = tempfile.mkstemp(prefix=f".{name}.{_RUN_TOKEN}.", suffix=suffix, dir=str(parent))
    except BaseException:
        _remove_owned_temps(parent, name, suffix)
        raise
    try:
        os.close(fd)
        fd = None
        return Path(raw)
    except BaseException:
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass
        _remove_owned_temps(parent, name, suffix)
        raise


def _cleanup_txn_temps(updates: list[tuple[Path, bytes, bool]]) -> None:
    """Remove only .txn temps created by this run, never another run's files."""
    for target, _data, _create_only in updates:
        _remove_owned_temps(target.parent, target.name, ".txn")


def download(url: str, target: Path) -> Path:
    """Stage a download beside `target`; the caller verifies it before any publish."""
    partial = _temp_path(target.parent, target.name, ".part")
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=180) as resp, partial.open("wb") as out:
            shutil.copyfileobj(resp, out, 1 << 20)
    except BaseException:
        partial.unlink(missing_ok=True)
        raise
    return partial


def copy_verified_atomic(source: Path, target: Path, expected_sha: str) -> bool:
    """Publish the full source bytes at target in one step, after a final digest check."""
    if sha256_upper(source) != expected_sha:
        return False
    temp = _temp_path(target.parent, target.name, ".tmp")
    try:
        shutil.copy2(source, temp)
        if sha256_upper(temp) != expected_sha:
            return False
        os.replace(temp, target)
        return True
    finally:
        temp.unlink(missing_ok=True)


def copy_to_cache(source: Path, cache_path: Path) -> bool:
    """Publish source into the shared cache atomically and never replace existing bytes."""
    source_sha = sha256_upper(source)
    if cache_path.exists():
        if not cache_path.is_file():
            print(f"FAIL: cache path is not a file {cache_path}", file=sys.stderr)
            return False
        existing_sha = sha256_upper(cache_path)
        if existing_sha != source_sha:
            print(
                f"FAIL: refusing to replace cache file {cache_path}: existing sha256 {existing_sha} "
                f"differs from {source_sha}",
                file=sys.stderr,
            )
            return False
        return True
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    temp = _temp_path(cache_path.parent, cache_path.name, ".tmp")
    try:
        shutil.copy2(source, temp)
        if sha256_upper(temp) != source_sha:
            return False
        # os.link is an atomic create-if-absent: readers see the whole file at once
        # and a racing writer can never replace the winner's bytes.
        try:
            os.link(temp, cache_path)
            return True
        except FileExistsError:
            existing_sha = sha256_upper(cache_path) if cache_path.is_file() else ""
            if existing_sha == source_sha:
                return True
            print(
                f"FAIL: refusing to replace cache file {cache_path}: existing sha256 {existing_sha} "
                f"differs from {source_sha}",
                file=sys.stderr,
            )
            return False
        except OSError as error:
            print(f"FAIL: cannot publish cache file {cache_path} atomically: {error}", file=sys.stderr)
            return False
    finally:
        temp.unlink(missing_ok=True)


def deterministic_gzip(data: bytes) -> bytes:
    """Canonical bundled archive bytes: single gzip member, mtime 0, no name."""
    out = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=out, compresslevel=9, mtime=0) as gz:
        gz.write(data)
    return out.getvalue()


def apply_transaction(updates: list[tuple[Path, bytes, bool]]) -> bool:
    """Stage every target first, then replace with rollback on ordinary failure or interrupt.

    Single-writer only; this does not claim crash atomicity across files.
    """
    staged: list[tuple[Path, Path, bool]] = []
    originals: list[tuple[Path, bytes | None]] = []
    try:
        for target, data, create_only in updates:
            target.parent.mkdir(parents=True, exist_ok=True)
            originals.append((target, target.read_bytes() if target.is_file() else None))
            temp = _temp_path(target.parent, target.name, ".txn")
            staged.append((target, temp, create_only))
            temp.write_bytes(data)
            if temp.read_bytes() != data:
                raise OSError(f"staged bytes differ for {target}")
    except BaseException as error:
        for _, temp, _ in staged:
            temp.unlink(missing_ok=True)
        _cleanup_txn_temps(updates)
        if not isinstance(error, Exception):
            raise
        print(f"FAIL: could not stage pinned update: {error}; existing files unchanged", file=sys.stderr)
        return False
    committed: list[Path] = []
    try:
        for target, temp, create_only in staged:
            if create_only:
                try:
                    os.link(temp, target)
                    committed.append(target)
                    temp.unlink(missing_ok=True)
                except FileExistsError:
                    if target.is_file() and target.read_bytes() == temp.read_bytes():
                        temp.unlink(missing_ok=True)
                    else:
                        raise OSError(f"refusing to replace cache file {target}") from None
            else:
                os.replace(temp, target)
                committed.append(target)
        return True
    except BaseException as error:
        # os.replace may have completed just before the interrupt/exception;
        # its temp is gone, so include that target in rollback as well.
        for target, temp, create_only in staged:
            if target in committed:
                continue
            if create_only:
                try:
                    if temp.exists() and target.exists() and os.path.samefile(temp, target):
                        committed.append(target)
                except OSError:
                    pass
            elif not temp.exists():
                committed.append(target)
        restored = True
        for target, original in reversed(originals):
            if target not in committed:
                continue
            try:
                if original is None:
                    target.unlink(missing_ok=True)
                else:
                    target.write_bytes(original)
            except OSError:
                restored = False
        for _, temp, _ in staged:
            temp.unlink(missing_ok=True)
        if not isinstance(error, Exception):
            raise
        suffix = "previous files restored" if restored else "rollback incomplete"
        print(f"FAIL: could not publish pinned update: {error}; {suffix}", file=sys.stderr)
        return False
    finally:
        for _, temp, _ in staged:
            temp.unlink(missing_ok=True)
        _cleanup_txn_temps(updates)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-only", action="store_true")
    parser.add_argument("--record-pin", action="store_true")
    args = parser.parse_args()

    source = json.loads(SOURCE_PATH.read_text(encoding="utf-8"))
    cache_path = cache_osm_path()

    if args.verify_only:
        candidate = next((p for p in [LOCAL_RAW_XML, cache_path] if p.is_file()), None)
        if candidate is None:
            print(f"FAIL: raw OSM XML not found at {LOCAL_RAW_XML} or {cache_path}", file=sys.stderr)
            return 1
        actual_bytes = candidate.stat().st_size
        actual_sha = sha256_upper(candidate)
        if actual_bytes != source["rawXmlBytes"] or actual_sha != str(source["rawXmlSha256"]).upper():
            print(
                f"FAIL: OSM XML mismatch at {candidate} (got {actual_bytes} B / {actual_sha}, "
                f"expected {source['rawXmlBytes']} B / {source['rawXmlSha256']})",
                file=sys.stderr,
            )
            return 1
        print(f"[osm] ok  {candidate}  {actual_bytes} bytes  sha256={actual_sha}")
        return 0

    if not args.record_pin and LOCAL_RAW_XML.is_file():
        actual_bytes = LOCAL_RAW_XML.stat().st_size
        actual_sha = sha256_upper(LOCAL_RAW_XML)
        if actual_bytes == source.get("rawXmlBytes") and actual_sha == str(source.get("rawXmlSha256", "")).upper():
            if not copy_to_cache(LOCAL_RAW_XML, cache_path):
                return 1
            print(f"[osm] ok  {LOCAL_RAW_XML}  {actual_bytes} bytes  sha256={actual_sha}")
            return 0

    if not args.record_pin and cache_path.is_file():
        actual_bytes = cache_path.stat().st_size
        actual_sha = sha256_upper(cache_path)
        if actual_bytes == source.get("rawXmlBytes") and actual_sha == str(source.get("rawXmlSha256", "")).upper():
            if not copy_verified_atomic(cache_path, LOCAL_RAW_XML, actual_sha):
                print(f"FAIL: could not publish verified cache copy to {LOCAL_RAW_XML}", file=sys.stderr)
                return 1
            print(f"[osm] ok  {cache_path}  {actual_bytes} bytes  sha256={actual_sha}")
            return 0

    archive = LOCAL_RAW_XML.with_name(LOCAL_RAW_XML.name + ".gz")
    if not args.record_pin and archive.is_file():
        staged_archive = _temp_path(LOCAL_RAW_XML.parent, LOCAL_RAW_XML.name, ".archive")
        try:
            with gzip.open(archive, "rb") as src, staged_archive.open("wb") as out:
                shutil.copyfileobj(src, out, 1 << 20)
            actual_bytes = staged_archive.stat().st_size
            actual_sha = sha256_upper(staged_archive)
            if actual_bytes != source.get("rawXmlBytes") or actual_sha != str(source.get("rawXmlSha256", "")).upper():
                print(
                    f"FAIL: bundled archive {archive} differs from pin (got {actual_bytes} B / {actual_sha}); "
                    "existing files unchanged",
                    file=sys.stderr,
                )
                return 1
            if not copy_to_cache(staged_archive, cache_path):
                return 1
            if not copy_verified_atomic(staged_archive, LOCAL_RAW_XML, actual_sha):
                print(f"FAIL: could not publish verified archive copy to {LOCAL_RAW_XML}", file=sys.stderr)
                return 1
            print(f"[osm] ok  {archive}  {actual_bytes} bytes  sha256={actual_sha}")
            return 0
        except Exception as error:  # noqa: BLE001
            print(f"FAIL: bundled archive {archive} could not be read: {error}", file=sys.stderr)
            return 1
        finally:
            try:
                staged_archive.unlink(missing_ok=True)
            except OSError:
                pass

    print(f"[osm] downloading {V03_URL}", flush=True)
    try:
        staged = download(V03_URL, LOCAL_RAW_XML)
    except Exception as error:
        print(f"FAIL: download failed, existing files unchanged: {error}", file=sys.stderr)
        return 1
    try:
        actual_bytes = staged.stat().st_size
        actual_sha = sha256_upper(staged)
        if not args.record_pin:
            if actual_bytes != source.get("rawXmlBytes") or actual_sha != str(source.get("rawXmlSha256", "")).upper():
                print(
                    f"FAIL: downloaded OSM XML differs from pin ({actual_bytes} B / {actual_sha}); "
                    "existing files unchanged",
                    file=sys.stderr,
                )
                return 1
            if not copy_to_cache(staged, cache_path):
                return 1
            if not copy_verified_atomic(staged, LOCAL_RAW_XML, actual_sha):
                print(f"FAIL: could not publish downloaded file to {LOCAL_RAW_XML}", file=sys.stderr)
                return 1
            print(f"[osm] ok  {LOCAL_RAW_XML}  {actual_bytes} bytes  sha256={actual_sha}")
            return 0

        raw_bytes = staged.read_bytes()
        if len(raw_bytes) != actual_bytes or hashlib.sha256(raw_bytes).hexdigest().upper() != actual_sha:
            print("FAIL: staged download changed before pin update; existing files unchanged", file=sys.stderr)
            return 1
        if cache_path.exists():
            if not cache_path.is_file():
                print(f"FAIL: cache path is not a file {cache_path}", file=sys.stderr)
                return 1
            existing_sha = sha256_upper(cache_path)
            if existing_sha != actual_sha:
                print(
                    f"FAIL: refusing to replace cache file {cache_path}: existing sha256 {existing_sha} "
                    f"differs from {actual_sha}",
                    file=sys.stderr,
                )
                return 1
        fetched_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        updated = dict(source)
        updated["acquisitionUrl"] = V03_URL
        updated["fetchedAtUtc"] = fetched_at
        updated["rawXmlBytes"] = actual_bytes
        updated["rawXmlSha256"] = actual_sha
        updated["bounds"] = V03_BOUNDS
        updated["rawXmlPath"] = "data/osm/campus-raw.osm.xml"
        source_bytes = (json.dumps(updated, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        archive = LOCAL_RAW_XML.with_name(LOCAL_RAW_XML.name + ".gz")
        try:
            archive_bytes = deterministic_gzip(raw_bytes)
        except Exception as error:  # noqa: BLE001
            print(f"FAIL: could not build bundled archive: {error}; existing files unchanged", file=sys.stderr)
            return 1
        updates: list[tuple[Path, bytes, bool]] = []
        if not cache_path.exists():
            updates.append((cache_path, raw_bytes, True))
        updates.extend([
            (archive, archive_bytes, False),
            (LOCAL_RAW_XML, raw_bytes, False),
            (SOURCE_PATH, source_bytes, False),
        ])
        if not apply_transaction(updates):
            return 1
        print(f"[osm] pinned  {actual_bytes} bytes  sha256={actual_sha}  at {fetched_at}")
        print(f"[osm] pinned archive  {archive}  {len(archive_bytes)} bytes")
        return 0
    finally:
        staged.unlink(missing_ok=True)


if __name__ == "__main__":
    raise SystemExit(main())
