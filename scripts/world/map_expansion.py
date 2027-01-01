"""Development-only map-expansion preview, staged workflow, and post-build verification.

Reuses the production coordinate conversion in scripts/world/common.py (EPSG:25832 to
world metres, chunk grid and pinned LGL/OSM sources) and the existing build/validate
entrypoints. Outputs are written only under output/map-expansion/ (ignored by Git);
preview never downloads or modifies pinned source assets.

Status/exit convention (same as scripts/tool.mjs):
  0 = all required checks/stages passed
  1 = at least one failure
  2 = no failure, but a required input/check is missing or awaits a human/hardware step
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import gzip
import hashlib
import importlib.util
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(os.environ.get("MAP_EXPANSION_ROOT") or Path(__file__).resolve().parent.parent.parent).resolve()
WORLD_SCRIPTS = ROOT / "scripts" / "world"
sys.path.insert(0, str(WORLD_SCRIPTS))

import numpy as np  # noqa: E402
from PIL import Image, ImageDraw, ImageFont  # noqa: E402

import common  # noqa: E402
from buildings_codec import load_buildings_file  # noqa: E402
from common import (  # noqa: E402
    ACTIVE_TILE_KEYS,
    CHUNK_SIZE,
    E0,
    MOSAIC_E,
    MOSAIC_N,
    MOSAIC_S,
    MOSAIC_W,
    N0,
    WORLD_BOUNDS_DOC,
    lonlat_to_utm,
    resolve_osm_xml,
    utm_to_lonlat,
    utm_to_world,
    world_to_utm,
)
from osm_cache import cache_dir, cache_osm_path  # noqa: E402

SCHEMA_SCOPE = "map-expansion-scope/1"
SCHEMA_PREVIEW = "map-expansion-preview/1"
SCHEMA_CHECK = "map-expansion-check/1"
DEFAULT_SCOPE = "output/map-expansion/current"
REAL_NAMES = ["Greenteam", "Rennteam", "FKFS", "ARENA2036", "HdM", "HLRS", "Fraunhofer"]
OLD_NAME_HITS = [
    "arena2036.title:ARENA2036",
    "fraunhofer.title:Fraunhofer",
    "hdm.subtitle:HdM",
    "hlrs.title:HLRS",
]
EVIDENCE_KINDS = {
    "verified_fitted_camera",
    "qualitative_photo_comparison",
    "reference_link_only",
    "verified_drawing",
    "only_source_found",
    "lod2_only",
}
# Reviewed limits; the check fails if existing code raises any of them.
EXPECTED_BUDGET_LIMITS = {
    "desktop": {"drawCalls": 200, "triangles": 500000, "textureMiB": 150, "playableMiB": 6.0, "tourMiB": 15.0, "playableS": 3.0},
    "mobile": {"drawCalls": 120, "triangles": 250000, "textureMiB": 96, "playableMiB": 5.0, "tourMiB": 14.0, "playableS": 5.0},
}
EXPECTED_CAMPUS_CAPS = {
    "MAX_COLLIDERS_BYTES": 650 * 1024,
    "MAX_ROADS_BYTES": 260 * 1024,
    "MAX_VEGETATION_BYTES": 160 * 1024,
    "MAX_TREES_TOTAL": 5500,
    "MAX_TREES_PER_CHUNK": 240,
}
FIT_LIMITS = {"rmsPx": 12.0, "maxPx": 20.0, "clearance": [0.8, 3.0]}


class PipelineError(Exception):
    pass


def now_utc() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def load_json(path: Path, default=None):
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def write_compact_json(path: Path, value) -> None:
    """Preserve the compact asset JSON style used by the world builders (keeps byte caps meaningful)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")


def bytes_gz(path: Path) -> int:
    return len(gzip.compress(path.read_bytes(), compresslevel=9, mtime=0))


def rel_root(path: Path) -> str:
    try:
        return path.resolve().relative_to(ROOT).as_posix()
    except ValueError:
        return str(path)


def scope_dir(value: str | None) -> Path:
    p = Path(value or DEFAULT_SCOPE)
    if not p.is_absolute():
        p = ROOT / p
    return p.resolve()


def world_root_from(args) -> Path:
    return Path(args.world_root).resolve() if getattr(args, "world_root", None) else ROOT / "assets" / "world"


def run_command(label: str, command: list[str], *, cwd: Path = ROOT, env: dict | None = None, log: Path | None = None, shell: bool = False) -> dict:
    start = time.perf_counter()
    merged_env = dict(os.environ)
    if env:
        merged_env.update({k: str(v) for k, v in env.items()})
    merged_env.setdefault("NO_COLOR", "1")
    merged_env.setdefault("FORCE_COLOR", "0")
    proc = subprocess.run(command, cwd=str(cwd), env=merged_env, text=True, encoding="utf-8", errors="replace", capture_output=True, shell=shell)
    elapsed = time.perf_counter() - start
    output = (proc.stdout or "") + (proc.stderr or "")
    if log is not None:
        log.parent.mkdir(parents=True, exist_ok=True)
        log.write_text(f"$ {' '.join(command)}\n\n{output}", encoding="utf-8", newline="\n")
    return {
        "label": label,
        "command": command,
        "exitCode": proc.returncode,
        "seconds": round(elapsed, 3),
        "stdout": proc.stdout or "",
        "stderr": proc.stderr or "",
        "output": output,
        "log": rel_root(log) if log is not None else None,
    }


def tail(text: str, lines: int = 8, chars: int = 1200) -> str:
    t = text.strip().splitlines()
    return "\n".join(t[-lines:])[-chars:]


# ---------------------------------------------------------------------------
# Canonical/proposed bounds using production common.py conversion
# ---------------------------------------------------------------------------


def normalize_bounds(raw: dict, canonical: dict, label: str = "bounds") -> tuple[dict | None, str | None]:
    if not isinstance(raw, dict):
        return None, f"{label}: expected a JSON object"
    required = ["chunkSize", "chunkIxMin", "chunkIxMax", "chunkIyMin", "chunkIyMax", "regionOriginUtm"]
    missing = [k for k in required if k not in raw]
    if missing:
        return None, f"{label}: missing fields {missing}"
    for k in ("chunkSize", "chunkIxMin", "chunkIxMax", "chunkIyMin", "chunkIyMax"):
        v = raw[k]
        if isinstance(v, bool) or not (isinstance(v, int) or (isinstance(v, float) and v.is_integer())):
            return None, f"{label}: {k} must be an integer"
    out = {
        "chunkSize": int(raw["chunkSize"]),
        "chunkIxMin": int(raw["chunkIxMin"]),
        "chunkIxMax": int(raw["chunkIxMax"]),
        "chunkIyMin": int(raw["chunkIyMin"]),
        "chunkIyMax": int(raw["chunkIyMax"]),
        "regionOriginUtm": [float(raw["regionOriginUtm"][0]), float(raw["regionOriginUtm"][1])],
    }
    if out["chunkSize"] != int(canonical["chunkSize"]):
        return None, f"{label}: chunkSize {out['chunkSize']} differs from canonical {canonical['chunkSize']}"
    if out["regionOriginUtm"] != [float(canonical["regionOriginUtm"][0]), float(canonical["regionOriginUtm"][1])]:
        return None, f"{label}: regionOriginUtm {out['regionOriginUtm']} differs from canonical {canonical['regionOriginUtm']}"
    if out["chunkIxMin"] > out["chunkIxMax"] or out["chunkIyMin"] > out["chunkIyMax"]:
        return None, f"{label}: minimum chunk index exceeds maximum"
    return out, None


def tile_id(ix: int, iy: int) -> str:
    return f"c_{ix}_{iy}"


def tile_ids(bounds: dict) -> list[str]:
    return [tile_id(ix, iy) for iy in range(bounds["chunkIyMax"], bounds["chunkIyMin"] - 1, -1) for ix in range(bounds["chunkIxMin"], bounds["chunkIxMax"] + 1)]


def tile_set(bounds: dict) -> set[str]:
    return set(tile_ids(bounds))


def world_rect(bounds: dict) -> dict:
    size = bounds["chunkSize"]
    e0, n0 = bounds["regionOriginUtm"]
    return {
        "minX": bounds["chunkIxMin"] * size - e0,
        "maxX": (bounds["chunkIxMax"] + 1) * size - e0,
        "minZ": n0 - (bounds["chunkIyMax"] + 1) * size,
        "maxZ": n0 - bounds["chunkIyMin"] * size,
    }


def utm_rect(bounds: dict) -> dict:
    size = bounds["chunkSize"]
    return {
        "west": bounds["chunkIxMin"] * size,
        "east": (bounds["chunkIxMax"] + 1) * size,
        "south": bounds["chunkIyMin"] * size,
        "north": (bounds["chunkIyMax"] + 1) * size,
    }


def supported_ranges() -> dict:
    """Chunk ranges fully inside the production LGL mosaic and pinned OSM extract."""
    size = CHUNK_SIZE
    mosaic = {
        "chunkIxMin": math.ceil(MOSAIC_W / size),
        "chunkIxMax": math.floor(MOSAIC_E / size) - 1,
        "chunkIyMin": math.ceil(MOSAIC_S / size),
        "chunkIyMax": math.floor(MOSAIC_N / size) - 1,
    }
    source = load_json(ROOT / "data/osm/SOURCE.json", {})
    b = source.get("bounds")
    if not isinstance(b, dict):
        return {"mosaic": mosaic, "osm": None, "osmReason": "data/osm/SOURCE.json has no pinned bounds"}
    corners = [(b["west"], b["south"]), (b["east"], b["south"]), (b["west"], b["north"]), (b["east"], b["north"])]
    east, north = lonlat_to_utm([c[0] for c in corners], [c[1] for c in corners])
    min_e, max_e = float(np.min(east)), float(np.max(east))
    min_n, max_n = float(np.min(north)), float(np.max(north))
    osm = {
        "chunkIxMin": math.ceil(min_e / size),
        "chunkIxMax": math.floor(max_e / size) - 1,
        "chunkIyMin": math.ceil(min_n / size),
        "chunkIyMax": math.floor(max_n / size) - 1,
        "utm": {"west": round(min_e, 2), "east": round(max_e, 2), "south": round(min_n, 2), "north": round(max_n, 2)},
        "lonLat": b,
        "rawXmlSha256": source.get("rawXmlSha256"),
        "fetchedAtUtc": source.get("fetchedAtUtc"),
    }
    return {"mosaic": mosaic, "osm": osm, "osmReason": None}


def validate_proposed(bounds: dict, canonical: dict, supported: dict) -> tuple[str, str | None]:
    r = world_rect(bounds)
    mosaic = supported["mosaic"]
    if (
        bounds["chunkIxMin"] < mosaic["chunkIxMin"]
        or bounds["chunkIxMax"] > mosaic["chunkIxMax"]
        or bounds["chunkIyMin"] < mosaic["chunkIyMin"]
        or bounds["chunkIyMax"] > mosaic["chunkIyMax"]
    ):
        return (
            "out_of_scope",
            f"bounds ix {bounds['chunkIxMin']}..{bounds['chunkIxMax']} iy {bounds['chunkIyMin']}..{bounds['chunkIyMax']} exceed the production LGL mosaic "
            f"(ix {mosaic['chunkIxMin']}..{mosaic['chunkIxMax']}, iy {mosaic['chunkIyMin']}..{mosaic['chunkIyMax']}); extend common.py mosaic/sources first",
        )
    osm = supported.get("osm")
    if not osm:
        return "out_of_scope", supported.get("osmReason") or "pinned OSM coverage unavailable"
    if (
        bounds["chunkIxMin"] < osm["chunkIxMin"]
        or bounds["chunkIxMax"] > osm["chunkIxMax"]
        or bounds["chunkIyMin"] < osm["chunkIyMin"]
        or bounds["chunkIyMax"] > osm["chunkIyMax"]
    ):
        return (
            "out_of_scope",
            f"bounds ix {bounds['chunkIxMin']}..{bounds['chunkIxMax']} iy {bounds['chunkIyMin']}..{bounds['chunkIyMax']} exceed pinned OSM extract coverage "
            f"(ix {osm['chunkIxMin']}..{osm['chunkIxMax']}, iy {osm['chunkIyMin']}..{osm['chunkIyMax']}, world {r}); "
            "extend/pin the OSM extract with scripts/world/fetch-osm.py --record-pin before regenerating",
        )
    return "proposed", None


def canonical_bounds() -> dict:
    return load_json(ROOT / "data/world-bounds.json")


# ---------------------------------------------------------------------------
# Pinned source snapshot and provenance
# ---------------------------------------------------------------------------


def pinned_entries(include_local: bool = True) -> list[tuple[str, Path, bool]]:
    """(label, path, hash_contents). Large LGL archives are stat-snapshotted during preview."""
    entries: list[tuple[str, Path, bool]] = []
    for rel in (
        "data/world-bounds.json",
        "data/osm/SOURCE.json",
        "data/osm/ODbL-NOTICE.md",
        "scripts/world/sources.json",
        "scripts/world/requirements.txt",
    ):
        p = ROOT / rel
        if p.exists():
            entries.append((rel, p, True))
    for label, p in (("osm-raw:cache", cache_osm_path()), ("osm-raw:local", ROOT / "data/osm/campus-raw.osm.xml")):
        if include_local or label != "osm-raw:local":
            if p.is_file():
                entries.append((label, p, True))
    sources = load_json(ROOT / "scripts/world/sources.json", {})
    cache = cache_dir()
    for cell in sources.get("tileCells", []):
        for ds, spec in sources.get("cells", {}).get(cell, {}).items():
            url = spec.get("url")
            if not url:
                continue
            name = url.rsplit("/", 1)[1]
            p = cache / "raw" / ds / name
            entries.append((f"lgl-raw:{cell}:{ds}:{name}", p, False))
    return entries


def pinned_snapshot(include_local: bool = True) -> dict:
    out = {}
    for label, path, hashed in pinned_entries(include_local):
        if not path.exists():
            out[label] = {"exists": False}
            continue
        st = path.stat()
        rec = {"exists": True, "bytes": st.st_size, "mtimeNs": st.st_mtime_ns}
        if hashed:
            rec["sha256"] = sha256_file(path)
        out[label] = rec
    return out


def snapshot_diff(before: dict, after: dict) -> list[str]:
    keys = sorted(set(before) | set(after))
    return [k for k in keys if before.get(k) != after.get(k)]


def pinned_source_manifest() -> dict:
    sources = load_json(ROOT / "scripts/world/sources.json", {})
    osm = load_json(ROOT / "data/osm/SOURCE.json", {})
    cache = cache_dir()
    lgl = []
    for cell in sources.get("tileCells", []):
        for ds, spec in sources.get("cells", {}).get(cell, {}).items():
            name = spec.get("url", "").rsplit("/", 1)[-1]
            p = cache / "raw" / ds / name
            lgl.append({
                "cell": cell,
                "dataset": ds,
                "url": spec.get("url"),
                "bytes": spec.get("bytes"),
                "sha256": spec.get("sha256"),
                "serverLastModified": spec.get("serverLastModified"),
                "archivePresent": p.is_file(),
                "archiveBytes": p.stat().st_size if p.is_file() else None,
            })
    raw_local = ROOT / "data/osm/campus-raw.osm.xml"
    raw_cache = cache_osm_path()
    raw_used = raw_local if raw_local.is_file() else raw_cache if raw_cache.is_file() else None
    return {
        "lgl": {
            "provider": sources.get("provider"),
            "portal": sources.get("portal"),
            "license": sources.get("license"),
            "retrievedAtUtc": sources.get("retrievedAtUtc"),
            "tileCells": sources.get("tileCells"),
            "archives": lgl,
        },
        "osm": {
            "url": osm.get("acquisitionUrl"),
            "bounds": osm.get("bounds"),
            "fetchedAtUtc": osm.get("fetchedAtUtc"),
            "bytes": osm.get("rawXmlBytes"),
            "sha256": osm.get("rawXmlSha256"),
            "license": osm.get("license"),
            "attribution": osm.get("attribution"),
            "attributionUrl": osm.get("attributionUrl"),
            "localXmlPresent": raw_used is not None,
            "localXmlPath": rel_root(raw_used) if raw_used is not None else None,
        },
    }


# ---------------------------------------------------------------------------
# Current asset info and scope estimates
# ---------------------------------------------------------------------------


def current_asset_info(world_root: Path) -> dict:
    campus = world_root / "campus"
    manifest = load_json(campus / "manifest.json")
    if not manifest or not isinstance(manifest.get("chunks"), list):
        return {"available": False, "reason": f"no campus manifest at {rel_root(campus / 'manifest.json')}"}
    chunks = {c["id"]: c for c in manifest["chunks"]}
    roads = load_json(world_root / "roads.json", {})
    veg = load_json(world_root / "vegetation.json", {})
    furniture = load_json(world_root / "street-furniture.json", {})
    colliders = load_json(world_root / "colliders.json", {})
    return {
        "available": True,
        "manifest": manifest,
        "chunks": chunks,
        "roads": roads,
        "veg": veg,
        "furniture": furniture,
        "colliders": colliders,
        "campus": campus,
        "world_root": world_root,
    }


def _file_size_gz(path: Path) -> dict:
    if not path.is_file():
        return {"available": False, "reason": f"missing {rel_root(path)}"}
    data = path.read_bytes()
    return {"bytes": len(data), "gzipBytes": len(gzip.compress(data, compresslevel=9, mtime=0)), "basis": f"measured file {rel_root(path)}"}


def estimate_scope(info: dict, bounds: dict, supported: dict) -> dict:
    rect = world_rect(bounds)
    tiles = tile_ids(bounds)
    tset = set(tiles)
    if info.get("available"):
        manifest = info["manifest"]
        chunks = info["chunks"]
        manifest_tiles = set(chunks)
        covered = [t for t in tiles if t in chunks]
        missing = [t for t in tiles if t not in chunks]
        full_tiles = manifest_tiles == tset
        # Exact counts from committed assets for covered tiles.
        buildings_count = sum(chunks[t]["buildings"]["count"] for t in covered)
        buildings_basis = "sum of committed manifest chunk buildings.count for covered tiles" if covered else "no covered tiles"
        trees_count = sum(len(info["veg"].get("chunks", {}).get(t, [])) for t in covered)
        roads_all = info["roads"].get("roads", [])
        if full_tiles:
            roads_count = len(roads_all)
            roads_basis = "committed roads.json (all tiles in scope)"
            furniture_count = len(info["furniture"].get("placements", info["furniture"].get("items", []))) if isinstance(info["furniture"], dict) else None
            furniture_basis = "committed street-furniture.json placements"
        else:
            roads_count = sum(
                1 for r in roads_all if any(rect["minX"] <= p[0] <= rect["maxX"] and rect["minZ"] <= p[1] <= rect["maxZ"] for p in r.get("points", []))
            )
            roads_basis = "count of committed roads.json polylines with a point inside proposed bounds; not regenerated/clipped"
            furniture_count = None
            furniture_basis = "unavailable for a subset; street-furniture.json has no per-tile grouping"
        # Sizes: actual for covered tiles from manifest bytes + heights share; derived measured or scaled.
        campus_bytes = 0
        for t in covered:
            c = chunks[t]
            campus_bytes += sum(o["bytes"] for o in c.get("ortho", [])) + c["roofTexture"]["bytes"] + c["buildings"]["bytes"]
        hp = manifest.get("heightsPack", {})
        heights_bytes = int(hp.get("bytes", 0)) // max(1, len(chunks)) * len(covered) if hp else None
        heights_gz_est = None
        if full_tiles and (info["campus"] / "heights.bin").is_file():
            heights_gz_est = bytes_gz(info["campus"] / "heights.bin")
        elif len(chunks) and (info["campus"] / "heights.bin").is_file():
            per = bytes_gz(info["campus"] / "heights.bin") / len(chunks)
            heights_gz_est = round(per * len(covered))
        if full_tiles:
            campus_dir_bytes = sum(p.stat().st_size for p in info["campus"].rglob("*") if p.is_file())
            campus_bytes_value = campus_dir_bytes
            campus_basis = "measured byte sum of committed assets/world/campus"
        else:
            campus_bytes_value = campus_bytes + (heights_bytes or 0)
            campus_basis = "estimate: sum of committed covered chunk file bytes + heightsPack bytes/chunk"
        derived = {}
        for name, key in (("roads", "roads.json"), ("colliders", "colliders.json"), ("vegetation", "vegetation.json"), ("streetFurniture", "street-furniture.json")):
            p = info["world_root"] / key
            if full_tiles and p.is_file():
                derived[name] = _file_size_gz(p)
            elif p.is_file():
                frac = len(covered) / max(1, len(chunks))
                data = p.read_bytes()
                derived[name] = {
                    "bytes": round(len(data) * frac),
                    "gzipBytes": round(len(gzip.compress(data, compresslevel=9, mtime=0)) * frac),
                    "basis": f"estimate: committed {key} linear scale by covered tile fraction {len(covered)}/{len(chunks)}",
                    "available": True,
                }
            else:
                derived[name] = {"available": False, "reason": f"missing {key}"}
        per_tile_avg = int(campus_bytes_value / max(1, len(covered))) if covered else 0
        axis = {
            "tiles": len(tiles),
            "buildings": {"available": bool(covered), "value": buildings_count, "basis": buildings_basis},
            "roads": {"available": True, "value": roads_count, "basis": roads_basis},
            "trees": {"available": bool(covered), "value": trees_count, "basis": "sum of committed vegetation.json chunk entries for covered tiles"},
            "streetFurniture": {"available": furniture_count is not None, "value": furniture_count, "basis": furniture_basis},
            "sizes": {
                "campus": {"available": True, "bytes": campus_bytes_value, "gzipEstimateBytes": heights_gz_est, "basis": campus_basis},
                "heightsPack": {"available": heights_bytes is not None, "bytes": heights_bytes, "gzipEstimateBytes": heights_gz_est, "basis": "heightsPack bytes/chunk share" + ("; gzip measured from current pack" if full_tiles else "; gzip estimate")},
                "derived": derived,
                "perTileCampusBytes": per_tile_avg,
            },
        }
        # Unseen added tiles (supported after a future pin update, not yet built).
        if missing:
            unseen_basis = _unseen_tile_estimate(info, missing, supported, per_tile_avg)
            axis["missingTiles"] = missing
            axis["unseenTiles"] = unseen_basis
            if unseen_basis.get("buildings", {}).get("available"):
                axis["buildings"]["value"] += unseen_basis["buildings"]["value"]
                axis["buildings"]["basis"] += " + " + unseen_basis["buildings"]["basis"]
            else:
                axis["buildings"]["available"] = False
                axis["buildings"]["reason"] = unseen_basis["buildings"].get("reason")
            if unseen_basis.get("roads", {}).get("available"):
                axis["roads"]["value"] += unseen_basis["roads"]["value"]
                axis["roads"]["basis"] += " + " + unseen_basis["roads"]["basis"]
            if unseen_basis.get("sizeEstimateBytes") is not None:
                axis["sizes"]["campus"]["bytes"] += unseen_basis["sizeEstimateBytes"]
                axis["sizes"]["campus"]["basis"] += " + " + unseen_basis.get("basis", "linear estimate")
        return axis
    # No built assets at all: only source-based estimates if supported.
    tiles_n = len(tiles)
    return {
        "tiles": tiles_n,
        "buildings": {"available": False, "reason": "no committed campus manifest"},
        "roads": {"available": False, "reason": "no committed roads.json"},
        "trees": {"available": False, "reason": "no committed vegetation.json"},
        "streetFurniture": {"available": False, "reason": "no committed street-furniture.json"},
        "sizes": {"available": False, "reason": "no committed assets"},
    }


def _unseen_tile_estimate(info: dict, missing_tiles: list[str], supported: dict, per_tile_avg: int) -> dict:
    out: dict = {"basis": "minimum source-based estimate for tiles not yet built"}
    # Recover chunk bounds from tile ids.
    rects = []
    for t in missing_tiles:
        m = re.match(r"c_(-?\d+)_(-?\d+)$", t)
        if not m:
            continue
        ix, iy = int(m.group(1)), int(m.group(2))
        b = {"chunkSize": CHUNK_SIZE, "chunkIxMin": ix, "chunkIxMax": ix, "chunkIyMin": iy, "chunkIyMax": iy, "regionOriginUtm": [E0, N0]}
        rects.append(world_rect(b))
    try:
        osm_path = resolve_osm_xml()
        nodes = {}
        ways = []
        for _, elem in ET.iterparse(osm_path, events=("end",)):
            if elem.tag == "node":
                nid, lat, lon = elem.attrib.get("id"), elem.attrib.get("lat"), elem.attrib.get("lon")
                if nid and lat and lon:
                    nodes[nid] = (float(lat), float(lon))
                elem.clear()
            elif elem.tag == "way":
                tags = {tg.attrib.get("k", ""): tg.attrib.get("v", "") for tg in elem.findall("tag")}
                if tags.get("highway") or tags.get("railway") in ("rail", "light_rail", "tram", "narrow_gauge", "subway", "monorail", "funicular"):
                    ways.append(([nd.attrib.get("ref", "") for nd in elem.findall("nd")], tags))
                elem.clear()
        count = 0
        for refs, tags in ways:
            coords = [nodes[r] for r in refs if r in nodes]
            if len(coords) < 2:
                continue
            east, north = lonlat_to_utm([c[1] for c in coords], [c[0] for c in coords])
            xs = np.asarray(east) - E0
            zs = N0 - np.asarray(north)
            if any((rect["minX"] <= xs).any() and (xs <= rect["maxX"]).any() and (rect["minZ"] <= zs).any() and (zs <= rect["maxZ"]).any() for rect in rects):
                # More precise: any vertex inside a rect.
                if any(any(rect["minX"] <= x <= rect["maxX"] and rect["minZ"] <= z <= rect["maxZ"] for x, z in zip(xs, zs)) for rect in rects):
                    count += 1
        out["roads"] = {"available": True, "value": count, "basis": "pinned OSM XML highway/rail ways with a vertex in added tiles; before build-roads filtering"}
    except Exception as error:  # noqa: BLE001
        out["roads"] = {"available": False, "reason": f"OSM extract unreadable: {error}"}
    try:
        buildings, _ = common.load_buildings(ACTIVE_TILE_KEYS)
        n = 0
        for b in buildings:
            c = common.footprint_centroid(b)
            if any(rect["minX"] <= c[0] - E0 <= rect["maxX"] and rect["minZ"] <= N0 - c[1] <= rect["maxZ"] for rect in rects):
                n += 1
        out["buildings"] = {"available": True, "value": n, "basis": "cached LGL LoD2 ground footprint centroids in added tiles"}
    except Exception as error:  # noqa: BLE001
        out["buildings"] = {"available": False, "reason": f"LoD2 cache unavailable: {error}"}
    out["sizeEstimateBytes"] = per_tile_avg * len(missing_tiles)
    out["basis"] = f"linear estimate from committed per-tile average {per_tile_avg} B x {len(missing_tiles)} unseen tiles; not regenerated"
    return out


# ---------------------------------------------------------------------------
# Preview map rendering
# ---------------------------------------------------------------------------


def _font(size: int):
    for name in ("arial.ttf", "DejaVuSans.ttf", "segoeui.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


def render_preview_map(scope: Path, current: dict, proposed: dict, added: list[str], removed: list[str], info: dict) -> dict:
    cr, pr = world_rect(current), world_rect(proposed)
    union = {
        "minX": min(cr["minX"], pr["minX"]),
        "maxX": max(cr["maxX"], pr["maxX"]),
        "minZ": min(cr["minZ"], pr["minZ"]),
        "maxZ": max(cr["maxZ"], pr["maxZ"]),
    }
    pad = 140.0
    x0, x1 = union["minX"] - pad, union["maxX"] + pad
    z0, z1 = union["minZ"] - pad, union["maxZ"] + pad
    width, height = 1400, 1040
    left, top, right, bottom = 70, 70, width - 40, height - 220
    sx = (right - left) / (x1 - x0)
    sz = (bottom - top) / (z1 - z0)
    scale = min(sx, sz)
    def px(x): return left + (x - x0) * scale
    def py(z): return top + (z - z0) * scale

    img = Image.new("RGB", (width, height), (247, 249, 252))
    draw = ImageDraw.Draw(img, "RGBA")
    f_small, f_norm, f_big, f_title = _font(11), _font(14), _font(17), _font(26)
    # Background ortho for currently built tiles.
    if info.get("available"):
        chunks = info["chunks"]
        campus = info["campus"]
        for cid, c in chunks.items():
            wx, _, wz = c["worldPosition"]
            size = info["manifest"]["chunkSize"]
            tx0, tx1, tz0, tz1 = px(wx), px(wx + size), py(wz), py(wz + size)
            ortho = info["campus"] / c["ortho"][0]["file"] if c.get("ortho") else None
            if ortho and ortho.is_file():
                try:
                    with Image.open(ortho) as im:
                        im = im.convert("RGB").resize((max(2, round(tx1 - tx0)), max(2, round(tz1 - tz0))))
                        img.paste(im, (round(tx0), round(tz0)))
                except Exception:  # noqa: BLE001
                    draw.rectangle([tx0, tz0, tx1, tz1], fill=(214, 219, 226, 255))
            else:
                draw.rectangle([tx0, tz0, tx1, tz1], fill=(222, 226, 232, 255))
    # Tile grid for both scopes.
    for scope_bounds, fill_color, line_color in ((proposed, None, (22, 101, 52, 255)), (current, None, (30, 64, 175, 255))):
        for t in tile_ids(scope_bounds):
            m = re.match(r"c_(-?\d+)_(-?\d+)$", t)
            ix, iy = int(m.group(1)), int(m.group(2))
            size = scope_bounds["chunkSize"]
            e0, n0 = scope_bounds["regionOriginUtm"]
            wx = ix * size - e0
            wz = n0 - (iy + 1) * size
            rect = [px(wx), py(wz), px(wx + size), py(wz + size)]
            if t in added:
                draw.rectangle(rect, fill=(34, 197, 94, 95))
            if t in removed:
                draw.rectangle(rect, fill=(239, 68, 68, 110))
            draw.rectangle(rect, outline=(255, 255, 255, 150), width=1)
    # Outlines.
    def outline(rect, color, w):
        draw.rectangle([px(rect["minX"]), py(rect["minZ"]), px(rect["maxX"]), py(rect["maxZ"])], outline=color, width=w)
    outline(cr, (30, 64, 175, 255), 5)
    outline(pr, (22, 101, 52, 255), 5)
    # Label all proposed tiles; added/removed emphasized.
    for bounds in (proposed, current):
        for t in tile_ids(bounds):
            m = re.match(r"c_(-?\d+)_(-?\d+)$", t)
            ix, iy = int(m.group(1)), int(m.group(2))
            size = bounds["chunkSize"]
            e0, n0 = bounds["regionOriginUtm"]
            wx = ix * size - e0
            wz = n0 - (iy + 1) * size
            cx, cy = px(wx + size / 2), py(wz + size / 2)
            color = (255, 255, 255, 255) if t in (added + removed) else (20, 24, 30, 230)
            if t in added or t in removed or bounds is current:
                draw.text((cx, cy), t, fill=(0, 0, 0, 230) if color == (255, 255, 255, 255) else color, font=f_small, anchor="mm")
    # Frame/ticks.
    draw.rectangle([left, top, right, bottom], outline=(80, 86, 96, 255), width=2)
    for gx in range(int(math.ceil(x0 / 500) * 500), int(x1) + 1, 500):
        pxg = px(gx)
        if left <= pxg <= right:
            draw.line([pxg, bottom, pxg, bottom + 7], fill=(40, 44, 52, 255), width=2)
            draw.text((pxg, bottom + 12), str(gx), fill=(40, 44, 52, 255), font=f_small, anchor="mt")
    for gz in range(int(math.ceil(z0 / 500) * 500), int(z1) + 1, 500):
        pzg = py(gz)
        if top <= pzg <= bottom:
            draw.line([left - 7, pzg, left, pzg], fill=(40, 44, 52, 255), width=2)
            draw.text((left - 12, pzg), str(gz), fill=(40, 44, 52, 255), font=f_small, anchor="rm")
    draw.text(((left + right) / 2, 28), "Map expansion preview (world metres: x east, z south; world = UTM - origin)", fill=(15, 23, 42, 255), font=f_title, anchor="mt")
    draw.text((left, bottom + 40), "Blue outline = current canonical bounds", fill=(30, 64, 175, 255), font=f_norm)
    draw.text((left + 390, bottom + 40), "Green outline = proposed bounds", fill=(22, 101, 52, 255), font=f_norm)
    draw.text((left, bottom + 64), f"current: ix {current['chunkIxMin']}..{current['chunkIxMax']}, iy {current['chunkIyMin']}..{current['chunkIyMax']} ({len(tile_ids(current))} tiles)", fill=(15, 23, 42, 255), font=f_norm)
    draw.text((left, bottom + 88), f"proposed: ix {proposed['chunkIxMin']}..{proposed['chunkIxMax']}, iy {proposed['chunkIyMin']}..{proposed['chunkIyMax']} ({len(tile_ids(proposed))} tiles)", fill=(15, 23, 42, 255), font=f_norm)
    added_txt = ", ".join(added) if added else "none"
    removed_txt = ", ".join(removed) if removed else "none"
    draw.text((left, bottom + 116), f"added ({len(added)}): {added_txt}", fill=(22, 101, 52, 255), font=f_small)
    draw.text((left, bottom + 134), f"removed ({len(removed)}): {removed_txt}", fill=(185, 28, 28, 255), font=f_small)
    draw.text((left, bottom + 158), "Read-only preview: no network downloads and no writes to pinned LGL/OSM source assets.", fill=(71, 85, 105, 255), font=f_small)
    png = scope / "preview-map.png"
    img.save(png, format="PNG")

    # Vector copy with the same layout and tile IDs.
    def esc(s): return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    def srect(rect, fill, stroke, sw):
        return f'<rect x="{px(rect["minX"]):.2f}" y="{py(rect["minZ"]):.2f}" width="{(rect["maxX"]-rect["minX"])*scale:.2f}" height="{(rect["maxZ"]-rect["minZ"])*scale:.2f}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"/>'
    svg_parts = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
                 f'<rect width="{width}" height="{height}" fill="#f7f9fc"/>',
                 f'<text x="{width/2:.1f}" y="38" text-anchor="middle" font-family="Arial, sans-serif" font-size="22" fill="#0f172a">Map expansion preview (world metres: x east, z south)</text>']
    if info.get("available"):
        for cid, c in info["chunks"].items():
            wx, _, wz = c["worldPosition"]
            size = info["manifest"]["chunkSize"]
            svg_parts.append(f'<rect x="{px(wx):.2f}" y="{py(wz):.2f}" width="{size*scale:.2f}" height="{size*scale:.2f}" fill="#d9dee7" stroke="#ffffff"/>')
    for t in tile_ids(proposed):
        m = re.match(r"c_(-?\d+)_(-?\d+)$", t)
        ix, iy = int(m.group(1)), int(m.group(2))
        size = proposed["chunkSize"]
        e0, n0 = proposed["regionOriginUtm"]
        wx, wz = ix * size - e0, n0 - (iy + 1) * size
        fill = "#22c55e" if t in added else "#ef4444" if t in removed else "#e5e7eb"
        if t in removed and t not in tile_set(proposed):
            pass
        rect = {"minX": wx, "maxX": wx + size, "minZ": wz, "maxZ": wz + size}
        if t in tile_set(proposed):
            svg_parts.append(srect(rect, fill if t in added else "#eef2f7", "#ffffff", 1))
            svg_parts.append(f'<text x="{px(wx+size/2):.1f}" y="{py(wz+size/2)+4:.1f}" text-anchor="middle" font-family="Arial, sans-serif" font-size="10" fill="#111827">{esc(t)}</text>')
    for t in tile_ids(current):
        if t not in tile_set(proposed):
            m = re.match(r"c_(-?\d+)_(-?\d+)$", t)
            ix, iy = int(m.group(1)), int(m.group(2))
            size = current["chunkSize"]
            e0, n0 = current["regionOriginUtm"]
            wx, wz = ix * size - e0, n0 - (iy + 1) * size
            svg_parts.append(f'<rect x="{px(wx):.2f}" y="{py(wz):.2f}" width="{size*scale:.2f}" height="{size*scale:.2f}" fill="#ef4444" fill-opacity="0.45" stroke="#ffffff"/>')
            svg_parts.append(f'<text x="{px(wx+size/2):.1f}" y="{py(wz+size/2)+4:.1f}" text-anchor="middle" font-family="Arial, sans-serif" font-size="10" fill="#7f1d1d">{esc(t)}</text>')
    outline = f'<rect x="{px(pr["minX"]):.2f}" y="{py(pr["minZ"]):.2f}" width="{(pr["maxX"]-pr["minX"])*scale:.2f}" height="{(pr["maxZ"]-pr["minZ"])*scale:.2f}" fill="none" stroke="#166534" stroke-width="4"/>'
    svg_parts.append(outline)
    outline_c = f'<rect x="{px(cr["minX"]):.2f}" y="{py(cr["minZ"]):.2f}" width="{(cr["maxX"]-cr["minX"])*scale:.2f}" height="{(cr["maxZ"]-cr["minZ"])*scale:.2f}" fill="none" stroke="#1e40af" stroke-width="4"/>'
    svg_parts.append(outline_c)
    svg_parts.append(f'<text x="{left}" y="{bottom+40}" font-family="Arial, sans-serif" font-size="13" fill="#1e40af">Blue outline = current canonical bounds</text>')
    svg_parts.append(f'<text x="{left+390}" y="{bottom+40}" font-family="Arial, sans-serif" font-size="13" fill="#166534">Green outline = proposed bounds</text>')
    svg_parts.append(f'<text x="{left}" y="{bottom+64}" font-family="Arial, sans-serif" font-size="13" fill="#0f172a">{esc(f"current: ix {current['chunkIxMin']}..{current['chunkIxMax']}, iy {current['chunkIyMin']}..{current['chunkIyMax']} ({len(tile_ids(current))} tiles)")}</text>')
    svg_parts.append(f'<text x="{left}" y="{bottom+88}" font-family="Arial, sans-serif" font-size="13" fill="#0f172a">{esc(f"proposed: ix {proposed['chunkIxMin']}..{proposed['chunkIxMax']}, iy {proposed['chunkIyMin']}..{proposed['chunkIyMax']} ({len(tile_ids(proposed))} tiles)")}</text>')
    svg_parts.append(f'<text x="{left}" y="{bottom+116}" font-family="Arial, sans-serif" font-size="11" fill="#166534">{esc(f"added ({len(added)}): {added_txt}")}</text>')
    svg_parts.append(f'<text x="{left}" y="{bottom+134}" font-family="Arial, sans-serif" font-size="11" fill="#b91c1c">{esc(f"removed ({len(removed)}): {removed_txt}")}</text>')
    svg_parts.append("</svg>")
    svg = scope / "preview-map.svg"
    svg.write_text("\n".join(svg_parts) + "\n", encoding="utf-8", newline="\n")
    return {
        "png": rel_root(png),
        "svg": rel_root(svg),
        "pngBytes": png.stat().st_size,
        "pngSha256": sha256_file(png),
        "svgSha256": sha256_file(svg),
        "size": [width, height],
        "worldView": {"minX": x0, "maxX": x1, "minZ": z0, "maxZ": z1},
    }


# ---------------------------------------------------------------------------
# preview command
# ---------------------------------------------------------------------------


def emit(args, payload: dict, code: int) -> int:
    scope = scope_dir(args.scope)
    scope.mkdir(parents=True, exist_ok=True)
    write_json(scope / f"{args.command}.json", payload)
    print(json.dumps({k: payload[k] for k in payload if k in ("ok", "status", "command", "reason", "scope", "verdict", "counts", "summary")}, ensure_ascii=False))
    return code


def cmd_preview(args) -> int:
    scope = scope_dir(args.scope)
    if (scope / "scope.json").exists() and not args.force:
        print(f"scope already exists at {rel_root(scope)}; choose a new --scope or pass --force", file=sys.stderr)
        return 1
    if args.bounds:
        raw = load_json(Path(args.bounds))
        if raw is None:
            return emit(args, {"ok": False, "status": "invalid", "command": "preview", "reason": f"cannot read bounds file {args.bounds}"}, 1)
    elif all(v is not None for v in (args.chunk_ix_min, args.chunk_ix_max, args.chunk_iy_min, args.chunk_iy_max)):
        raw = {
            "chunkSize": CHUNK_SIZE,
            "chunkIxMin": args.chunk_ix_min,
            "chunkIxMax": args.chunk_ix_max,
            "chunkIyMin": args.chunk_iy_min,
            "chunkIyMax": args.chunk_iy_max,
            "regionOriginUtm": [E0, N0],
        }
    else:
        return emit(args, {"ok": False, "status": "invalid", "command": "preview", "reason": "provide --bounds <json> or all four --chunk-ix-min/max --chunk-iy-min/max"}, 1)

    canonical = canonical_bounds()
    current = load_json(Path(args.current)) if args.current else canonical
    if not isinstance(current, dict):
        return emit(args, {"ok": False, "status": "invalid", "command": "preview", "reason": f"cannot read current bounds {args.current}"}, 1)
    cur_norm, cur_err = normalize_bounds(current, canonical, "current bounds")
    if cur_err:
        return emit(args, {"ok": False, "status": "invalid", "command": "preview", "reason": cur_err}, 1)
    prop_norm, prop_err = normalize_bounds(raw, canonical, "proposed bounds")
    if prop_err:
        return emit(args, {"ok": False, "status": "invalid", "command": "preview", "reason": prop_err}, 1)
    supported = supported_ranges()
    status, reason = validate_proposed(prop_norm, canonical, supported)
    if status != "proposed":
        return emit(args, {"ok": False, "status": status, "command": "preview", "reason": reason}, 1)
    added = [t for t in tile_ids(prop_norm) if t not in tile_set(cur_norm)]
    removed = [t for t in tile_ids(cur_norm) if t not in tile_set(prop_norm)]
    unchanged = cur_norm == prop_norm
    status = "unchanged" if unchanged else "proposed"

    snap_before = pinned_snapshot()
    scope.mkdir(parents=True, exist_ok=True)
    info = current_asset_info(ROOT / "assets/world")
    estimates = {
        "current": estimate_scope(info, cur_norm, supported),
        "proposed": estimate_scope(info, prop_norm, supported),
        "basis": "counts from committed assets where covered; OSM/LoD2 source estimates only for unseen tiles; unavailable fields are explicit",
    }
    map_artifacts = render_preview_map(scope, cur_norm, prop_norm, added, removed, info)
    snap_after = pinned_snapshot()
    changed = snapshot_diff(snap_before, snap_after)
    read_only = {
        "noNetwork": True,
        "noDownloads": True,
        "pinnedSourceFilesChanged": changed,
        "proof": "stat/sha snapshot of pinned LGL/OSM/config files before and after preview",
    }
    preview = {
        "schema": SCHEMA_PREVIEW,
        "command": "preview",
        "ok": True,
        "status": status,
        "createdUtc": now_utc(),
        "current": {**cur_norm, "worldBounds": world_rect(cur_norm), "utmBounds": utm_rect(cur_norm), "tileIds": tile_ids(cur_norm)},
        "proposed": {**prop_norm, "worldBounds": world_rect(prop_norm), "utmBounds": utm_rect(prop_norm), "tileIds": tile_ids(prop_norm)},
        "addedTileIds": added,
        "removedTileIds": removed,
        "unchanged": unchanged,
        "message": "proposed bounds match current canonical bounds; no regeneration is needed; post-build check still verifies this exact scope" if unchanged else f"proposed scope changes {len(tile_ids(prop_norm))} tiles (+{len(added)}, -{len(removed)})",
        "supportedRanges": supported,
        "estimates": estimates,
        "map": map_artifacts,
        "readOnly": read_only,
        "sources": pinned_source_manifest(),
    }
    if changed:
        return emit(args, {**preview, "ok": False, "status": "fail", "reason": f"pinned source files changed during preview: {changed}"}, 1)
    write_json(scope / "preview.json", preview)
    scope_doc = {
        "schema": SCHEMA_SCOPE,
        "createdUtc": now_utc(),
        "name": args.name or prop_norm and f"ix{prop_norm['chunkIxMin']}-{prop_norm['chunkIxMax']}_iy{prop_norm['chunkIyMin']}-{prop_norm['chunkIyMax']}",
        "status": status,
        "current": preview["current"],
        "proposed": preview["proposed"],
        "addedTileIds": added,
        "removedTileIds": removed,
        "unchanged": unchanged,
        "preview": {"path": rel_root(scope / "preview.json"), "sha256": sha256_file(scope / "preview.json"), "map": map_artifacts},
        "sources": preview["sources"],
        "approvals": {
            "scope": {"required": True, "status": "pending_human", "note": "coordinator/owner confirms the previewed scope before regeneration"},
            "landmarks": {"required": True, "status": "pending_human", "note": "human landmark snapshot choices"},
            "references": {"required": True, "status": "pending_human", "note": "source interpretation, clearances, aesthetic/architectural judgment"},
            "independentReview": {"required": True, "status": "pending_human", "note": "non-author independent review before merge"},
        },
        "stages": {"preview": {"status": "pass", "elapsedSeconds": None, "artifacts": [rel_root(scope / "preview.json"), map_artifacts["png"], map_artifacts["svg"]]}},
    }
    write_json(scope / "scope.json", scope_doc)
    print(json.dumps({"ok": True, "status": status, "command": "preview", "reason": preview["message"], "scope": rel_root(scope / "scope.json"), "addedTileIds": added, "removedTileIds": removed, "map": map_artifacts}, ensure_ascii=False))
    return 0


def update_scope_stage(scope: Path, stage: str, record: dict) -> None:
    path = scope / "scope.json"
    doc = load_json(path)
    if not isinstance(doc, dict):
        return
    doc.setdefault("stages", {})[stage] = record
    write_json(path, doc)


# ---------------------------------------------------------------------------
# Stage 2a: inputs (pinned source verification, coverage, attribution metadata)
# ---------------------------------------------------------------------------


def cmd_inputs(args) -> int:
    scope = scope_dir(args.scope)
    doc = load_json(scope / "scope.json")
    if not isinstance(doc, dict):
        return emit(args, {"ok": False, "status": "fail", "command": "inputs", "reason": f"missing scope {rel_root(scope / 'scope.json')}; run preview first"}, 1)
    start = time.perf_counter()
    snap_before = pinned_snapshot()
    scope.mkdir(parents=True, exist_ok=True)
    verify = []
    for name, script in (("lgl", "scripts/world/fetch-lgl.py"), ("osm", "scripts/world/fetch-osm.py")):
        cmd = [sys.executable, "-I", "-X", "utf8", str(ROOT / script)]
        if not args.collect:
            cmd.append("--verify-only")
        r = run_command(f"verify-{name}", cmd, log=scope / f"inputs-{name}.log")
        verify.append({"name": name, "exitCode": r["exitCode"], "seconds": r["seconds"], "log": r["log"], "tail": tail(r["output"], 5)})
    supported = supported_ranges()
    proposed = doc["proposed"]
    status, reason = validate_proposed(proposed, canonical_bounds(), supported)
    coverage_ok = status == "proposed"
    notices = {}
    osm_notice = ROOT / "data/osm/ODbL-NOTICE.md"
    world_notice = ROOT / "assets/world/ODbL-NOTICE.md"
    osm_text = osm_notice.read_text(encoding="utf-8") if osm_notice.is_file() else ""
    world_text = world_notice.read_text(encoding="utf-8") if world_notice.is_file() else ""
    notices["data/osm/ODbL-NOTICE.md"] = {"present": osm_notice.is_file(), "hasOsmAttribution": "© OpenStreetMap contributors" in osm_text and "ODbL" in osm_text, "sha256": sha256_file(osm_notice) if osm_notice.is_file() else None}
    notices["assets/world/ODbL-NOTICE.md"] = {"present": world_notice.is_file(), "hasLglAttribution": "dl-de/by-2-0" in world_text and "www.lgl-bw.de" in world_text, "sha256": sha256_file(world_notice) if world_notice.is_file() else None}
    attribution_ok = all(v.get("present") and (v.get("hasOsmAttribution") or v.get("hasLglAttribution")) for v in notices.values())
    snap_after = pinned_snapshot()
    changed = snapshot_diff(snap_before, snap_after)
    ok = all(v["exitCode"] == 0 for v in verify) and coverage_ok and attribution_ok and not changed
    payload = {
        "schema": "map-expansion-inputs/1",
        "command": "inputs",
        "ok": ok,
        "status": "pass" if ok else "fail",
        "createdUtc": now_utc(),
        "elapsedSeconds": round(time.perf_counter() - start, 3),
        "networkUsed": bool(args.collect),
        "collectRequested": bool(args.collect),
        "verification": verify,
        "coverage": {"ok": coverage_ok, "status": status, "reason": reason, "supportedRanges": supported},
        "attribution": {
            "lgl": (load_json(ROOT / "scripts/world/sources.json", {}).get("license") or {}),
            "osm": {
                "attribution": load_json(ROOT / "data/osm/SOURCE.json", {}).get("attribution"),
                "license": load_json(ROOT / "data/osm/SOURCE.json", {}).get("license"),
                "url": load_json(ROOT / "data/osm/SOURCE.json", {}).get("acquisitionUrl"),
                "fetchedAtUtc": load_json(ROOT / "data/osm/SOURCE.json", {}).get("fetchedAtUtc"),
            },
            "notices": notices,
        },
        "sourceManifest": pinned_source_manifest(),
        "pinnedFilesChanged": changed,
        "dependencyIfOutsideCoverage": "extend data/osm/SOURCE.json bounds with scripts/world/fetch-osm.py --record-pin and scripts/world/sources.json tileCells with scripts/world/fetch-lgl.py --record-pins; both are existing entrypoints and never run by preview",
    }
    write_json(scope / "inputs.json", payload)
    update_scope_stage(scope, "inputs", {"status": payload["status"], "elapsedSeconds": payload["elapsedSeconds"], "artifacts": [rel_root(scope / "inputs.json")], "log": rel_root(scope / "inputs-lgl.log")})
    return emit(args, {**payload, "scope": rel_root(scope / "scope.json")}, 0 if ok else 1)


# ---------------------------------------------------------------------------
# Stage 2b: photo index / candidate sheets
# ---------------------------------------------------------------------------


def verify_photo_batch(batch: Path, scope_doc: dict) -> dict:
    checks: list[tuple[str, bool, str]] = []
    def add(name: str, ok: bool, detail: str = ""):
        checks.append((name, bool(ok), detail))
    classes_p = batch / "classes.csv"
    manifest_p = batch / "manifest.json"
    manifest_csv = batch / "manifest.csv"
    add("batch exists", batch.is_dir(), str(batch))
    add("classes.csv present", classes_p.is_file(), rel_root(classes_p))
    add("manifest.json present", manifest_p.is_file(), rel_root(manifest_p))
    add("manifest.csv present", manifest_csv.is_file(), rel_root(manifest_csv))
    rows = []
    if classes_p.is_file():
        with classes_p.open(encoding="utf-8-sig", newline="") as f:
            rows = list(csv.DictReader(f))
        add("classes rows present", len(rows) > 0, f"{len(rows)} rows")
        required = {"lod2_id", "address", "x", "z", "roadside", "photos", "class", "wall", "colour", "storeys", "basis"}
        headers = set(rows[0].keys()) if rows else set()
        add("classes required columns", required <= headers, f"missing {sorted(required - headers)}")
        proposed = scope_doc["proposed"]
        rect = world_rect(proposed)
        inside = sum(1 for r in rows if r.get("x") and r.get("z") and rect["minX"] - 1 <= float(r["x"]) <= rect["maxX"] + 1 and rect["minZ"] - 1 <= float(r["z"]) <= rect["maxZ"] + 1)
        add("classes rows inside proposed scope", inside == len(rows), f"{inside}/{len(rows)}")
    manifest = load_json(manifest_p, {})
    photos = manifest.get("photos", []) if isinstance(manifest, dict) else []
    add("manifest sent=false", manifest.get("sent") is False, "private/reference-only batch")
    add("manifest photo rows present", len(photos) > 0, f"{len(photos)} rows")
    provenance_missing = []
    for i, p in enumerate(photos, 1):
        for k in ("source", "url", "licence", "author", "date"):
            if not str(p.get(k) or "").strip():
                provenance_missing.append(f"row {i}:{k}")
        if not str(p.get("place") or "").strip():
            provenance_missing.append(f"row {i}:place")
    add("photo provenance fields complete", not provenance_missing, f"missing {provenance_missing[:5]}" if provenance_missing else f"{len(photos)} rows carry source/author/licence/url/date")
    sheets = manifest.get("sheets", []) if isinstance(manifest, dict) else []
    missing_sheets = [s for s in sheets if not (batch / s).is_file() or (batch / s).stat().st_size <= 0]
    add("candidate sheets present", len(sheets) > 0 and not missing_sheets, f"{len(sheets)} sheets, missing {missing_sheets}")
    if manifest_csv.is_file():
        with manifest_csv.open(encoding="utf-8-sig", newline="") as f:
            mrows = list(csv.DictReader(f))
        add("manifest.csv rows match json", len(mrows) == len(photos), f"csv {len(mrows)} vs json {len(photos)}")
    filled = sum(1 for r in rows if str(r.get("class") or "").strip())
    roadside = sum(1 for r in rows if str(r.get("roadside") or "").strip().lower() == "yes")
    photos_buildings = len({r.get("lod2_id") for r in rows if r.get("lod2_id")})
    batch_files = sorted(p.name for p in batch.iterdir() if p.is_file())
    checks_json = [{"name": n, "status": "pass" if ok else "fail", "detail": d} for n, ok, d in checks]
    return {
        "ok": all(ok for _, ok, _ in checks),
        "checks": checks_json,
        "batchDir": rel_root(batch),
        "counts": {"buildings": len(rows), "roadside": roadside, "withFilledClass": filled, "photoRows": len(photos), "sheets": len(sheets), "distinctBuildingsWithPhotos": photos_buildings},
        "provenance": {"authors": sorted({str(p.get("author")) for p in photos if p.get("author")}), "licences": sorted({str(p.get("licence")) for p in photos if p.get("licence")}), "sources": sorted({str(p.get("source")) for p in photos if p.get("source")}), "datesPresent": sum(1 for p in photos if str(p.get("date") or "").strip())},
        "sheets": [{"name": s, "bytes": (batch / s).stat().st_size, "sha256": sha256_file(batch / s)} for s in sheets if (batch / s).is_file()],
        "classesSha256": sha256_file(classes_p) if classes_p.is_file() else None,
        "manifestSha256": sha256_file(manifest_p) if manifest_p.is_file() else None,
        "batchFiles": batch_files,
        "humanPending": {"classificationFilled": filled == len(rows), "filledRows": filled, "totalRows": len(rows)},
    }


def cmd_photos(args) -> int:
    scope = scope_dir(args.scope)
    doc = load_json(scope / "scope.json")
    if not isinstance(doc, dict):
        return emit(args, {"ok": False, "status": "fail", "command": "photos", "reason": "missing scope; run preview first"}, 1)
    start = time.perf_counter()
    batch: Path | None = None
    tool_run = None
    if args.batch:
        batch = Path(args.batch).resolve()
    elif args.photo_tool:
        tool = Path(args.photo_tool).resolve()
        data_dir = Path(args.photo_data).resolve() if args.photo_data else None
        name = args.name or f"scope-{scope.name}"
        if not tool.is_file():
            return emit(args, {"ok": False, "status": "not_checked", "command": "photos", "reason": f"photo tool not found: {args.photo_tool}; set --photo-tool to the private photos.py"}, 2)
        py = args.photo_python or sys.executable
        env = {"PI_REPO": str(ROOT)}
        if data_dir is not None:
            env["PI_DATA"] = str(data_dir)
        rect = doc["proposed"]["worldBounds"]
        box = f"{rect['minX']},{rect['minZ']},{rect['maxX']},{rect['maxZ']}"
        r = run_command("photo-index", [py, str(tool), "classes", "--name", name, "--box", box, "--sheets"], cwd=tool.parent.parent, env=env, log=scope / "photos.log")
        tool_run = {"command": r["command"], "exitCode": r["exitCode"], "seconds": r["seconds"], "log": r["log"], "tail": tail(r["output"], 6), "box": box}
        if r["exitCode"] != 0:
            payload = {"schema": "map-expansion-photos/1", "command": "photos", "ok": False, "status": "fail", "reason": f"existing photo-index tool exited {r['exitCode']}", "toolRun": tool_run, "elapsedSeconds": round(time.perf_counter() - start, 3)}
            write_json(scope / "photos.json", payload)
            update_scope_stage(scope, "photos", {"status": "fail", "elapsedSeconds": payload["elapsedSeconds"]})
            return emit(args, payload, 1)
        batch = (data_dir or (tool.parent.parent / "data" / "photo-index")) / "batches" / name
    else:
        payload = {
            "schema": "map-expansion-photos/1",
            "command": "photos",
            "ok": False,
            "status": "not_checked",
            "reason": "no existing photo batch or photo tool supplied; pass --batch <dir> or --photo-tool <photos.py> --photo-data <dir>",
            "dependency": "private photo index tool kept outside the repository; it requires network for update only, classes/sheets reuse cached previews",
            "elapsedSeconds": round(time.perf_counter() - start, 3),
        }
        write_json(scope / "photos.json", payload)
        update_scope_stage(scope, "photos", {"status": "not_checked", "elapsedSeconds": payload["elapsedSeconds"], "reason": payload["reason"]})
        return emit(args, payload, 2)
    result = verify_photo_batch(batch, doc)
    payload = {
        "schema": "map-expansion-photos/1",
        "command": "photos",
        "ok": result["ok"],
        "status": "pass" if result["ok"] else "fail",
        "createdUtc": now_utc(),
        "elapsedSeconds": round(time.perf_counter() - start, 3),
        "toolRun": tool_run,
        **result,
    }
    write_json(scope / "photos.json", payload)
    update_scope_stage(scope, "photos", {"status": payload["status"], "elapsedSeconds": payload["elapsedSeconds"], "artifacts": [rel_root(scope / "photos.json")], "batch": result["batchDir"], "counts": result["counts"], "humanPending": result["humanPending"]})
    return emit(args, payload, 0 if result["ok"] else 1)


# ---------------------------------------------------------------------------
# Stage 3: reviewable building classification inputs and reference provenance
# ---------------------------------------------------------------------------


CLASS_COLUMNS = [
    "no", "lod2_id", "address", "tile", "x", "z", "area_m2", "height_m", "road_m", "roadside",
    "class", "wall", "colour", "storeys", "roof", "roof_colour", "basis", "evidence_kind", "status", "note",
]


def _road_segments(world_root: Path):
    roads = load_json(world_root / "roads.json", {})
    segs = []
    for r in roads.get("roads", []):
        if r.get("surface") not in ("road", "gravel"):
            continue
        pts = r.get("points", [])
        for a, b in zip(pts, pts[1:]):
            segs.append((float(a[0]), float(a[1]), float(b[0]), float(b[1])))
    return segs


def _distance_to_roads(x: float, z: float, segs: np.ndarray) -> float:
    if len(segs) == 0:
        return float("inf")
    ax = segs[:, 0]
    az = segs[:, 1]
    bx = segs[:, 2]
    bz = segs[:, 3]
    dx = bx - ax
    dz = bz - az
    len2 = dx * dx + dz * dz
    denom = np.where(len2 > 1e-12, len2, 1.0)
    t = np.clip(((x - ax) * dx + (z - az) * dz) / denom, 0.0, 1.0)
    px = ax + t * dx
    pz = az + t * dz
    return float(np.min(np.hypot(x - px, z - pz)))


def build_classification_template(scope_doc: dict, world_root: Path) -> tuple[list[dict], dict]:
    manifest = load_json(world_root / "campus" / "manifest.json")
    proposed = scope_doc["proposed"]
    rect = world_rect(proposed)
    tset = tile_set(proposed)
    if not manifest:
        return [], {"available": False, "reason": "campus manifest missing"}
    chunks = [c for c in manifest.get("chunks", []) if c.get("id") in tset]
    missing = sorted(tset - {c.get("id") for c in chunks})
    segs = np.asarray(_road_segments(world_root), dtype=float)
    rows = []
    for c in chunks:
        cid = c["id"]
        wx, _, wz = c["worldPosition"]
        payload = load_buildings_file(world_root / "campus" / c["buildings"]["file"], default={"buildings": []})
        for b in payload.get("buildings", []):
            rings = []
            for s in b.get("surfaces", []):
                if s.get("kind") != "ground":
                    continue
                for r in s.get("rings", []):
                    pts = [(wx + r[i], wz + r[i + 2]) for i in range(0, len(r), 3)]
                    if len(pts) >= 3:
                        rings.append(pts)
            if not rings:
                continue
            outer = rings[0]
            area = abs(sum(p[0] * q[1] - q[0] * p[1] for p, q in zip(outer, outer[1:] + outer[:1]))) / 2.0
            cx = (min(p[0] for p in outer) + max(p[0] for p in outer)) / 2.0
            cz = (min(p[1] for p in outer) + max(p[1] for p in outer)) / 2.0
            if not (rect["minX"] <= cx <= rect["maxX"] and rect["minZ"] <= cz <= rect["maxZ"]):
                continue
            road_m = _distance_to_roads(cx, cz, segs)
            rows.append({
                "lod2_id": b["id"],
                "address": " | ".join(b.get("addresses") or []),
                "tile": cid,
                "x": round(cx, 1),
                "z": round(cz, 1),
                "area_m2": round(area),
                "height_m": b.get("measuredHeight") if b.get("measuredHeight") is not None else "",
                "road_m": round(road_m, 1) if math.isfinite(road_m) else "",
                "roadside": "yes" if math.isfinite(road_m) and road_m <= 40 and area >= 60 else "no",
            })
    rows.sort(key=lambda r: (r["tile"], r["lod2_id"]))
    for i, r in enumerate(rows, 1):
        r["no"] = i
        for k in ("class", "wall", "colour", "storeys", "roof", "roof_colour", "basis", "evidence_kind", "status", "note"):
            r[k] = ""
    meta = {"available": True, "buildings": len(rows), "roadside": sum(1 for r in rows if r["roadside"] == "yes"), "missingTiles": missing, "basis": "all buildings in proposed scope from committed chunk buildings.json; road distance to committed roads.json road/gravel centerlines; roadside = <=40 m and area >= 60 m2 (same threshold as map-east classes)"}
    return rows, meta


ALLOWED_STATUS = {"seen", "confirmed", "estimated", "not found", "not_found", "missing", "unknown"}
ALLOWED_CLASS = {"A", "B", "C"}


def validate_classes_csv(path: Path, expected_ids: set[str], roadside_ids: set[str], require_all: bool = False) -> dict:
    errors: list[str] = []
    rows = []
    with path.open(encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        headers = set(reader.fieldnames or [])
        rows = list(reader)
    for col in ("lod2_id", "class", "wall", "colour", "storeys", "basis"):
        if col not in headers:
            errors.append(f"missing column {col}")
    ids = set()
    filled = 0
    incomplete = []
    class_counts: dict[str, int] = {}
    status_counts: dict[str, int] = {}
    kinds: dict[str, int] = {}
    for i, r in enumerate(rows, 2):
        lid = (r.get("lod2_id") or "").strip()
        if not lid:
            errors.append(f"row {i}: empty lod2_id")
            continue
        if lid in ids:
            errors.append(f"row {i}: duplicate lod2_id {lid}")
        ids.add(lid)
        if lid not in expected_ids:
            errors.append(f"row {i}: unknown lod2_id {lid} (not in proposed scope)")
        vals = {k: str(r.get(k) or "").strip() for k in ("class", "wall", "colour", "storeys", "basis", "evidence_kind", "status", "wall")}
        filled_any = any(vals.values())
        if filled_any:
            filled += 1
            missing = [k for k in ("class", "wall", "colour", "storeys", "basis") if not vals[k]]
            if missing:
                errors.append(f"row {i} {lid}: filled row missing {missing}")
            if vals["class"] and vals["class"] not in ALLOWED_CLASS:
                errors.append(f"row {i} {lid}: class {vals['class']!r} not A/B/C")
            if vals["class"] in ALLOWED_CLASS:
                class_counts[vals["class"]] = class_counts.get(vals["class"], 0) + 1
            if vals["colour"] and vals["colour"].lower() not in ("unknown", "estimated", "not found", "not_found") and not re.match(r"^#[0-9a-fA-F]{3,8}$", vals["colour"]):
                errors.append(f"row {i} {lid}: colour {vals['colour']!r} must be hex or unknown")
            if vals["evidence_kind"]:
                if vals["evidence_kind"] not in EVIDENCE_KINDS:
                    errors.append(f"row {i} {lid}: invalid evidence_kind {vals['evidence_kind']!r}")
                kinds[vals["evidence_kind"]] = kinds.get(vals["evidence_kind"], 0) + 1
                if vals["evidence_kind"] in ("verified_fitted_camera", "qualitative_photo_comparison"):
                    b = vals["basis"].lower()
                    if "gpu" in b or "memo" in b or "lod2" in b:
                        errors.append(f"row {i} {lid}: {vals['evidence_kind']} cannot use GPU/notes/LoD2 as photo alignment basis")
            if vals["status"]:
                if vals["status"].lower() not in ALLOWED_STATUS:
                    errors.append(f"row {i} {lid}: invalid status {vals['status']!r}")
                status_counts[vals["status"].lower()] = status_counts.get(vals["status"].lower(), 0) + 1
            b = vals["basis"].lower()
            if "gpu" in b and any(x in b for x in ("photo", "alignment", "basis")):
                errors.append(f"row {i} {lid}: GPU test is not photo alignment evidence")
        elif lid in roadside_ids:
            incomplete.append(lid)
    missing_ids = sorted(expected_ids - ids)
    unfilled_roadside = sorted(roadside_ids - {r.get("lod2_id", "").strip() for r in rows if any(str(r.get(k) or "").strip() for k in ("class", "wall", "colour", "storeys", "basis"))})
    if require_all and (missing_ids or any(not any(str(r.get(k) or "").strip() for k in ("class", "basis")) for r in rows if r.get("lod2_id"))):
        errors.append("require_all: not every building has a filled classification")
    return {
        "rows": len(rows),
        "filledRows": filled,
        "classCounts": class_counts,
        "statusCounts": status_counts,
        "evidenceKinds": kinds,
        "missingBuildings": len(missing_ids),
        "unfilledRoadside": len(unfilled_roadside),
        "unfilledRoadsideSample": unfilled_roadside[:8],
        "completeRoadside": len(unfilled_roadside) == 0,
        "completeAll": len(unfilled_roadside) == 0 and not missing_ids,
        "errors": errors,
    }


def validate_references_doc(doc: dict, targets: dict | None = None) -> dict:
    """Validate provenance and coverage of design references (never photo alignment by LoD2/GPU/notes)."""
    errors: list[str] = []
    refs = doc.get("references") if isinstance(doc, dict) else None
    if not isinstance(refs, list):
        return {"ok": False, "errors": ["references document must contain a references array"], "count": 0}
    if not refs:
        errors.append("references array is empty; missing provenance evidence is not a pass")
    if targets:
        ref_ids = {str(r.get("buildingId") or r.get("id") or "") for r in refs if isinstance(r, dict)}
        for bid in sorted(targets.get("required", [])):
            if bid not in ref_ids:
                errors.append(f"missing design reference record for required building {bid} (or explicit status=not_found)")
    seen = set()
    for i, r in enumerate(refs):
        if not isinstance(r, dict):
            errors.append(f"reference {i}: not an object")
            continue
        rid = str(r.get("id") or "")
        if not rid:
            errors.append(f"reference {i}: missing id")
        elif rid in seen:
            errors.append(f"reference {i}: duplicate id {rid}")
        seen.add(rid)
        for k in ("buildingId", "evidence_kind", "status", "proves", "date", "scale", "orientation"):
            if k not in r or r.get(k) in (None, ""):
                errors.append(f"reference {rid or i}: missing {k}")
        kind = r.get("evidence_kind")
        if kind not in EVIDENCE_KINDS:
            errors.append(f"reference {rid or i}: invalid evidence_kind {kind!r}")
        status = str(r.get("status") or "").strip().lower().replace("_", " ")
        if status not in ("seen", "confirmed", "estimated", "not found", "not checked", "unknown"):
            errors.append(f"reference {rid or i}: invalid status {status!r}")
        date = str(r.get("date") or "")
        if not (re.match(r"^\d{4}(-\d{2}(-\d{2})?)?$", date) or date.lower() in ("unknown", "date unknown", "not found")):
            errors.append(f"reference {rid or i}: date {date!r} must be YYYY[-MM[-DD]] or explicit unknown")
        scale = r.get("scale")
        if isinstance(scale, dict):
            if scale.get("status") not in ("scaled", "unscaled", "unverified", "not found"):
                errors.append(f"reference {rid or i}: scale.status invalid")
            if scale.get("status") == "scaled" and not (str(scale.get("value") or "").strip() or str(scale.get("page") or "").strip()):
                errors.append(f"reference {rid or i}: scaled drawing needs value or page")
        elif isinstance(scale, str):
            if not (re.match(r"^1\s*:\s*\d+", scale) or scale.lower() in ("no scale", "unscaled", "scale unknown", "unverified", "not found")):
                errors.append(f"reference {rid or i}: scale {scale!r} must be 1:N or explicit no scale/unverified")
        else:
            errors.append(f"reference {rid or i}: missing scale record")
        license_info = r.get("license")
        if not isinstance(license_info, (str, dict)) or not str(license_info).strip():
            errors.append(f"reference {rid or i}: missing license/access record")
        if isinstance(license_info, dict) and not str(license_info.get("access") or license_info.get("licence") or license_info.get("license") or "").strip():
            errors.append(f"reference {rid or i}: license object needs access/licence")
        source = r.get("url") or r.get("source") or r.get("local_file")
        if not source:
            errors.append(f"reference {rid or i}: missing url/source/local_file")
        if r.get("local_file") is not None and str(r.get("local_file")).strip():
            raw_lf = str(r["local_file"])
            lf = Path(raw_lf)
            if not lf.is_absolute():
                errors.append(f"reference {rid or i}: local_file must be an absolute path outside Git (relative path rejected: {raw_lf})")
            else:
                resolved = lf.resolve()
                if resolved.is_relative_to(ROOT) and not resolved.is_relative_to(ROOT / "output"):
                    errors.append(f"reference {rid or i}: local source photo/reference inside Git checkout is not allowed (only output/ may be referenced): {raw_lf}")
                if not resolved.is_file():
                    errors.append(f"reference {rid or i}: local file missing: {raw_lf}")
                else:
                    digest = str(r.get("sha256") or "").strip()
                    if not re.fullmatch(r"[0-9a-fA-F]{64}", digest):
                        errors.append(f"reference {rid or i}: local file needs a valid 64-hex sha256 provenance")
                    elif sha256_file(resolved).lower() != digest.lower():
                        errors.append(f"reference {rid or i}: local file sha256 mismatch")
        elif r.get("local_file") is not None:
            errors.append(f"reference {rid or i}: local_file is empty")
        if kind == "lod2_only" and str(r.get("proves") or "").lower().find("photo") >= 0:
            errors.append(f"reference {rid or i}: lod2_only must not claim photo alignment")
    ok = not errors
    return {"ok": ok, "errors": errors, "count": len(refs)}


def validate_comparisons_doc(doc: dict, targets: dict | None = None) -> dict:
    errors: list[str] = []
    comps = doc.get("comparisons") if isinstance(doc, dict) else None
    if not isinstance(comps, list):
        return {"ok": False, "errors": ["comparisons document must contain a comparisons array"], "count": 0}
    if not comps:
        errors.append("comparisons array is empty; missing comparison evidence is not a pass")
    if targets:
        required = set(targets.get("required", []))
        covers: dict[str, list[str]] = {}
        for c in comps:
            if isinstance(c, dict) and c.get("buildingId"):
                covers.setdefault(str(c["buildingId"]), []).append(str(c.get("view") or ""))
        for bid in sorted(required):
            if bid not in covers:
                errors.append(f"missing comparison coverage for building {bid}")
            elif targets.get("sides", {}).get(bid):
                missing_sides = sorted(set(targets["sides"][bid]) - set(covers[bid]))
                if missing_sides:
                    errors.append(f"building {bid}: missing comparison views/sides {missing_sides}")
    for i, c in enumerate(comps):
        if not isinstance(c, dict):
            errors.append(f"comparison {i}: not an object")
            continue
        cid = str(c.get("buildingId") or "")
        view = str(c.get("view") or c.get("side") or "")
        for k in ("buildingId", "view", "photo", "model", "blend", "fit", "residuals"):
            if k not in c or c.get(k) in (None, ""):
                errors.append(f"comparison {cid or i}/{view or '?'}: missing {k}")
        for k in ("photo", "model", "blend"):
            val = c.get(k)
            if isinstance(val, str) and val and not re.match(r"^https?://", val):
                p = Path(val)
                if not p.is_absolute() and not (ROOT / p).exists() and not (ROOT / "output" / p).exists():
                    errors.append(f"comparison {cid or i}/{view or '?'}: {k} artifact missing {val}")
                elif p.is_absolute() and not p.exists():
                    errors.append(f"comparison {cid or i}/{view or '?'}: {k} artifact missing {val}")
        fit = c.get("fit")
        if isinstance(fit, dict):
            st = str(fit.get("status") or "").lower()
            if st not in ("accepted", "rejected", "approximate", "qualitative", "not_found"):
                errors.append(f"comparison {cid or i}/{view or '?'}: invalid fit status {st!r}")
            if st == "accepted":
                for fld in ("rmsPx", "maxPx", "eyeClearanceM"):
                    if not isinstance(fit.get(fld), (int, float)):
                        errors.append(f"comparison {cid or i}/{view or '?'}: accepted fit missing numeric {fld}")
                if isinstance(fit.get("rmsPx"), (int, float)) and fit["rmsPx"] > FIT_LIMITS["rmsPx"]:
                    errors.append(f"comparison {cid or i}/{view or '?'}: accepted rmsPx {fit['rmsPx']} > {FIT_LIMITS['rmsPx']}")
                if isinstance(fit.get("maxPx"), (int, float)) and fit["maxPx"] > FIT_LIMITS["maxPx"]:
                    errors.append(f"comparison {cid or i}/{view or '?'}: accepted maxPx {fit['maxPx']} > {FIT_LIMITS['maxPx']}")
                eye = fit.get("eyeClearanceM")
                if isinstance(eye, (int, float)) and not (FIT_LIMITS["clearance"][0] <= eye <= FIT_LIMITS["clearance"][1]):
                    errors.append(f"comparison {cid or i}/{view or '?'}: accepted eye clearance {eye} outside {FIT_LIMITS['clearance']}")
            elif st in ("rejected", "approximate") and not str(fit.get("note") or c.get("note") or "").strip():
                errors.append(f"comparison {cid or i}/{view or '?'}: {st} fit needs a note")
        elif fit is not None:
            errors.append(f"comparison {cid or i}/{view or '?'}: fit must be an object")
        residuals = c.get("residuals")
        if residuals is not None and not (isinstance(residuals, str) and residuals.strip()) and not (isinstance(residuals, list) and residuals):
            errors.append(f"comparison {cid or i}/{view or '?'}: residuals empty")
    return {"ok": not errors, "errors": errors, "count": len(comps)}


def cmd_classify(args) -> int:
    scope = scope_dir(args.scope)
    doc = load_json(scope / "scope.json")
    if not isinstance(doc, dict):
        return emit(args, {"ok": False, "status": "fail", "command": "classify", "reason": "missing scope; run preview first"}, 1)
    start = time.perf_counter()
    scope.mkdir(parents=True, exist_ok=True)
    rows, meta = build_classification_template(doc, ROOT / "assets/world")
    template = scope / "classification-template.csv"
    with template.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=CLASS_COLUMNS, extrasaction="ignore")
        writer.writeheader()
        for r in rows:
            writer.writerow({k: r.get(k, "") for k in CLASS_COLUMNS})
    expected_ids = {r["lod2_id"] for r in rows}
    roadside_ids = {r["lod2_id"] for r in rows if r["roadside"] == "yes"}
    validation = None
    classes_path = Path(args.classes).resolve() if args.classes else None
    if classes_path:
        if not classes_path.is_file():
            return emit(args, {"ok": False, "status": "fail", "command": "classify", "reason": f"classes file not found {args.classes}"}, 1)
        validation = validate_classes_csv(classes_path, expected_ids, roadside_ids, require_all=bool(args.require_all))
        validation["path"] = rel_root(classes_path)
        validation["sha256"] = sha256_file(classes_path)
    refs_validation = None
    if args.references:
        ref_path = Path(args.references).resolve()
        ref_doc = load_json(ref_path)
        if ref_doc is None:
            return emit(args, {"ok": False, "status": "fail", "command": "classify", "reason": f"references file not readable {args.references}"}, 1)
        refs_validation = validate_references_doc(ref_doc, {"required": sorted(expected_ids) if args.require_all else []})
        refs_validation["path"] = rel_root(ref_path)
        refs_validation["sha256"] = sha256_file(ref_path)
    errors = []
    if validation and validation["errors"]:
        errors.extend(validation["errors"][:20])
    if refs_validation and not refs_validation["ok"]:
        errors.extend(refs_validation["errors"][:20])
    if errors:
        status = "fail"
    elif validation:
        status = "pass" if (validation["completeAll"] if args.require_all else validation["completeRoadside"]) else "not_checked"
    else:
        status = "not_checked"
    payload = {
        "schema": "map-expansion-classification/1",
        "command": "classify",
        "ok": status == "pass",
        "status": status,
        "createdUtc": now_utc(),
        "elapsedSeconds": round(time.perf_counter() - start, 3),
        "template": rel_root(template),
        "templateSha256": sha256_file(template),
        "scopeBuildings": len(rows),
        "meta": meta,
        "validation": validation,
        "referencesValidation": refs_validation,
        "errors": errors,
        "reason": ("invalid classification/reference rows" if errors else f"awaiting human classification of {len(roadside_ids) - (validation['filledRows'] if validation else 0)} roadside buildings" if status == "not_checked" else None),
        "humanInputs": ["scope confirmation", "landmark choices", "resolving unclear/missing sources", "aesthetic/architectural judgment"],
    }
    write_json(scope / "classification.json", payload)
    update_scope_stage(scope, "classify", {"status": status, "elapsedSeconds": payload["elapsedSeconds"], "artifacts": [rel_root(template), rel_root(scope / "classification.json")], "reason": payload["reason"]})
    return emit(args, payload, 0 if status == "pass" else 2 if status == "not_checked" else 1)


# ---------------------------------------------------------------------------
# Asset manifests and stage 4 build
# ---------------------------------------------------------------------------


def asset_manifest(world_root: Path) -> dict:
    files = {}
    if world_root.is_dir():
        for p in sorted(world_root.rglob("*")):
            if not p.is_file():
                continue
            rel = p.relative_to(world_root).as_posix()
            if rel.endswith((".md", ".gitattributes", ".gitkeep")):
                continue
            files[rel] = {"bytes": p.stat().st_size, "sha256": sha256_file(p)}
    digest = sha256_bytes(json.dumps(files, sort_keys=True, separators=(",", ":")).encode())
    return {"files": files, "count": len(files), "digest": digest}


def cmd_build(args) -> int:
    scope = scope_dir(args.scope)
    doc = load_json(scope / "scope.json")
    if not isinstance(doc, dict):
        return emit(args, {"ok": False, "status": "fail", "command": "build", "reason": "missing scope; run preview first"}, 1)
    start = time.perf_counter()
    canonical = canonical_bounds()
    proposed = {k: doc["proposed"][k] for k in ("chunkSize", "chunkIxMin", "chunkIxMax", "chunkIyMin", "chunkIyMax", "regionOriginUtm")}
    prev_bounds_sha = sha256_file(ROOT / "data/world-bounds.json")
    scope_applied = False
    if canonical != proposed:
        if not args.apply_scope:
            payload = {
                "schema": "map-expansion-build/1", "command": "build", "ok": False, "status": "fail",
                "reason": f"canonical bounds differ from saved scope; run preview+human confirmation then pass --apply-scope once to write data/world-bounds.json",
                "canonical": canonical, "proposed": proposed,
            }
            write_json(scope / "build.json", payload)
            return emit(args, payload, 1)
        if doc.get("status") not in ("proposed", "unchanged"):
            return emit(args, {"ok": False, "status": "fail", "command": "build", "reason": f"scope status {doc.get('status')} cannot be applied"}, 1)
        write_json(ROOT / "data/world-bounds.json", proposed)
        scope_applied = True
    snap_before = pinned_snapshot(include_local=False)
    world_root = ROOT / "assets/world"
    before_manifest = asset_manifest(world_root)
    repeat = max(1, int(args.repeat or 1))
    runs = []
    repeat_digests = []
    for i in range(repeat):
        log = scope / f"build-{i + 1}.log"
        r = run_command(f"world:build[{i + 1}]", ["node", "scripts/world/build-all.mjs"], cwd=ROOT, log=log)
        run_manifest = asset_manifest(world_root)
        repeat_digests.append(run_manifest["digest"])
        runs.append({"index": i + 1, "exitCode": r["exitCode"], "seconds": r["seconds"], "log": r["log"], "tail": tail(r["output"], 8), "assetDigest": run_manifest["digest"]})
        if r["exitCode"] != 0:
            break
    after_manifest = asset_manifest(world_root)
    snap_after = pinned_snapshot(include_local=False)
    changed = snapshot_diff(snap_before, snap_after)
    # fetch-osm may materialize/refresh the git-ignored local working copy from the verified
    # shared cache; that is allowed only if its bytes still match the pinned SOURCE digest.
    local_raw = ROOT / "data/osm/campus-raw.osm.xml"
    source_doc = load_json(ROOT / "data/osm/SOURCE.json", {})
    local_raw_ok = (not local_raw.is_file()) or (
        local_raw.stat().st_size == source_doc.get("rawXmlBytes")
        and sha256_file(local_raw).upper() == str(source_doc.get("rawXmlSha256", "")).upper()
    )
    if not local_raw_ok:
        changed.append("osm-raw:local does not match pinned SOURCE digest")
    repeat_ok = len(repeat_digests) == repeat and len(set(repeat_digests)) == 1
    deterministic = {
        "repeatRequested": repeat,
        "runs": len(runs),
        "assetDigest": after_manifest["digest"],
        "beforeDigest": before_manifest["digest"],
        "repeatDigests": repeat_digests,
        "byteIdentical": repeat_ok if repeat > 1 else None,
        "basis": "SHA-256 tree over every file under assets/world (excluding notices/.gitattributes) after each world:build run",
    }
    ok = all(r["exitCode"] == 0 for r in runs) and not changed and (repeat == 1 or repeat_ok)
    elapsed = round(time.perf_counter() - start, 3)
    payload = {
        "schema": "map-expansion-build/1",
        "command": "build",
        "ok": ok,
        "status": "pass" if ok else "fail",
        "createdUtc": now_utc(),
        "elapsedSeconds": elapsed,
        "scopeApplied": scope_applied,
        "boundsSha256": {"before": prev_bounds_sha, "after": sha256_file(ROOT / "data/world-bounds.json")},
        "runs": runs,
        "assetManifest": after_manifest,
        "deterministic": deterministic,
        "pinnedFilesChanged": changed,
        "log": runs[-1]["log"] if runs else None,
    }
    if not ok:
        write_json(scope / "build.json", payload)
        update_scope_stage(scope, "build", {"status": "fail", "elapsedSeconds": elapsed, "reason": f"build exit {runs[-1]['exitCode'] if runs else '?'}"})
        return emit(args, payload, 1)
    write_json(scope / "build.json", payload)
    update_scope_stage(scope, "build", {"status": "pass", "elapsedSeconds": elapsed, "artifacts": [rel_root(scope / "build.json")], "assetDigest": after_manifest["digest"]})
    if not args.no_check:
        check_payload, check_code = perform_check(scope, world_root, full=False, rebuild=False, tests=False, strict_normals=False)
        payload["postBuildCheck"] = {"verdict": check_payload["verdict"], "counts": check_payload["counts"], "exitCode": check_code, "path": rel_root(scope / "check.json"), "keyFailures": [c for c in check_payload["checks"] if c["status"] == "fail"][:8], "unavailableCount": len(check_payload.get("unavailableChecks", []))}
        if check_code != 0:
            payload["ok"] = check_code != 1
            payload["status"] = "fail" if check_code == 1 else "not_checked"
            payload["reason"] = "post-build check failed" if check_code == 1 else "post-build check is incomplete; run expand:check --full --rebuild or inspect unavailable checks"
            payload["checksExecuted"] = True
            write_json(scope / "build.json", payload)
            update_scope_stage(scope, "build", {"status": payload["status"], "exitCode": check_code, "elapsedSeconds": elapsed, "artifacts": [rel_root(scope / "build.json"), rel_root(scope / "check.json")], "reason": payload["reason"]})
            return emit(args, payload, check_code)
        write_json(scope / "build.json", payload)
    return emit(args, payload, 0)


# ---------------------------------------------------------------------------
# Stage 5: independent post-build check plus existing validators
# ---------------------------------------------------------------------------


def decode_heights_chunk_independent(raw: bytes, hp: dict, idx: int, width: int, height: int) -> tuple[bytes, np.ndarray]:
    encoding = hp.get("encoding")
    if encoding == "int16-le":
        stride = width * height * 2
        chunk_raw = raw[idx * stride : (idx + 1) * stride]
        return chunk_raw, np.frombuffer(chunk_raw, dtype="<i2").reshape(height, width)
    if encoding == "int16-le-gradient-zigzag-split":
        n = width * height
        total = n * int(hp["chunkCount"])
        if len(raw) != total * 2:
            raise ValueError(f"split heights length {len(raw)} != {total * 2}")
        planes = np.frombuffer(raw, dtype=np.uint8)
        lo = planes[idx * n : (idx + 1) * n].reshape(height, width).astype(np.int32)
        hi = planes[total + idx * n : total + (idx + 1) * n].reshape(height, width).astype(np.int32)
        zz = lo | (hi << 8)
        delta = (zz >> 1) ^ -(zz & 1)
        values = np.empty((height, width), dtype=np.int32)
        values[0] = np.cumsum(delta[0], dtype=np.int32) & 0xFFFF
        for r in range(1, height):
            prev = values[r - 1]
            inc = np.empty(width, dtype=np.int32)
            inc[0] = prev[0] + delta[r, 0]
            inc[1:] = (prev[1:] - prev[:-1]) + delta[r, 1:]
            values[r] = np.cumsum(inc, dtype=np.int32) & 0xFFFF
        signed = np.where(values >= 0x8000, values - 0x10000, values).astype("<i2")
        return signed.tobytes(), signed
    raise ValueError(f"unsupported heights encoding {encoding!r}")


def _seam_grid_height(heights: dict, ix: int, iy: int, col: int, row: int):
    grid = heights.get((ix, iy))
    if grid is None:
        return None
    h, w = grid.shape
    if 0 <= col < w and 0 <= row < h:
        return float(grid[row, col])
    if col < 0:
        dc, lc = -1, (w - 1) + col
    elif col >= w:
        dc, lc = 1, col - (w - 1)
    else:
        dc, lc = 0, col
    if row < 0:
        dr, lr = 1, (h - 1) + row
    elif row >= h:
        dr, lr = -1, row - (h - 1)
    else:
        dr, lr = 0, row
    other = heights.get((ix + dc, iy + dr))
    if other is None:
        return None
    oh, ow = other.shape
    if not (0 <= lc < ow and 0 <= lr < oh):
        return None
    return float(other[lr, lc])


def _seam_normal_at(heights: dict, ix: int, iy: int, col: int, row: int, spacing: float):
    """Production terrain.ts computeHeightfieldNormal with cross-tile seam derivatives."""
    grid = heights[(ix, iy)]
    h, w = grid.shape

    def sample(c, r):
        if 0 <= c < w and 0 <= r < h:
            return float(grid[r, c])
        return _seam_grid_height(heights, ix, iy, c, r)

    c_l = col - 1
    h_l = sample(c_l, row)
    if h_l is None:
        c_l = max(0, col - 1)
        h_l = float(grid[row, c_l])
    c_r = col + 1
    h_r = sample(c_r, row)
    if h_r is None:
        c_r = min(w - 1, col + 1)
        h_r = float(grid[row, c_r])
    r_u = row - 1
    h_u = sample(col, r_u)
    if h_u is None:
        r_u = max(0, row - 1)
        h_u = float(grid[r_u, col])
    r_d = row + 1
    h_d = sample(col, r_d)
    if h_d is None:
        r_d = min(h - 1, row + 1)
        h_d = float(grid[r_d, col])
    dhdx = (h_r - h_l) / ((c_r - c_l) * spacing)
    dhdz = (h_d - h_u) / ((r_d - r_u) * spacing)
    nx, ny, nz = -dhdx, 1.0, -dhdz
    ln = math.hypot(math.hypot(nx, ny), nz) or 1.0
    return nx / ln, ny / ln, nz / ln


def _seam_normal_diagnostic(heights: dict, spacing: float) -> dict:
    max_deg = 0.0
    over_01 = 0
    pairs = 0
    for (ix, iy), grid in heights.items():
        h, w = grid.shape
        if (ix + 1, iy) in heights:
            for r in range(h):
                n1 = _seam_normal_at(heights, ix, iy, w - 1, r, spacing)
                n2 = _seam_normal_at(heights, ix + 1, iy, 0, r, spacing)
                dot = n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]
                ang = math.degrees(math.acos(max(-1.0, min(1.0, dot))))
                pairs += 1
                over_01 += int(ang > 0.1)
                max_deg = max(max_deg, ang)
        if (ix, iy + 1) in heights:
            for c in range(w):
                n1 = _seam_normal_at(heights, ix, iy, c, 0, spacing)
                n2 = _seam_normal_at(heights, ix, iy + 1, c, h - 1, spacing)
                dot = n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]
                ang = math.degrees(math.acos(max(-1.0, min(1.0, dot))))
                pairs += 1
                over_01 += int(ang > 0.1)
                max_deg = max(max_deg, ang)
    return {"checkedPairs": pairs, "pairedVerticesOver0.1deg": over_01, "maxAngleDeg": round(max_deg, 6)}


def _osm_corridor_tree_hits(trees: list[tuple[float, float, float]]) -> dict:
    xml_path = resolve_osm_xml()
    nodes: dict[str, tuple[float, float]] = {}
    ways = []
    for _, elem in ET.iterparse(xml_path, events=("end",)):
        if elem.tag == "node":
            nid, lat, lon = elem.attrib.get("id"), elem.attrib.get("lat"), elem.attrib.get("lon")
            if nid and lat and lon:
                nodes[nid] = (float(lat), float(lon))
            elem.clear()
        elif elem.tag == "way":
            tags = {tg.attrib.get("k", ""): tg.attrib.get("v", "") for tg in elem.findall("tag")}
            if tags.get("highway") or tags.get("railway") in ("rail", "light_rail", "tram", "narrow_gauge", "subway", "monorail", "funicular"):
                ways.append(([nd.attrib.get("ref", "") for nd in elem.findall("nd")], tags))
            elem.clear()
    lane = 3.25
    defaults = {
        "motorway": 5.5, "motorway_link": 3.5, "trunk": 5.0, "trunk_link": 3.25, "primary": 4.5, "primary_link": 3.0,
        "secondary": 4.0, "secondary_link": 3.0, "tertiary": 3.5, "tertiary_link": 2.5, "unclassified": 3.0,
        "residential": 3.0, "living_street": 2.5, "service": 2.5, "road": 3.0, "busway": 3.0, "track": 2.0,
        "path": 1.5, "footway": 1.25, "cycleway": 1.5, "pedestrian": 2.0, "steps": 1.0, "construction": 3.0, "platform": 2.0,
    }
    def leading(v):
        if not v:
            return None
        m = re.match(r"^(\d+(?:\.\d+)?)", v.strip())
        return float(m.group(1)) if m and float(m.group(1)) > 0 else None
    cell = 128.0
    grid: dict[tuple[int, int], list[tuple[float, float, float, float, float, str]]] = {}
    for refs, tags in ways:
        coords = [nodes[r] for r in refs if r in nodes]
        if len(coords) < 2:
            continue
        east, north = lonlat_to_utm([c[1] for c in coords], [c[0] for c in coords])
        xs = np.asarray(east, dtype=float) - E0
        zs = N0 - np.asarray(north, dtype=float)
        kind = "highway" if tags.get("highway") else "railway"
        if tags.get("highway"):
            width = leading(tags.get("width"))
            lanes = leading(tags.get("lanes"))
            half = width / 2 if width is not None else (lanes * lane / 2 if lanes is not None else defaults.get(tags.get("highway", ""), 2.5))
            clearance = 0.0
        else:
            width = leading(tags.get("width"))
            half = max(2.5, width / 2) if width is not None else 2.5
            clearance = 0.0  # overlap check uses track half width + trunk radius; center clearance is a build exclusion
        for i in range(1, len(xs)):
            ax, az, bx, bz = float(xs[i - 1]), float(zs[i - 1]), float(xs[i]), float(zs[i])
            x0, x1 = sorted((ax, bx))
            z0, z1 = sorted((az, bz))
            reach = half + clearance + 0.7
            for gx in range(int((x0 - reach) // cell), int((x1 + reach) // cell) + 1):
                for gz in range(int((z0 - reach) // cell), int((z1 + reach) // cell) + 1):
                    grid.setdefault((gx, gz), []).append((ax, az, bx, bz, half + clearance, kind))
    rail_hits = []
    highway_hits = []
    for x, z, radius in trees:
        for ax, az, bx, bz, half, kind in grid.get((int(x // cell), int(z // cell)), []):
            dx, dz = bx - ax, bz - az
            l2 = dx * dx + dz * dz
            t = max(0.0, min(1.0, ((x - ax) * dx + (z - az) * dz) / l2)) if l2 > 1e-12 else 0.0
            dist = math.hypot(x - (ax + t * dx), z - (az + t * dz))
            if dist <= half + radius:
                (rail_hits if kind == "railway" else highway_hits).append(f"({x:.1f},{z:.1f}) d={dist:.2f} half={half:.2f}")
                break
    return {"railway": rail_hits, "highway": highway_hits}


def _tree_hits_roads_json(trees: list[tuple[float, float, float]], roads: dict) -> list[str]:
    segs = []
    for r in roads.get("roads", []):
        hw = float(r.get("halfWidth", 0))
        pts = r.get("points", [])
        for a, b in zip(pts, pts[1:]):
            segs.append((float(a[0]), float(a[1]), float(b[0]), float(b[1]), hw))
    cell = 128.0
    grid: dict[tuple[int, int], list] = {}
    for ax, az, bx, bz, hw in segs:
        x0, x1 = sorted((ax, bx)); z0, z1 = sorted((az, bz))
        reach = hw + 0.7
        for gx in range(int((x0 - reach) // cell), int((x1 + reach) // cell) + 1):
            for gz in range(int((z0 - reach) // cell), int((z1 + reach) // cell) + 1):
                grid.setdefault((gx, gz), []).append((ax, az, bx, bz, hw))
    hits = []
    for x, z, radius in trees:
        for ax, az, bx, bz, hw in grid.get((int(x // cell), int(z // cell)), []):
            dx, dz = bx - ax, bz - az; l2 = dx * dx + dz * dz
            t = max(0.0, min(1.0, ((x - ax) * dx + (z - az) * dz) / l2)) if l2 > 1e-12 else 0.0
            dist = math.hypot(x - (ax + t * dx), z - (az + t * dz))
            if dist <= hw + radius:
                hits.append(f"({x:.1f},{z:.1f}) d={dist:.2f} half={hw:.2f}")
                break
    return hits


def _outer_barrier_checks(rect: dict, colliders: dict, roads: dict, n_tiles: int, tile_size: int) -> list[tuple[str, bool, str]]:
    checks = []
    per = colliders.get("perimeter", {})
    expected_edges = {
        tuple(sorted(((rect["minX"], rect["minZ"]), (rect["maxX"], rect["minZ"])))),
        tuple(sorted(((rect["maxX"], rect["minZ"]), (rect["maxX"], rect["maxZ"])))),
        tuple(sorted(((rect["minX"], rect["maxZ"]), (rect["maxX"], rect["maxZ"])))),
        tuple(sorted(((rect["minX"], rect["maxZ"]), (rect["minX"], rect["minZ"])))),
    }
    actual_edges = set()
    for e in per.get("edges", []):
        if len(e) == 4:
            actual_edges.add(tuple(sorted(((e[0], e[1]), (e[2], e[3])))))
    checks.append(("perimeter_edges", actual_edges == expected_edges and per.get("chunkSize") == tile_size, f"perimeter rectangle {len(actual_edges)}/4 edges match scope bounds, chunkSize={per.get('chunkSize')}"))
    checks.append(("perimeter_tiles", len(per.get("tiles", [])) == n_tiles, f"perimeter tiles {len(per.get('tiles', []))} vs {n_tiles}"))
    # guard rails: continuous within bounds and span full side minus 1 m at each end
    rails = roads.get("guardRails", [])
    rail_errors = []
    if not rails:
        rail_errors.append("no outer boundary guard rail span found")
    for ri, rail in enumerate(rails):
        pts = rail.get("points", [])
        if len(pts) < 2:
            rail_errors.append(f"rail {ri}: fewer than 2 points")
            continue
        xs = [float(p[0]) for p in pts]; zs = [float(p[1]) for p in pts]
        if min(xs) < rect["minX"] - 1e-6 or max(xs) > rect["maxX"] + 1e-6 or min(zs) < rect["minZ"] - 1e-6 or max(zs) > rect["maxZ"] + 1e-6:
            rail_errors.append(f"rail {ri}: points outside bounds")
        if max(xs) - min(xs) < 0.1:
            side_ok = abs(xs[0] - rect["minX"]) <= 3.0 or abs(xs[0] - rect["maxX"]) <= 3.0
            # Chain straight/segmented polyline coverage; long spans are normal, only uncovered gaps matter.
            intervals = sorted((min(zs[i - 1], zs[i]), max(zs[i - 1], zs[i])) for i in range(1, len(pts)))
            covered = intervals[0][0] <= rect["minZ"] + 1.01 if intervals else False
            reach = intervals[0][1] if intervals else float("-inf")
            for a, b in intervals[1:]:
                if a > reach + 0.5:
                    covered = False
                reach = max(reach, b)
            span_ok = covered and reach >= rect["maxZ"] - 1.01
            if not side_ok:
                rail_errors.append(f"rail {ri}: vertical rail x={xs[0]:.2f} not within 3 m of a boundary")
            if not span_ok:
                rail_errors.append(f"rail {ri}: z span {min(zs):.2f}..{max(zs):.2f} has gaps or does not cover side minus 1 m")
        elif max(zs) - min(zs) < 0.1:
            side_ok = abs(zs[0] - rect["minZ"]) <= 3.0 or abs(zs[0] - rect["maxZ"]) <= 3.0
            intervals = sorted((min(xs[i - 1], xs[i]), max(xs[i - 1], xs[i])) for i in range(1, len(pts)))
            covered = intervals[0][0] <= rect["minX"] + 1.01 if intervals else False
            reach = intervals[0][1] if intervals else float("-inf")
            for a, b in intervals[1:]:
                if a > reach + 0.5:
                    covered = False
                reach = max(reach, b)
            span_ok = covered and reach >= rect["maxX"] - 1.01
            if not side_ok:
                rail_errors.append(f"rail {ri}: horizontal rail z={zs[0]:.2f} not within 3 m of a boundary")
            if not span_ok:
                rail_errors.append(f"rail {ri}: x span {min(xs):.2f}..{max(xs):.2f} has gaps or does not cover side minus 1 m")
        else:
            rail_errors.append(f"rail {ri}: diagonal rail is not an outer boundary rail")
    # Separate rail polylines on the same side must jointly cover the side with gaps <= 0.5 m.
    checks.append(("guard_rail_continuity", not rail_errors, f"{len(rails)} guard rail span(s); " + ("continuous on outer boundary" if not rail_errors else "; ".join(rail_errors[:4]))))
    # edge barriers: every clipped road point on the boundary has an outward barrier within 6 m along the edge.
    # PR14's two interior tunnel-portal closures (kind "unmodeled-tunnel", non-axis normals) are
    # validated by the steep-road gate and must be present here too.
    barriers = roads.get("edgeBarriers", [])
    portal = [b for b in barriers if b.get("kind") == "unmodeled-tunnel"]
    edge_barriers = [b for b in barriers if b.get("kind") != "unmodeled-tunnel"]
    steep_meta = load_json(ROOT / "scripts/world/steep-ground.json", {})
    expected_portals = len(steep_meta.get("closures", [])) if isinstance(steep_meta, dict) else 0
    normals = {(-1, 0): "W", (1, 0): "E", (0, -1): "N", (0, 1): "S"}
    barrier_errors = []
    if len(portal) != expected_portals:
        barrier_errors.append(f"tunnel portal closures {len(portal)} != pinned {expected_portals}")
    for bi, b in enumerate(edge_barriers):
        nx, nz = int(round(b.get("nx", 0))), int(round(b.get("nz", 0)))
        if (nx, nz) not in normals:
            barrier_errors.append(f"barrier {bi}: non-axis normal")
            continue
        bx, bz = float(b["x"]), float(b["z"])
        if not (rect["minX"] - 1e-6 <= bx <= rect["maxX"] + 1e-6 and rect["minZ"] - 1e-6 <= bz <= rect["maxZ"] + 1e-6):
            barrier_errors.append(f"barrier {bi}: outside bounds")
            continue
        if nx == -1: offset = bx - rect["minX"]
        elif nx == 1: offset = rect["maxX"] - bx
        elif nz == -1: offset = bz - rect["minZ"]
        else: offset = rect["maxZ"] - bz
        if not (0.2 <= offset <= 6.0):
            barrier_errors.append(f"barrier {bi}: inset {offset:.2f} m outside 0.2..6 m")
    crossings = []
    for rd in roads.get("roads", []):
        for p in rd.get("points", []):
            x, z = float(p[0]), float(p[1])
            if abs(x - rect["minX"]) < 0.01: crossings.append(("W", -1, 0, z, rd.get("name")))
            elif abs(x - rect["maxX"]) < 0.01: crossings.append(("E", 1, 0, z, rd.get("name")))
            elif abs(z - rect["minZ"]) < 0.01: crossings.append(("N", 0, -1, x, rd.get("name")))
            elif abs(z - rect["maxZ"]) < 0.01: crossings.append(("S", 0, 1, x, rd.get("name")))
    missing_crossings = []
    for side, nx, nz, coord, name in crossings:
        ok = any(int(round(b.get("nx", 0))) == nx and int(round(b.get("nz", 0))) == nz and abs((float(b["x"]) if nz != 0 else float(b["z"])) - coord) <= 6.0 for b in edge_barriers)
        if not ok:
            missing_crossings.append(f"{side} {name or 'road'} at {coord:.1f}")
    if missing_crossings:
        barrier_errors.append(f"{len(missing_crossings)} boundary road endpoints lack an edge barrier: {missing_crossings[:4]}")
    checks.append(("edge_barrier_continuity", not barrier_errors, f"{len(edge_barriers)} edge barriers, {len(portal)} tunnel portal closures, {len(crossings)} boundary road crossings; " + ("all covered" if not barrier_errors else "; ".join(barrier_errors[:4]))))
    return checks


def _names_check() -> tuple[bool, str]:
    src = (ROOT / "src/explore/districts.ts").read_text(encoding="utf-8")
    zones = re.findall(r"id:\s*'([^']+)'[^}]*?title:\s*'([^']*)'[^}]*?subtitle:\s*'([^']*)'", src, flags=re.S)
    hits = []
    for zid, title, subtitle in zones:
        for field, text in (("title", title), ("subtitle", subtitle)):
            for name in REAL_NAMES:
                if name.lower() in text.lower():
                    hits.append(f"{zid}.{field}:{name}")
    hits_sorted = sorted(hits)
    ok = hits_sorted == sorted(OLD_NAME_HITS)
    titles = {z[0]: z[1] for z in zones}
    if titles.get("greenteam") != "RENNDREAM & GREENDREAM" or titles.get("fkfs") != "FKFZ":
        ok = False
    return ok, f"forbidden real-name hits: {hits_sorted}; expected only historical old hits {sorted(OLD_NAME_HITS)} and RENNDREAM/FKFZ east titles"


def _limits_check() -> tuple[bool, str]:
    budget_src = (ROOT / "tests/e2e/budgets.spec.ts").read_text(encoding="utf-8")
    parsed = {}
    for profile in ("desktop", "mobile"):
        m = re.search(rf"{profile}:\s*\{{([^}}]+)\}}", budget_src)
        if not m:
            return False, f"cannot find {profile} LIMITS block"
        vals = {}
        for k, v in re.findall(r"(\w+):\s*([0-9][0-9_]*)", m.group(1)):
            vals[k] = int(v.replace("_", ""))
        parsed[profile] = vals
    # LIMITS uses numeric MiB; convert to expected shape (integers equal floats).
    if parsed != EXPECTED_BUDGET_LIMITS:
        return False, f"budget limits changed: {parsed} vs {EXPECTED_BUDGET_LIMITS}"
    val_src = (ROOT / "scripts/world/validate-campus.py").read_text(encoding="utf-8")
    caps = {}
    for name in EXPECTED_CAMPUS_CAPS:
        m = re.search(rf"^{name}\s*=\s*([0-9_ *]+)$", val_src, flags=re.M)
        if not m:
            return False, f"cannot find validate-campus cap {name}"
        caps[name] = int(eval(m.group(1), {"__builtins__": {}}, {}))
    if caps != EXPECTED_CAMPUS_CAPS:
        return False, f"validator caps changed: {caps} vs {EXPECTED_CAMPUS_CAPS}"
    return True, f"budget LIMITS unchanged ({EXPECTED_BUDGET_LIMITS}); campus caps unchanged ({EXPECTED_CAMPUS_CAPS})"


def _static_transfer_budget(world_root: Path) -> tuple[bool, str, dict]:
    total = 0
    count = 0
    for p in sorted(world_root.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(world_root).as_posix()
        if rel.endswith((".md", ".txt", ".gitattributes", ".gitkeep")):
            continue
        total += len(gzip.compress(p.read_bytes(), compresslevel=9, mtime=0))
        count += 1
    limit = min(EXPECTED_BUDGET_LIMITS["desktop"]["tourMiB"], EXPECTED_BUDGET_LIMITS["mobile"]["tourMiB"])
    ok = total <= limit * 1024 * 1024
    return ok, f"static gzip-9 sum of {count} served world assets = {total / 1048576:.2f} MiB <= strictest tour limit {limit} MiB (conservative proxy; browser byte/FPS budgets are separate evidence)", {"bytes": total, "files": count, "limitMiB": limit, "basis": "sum of gzip-9 compressed world files under assets/world excluding notices/readme"}


def _is_finite_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _validate_browser_budget_payload(data, profile: str, build_digest: str | None) -> list[str]:
    """Require a complete, build-bound browser budget payload; empty/partial evidence is rejected."""
    errors: list[str] = []
    lim = EXPECTED_BUDGET_LIMITS[profile]
    if not isinstance(data, dict) or not data:
        return ["budget evidence must be a non-empty JSON object"]
    if data.get("profile") is not None and data.get("profile") != profile:
        errors.append(f"profile {data.get('profile')!r} != {profile!r}")
    for key in ("playableMiB", "tourMiB", "playableS"):
        value = data.get(key)
        if not _is_finite_number(value):
            errors.append(f"missing or invalid numeric {key}")
        elif value < 0:
            errors.append(f"{key} {value} is negative")
        elif value > lim[key]:
            errors.append(f"{key} {value} > {lim[key]}")
    spots = data.get("spots")
    if not isinstance(spots, dict) or not spots:
        errors.append("missing non-empty spots object")
    else:
        for name, spot in spots.items():
            if not isinstance(spot, dict):
                errors.append(f"spot {name} is not an object")
                continue
            for key, limit_key in (("drawCalls", "drawCalls"), ("triangles", "triangles"), ("textureMiB", "textureMiB")):
                value = spot.get(key)
                if not _is_finite_number(value):
                    errors.append(f"spot {name} missing or invalid numeric {key}")
                elif value < 0:
                    errors.append(f"spot {name} {key} is negative")
                elif value > lim[limit_key]:
                    errors.append(f"spot {name} {key} {value} > {lim[limit_key]}")
    digest = data.get("assetDigest")
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        errors.append("missing or invalid assetDigest (64-hex sha256 required)")
    elif build_digest and digest != build_digest:
        errors.append("evidence assetDigest does not match current build")
    return errors


def _external_evidence(scope: Path, proposed: dict, build_digest: str | None) -> dict:
    items = []
    ev_dir = scope / "evidence"
    for profile in ("desktop", "mobile"):
        p = ev_dir / f"budgets-{profile}.json"
        lim = EXPECTED_BUDGET_LIMITS[profile]
        if p.is_file():
            try:
                data = load_json(p)
                errors = _validate_browser_budget_payload(data, profile, build_digest)
                items.append({
                    "name": f"browser_budget_{profile}",
                    "status": "pass" if not errors else "fail",
                    "detail": (
                        f"verified browser budget payload: playableMiB={data['playableMiB']}, tourMiB={data['tourMiB']}, playableS={data['playableS']}, spots={len(data['spots'])}, assetDigest={data['assetDigest'][:12]}...; limits unchanged"
                        if not errors else "budget evidence rejected: " + "; ".join(errors[:6])
                    ),
                    "artifact": rel_root(p),
                })
            except Exception as error:  # noqa: BLE001
                items.append({"name": f"browser_budget_{profile}", "status": "fail", "detail": f"unreadable evidence: {error}", "artifact": rel_root(p)})
        else:
            items.append({
                "name": f"browser_budget_{profile}", "status": "not_checked",
                "detail": f"no scope evidence/budgets-{profile}.json; browser draw-call/triangle/transfer/start budgets require hardware/browser run; run existing entrypoint npx playwright test tests/e2e/budgets.spec.ts --project=chrome --grep B-SPOT and store the result under evidence/",
                "command": "npx playwright test tests/e2e/budgets.spec.ts --project=chrome --grep B-SPOT",
            })
    for name, detail, command in [
        ("gpu_frame_time", "60 s frame-time thresholds (p50/p95/p99/max) require real GPU and display guard",
         "npx playwright test tests/e2e/budgets.spec.ts --project=chrome --grep 'frame time over a 60 s drive' (run through the local heavy-run wrapper)"),
        ("visual_quality", "screenshots/visual likeness must be viewed at full size by a human; not automated",
         "npx playwright test tests/e2e/desktop.spec.ts --project=chrome --grep pictures"),
        ("human_scope_and_review", "scope confirmation, landmark choices, source interpretation, aesthetic judgment and non-author independent review remain human gates",
         "record approvals in scope.json / review branch"),
    ]:
        items.append({"name": name, "status": "not_checked", "detail": detail, "command": command})
    return {"items": items}


def perform_check(scope: Path, world_root: Path, *, full: bool = False, rebuild: bool = False, tests: bool = False, strict_normals: bool = False, do_full_ci: bool = False) -> tuple[dict, int]:
    start = time.perf_counter()
    doc = load_json(scope / "scope.json")
    checks: list[dict] = []
    external_notes: list[dict] = []
    def add(name: str, ok: bool | None, detail: str, *, status: str | None = None, command: str | None = None):
        st = status if status is not None else ("pass" if ok else "fail")
        rec = {"name": name, "status": st, "detail": detail}
        if command:
            rec["command"] = command
        checks.append(rec)

    if not isinstance(doc, dict):
        return {"schema": SCHEMA_CHECK, "command": "check", "ok": False, "verdict": "FAIL", "counts": {"pass": 0, "fail": 1, "not_checked": 0}, "checks": [{"name": "scope", "status": "fail", "detail": "missing scope.json; run preview first"}]}, 1

    scope.mkdir(parents=True, exist_ok=True)
    proposed = {k: doc["proposed"][k] for k in ("chunkSize", "chunkIxMin", "chunkIxMax", "chunkIyMin", "chunkIyMax", "regionOriginUtm")}
    rect = world_rect(proposed)
    expected_tiles = tile_ids(proposed)
    expected_set = set(expected_tiles)
    # --- scope conformance ---
    canonical = canonical_bounds()
    canon_norm, canon_err = normalize_bounds(canonical, canonical)
    bounds_match = canon_norm == proposed
    add("scope_bounds", bounds_match, "data/world-bounds.json matches saved preview/proposed bounds" if bounds_match else f"canonical bounds {canonical} != saved scope {proposed}")
    campus = world_root / "campus"
    manifest_path = campus / "manifest.json"
    manifest = load_json(manifest_path)
    actual_tiles = [c.get("id") for c in (manifest or {}).get("chunks", [])] if isinstance(manifest, dict) else []
    tile_cover_ok = isinstance(manifest, dict) and len(actual_tiles) == len(expected_tiles) and set(actual_tiles) == expected_set and actual_tiles == expected_tiles
    missing_tiles = sorted(expected_set - set(actual_tiles))
    extra_tiles = sorted(set(actual_tiles) - expected_set)
    add("scope_tile_coverage", tile_cover_ok, f"manifest has {len(actual_tiles)} tiles vs scope {len(expected_tiles)}; missing={missing_tiles[:8]} extra={extra_tiles[:8]}")
    # heights pack & chunks independent verification
    heights_ok = True
    heights_detail = ""
    decoded_heights: dict[tuple[int, int], np.ndarray] = {}
    seam_stats = {}
    if isinstance(manifest, dict) and manifest.get("chunks"):
        try:
            hp = manifest["heightsPack"]
            raw = (campus / hp["file"]).read_bytes()
            pack_ok = len(raw) == hp.get("bytes") and sha256_bytes(raw) == hp.get("sha256")
            order_ok = hp.get("chunkOrder") == [c["id"] for c in manifest["chunks"]]
            chunk_stride = hp["gridWidth"] * hp["gridHeight"] * 2
            layout_ok = len(raw) == len(manifest["chunks"]) * chunk_stride and hp.get("chunkCount") == len(manifest["chunks"])
            if not pack_ok:
                heights_ok = False
                heights_detail = f"heights.bin pack length/SHA mismatch (bytes {len(raw)} vs {hp.get('bytes')}, sha {sha256_bytes(raw)[:12]} vs {str(hp.get('sha256'))[:12]})"
            if not order_ok or not layout_ok:
                heights_ok = False
                heights_detail += f" order_ok={order_ok} layout_ok={layout_ok}"
            chunk_errors = []
            for idx, c in enumerate(manifest["chunks"]):
                t = c["terrain"]
                offset_ok = t.get("file") == hp["file"] and t.get("byteOffset") == idx * chunk_stride
                raw_slice, arr = decode_heights_chunk_independent(raw, hp, idx, t["width"], t["height"])
                slice_ok = len(raw_slice) == t["bytes"] and sha256_bytes(raw_slice) == t["sha256"]
                grid = arr.astype(np.float64) * t["scale"] + t["offset"]
                mm_ok = abs(float(grid.min()) - t["minY"]) < 0.006 and abs(float(grid.max()) - t["maxY"]) < 0.006
                if not (offset_ok and slice_ok and mm_ok):
                    chunk_errors.append(f"{c['id']} offset={offset_ok} sliceSha={slice_ok} minmax={mm_ok}")
                decoded_heights[(c["ix"], c["iy"])] = grid
            if chunk_errors:
                heights_ok = False
                heights_detail += " chunk errors: " + "; ".join(chunk_errors[:4])
            if heights_ok:
                heights_detail = f"heights.bin {len(raw)} B verified SHA, layout, {len(decoded_heights)} decoded chunk slices, SHA and min/max"
        except Exception as error:  # noqa: BLE001
            heights_ok = False
            heights_detail = f"heights verification failed: {error}"
        # seam height diffs and normals
        if decoded_heights and isinstance(manifest, dict):
            seam_fails = []
            seam_count = 0
            max_diff = 0.0
            spacing = manifest["chunks"][0]["terrain"]["spacing"]
            for (ix, iy), grid in decoded_heights.items():
                if (ix + 1, iy) in decoded_heights:
                    seam_count += 1
                    d = float(np.abs(grid[:, -1] - decoded_heights[(ix + 1, iy)][:, 0]).max())
                    max_diff = max(max_diff, d)
                    if d > 0.011:
                        seam_fails.append(f"east c_{ix}_{iy} diff={d:.4f}")
                if (ix, iy + 1) in decoded_heights:
                    seam_count += 1
                    d = float(np.abs(grid[0, :] - decoded_heights[(ix, iy + 1)][-1, :]).max())
                    max_diff = max(max_diff, d)
                    if d > 0.011:
                        seam_fails.append(f"north c_{ix}_{iy} diff={d:.4f}")
            cols = proposed["chunkIxMax"] - proposed["chunkIxMin"] + 1
            rows = proposed["chunkIyMax"] - proposed["chunkIyMin"] + 1
            expected_seams = (cols - 1) * rows + cols * (rows - 1)
            seam_ok = seam_count == expected_seams and not seam_fails
            seam_stats = {"checked": seam_count, "expected": expected_seams, "maxDiffM": round(max_diff, 5), "fails": seam_fails[:5]}
            add("seam_height_geometry", seam_ok, f"{seam_count}/{expected_seams} internal seams, max height diff {max_diff:.5f} m (limit 0.011 m)" + (f"; {seam_fails[:4]}" if seam_fails else ""))
            normal_stats = _seam_normal_diagnostic(decoded_heights, spacing)
            normal_ok = normal_stats["maxAngleDeg"] <= 0.1 and normal_stats["pairedVerticesOver0.1deg"] == 0
            if normal_ok:
                add("seam_normals", True, f"coincident terrain mesh normals agree over {normal_stats['checkedPairs']} paired seam vertices with continuous cross-tile derivatives (max {normal_stats['maxAngleDeg']} deg)")
            else:
                add("seam_normals", False, f"{normal_stats['pairedVerticesOver0.1deg']}/{normal_stats['checkedPairs']} paired seam vertices differ >0.1 deg, max {normal_stats['maxAngleDeg']} deg (limit 0.1 deg)")
    else:
        add("scope_tile_coverage", False, "manifest missing or chunks empty")
        heights_ok = False
        heights_detail = "manifest missing; cannot verify heights"
    add("heights_integrity", heights_ok, heights_detail or "heights not checked")
    # per-chunk files and manifests
    file_errors = []
    if isinstance(manifest, dict):
        expected_dirs = expected_set
        chunks_root = campus / "chunks"
        if chunks_root.is_dir():
            actual_dirs = {p.name for p in chunks_root.iterdir() if p.is_dir()}
            if actual_dirs != expected_dirs:
                file_errors.append(f"chunk directories differ: missing={sorted(expected_dirs - actual_dirs)[:5]} extra={sorted(actual_dirs - expected_dirs)[:5]}")
        for c in manifest.get("chunks", []):
            cid = c.get("id")
            if c.get("ix") is not None:
                if c["id"] != tile_id(c["ix"], c["iy"]):
                    file_errors.append(f"{cid}: id/ix mismatch")
                if c.get("originUtm") != [c["ix"] * proposed["chunkSize"], (c["iy"] + 1) * proposed["chunkSize"]]:
                    file_errors.append(f"{cid}: originUtm mismatch")
                exp_wp = [c["ix"] * proposed["chunkSize"] - E0, 0, N0 - (c["iy"] + 1) * proposed["chunkSize"]]
                if c.get("worldPosition") != exp_wp:
                    file_errors.append(f"{cid}: worldPosition {c.get('worldPosition')} != {exp_wp}")
            assets = [*c.get("ortho", []), c.get("roofTexture"), c.get("buildings")]
            for a in assets:
                if not isinstance(a, dict) or not a.get("file"):
                    file_errors.append(f"{cid}: invalid asset entry")
                    continue
                p = campus / a["file"]
                if not p.is_file():
                    file_errors.append(f"{cid}: missing {a['file']}")
                    continue
                if p.stat().st_size != a.get("bytes") or sha256_file(p) != a.get("sha256"):
                    file_errors.append(f"{cid}: checksum/size mismatch {a['file']}")
            for o in c.get("ortho", []):
                if o.get("size") != round(proposed["chunkSize"] / o.get("metresPerPixel", 1)) and o.get("width") is not None:
                    pass
    add("tile_files_and_manifests", isinstance(manifest, dict) and not file_errors, f"chunk directories/files/checksums checked for {len(expected_tiles)} tiles" if isinstance(manifest, dict) and not file_errors else ("; ".join(file_errors[:6]) if file_errors else "manifest missing"))
    # roads / terrain
    roads = load_json(world_root / "roads.json", {})
    road_errors = []
    road_pts = 0
    if not isinstance(roads, dict) or not isinstance(roads.get("roads"), list):
        road_errors.append("roads.json missing or invalid")
    else:
        source = load_json(ROOT / "data/osm/SOURCE.json", {})
        if str(roads.get("sourceSha256", "")).upper() != str(source.get("rawXmlSha256", "")).upper():
            road_errors.append("roads sourceSha256 differs from SOURCE.json")
        for rd in roads.get("roads", []):
            for p in rd.get("points", []):
                road_pts += 1
                x, z = float(p[0]), float(p[1])
                if not (rect["minX"] - 0.01 <= x <= rect["maxX"] + 0.01 and rect["minZ"] - 0.01 <= z <= rect["maxZ"] + 0.01):
                    road_errors.append(f"road {rd.get('name')} point ({x:.1f},{z:.1f}) outside terrain scope")
                    break
                cols = proposed["chunkIxMax"] - proposed["chunkIxMin"] + 1
                rows = proposed["chunkIyMax"] - proposed["chunkIyMin"] + 1
                col = min(cols - 1, max(0, math.floor((x - rect["minX"]) / proposed["chunkSize"])))
                row = min(rows - 1, max(0, math.floor((z - rect["minZ"]) / proposed["chunkSize"])))
                if not (proposed["chunkIxMin"] + col <= proposed["chunkIxMax"] and proposed["chunkIyMin"] + row <= proposed["chunkIyMax"]):
                    road_errors.append(f"road point ({x:.1f},{z:.1f}) has no terrain tile")
                    break
            if len(road_errors) > 5:
                break
    add("roads_terrain", not road_errors, f"{len(roads.get('roads', [])) if isinstance(roads, dict) else 0} roads, {road_pts} points inside scope terrain tiles" if not road_errors else "; ".join(road_errors[:5]))
    # trees vs rail/highways and roads.json
    veg = load_json(world_root / "vegetation.json", {})
    trees = []
    if isinstance(veg, dict):
        for ci, treelist in veg.get("chunks", {}).items():
            for t in treelist:
                trees.append((float(t[0]), float(t[1]), float(t[2]) / 100.0))
    tree_errors = []
    tree_stats = {}
    if not trees:
        tree_errors.append("vegetation.json has no trees")
    else:
        try:
            corridors = _osm_corridor_tree_hits(trees)
            tree_stats["railwayHits"] = len(corridors["railway"])
            tree_stats["highwayHits"] = len(corridors["highway"])
            if corridors["railway"]:
                tree_errors.append(f"{len(corridors['railway'])} trees on rail corridor: {corridors['railway'][:3]}")
            if corridors["highway"]:
                tree_errors.append(f"{len(corridors['highway'])} trees on OSM carriageways: {corridors['highway'][:3]}")
        except Exception as error:  # noqa: BLE001
            tree_errors.append(f"OSM tree/rail check unavailable: {error}")
        r_hits = _tree_hits_roads_json(trees, roads if isinstance(roads, dict) else {})
        tree_stats["roadsJsonHits"] = len(r_hits)
        if r_hits:
            tree_errors.append(f"{len(r_hits)} trees on roads.json carriageways: {r_hits[:3]}")
    add("tree_rail_overlap", not tree_errors, f"{len(trees)} trees: {tree_stats.get('railwayHits', '?')} railway hits, {tree_stats.get('highwayHits', '?')} OSM highway hits, {tree_stats.get('roadsJsonHits', '?')} roads.json hits" if not tree_errors else "; ".join(tree_errors[:4]))
    # outer barrier continuity
    colliders = load_json(world_root / "colliders.json", {})
    if isinstance(colliders, dict) and isinstance(roads, dict):
        per_checks = _outer_barrier_checks(rect, colliders, roads, len(expected_tiles), proposed["chunkSize"])
        for name, ok, detail in per_checks:
            add(name, ok, detail)
    else:
        add("perimeter_edges", False, "colliders.json or roads.json missing")
    # names and limits
    names_ok, names_detail = _names_check()
    add("name_rules", names_ok, names_detail)
    limits_ok, limits_detail = _limits_check()
    add("existing_limits_intact", limits_ok, limits_detail)
    budget_ok, budget_detail, budget_stats = _static_transfer_budget(world_root)
    add("static_transfer_budget", budget_ok, budget_detail)
    # Existing validator commands.
    validate_cmd = [sys.executable, "-I", "-X", "utf8", str(ROOT / "scripts/world/validate-campus.py")]
    if world_root.resolve() != (ROOT / "assets/world").resolve():
        validate_cmd += ["--campus", str(campus), "--world-dir", str(world_root)]
    cache_dgm = cache_dir() / "extracted" / "dgm1"
    against_source = cache_dgm.is_dir() and any(p.is_file() for p in cache_dgm.rglob("*.xyz"))
    if against_source:
        validate_cmd.append("--against-source")
    if rebuild:
        validate_cmd.append("--rebuild")
    v = run_command("validate-campus", validate_cmd, cwd=ROOT, log=scope / "check-validate-campus.log")
    v_detail = tail(v["output"], 4)
    if v["exitCode"] == 0 and "0 failed" not in v["output"]:
        pass
    add("existing_validate_campus", v["exitCode"] == 0, f"exit {v['exitCode']} in {v['seconds']} s; {'with --against-source' if against_source else 'WITHOUT --against-source (cache unavailable -> not_checked source accuracy)'}; {v_detail}", command=" ".join(validate_cmd))
    if not against_source:
        add("existing_validate_against_source", None, "cached LGL DGM1 tiles unavailable; source-height accuracy check not run", status="not_checked")
    cm_cmd = ["node", str(ROOT / "scripts/check-manifest.mjs"), str(manifest_path)]
    cm = run_command("check-manifest", cm_cmd, cwd=ROOT, log=scope / "check-manifest.log")
    add("existing_check_manifest", cm["exitCode"] == 0, f"exit {cm['exitCode']}; {tail(cm['output'], 2)}", command=" ".join(cm_cmd))
    # Licenses only when dist was built from the exact current world assets.
    dist_manifest = ROOT / "dist/world/campus/manifest.json"
    dist_matches = dist_manifest.is_file() and manifest_path.is_file() and sha256_file(dist_manifest) == sha256_file(manifest_path) and world_root.resolve() == (ROOT / "assets/world").resolve()
    if full or do_full_ci:
        steep_out = scope / "check-steep-roads"
        st_cmd = ["node", str(ROOT / "scripts/world/check-steep-roads.mjs"), "--check", "--out", str(steep_out)]
        st = run_command("check-steep-roads", st_cmd, cwd=ROOT, log=scope / "check-steep-roads.log")
        st_report = load_json(steep_out.with_suffix(".json"), {})
        add("existing_steep_roads", st["exitCode"] == 0 and st_report.get("acceptanceStatus") == "pass", f"exit {st['exitCode']} in {st['seconds']} s; acceptance={st_report.get('acceptanceStatus')} newPlaces={len(st_report.get('newPlaces', []))} violatingCenterLength={st_report.get('violatingCenterLength')} violatingLength={st_report.get('violatingLength')}", command=" ".join(st_cmd))
        rg_out = scope / "check-road-ground"
        rg_cmd = ["node", str(ROOT / "scripts/world/check-road-ground.mjs"), "--check", "--out", str(rg_out)]
        rg = run_command("check-road-ground", rg_cmd, cwd=ROOT, log=scope / "check-road-ground.log")
        add("existing_road_ground", rg["exitCode"] == 0, f"exit {rg['exitCode']} in {rg['seconds']} s; {tail(rg['output'], 2)}", command=" ".join(rg_cmd))
        rbc_out = scope / "check-road-bed-contacts"
        rbc_cmd = [sys.executable, "-I", "-X", "utf8", str(ROOT / "scripts/world/check-road-bed-contacts.py"), "--out", str(rbc_out)]
        rbc = run_command("check-road-bed-contacts", rbc_cmd, cwd=ROOT, log=scope / "check-road-bed-contacts.log")
        add("existing_road_bed_contacts", rbc["exitCode"] == 0, f"exit {rbc['exitCode']} in {rbc['seconds']} s; {tail(rbc['output'], 3)}", command=" ".join(rbc_cmd))
        try:
            osm_for_grade = str(resolve_osm_xml())
            rgs_cmd = ["node", str(ROOT / "scripts/world/road-grade-sources.mjs"), "--check", "--osm", osm_for_grade]
            rgs = run_command("road-grade-sources", rgs_cmd, cwd=ROOT, log=scope / "check-road-grade-sources.log")
            add("existing_road_grade_sources", rgs["exitCode"] == 0, f"exit {rgs['exitCode']} in {rgs['seconds']} s; {tail(rgs['output'], 2)}", command=" ".join(rgs_cmd))
        except Exception as error:  # noqa: BLE001
            add("existing_road_grade_sources", None, f"pinned OSM XML unavailable: {error}", status="not_checked")
        rbt_cmd = ["node", "--test", "scripts/world/road-bed-gate.test.mjs", "scripts/world/road-ground-bound.test.mjs", "scripts/world/road-footprint.test.mjs"]
        rbt = run_command("road-bed-tests", rbt_cmd, cwd=ROOT, log=scope / "check-road-bed-tests.log")
        add("existing_road_bed_tests", rbt["exitCode"] == 0, f"exit {rbt['exitCode']} in {rbt['seconds']} s; {tail(rbt['output'], 3)}", command=" ".join(rbt_cmd))
        ar_cmd = ["node", str(ROOT / "scripts/world/check-road-arrival.mjs"), "--out", str(scope / "check-road-arrival.json")]
        ar = run_command("road-arrival", ar_cmd, cwd=ROOT, log=scope / "check-road-arrival.log")
        add("existing_road_arrival", ar["exitCode"] == 0, f"exit {ar['exitCode']} in {ar['seconds']} s; {tail(ar['output'], 2)}", command=" ".join(ar_cmd))
        ci = run_command("ci-build", ["node", "scripts/ci/run.mjs", "build"], cwd=ROOT, env={"CI_REUSE_DEPS": "1"}, log=scope / "check-ci-build.log")
        add("existing_ci_build", ci["exitCode"] == 0, f"CI_REUSE_DEPS=1 node scripts/ci/run.mjs build exit {ci['exitCode']} in {ci['seconds']} s; {tail(ci['output'], 3)}", command="CI_REUSE_DEPS=1 node scripts/ci/run.mjs build")
        vd = run_command("verify-dist", ["node", str(ROOT / "scripts/world-placement/verify-dist.mjs")], cwd=ROOT, log=scope / "check-verify-dist.log")
        add("existing_verify_dist", vd["exitCode"] == 0, f"exit {vd['exitCode']} in {vd['seconds']} s; {tail(vd['output'], 2)}", command="node scripts/world-placement/verify-dist.mjs")
        dist_manifest = ROOT / "dist/world/campus/manifest.json"
        dist_matches = dist_manifest.is_file() and manifest_path.is_file() and sha256_file(dist_manifest) == sha256_file(manifest_path) and world_root.resolve() == (ROOT / "assets/world").resolve()
    if dist_matches:
        lic = run_command("check-world-licenses", ["node", "scripts/check-world-licenses.mjs"], cwd=ROOT, log=scope / "check-licenses.log")
        add("existing_check_world_licenses", lic["exitCode"] == 0, f"exit {lic['exitCode']}; {tail(lic['output'], 2)}", command="node scripts/check-world-licenses.mjs")
    else:
        add("existing_check_world_licenses", None, "dist/ is missing or stale for this world manifest; run npm run build (or EXISTING CI entrypoint CI_REUSE_DEPS=1 node scripts/ci/run.mjs build)", status="not_checked", command="CI_REUSE_DEPS=1 node scripts/ci/run.mjs build")
    if tests or full:
        test_files = [
            "tests/unit/districtNames.test.ts",
            "tests/world/heightsPackIntegrity.test.ts",
            "tests/world/colliders.test.ts",
            "tests/world/heightSampler.test.ts",
            "tests/world/seamNormals.test.ts",
            "tests/scenery/vegetation.test.ts",
            "tests/integration/mapEast.test.ts",
        ]
        existing = [f for f in test_files if (ROOT / f).is_file()]
        vt_cmd = ["node", "node_modules/vitest/vitest.mjs", "run", "--maxWorkers=2", "--minWorkers=1", *existing]
        vt = run_command("vitest-focused", vt_cmd, cwd=ROOT, log=scope / "check-vitest-focused.log")
        add("existing_focused_vitest", vt["exitCode"] == 0, f"exit {vt['exitCode']} in {vt['seconds']} s over {len(existing)} files; {tail(vt['output'], 4)}", command=" ".join(vt_cmd))
        if full:
            full_vt_cmd = ["node", "node_modules/vitest/vitest.mjs", "run", "--maxWorkers=2", "--minWorkers=1"]
            fvt = run_command("vitest-full", full_vt_cmd, cwd=ROOT, log=scope / "check-vitest-full.log")
            add("existing_full_vitest", fvt["exitCode"] == 0, f"exit {fvt['exitCode']} in {fvt['seconds']} s; {tail(fvt['output'], 5)}", command=" ".join(full_vt_cmd))
    else:
        add("existing_focused_vitest", None, "not requested; run with --tests or --full to execute existing focused Vitest files", status="not_checked")
    if rebuild:
        add("determinism_rebuild", v["exitCode"] == 0, "validate-campus --rebuild compares rebuilt campus/derived assets byte-for-byte (see existing_validate_campus log)")
    else:
        add("determinism_rebuild", None, "not requested; run check with --rebuild or --full to compare deterministic rebuild byte-for-byte", status="not_checked")
    # external evidence and hardware/human items
    build_doc = load_json(scope / "build.json", {})
    build_digest = build_doc.get("assetManifest", {}).get("digest") if isinstance(build_doc, dict) else None
    external = _external_evidence(scope, proposed, build_digest)
    external["items"] = external_notes + external["items"]
    budget_fails = [x for x in external["items"] if x.get("name", "").startswith("browser_budget_") and x.get("status") == "fail"]
    if budget_fails:
        add("browser_budget_evidence", False, "; ".join(f"{x['name']}: {x['detail']}" for x in budget_fails)[:600])
    deferred = json.loads(json.dumps(doc.get("approvals", {})))
    for key, val in deferred.items():
        external["items"].append({"name": f"human_{key}", "status": val.get("status"), "detail": val.get("note")})
    fails = [c for c in checks if c["status"] == "fail"]
    missing_required = [c for c in checks if c["status"] == "not_checked"]
    verdict = "FAIL" if fails else "INCOMPLETE" if missing_required else "PASS"
    counts = {k: sum(1 for c in checks if c["status"] == k) for k in ("pass", "fail", "not_checked")}
    code = 1 if fails else 2 if missing_required else 0
    payload = {
        "schema": SCHEMA_CHECK,
        "command": "check",
        "ok": code == 0,
        "verdict": verdict,
        "exitCode": code,
        "createdUtc": now_utc(),
        "elapsedSeconds": round(time.perf_counter() - start, 3),
        "scope": {"path": rel_root(scope / "scope.json"), "name": doc.get("name"), "status": doc.get("status"), "proposed": proposed, "addedTileIds": doc.get("addedTileIds", []), "removedTileIds": doc.get("removedTileIds", []), "expectedTileCount": len(expected_tiles), "actualTileCount": len(actual_tiles)},
        "worldRoot": str(world_root),
        "counts": counts,
        "checks": checks,
        "seams": seam_stats,
        "budgetStatic": budget_stats,
        "externalEvidence": external["items"],
        "unavailableChecks": [{"name": x["name"], "reason": x.get("detail")} for x in external["items"] if x.get("status") == "not_checked"],
        "exitStatusesPreserved": "child validator exit codes are recorded; 1 fail, 2 incomplete/not checked, 0 pass",
    }
    write_json(scope / "check.json", payload)
    update_scope_stage(scope, "check", {"status": "pass" if code == 0 else "fail" if code == 1 else "not_checked", "exitCode": code, "verdict": verdict, "elapsedSeconds": payload["elapsedSeconds"], "artifacts": [rel_root(scope / "check.json")], "counts": counts})
    return payload, code


def cmd_check(args) -> int:
    scope = scope_dir(args.scope)
    world_root = world_root_from(args)
    payload, code = perform_check(scope, world_root, full=bool(args.full), rebuild=bool(args.rebuild), tests=bool(args.tests), strict_normals=bool(args.strict_normals))
    print(json.dumps({"ok": payload.get("ok"), "verdict": payload.get("verdict"), "exitCode": code, "counts": payload.get("counts"), "scope": rel_root(scope / "scope.json"), "unavailable": len(payload.get("unavailableChecks", []))}, ensure_ascii=False))
    return code


def cmd_external_evidence(args) -> int:
    """Validate optional browser-budget evidence files under <scope>/evidence without running a browser."""
    scope = scope_dir(args.scope)
    doc = load_json(scope / "scope.json")
    if not isinstance(doc, dict):
        print(json.dumps({"ok": False, "status": "fail", "reason": "missing scope; run preview first"}, ensure_ascii=False))
        return 1
    scope.mkdir(parents=True, exist_ok=True)
    build_doc = load_json(scope / "build.json", {})
    build_digest = build_doc.get("assetManifest", {}).get("digest") if isinstance(build_doc, dict) else None
    external = _external_evidence(scope, doc.get("proposed", {}), build_digest)
    browser = [x for x in external["items"] if x.get("name", "").startswith("browser_budget_")]
    fails = [x for x in browser if x.get("status") == "fail"]
    missing = [x for x in browser if x.get("status") != "pass"]
    if fails:
        status, code = "fail", 1
    elif missing:
        status, code = "not_checked", 2
    else:
        status, code = "pass", 0
    payload = {
        "schema": "map-expansion-external-evidence/1",
        "command": "external-evidence",
        "ok": code == 0,
        "status": status,
        "exitCode": code,
        "createdUtc": now_utc(),
        "buildDigest": build_digest,
        "browserBudget": browser,
        "items": external["items"],
        "counts": {k: sum(1 for x in browser if x.get("status") == k) for k in ("pass", "fail", "not_checked")},
    }
    write_json(scope / "external-evidence.json", payload)
    print(json.dumps({"ok": payload["ok"], "status": status, "exitCode": code, "counts": payload["counts"], "browserBudget": [{"name": x["name"], "status": x["status"], "detail": x["detail"][:160]} for x in browser]}, ensure_ascii=False))
    return code


# ---------------------------------------------------------------------------
# Stage 6: comparison / report evidence and human approval checks
# ---------------------------------------------------------------------------


def _targets_for_compare(scope_doc: dict, classes_path: Path | None) -> dict:
    added = set(scope_doc.get("addedTileIds", []))
    if not added:
        return {"required": [], "sides": {}, "basis": "unchanged scope: no newly added tiles/models require new individual comparison evidence"}
    required: set[str] = set()
    sides: dict[str, list[str]] = {}
    # Hand-authored replacement models whose chunk is in added tiles.
    bdoc = load_json(ROOT / "assets/world/buildings/buildings.json", {})
    for b in (bdoc.get("buildings") if isinstance(bdoc, dict) else []) or []:
        chunk = str(b.get("chunk") or "")
        if chunk in added:
            required.add(str(b.get("id")))
    if classes_path and classes_path.is_file():
        with classes_path.open(encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                if str(r.get("tile") or "") in added and str(r.get("class") or "").strip() == "A":
                    required.add(str(r.get("lod2_id")))
    return {"required": sorted(required), "sides": sides, "basis": "class A / hand-authored models in added tiles require individual comparison coverage; other added buildings are automatic LoD2-only"}


def cmd_compare(args) -> int:
    scope = scope_dir(args.scope)
    doc = load_json(scope / "scope.json")
    if not isinstance(doc, dict):
        return emit(args, {"ok": False, "status": "fail", "command": "compare", "reason": "missing scope; run preview first"}, 1)
    start = time.perf_counter()
    scope.mkdir(parents=True, exist_ok=True)
    classes_path = Path(args.classes).resolve() if args.classes else None
    targets = _targets_for_compare(doc, classes_path)
    if not args.references:
        write_json(scope / "references-template.json", {
            "instructions": "Each reference: id, buildingId, url or local_file+sha256 (outside Git unless output/), evidence_kind in " + ", ".join(sorted(EVIDENCE_KINDS)) + ", status seen|confirmed|estimated|not found, proves, date YYYY[-MM[-DD]]|unknown, scale 1:N or no scale/unverified, orientation, license/access; never mix LoD2/notes/GPU as photo alignment.",
            "references": [],
        })
    if not args.comparisons:
        write_json(scope / "comparisons-template.json", {
            "instructions": "Each comparison: buildingId, view/side, photo/model/blend artifact paths, fit {status accepted|rejected|approximate|qualitative, rmsPx<=12, maxPx<=20, eyeClearanceM 0.8..3 for accepted, note for rejected/approximate}, residuals, source date/scale references.",
            "comparisons": [],
        })
    ref_result = None
    comp_result = None
    errors = []
    if args.references:
        rp = Path(args.references).resolve()
        rd = load_json(rp)
        if rd is None:
            errors.append(f"references file not readable: {args.references}")
        else:
            ref_result = validate_references_doc(rd, targets)
            ref_result["path"] = rel_root(rp)
            ref_result["sha256"] = sha256_file(rp)
            if not ref_result["ok"]:
                errors.extend(ref_result["errors"][:20])
    if args.comparisons:
        cp = Path(args.comparisons).resolve()
        cd = load_json(cp)
        if cd is None:
            errors.append(f"comparisons file not readable: {args.comparisons}")
        else:
            comp_result = validate_comparisons_doc(cd, targets)
            comp_result["path"] = rel_root(cp)
            comp_result["sha256"] = sha256_file(cp)
            if not comp_result["ok"]:
                errors.extend(comp_result["errors"][:20])
    if errors:
        status = "fail"
    elif (
        args.references
        and args.comparisons
        and ref_result
        and comp_result
        and ref_result.get("ok")
        and comp_result.get("ok")
        and ref_result.get("count", 0) > 0
        and comp_result.get("count", 0) > 0
    ):
        status = "pass"
    else:
        status = "not_checked"
    elapsed = round(time.perf_counter() - start, 3)
    payload = {
        "schema": "map-expansion-compare/1",
        "command": "compare",
        "ok": status == "pass",
        "status": status,
        "createdUtc": now_utc(),
        "elapsedSeconds": elapsed,
        "targets": targets,
        "referencesValidation": ref_result,
        "comparisonsValidation": comp_result,
        "errors": errors,
        "templates": [rel_root(scope / "references-template.json"), rel_root(scope / "comparisons-template.json")],
        "reason": "provide --references and --comparisons (human-curated provenance and comparison evidence)" if status == "not_checked" and not errors else "; ".join(errors[:5]) if errors else None,
        "humanGates": {
            "independentApproval": "required before merge: reviewer != author, exact commit reviewed, source dates/scales/fits/residuals/unknowns and unchanged limits checked",
            "hardwareEvidence": "GPU/frame-time/browser budgets and full-size visual inspection remain separate evidence (see check externalEvidence)",
        },
    }
    write_json(scope / "compare.json", payload)
    update_scope_stage(scope, "compare", {"status": status, "elapsedSeconds": elapsed, "artifacts": [rel_root(scope / "compare.json"), rel_root(scope / "references-template.json"), rel_root(scope / "comparisons-template.json")], "reason": payload["reason"]})
    return emit(args, payload, 0 if status == "pass" else 2 if status == "not_checked" else 1)


# ---------------------------------------------------------------------------
# Full workflow and report
# ---------------------------------------------------------------------------


def write_report(scope: Path, pipeline_payload: dict) -> Path:
    lines = [
        f"# Map expansion pipeline report: {pipeline_payload.get('scopeName') or scope.name}",
        "",
        f"- Scope: `{rel_root(scope / 'scope.json')}`",
        f"- Verdict: **{pipeline_payload.get('verdict')}** (exit {pipeline_payload.get('exitCode')})",
        f"- Elapsed: {pipeline_payload.get('elapsedSeconds')} s",
        "",
        "## Stages",
        "",
        "| Stage | Status | Exit | Elapsed s | Artifacts |",
        "| --- | --- | --- | --- | --- |",
    ]
    for st in pipeline_payload.get("stages", []):
        arts = ", ".join(f"`{a}`" for a in st.get("artifacts", [])[:4])
        lines.append(f"| {st['stage']} | {st['status']} | {st['exitCode']} | {st['elapsedSeconds']} | {arts} |")
    lines += ["", "## Not checked / human / hardware", ""]
    for item in pipeline_payload.get("notChecked", []):
        lines.append(f"- `{item.get('name')}`: {item.get('detail') or item.get('reason')}")
    if not pipeline_payload.get("notChecked"):
        lines.append("- none")
    lines += ["", "## Artifacts", ""]
    for p in pipeline_payload.get("artifacts", []):
        lines.append(f"- `{p}`")
    report = scope / "report.md"
    report.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    return report


def cmd_pipeline(args) -> int:
    scope = scope_dir(args.scope)
    start = time.perf_counter()
    stages = []
    all_args = {
        "scope": args.scope, "bounds": args.bounds, "current": args.current, "name": args.name, "force": args.force,
        "chunk_ix_min": args.chunk_ix_min, "chunk_ix_max": args.chunk_ix_max, "chunk_iy_min": args.chunk_iy_min, "chunk_iy_max": args.chunk_iy_max,
        "batch": args.batch, "photo_tool": args.photo_tool, "photo_data": args.photo_data, "photo_python": args.photo_python,
        "classes": args.classes, "references": args.references, "comparisons": args.comparisons,
        "apply_scope": args.apply_scope, "repeat": args.repeat, "no_check": False,
        "world_root": getattr(args, "world_root", None), "full": args.full, "rebuild": args.rebuild, "tests": args.tests, "strict_normals": args.strict_normals,
        "require_all": False, "collect": False,
    }
    def ns(**over):
        d = dict(all_args)
        d.update(over)
        return argparse.Namespace(**d)
    def captured(func, ns_obj, stage: str, artifact: str):
        t0 = time.perf_counter()
        if not hasattr(ns_obj, "command"):
            ns_obj.command = stage
        code = func(ns_obj)
        elapsed = round(time.perf_counter() - t0, 3)
        doc = load_json(scope / artifact, {})
        st = {"stage": stage, "exitCode": code, "elapsedSeconds": elapsed, "status": doc.get("status") if isinstance(doc, dict) and doc.get("status") else ("pass" if code == 0 else "fail" if code == 1 else "not_checked"), "artifacts": [rel_root(scope / artifact)], "detail": doc.get("reason") if isinstance(doc, dict) else None}
        if stage == "check" and isinstance(doc, dict):
            st["status"] = "pass" if code == 0 else "fail" if code == 1 else "not_checked"
            st["verdict"] = doc.get("verdict")
            st["counts"] = doc.get("counts")
        if stage == "build" and isinstance(doc, dict):
            for k in ("postBuildCheck", "assetManifest", "runs"):
                if k in doc and k in ("postBuildCheck",):
                    st["postBuildCheck"] = doc[k]
        if stage == "photos" and isinstance(doc, dict):
            st["counts"] = doc.get("counts")
            st["humanPending"] = doc.get("humanPending")
        if isinstance(doc, dict) and isinstance(doc.get("elapsedSeconds"), (int, float)):
            st["stageElapsedSeconds"] = doc.get("elapsedSeconds")
        stages.append(st)
        update_scope_stage(scope, stage, st)
        return code, st
    # Stage 1 scope preview
    code, _ = captured(cmd_preview, ns(force=args.force or False), "preview", "preview.json")
    if code != 0:
        pass
    else:
        code, _ = captured(cmd_inputs, ns(collect=args.collect), "inputs", "inputs.json")
        if code != 1:
            code, _ = captured(cmd_photos, ns(), "photos", "photos.json")
            if code == 1:
                # Photos failure still proceeds? Fail stage is recorded; continue classify/build/check.
                pass
            code, _ = captured(cmd_classify, ns(), "classify", "classification.json")
            if not args.skip_build:
                code, st = captured(cmd_build, ns(no_check=True), "build", "build.json")
            code, _ = captured(cmd_check, ns(full=args.full, rebuild=args.rebuild, tests=args.tests, strict_normals=args.strict_normals), "check", "check.json")
            code, _ = captured(cmd_compare, ns(), "compare", "compare.json")
    check_doc = load_json(scope / "check.json", {})
    not_checked = []
    for st in stages:
        if st["status"] == "not_checked":
            not_checked.append({"name": st["stage"], "detail": st.get("detail") or "not checked"})
    if isinstance(check_doc, dict):
        for item in check_doc.get("unavailableChecks", []):
            not_checked.append({"name": f"check:{item.get('name')}", "detail": item.get("reason")})
    any_fail = any(s["exitCode"] == 1 for s in stages)
    any_incomplete = any(s["status"] == "not_checked" or s["exitCode"] == 2 for s in stages)
    verdict = "FAIL" if any_fail else "INCOMPLETE" if any_incomplete or not_checked else "PASS"
    exit_code = 1 if any_fail else 2 if any_incomplete or not_checked else 0
    artifacts = [rel_root(scope / "scope.json"), rel_root(scope / "report.md")]
    for p in ("preview-map.png", "preview-map.svg", "preview.json", "inputs.json", "photos.json", "classification.json", "classification-template.csv", "build.json", "check.json", "compare.json"):
        if (scope / p).exists():
            artifacts.append(rel_root(scope / p))
    payload = {
        "schema": "map-expansion-pipeline/1",
        "command": "pipeline",
        "ok": exit_code == 0,
        "verdict": verdict,
        "exitCode": exit_code,
        "createdUtc": now_utc(),
        "elapsedSeconds": round(time.perf_counter() - start, 3),
        "scopeName": args.name or scope.name,
        "stages": stages,
        "notChecked": not_checked,
        "artifacts": artifacts,
    }
    report = write_report(scope, payload)
    payload["artifacts"][1] = rel_root(report)
    write_json(scope / "pipeline.json", payload)
    print(json.dumps({"ok": payload["ok"], "verdict": verdict, "exitCode": exit_code, "elapsedSeconds": payload["elapsedSeconds"], "stages": [{"stage": s["stage"], "status": s["status"], "exitCode": s["exitCode"], "elapsedSeconds": s["elapsedSeconds"]} for s in stages], "report": rel_root(report)}, ensure_ascii=False))
    return exit_code


# ---------------------------------------------------------------------------
# Repeatable disposable-copy regression selftest (never edits assets/world)
# ---------------------------------------------------------------------------


def _rail_world_points() -> list[tuple[float, float]]:
    xml_path = resolve_osm_xml()
    nodes = {}
    pts = []
    for _, elem in ET.iterparse(xml_path, events=("end",)):
        if elem.tag == "node":
            nid, lat, lon = elem.attrib.get("id"), elem.attrib.get("lat"), elem.attrib.get("lon")
            if nid and lat and lon:
                nodes[nid] = (float(lat), float(lon))
            elem.clear()
        elif elem.tag == "way":
            tags = {tg.attrib.get("k", ""): tg.attrib.get("v", "") for tg in elem.findall("tag")}
            if tags.get("railway") in ("rail", "light_rail", "tram", "narrow_gauge", "subway", "monorail", "funicular"):
                coords = [nodes[nd.attrib.get("ref", "")] for nd in elem.findall("nd") if nd.attrib.get("ref", "") in nodes]
                if len(coords) >= 2:
                    east, north = lonlat_to_utm([c[1] for c in coords], [c[0] for c in coords])
                    for e, n in zip(east, north):
                        pts.append((float(e) - E0, float(N0 - n)))
            elem.clear()
    return pts


def cmd_selftest(args) -> int:
    """Mutate disposable copies of assets/world and prove the top-level check catches each fault."""
    start = time.perf_counter()
    scope = scope_dir(args.scope)
    scope_file = scope / "scope.json"
    if not scope_file.is_file():
        old_path = scope.parent / "selftest-old56.json"
        write_json(old_path, {"chunkSize": CHUNK_SIZE, "chunkIxMin": 2026, "chunkIxMax": 2032, "chunkIyMin": 21593, "chunkIyMax": 21600, "regionOriginUtm": [E0, N0]})
        subprocess.run([sys.executable, "-I", "-X", "utf8", str(Path(__file__).resolve()), "preview", "--scope", str(scope), "--current", str(old_path), "--bounds", str(ROOT / "data/world-bounds.json"), "--name", "selftest"], cwd=str(ROOT), check=True, capture_output=True, text=True)
    doc = load_json(scope_file)
    proposed = {k: doc["proposed"][k] for k in ("chunkSize", "chunkIxMin", "chunkIxMax", "chunkIyMin", "chunkIyMax", "regionOriginUtm")}
    rect = world_rect(proposed)
    src_world = ROOT / "assets/world"
    # Snapshot original inputs (asset tree + pinned source snapshot).
    orig_assets = asset_manifest(src_world)
    orig_pinned = pinned_snapshot()
    work = Path(tempfile.mkdtemp(prefix="map-expansion-selftest-", dir=str(ROOT / "output" / "map-expansion")))
    cases_report = []
    try:
        # Load production encoder for the re-hashed height case.
        spec = importlib.util.spec_from_file_location("build_campus_mod", str(ROOT / "scripts/world/build-campus.py"))
        bc = importlib.util.module_from_spec(spec)
        assert spec and spec.loader
        spec.loader.exec_module(bc)
        manifest = load_json(src_world / "campus/manifest.json")
        hp = manifest["heightsPack"]
        orig_raw_heights = (src_world / "campus/heights.bin").read_bytes()
        grids = []
        for idx, c in enumerate(manifest["chunks"]):
            t = c["terrain"]
            _, arr = decode_heights_chunk_independent(orig_raw_heights, hp, idx, t["width"], t["height"])
            grids.append(arr.astype(np.int16).copy())
        # Precompute a rail point inside a chunk that has trees.
        veg_orig = load_json(src_world / "vegetation.json", {})
        rail_pts = _rail_world_points()
        rail_target = None
        for cid, trees in veg_orig.get("chunks", {}).items():
            if not trees:
                continue
            m = re.match(r"c_(-?\d+)_(-?\d+)$", cid)
            ix, iy = int(m.group(1)), int(m.group(2))
            x0 = ix * proposed["chunkSize"] - E0
            x1 = x0 + proposed["chunkSize"]
            z0 = N0 - (iy + 1) * proposed["chunkSize"]
            z1 = z0 + proposed["chunkSize"]
            rp = next((p for p in rail_pts if x0 + 1 <= p[0] <= x1 - 1 and z0 + 1 <= p[1] <= z1 - 1), None)
            if rp:
                rail_target = (cid, rp)
                break
        assert rail_target is not None, "no tree chunk with rail point found"
        cases = []

        def prep(name: str):
            dst = work / name / "world"
            shutil.copytree(src_world, dst)
            return dst

        # 1. old extent: drop the added east column from manifest + chunk directories.
        def mutate_old_extent(w: Path):
            m = load_json(w / "campus/manifest.json")
            m["chunks"] = [c for c in m["chunks"] if c["ix"] <= 2032]
            m["heightsPack"]["chunkCount"] = len(m["chunks"])
            m["heightsPack"]["chunkOrder"] = [c["id"] for c in m["chunks"]]
            write_json(w / "campus/manifest.json", m)
            for cid in [f"c_2033_{iy}" for iy in range(21593, 21601)]:
                shutil.rmtree(w / "campus/chunks" / cid, ignore_errors=True)
        cases.append(("old_extent", "manifest/assets trimmed to the old 56-tile extent (no c_2033 column)", mutate_old_extent))

        # 2. missing tile: one chunk's buildings.json removed while manifest still lists it.
        def mutate_missing_tile(w: Path):
            (w / "campus/chunks/c_2033_21599/buildings.json").unlink()
        cases.append(("missing_tile", "c_2033_21599/buildings.json removed", mutate_missing_tile))

        # 3. same-size corrupted height pack (one flipped byte, manifest untouched).
        def mutate_height_flip(w: Path):
            p = w / "campus/heights.bin"
            raw = bytearray(p.read_bytes())
            raw[len(raw) // 2 + 17] ^= 0x01
            p.write_bytes(bytes(raw))
        cases.append(("height_same_size_flip", "one byte flipped in heights.bin, byte length unchanged, manifest untouched", mutate_height_flip))

        # 4. same-size stale/mutated height that re-hashes manifest: only source DGM1 comparison catches it.
        def mutate_height_rehashed(w: Path):
            local_grids = [g.copy() for g in grids]
            # change one interior vertex by +1 int16 step (0.01 m), not on seam/min/max
            idx = 0
            g = local_grids[idx]
            r, c = 50, 50
            old_v = int(g[r, c])
            g[r, c] = np.int16(old_v + 1)
            blob = bc.encode_heights_blob([x.astype("<i2") for x in local_grids])
            (w / "campus/heights.bin").write_bytes(blob)
            m = load_json(w / "campus/manifest.json")
            cid = m["chunks"][idx]["id"]
            raw_slice = local_grids[idx].astype("<i2").tobytes()
            m["chunks"][idx]["terrain"]["sha256"] = sha256_bytes(raw_slice)
            m["heightsPack"]["sha256"] = sha256_bytes(blob)
            m["heightsPack"]["bytes"] = len(blob)
            write_compact_json(w / "campus/manifest.json", m)
        cases.append(("height_rehashed_stale", "interior terrain vertex changed +0.01 m; heights.bin size/bytes, pack SHA, slice SHA, min/max updated -> hash-only checks pass, --against-source must fail", mutate_height_rehashed))

        # 4b. seam normal regression: one tile seam vertex differs by 0.01 m (within the 0.011 m
        # height seam limit) with recomputed hashes; cross-tile normals must report >0.1 deg.
        def mutate_seam_normals(w: Path):
            local_grids = [g.copy() for g in grids]
            m = load_json(w / "campus/manifest.json")
            coords = {(c["ix"], c["iy"]): i for i, c in enumerate(m["chunks"])}
            idx = next(i for i, c in enumerate(m["chunks"]) if (c["ix"] + 1, c["iy"]) in coords)
            local_grids[idx][50, -1] = np.int16(int(local_grids[idx][50, -1]) + 1)
            blob = bc.encode_heights_blob([x.astype("<i2") for x in local_grids])
            (w / "campus/heights.bin").write_bytes(blob)
            t = m["chunks"][idx]["terrain"]
            raw_slice = local_grids[idx].astype("<i2").tobytes()
            t["sha256"] = sha256_bytes(raw_slice)
            values = local_grids[idx].astype(np.float64) * t["scale"] + t["offset"]
            t["minY"] = round(float(values.min()), 2)
            t["maxY"] = round(float(values.max()), 2)
            m["heightsPack"]["sha256"] = sha256_bytes(blob)
            m["heightsPack"]["bytes"] = len(blob)
            write_compact_json(w / "campus/manifest.json", m)
        cases.append(("broken_seam_normals", "one internal seam vertex differs by 0.01 m (within the 0.011 m height limit), pack/chunk hashes and min/max updated -> seam_normals must fail", mutate_seam_normals))

        # 5. road regression: extend a boundary road endpoint outside the terrain/scope.
        def mutate_road(w: Path):
            r = load_json(w / "roads.json")
            for rd in r["roads"]:
                pts = rd.get("points", [])
                for p in pts:
                    if abs(p[0] - rect["maxX"]) < 0.01:
                        p[0] = rect["maxX"] + 60.0
                        write_compact_json(w / "roads.json", r)
                        return
                # fallback: any boundary point, extended outward along its edge normal
                for p in pts:
                    if abs(p[1] - rect["minZ"]) < 0.01:
                        p[1] = rect["minZ"] - 60.0
                        write_compact_json(w / "roads.json", r)
                        return
            raise PipelineError("no boundary road point found to mutate")
        cases.append(("road_outside_terrain", "a road endpoint on the east boundary moved 60 m outside the terrain/scope", mutate_road))

        # 6. tree/rail overlap regression: move a tree onto a rail point in its own chunk.
        def mutate_tree(w: Path):
            v = load_json(w / "vegetation.json")
            cid, rp = rail_target
            v["chunks"][cid][0][0] = rp[0]
            v["chunks"][cid][0][1] = rp[1]
            write_compact_json(w / "vegetation.json", v)
        cases.append(("tree_on_rail", f"tree in {rail_target[0]} moved onto rail point ({rail_target[1][0]:.1f},{rail_target[1][1]:.1f})", mutate_tree))

        # 7. edge regression: remove the visible outer guard rail.
        def mutate_edge(w: Path):
            r = load_json(w / "roads.json")
            r["guardRails"] = []
            write_compact_json(w / "roads.json", r)
        cases.append(("missing_outer_guardrail", "roads.json guardRails emptied (visible east border rail missing)", mutate_edge))

        for name, description, mutate in cases:
            w = prep(name)
            mutate(w)
            cmd = [sys.executable, "-I", "-X", "utf8", str(Path(__file__).resolve()), "check", "--scope", str(scope), "--world-root", str(w)]
            t0 = time.perf_counter()
            r = run_command(f"selftest-{name}", cmd, cwd=ROOT)
            elapsed = round(time.perf_counter() - t0, 3)
            chk = load_json(scope / "check.json", {}) if (scope / "check.json").is_file() else {}
            # keep a per-case copy of the report because the next case overwrites scope/check.json
            case_dir = work / name
            if (scope / "check.json").is_file():
                shutil.copy2(scope / "check.json", case_dir / "check.json")
            fails = [{"name": c["name"], "detail": c["detail"][:500]} for c in chk.get("checks", []) if c.get("status") == "fail"]
            existing = {c["name"]: {"status": c["status"], "detail": c["detail"][:300]} for c in chk.get("checks", []) if c.get("name", "").startswith("existing_")}
            cases_report.append({
                "case": name,
                "description": description,
                "command": "node scripts/map-expansion/cli.mjs check --scope " + rel_root(scope) + " --world-root <disposable-copy>",
                "exitCode": r["exitCode"],
                "elapsedSeconds": elapsed,
                "verdict": chk.get("verdict"),
                "counts": chk.get("counts"),
                "failedChecks": fails,
                "existingValidatorResults": existing,
                "expectedFailure": r["exitCode"] == 1 and any(c["status"] == "fail" for c in chk.get("checks", [])),
                "copyRemoved": True,
            })
            shutil.rmtree(case_dir, ignore_errors=True)

        # 8. All-stage workflow with an isolated missing-tile copy (no build; check stage must fail).
        pdir = work / "pipeline_missing_tile"
        pw = pdir / "world"
        shutil.copytree(src_world, pw)
        (pw / "campus/chunks/c_2033_21599/buildings.json").unlink()
        pscope = pdir / "scope"
        pr = run_command("selftest-pipeline-missing-tile", [sys.executable, "-I", "-X", "utf8", str(Path(__file__).resolve()), "pipeline", "--scope", str(pscope), "--bounds", str(ROOT / "data/world-bounds.json"), "--name", "pipeline_missing_tile", "--skip-build", "--world-root", str(pw)], cwd=ROOT)
        pd = load_json(pscope / "pipeline.json", {})
        pchk = load_json(pscope / "check.json", {})
        cases_report.append({
            "case": "pipeline_missing_tile",
            "description": "full staged workflow (preview, inputs, photos, classify, check, compare) with --skip-build against a disposable missing-tile world copy",
            "command": "node scripts/map-expansion/cli.mjs pipeline --scope <disposable-scope> --bounds data/world-bounds.json --skip-build --world-root <disposable-copy>",
            "exitCode": pr["exitCode"],
            "elapsedSeconds": pr["seconds"],
            "verdict": pd.get("verdict"),
            "counts": pchk.get("counts"),
            "failedChecks": [{"name": c["name"], "detail": c["detail"][:500]} for c in pchk.get("checks", []) if c.get("status") == "fail"],
            "stages": [{"stage": s["stage"], "status": s["status"], "exitCode": s["exitCode"]} for s in pd.get("stages", [])],
            "expectedFailure": pr["exitCode"] == 1 and any(c.get("status") == "fail" for c in pchk.get("checks", [])),
            "copyRemoved": True,
        })
        shutil.rmtree(pdir, ignore_errors=True)

        # 9. All-stage workflow rejects an out-of-scope preview before any generation stage.
        odir = work / "pipeline_out_of_scope"
        ob = odir / "out.json"
        write_json(ob, {"chunkSize": CHUNK_SIZE, "chunkIxMin": 2026, "chunkIxMax": 2034, "chunkIyMin": 21593, "chunkIyMax": 21600, "regionOriginUtm": [E0, N0]})
        oscope = odir / "scope"
        orr = run_command("selftest-pipeline-out-of-scope", [sys.executable, "-I", "-X", "utf8", str(Path(__file__).resolve()), "pipeline", "--scope", str(oscope), "--bounds", str(ob), "--name", "pipeline_out_of_scope", "--skip-build"], cwd=ROOT)
        odp = load_json(oscope / "pipeline.json", {})
        oprev = load_json(oscope / "preview.json", {})
        cases_report.append({
            "case": "pipeline_out_of_scope_preview",
            "description": "all-stage workflow stops at preview for bounds outside the pinned OSM extract before inputs/build/check",
            "command": "node scripts/map-expansion/cli.mjs pipeline --scope <disposable-scope> --bounds <out-of-scope.json> --skip-build",
            "exitCode": orr["exitCode"],
            "elapsedSeconds": orr["seconds"],
            "verdict": odp.get("verdict"),
            "counts": None,
            "failedChecks": [{"name": "preview", "detail": str(oprev.get("reason"))[:500]}],
            "stages": [{"stage": s["stage"], "status": s["status"], "exitCode": s["exitCode"]} for s in odp.get("stages", [])],
            "expectedFailure": orr["exitCode"] == 1 and oprev.get("status") == "out_of_scope" and len(odp.get("stages", [])) == 1,
            "copyRemoved": True,
        })
        shutil.rmtree(odir, ignore_errors=True)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    after_assets = asset_manifest(src_world)
    after_pinned = pinned_snapshot()
    originals_unchanged = after_assets["digest"] == orig_assets["digest"] and after_pinned == orig_pinned
    seam_case = next((c for c in cases_report if c["case"] == "broken_seam_normals"), None)
    seam_caught = bool(seam_case and any(f["name"] == "seam_normals" for f in seam_case.get("failedChecks", [])))
    ok = originals_unchanged and all(c["expectedFailure"] for c in cases_report) and len(cases_report) == 10 and seam_caught
    report = {
        "schema": "map-expansion-selftest/1",
        "command": "selftest",
        "ok": ok,
        "status": "pass" if ok else "fail",
        "createdUtc": now_utc(),
        "elapsedSeconds": round(time.perf_counter() - start, 3),
        "scope": rel_root(scope / "scope.json"),
        "originalInputsUnchanged": originals_unchanged,
        "originalAssetDigest": orig_assets["digest"],
        "afterAssetDigest": after_assets["digest"],
        "cases": cases_report,
    }
    out = ROOT / "output/map-expansion/selftest-report.json"
    write_json(out, report)
    print(json.dumps({"ok": ok, "status": report["status"], "cases": [{"case": c["case"], "exitCode": c["exitCode"], "verdict": c["verdict"], "failed": [f["name"] for f in c["failedChecks"]]} for c in cases_report], "originalsUnchanged": originals_unchanged, "report": rel_root(out)}, ensure_ascii=False))
    return 0 if ok else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    def add_scope(p):
        p.add_argument("--scope", default=DEFAULT_SCOPE, help="scope/output directory under output/map-expansion")

    p = sub.add_parser("preview")
    add_scope(p)
    p.add_argument("--bounds", help="proposed world-bounds JSON (same schema as data/world-bounds.json)")
    p.add_argument("--current", help="optional current/old bounds JSON for dry-run preview (default data/world-bounds.json)")
    p.add_argument("--chunk-ix-min", type=int)
    p.add_argument("--chunk-ix-max", type=int)
    p.add_argument("--chunk-iy-min", type=int)
    p.add_argument("--chunk-iy-max", type=int)
    p.add_argument("--name")
    p.add_argument("--force", action="store_true")
    p.set_defaults(func=cmd_preview)

    p = sub.add_parser("inputs")
    add_scope(p)
    p.add_argument("--collect", action="store_true", help="invoke existing fetch-lgl.py/fetch-osm.py instead of verify-only (network)")
    p.set_defaults(func=cmd_inputs)

    p = sub.add_parser("photos")
    add_scope(p)
    p.add_argument("--batch", help="existing private photo-index batch directory (classes.csv, manifest.json/csv, sheets)")
    p.add_argument("--photo-tool", help="path to private photos.py to run existing classes command")
    p.add_argument("--photo-data", help="PI_DATA directory for the private photo index")
    p.add_argument("--photo-python", help="python executable for the private photo tool")
    p.add_argument("--name")
    p.set_defaults(func=cmd_photos)

    p = sub.add_parser("classify")
    add_scope(p)
    p.add_argument("--classes", help="filled classes.csv to validate against proposed scope")
    p.add_argument("--references", help="references JSON to validate provenance/coverage")
    p.add_argument("--require-all", action="store_true")
    p.set_defaults(func=cmd_classify)

    p = sub.add_parser("build")
    add_scope(p)
    p.add_argument("--apply-scope", action="store_true", help="write data/world-bounds.json from confirmed scope before build")
    p.add_argument("--repeat", type=int, default=1)
    p.add_argument("--no-check", action="store_true")
    p.set_defaults(func=cmd_build)

    p = sub.add_parser("check")
    add_scope(p)
    p.add_argument("--world-root", help="asset world directory to check (default assets/world; for disposable copies)")
    p.add_argument("--full", action="store_true", help="also run existing CI build entrypoint and focused tests")
    p.add_argument("--rebuild", action="store_true")
    p.add_argument("--tests", action="store_true")
    p.add_argument("--strict-normals", action="store_true")
    p.set_defaults(func=cmd_check)

    p = sub.add_parser("compare")
    add_scope(p)
    p.add_argument("--classes")
    p.add_argument("--references")
    p.add_argument("--comparisons")
    p.set_defaults(func=cmd_compare)

    p = sub.add_parser("external-evidence")
    add_scope(p)
    p.set_defaults(func=cmd_external_evidence)

    p = sub.add_parser("pipeline")
    add_scope(p)
    p.add_argument("--bounds")
    p.add_argument("--current")
    p.add_argument("--chunk-ix-min", type=int)
    p.add_argument("--chunk-ix-max", type=int)
    p.add_argument("--chunk-iy-min", type=int)
    p.add_argument("--chunk-iy-max", type=int)
    p.add_argument("--name")
    p.add_argument("--force", action="store_true")
    p.add_argument("--collect", action="store_true")
    p.add_argument("--batch")
    p.add_argument("--photo-tool")
    p.add_argument("--photo-data")
    p.add_argument("--photo-python")
    p.add_argument("--classes")
    p.add_argument("--references")
    p.add_argument("--comparisons")
    p.add_argument("--apply-scope", action="store_true")
    p.add_argument("--repeat", type=int, default=1)
    p.add_argument("--skip-build", action="store_true")
    p.add_argument("--world-root", help="asset world directory for the check stage (disposable workflow tests)")
    p.add_argument("--full", action="store_true")
    p.add_argument("--rebuild", action="store_true")
    p.add_argument("--tests", action="store_true")
    p.add_argument("--strict-normals", action="store_true")
    p.set_defaults(func=cmd_pipeline)

    p = sub.add_parser("selftest")
    add_scope(p)
    p.set_defaults(func=cmd_selftest)

    args = parser.parse_args()
    try:
        return int(args.func(args))
    except PipelineError as error:
        print(str(error), file=sys.stderr)
        return 1
    except Exception as error:  # noqa: BLE001
        print(f"map-expansion {args.command} failed: {type(error).__name__}: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
