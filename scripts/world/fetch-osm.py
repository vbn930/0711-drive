"""Fetch or verify the pinned v0.3 OpenStreetMap raw XML extract.

Standard library only. Writes to data/osm/campus-raw.osm.xml (git-ignored)
and mirrors a copy to the local geodata cache.

  python -I -X utf8 scripts/world/fetch-osm.py --verify-only
  python -I -X utf8 scripts/world/fetch-osm.py --record-pin
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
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


def download(url: str, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_suffix(target.suffix + ".part")
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=180) as resp, partial.open("wb") as out:
        shutil.copyfileobj(resp, out, 1 << 20)
    partial.replace(target)


def copy_to_cache(source: Path, cache_path: Path) -> bool:
    """Mirror source into the shared cache, refusing to replace different bytes."""
    source_sha = sha256_upper(source)
    if cache_path.is_file():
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
    shutil.copy2(source, cache_path)
    return True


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
            LOCAL_RAW_XML.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(cache_path, LOCAL_RAW_XML)
            print(f"[osm] ok  {cache_path}  {actual_bytes} bytes  sha256={actual_sha}")
            return 0

    print(f"[osm] downloading {V03_URL}", flush=True)
    download(V03_URL, LOCAL_RAW_XML)
    actual_bytes = LOCAL_RAW_XML.stat().st_size
    actual_sha = sha256_upper(LOCAL_RAW_XML)
    if not args.record_pin:
        if actual_bytes != source.get("rawXmlBytes") or actual_sha != str(source.get("rawXmlSha256", "")).upper():
            print(
                f"FAIL: downloaded OSM XML differs from pin ({actual_bytes} B / {actual_sha})",
                file=sys.stderr,
            )
            return 1
    if not copy_to_cache(LOCAL_RAW_XML, cache_path):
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


if __name__ == "__main__":
    raise SystemExit(main())
