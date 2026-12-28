"""Download the pinned multi-cell LGL tiles into the local cache and verify them.

Standard library only. Re-running is cheap: any archive already matching the
pinned size and SHA-256 is kept untouched and never re-downloaded.

  python -I -X utf8 scripts/world/fetch-lgl.py                 download missing, verify, extract
  python -I -X utf8 scripts/world/fetch-lgl.py --verify-only   verify cache, never touch network
  python -I -X utf8 scripts/world/fetch-lgl.py --record-pins   download missing unpinned archives and write bytes/sha256 into sources.json
"""

from __future__ import annotations

import argparse
import concurrent.futures
import email.utils
import hashlib
import json
import os
import shutil
import sys
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

WORLD_SCRIPTS_DIR = Path(__file__).resolve().parent
SOURCES_PATH = WORLD_SCRIPTS_DIR / "sources.json"


def cache_dir() -> Path:
    override = os.environ.get("VD_GEODATA_CACHE")
    return Path(override) if override else Path.home() / ".cache" / "vaihingen-drive-geodata"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def matches(path: Path, spec: dict) -> bool:
    if not path.is_file():
        return False
    expected_bytes = spec.get("bytes")
    expected_sha = spec.get("sha256")
    if not expected_bytes or not expected_sha:
        return False
    return path.stat().st_size == expected_bytes and sha256_file(path) == expected_sha


def download(url: str, target: Path, user_agent: str) -> str | None:
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_suffix(target.suffix + ".part")
    request = urllib.request.Request(url, headers={"User-Agent": user_agent})
    last_modified_iso: str | None = None
    with urllib.request.urlopen(request, timeout=300) as response, partial.open("wb") as handle:
        lm = response.headers.get("Last-Modified")
        if lm:
            try:
                dt = email.utils.parsedate_to_datetime(lm).astimezone(timezone.utc)
                last_modified_iso = dt.strftime("%Y-%m-%dT%H:%M:%SZ")
            except (TypeError, ValueError):
                last_modified_iso = None
        shutil.copyfileobj(response, handle, 1 << 20)
    partial.replace(target)
    return last_modified_iso


def extract(archive: Path, dataset_dir: Path) -> None:
    """Extract archive into extracted/<dataset>/ without disturbing sibling cell directories."""
    dataset_dir.mkdir(parents=True, exist_ok=True)
    root = dataset_dir.resolve()
    with zipfile.ZipFile(archive) as bundle:
        infos = bundle.infolist()
        for member in infos:
            resolved = (root / member.filename).resolve()
            if not resolved.is_relative_to(root):
                raise SystemExit(f"unsafe member path in {archive.name}: {member.filename}")
        complete = all(
            (dataset_dir / m.filename).is_file() and (dataset_dir / m.filename).stat().st_size == m.file_size
            for m in infos
            if not m.is_dir()
        )
        if complete:
            return
        # Clean only this archive's own subdirectory if all members live under one top-level folder.
        top_dirs = {m.filename.split("/", 1)[0] for m in infos if m.filename}
        if len(top_dirs) == 1:
            own_dir = dataset_dir / next(iter(top_dirs))
            if own_dir.exists() and own_dir.is_dir():
                shutil.rmtree(own_dir)
        bundle.extractall(dataset_dir)


def _process_entry(
    cell: str,
    dataset: str,
    spec: dict,
    cache: Path,
    user_agent: str,
    verify_only: bool,
    record_pins: bool,
) -> tuple[str, str, dict | None, str | None]:
    filename = spec["url"].rsplit("/", 1)[1]
    archive = cache / "raw" / dataset / filename
    label = f"{cell}:{dataset}"

    if matches(archive, spec):
        if not verify_only:
            extract(archive, cache / "extracted" / dataset)
        return label, f"[{label}] ok  {archive.name}  {spec['bytes']} bytes  sha256={spec['sha256']}", None, None

    if verify_only:
        if not archive.is_file():
            return label, "", None, f"{label}: missing at {archive}"
        return (
            label,
            "",
            None,
            f"{label}: checksum/size mismatch at {archive} "
            f"(got {archive.stat().st_size} B, sha256={sha256_file(archive)})",
        )

    if cell == "507-5398":
        return (
            label,
            "",
            None,
            f"{label}: refusing to overwrite cached baseline cell 507-5398 at {archive}",
        )

    last_mod = None
    if not archive.is_file() or not record_pins:
        print(f"[{label}] downloading {spec['url']}", flush=True)
        last_mod = download(spec["url"], archive, user_agent)

    actual_bytes = archive.stat().st_size
    actual_sha = sha256_file(archive)

    if record_pins and (not spec.get("sha256") or spec.get("sha256") == "TBD"):
        updated = dict(spec)
        updated["bytes"] = actual_bytes
        updated["sha256"] = actual_sha
        if last_mod:
            updated["serverLastModified"] = last_mod
        extract(archive, cache / "extracted" / dataset)
        return (
            label,
            f"[{label}] pinned  {archive.name}  {actual_bytes} bytes  sha256={actual_sha}",
            updated,
            None,
        )

    if actual_bytes != spec.get("bytes") or actual_sha != spec.get("sha256"):
        return (
            label,
            "",
            None,
            f"{label}: downloaded file differs from pin (size {actual_bytes}, sha256 {actual_sha}). "
            f"LGL may have refreshed the tile; re-inspect before repinning.",
        )

    extract(archive, cache / "extracted" / dataset)
    return label, f"[{label}] ok  {archive.name}  {actual_bytes} bytes  sha256={actual_sha}", None, None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-only", action="store_true", help="verify cache without touching the network")
    parser.add_argument(
        "--record-pins",
        action="store_true",
        help="download missing unpinned cells and record their exact bytes and SHA-256 in sources.json",
    )
    parser.add_argument("--workers", type=int, default=3, help="concurrent download/verify workers (default 3)")
    args = parser.parse_args()

    sources = json.loads(SOURCES_PATH.read_text(encoding="utf-8"))
    cache = cache_dir()
    user_agent = sources["userAgent"]

    jobs = [
        (cell, dataset, spec)
        for cell in sources["tileCells"]
        for dataset, spec in sources["cells"][cell].items()
    ]

    failures: list[str] = []
    pins_updated = False

    max_workers = max(1, min(args.workers, 4))
    with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as pool:
        future_map = {
            pool.submit(
                _process_entry,
                cell,
                dataset,
                spec,
                cache,
                user_agent,
                args.verify_only,
                args.record_pins,
            ): (cell, dataset)
            for cell, dataset, spec in jobs
        }
        results: dict[tuple[str, str], tuple[str, str, dict | None, str | None]] = {}
        for fut in concurrent.futures.as_completed(future_map):
            key = future_map[fut]
            results[key] = fut.result()

    for cell, dataset, _ in jobs:
        _, msg, updated_spec, err = results[(cell, dataset)]
        if msg:
            print(msg)
        if updated_spec is not None:
            sources["cells"][cell][dataset] = updated_spec
            pins_updated = True
        if err:
            failures.append(err)

    if pins_updated and args.record_pins and not failures:
        sources["retrievedAtUtc"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        SOURCES_PATH.write_text(json.dumps(sources, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        print(f"Updated pins in {SOURCES_PATH}")

    for failure in failures:
        print("FAIL " + failure, file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
