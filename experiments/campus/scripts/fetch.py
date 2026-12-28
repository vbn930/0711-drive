"""Download the pinned LGL tiles into the local cache and verify them.

Standard library only. Re-running is cheap: a file that already matches the
pinned size and SHA-256 is not downloaded again.

  python -I fetch.py                 download what is missing, verify, extract
  python -I fetch.py --verify-only   verify the cache, never touch the network
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def cache_dir() -> Path:
    override = os.environ.get("VD_GEODATA_CACHE")
    return Path(override) if override else Path.home() / ".cache" / "vaihingen-drive-geodata"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def matches(path: Path, spec: dict) -> bool:
    return path.is_file() and path.stat().st_size == spec["bytes"] and sha256(path) == spec["sha256"]


def download(url: str, target: Path, user_agent: str) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_suffix(target.suffix + ".part")
    request = urllib.request.Request(url, headers={"User-Agent": user_agent})
    with urllib.request.urlopen(request, timeout=120) as response, partial.open("wb") as handle:
        shutil.copyfileobj(response, handle, 1 << 20)
    partial.replace(target)


def extract(archive: Path, destination: Path) -> None:
    """Extract into an empty directory, rejecting members that escape it."""
    with zipfile.ZipFile(archive) as bundle:
        root = destination.resolve()
        for member in bundle.infolist():
            if not (root / member.filename).resolve().is_relative_to(root):
                raise SystemExit(f"unsafe member path in {archive.name}: {member.filename}")
        complete = all(
            (destination / m.filename).is_file() and (destination / m.filename).stat().st_size == m.file_size
            for m in bundle.infolist()
            if not m.is_dir()
        )
        if complete:
            return
        if destination.exists():
            shutil.rmtree(destination)
        destination.mkdir(parents=True)
        bundle.extractall(destination)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()

    sources = json.loads((ROOT / "sources.json").read_text(encoding="utf-8"))
    cache = cache_dir()
    failures = []
    for name, spec in sources["datasets"].items():
        archive = cache / "raw" / name / spec["url"].rsplit("/", 1)[1]
        if not matches(archive, spec):
            if args.verify_only:
                failures.append(f"{name}: missing or checksum mismatch at {archive}")
                continue
            print(f"[{name}] downloading {spec['url']}")
            download(spec["url"], archive, sources["userAgent"])
            if not matches(archive, spec):
                failures.append(
                    f"{name}: downloaded file differs from the pin (size {archive.stat().st_size}, "
                    f"sha256 {sha256(archive)}). LGL may have refreshed the tile; re-inspect before repinning."
                )
                continue
        print(f"[{name}] ok  {archive}  {spec['bytes']} bytes  sha256={spec['sha256']}")
        if not args.verify_only:
            extract(archive, cache / "extracted" / name)

    for failure in failures:
        print("FAIL " + failure, file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
