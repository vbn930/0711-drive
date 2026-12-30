"""Fetch or verify the pinned v0.3 OpenStreetMap raw XML extract.

Standard library only. Writes to data/osm/campus-raw.osm.xml (git-ignored)
and mirrors a copy to the local geodata cache.

  python -I -X utf8 scripts/world/fetch-osm.py --verify-only
  python -I -X utf8 scripts/world/fetch-osm.py --record-pin
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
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


def _temp_path(parent: Path, name: str, suffix: str) -> Path:
    parent.mkdir(parents=True, exist_ok=True)
    fd, raw = tempfile.mkstemp(prefix=f".{name}.", suffix=suffix, dir=str(parent))
    os.close(fd)
    return Path(raw)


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
        fetched_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

        if args.record_pin:
            updated = dict(source)
            updated["acquisitionUrl"] = V03_URL
            updated["fetchedAtUtc"] = fetched_at
            updated["rawXmlBytes"] = actual_bytes
            updated["rawXmlSha256"] = actual_sha
            updated["bounds"] = V03_BOUNDS
            updated["rawXmlPath"] = "data/osm/campus-raw.osm.xml"
            SOURCE_PATH.write_text(json.dumps(updated, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
            print(f"[osm] pinned  {actual_bytes} bytes  sha256={actual_sha}  at {fetched_at}")
        else:
            print(f"[osm] ok  {LOCAL_RAW_XML}  {actual_bytes} bytes  sha256={actual_sha}")
        return 0
    finally:
        staged.unlink(missing_ok=True)


if __name__ == "__main__":
    raise SystemExit(main())
