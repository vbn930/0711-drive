"""Validate the v0.3 campus world and derived assets.

  python -I -X utf8 scripts/world/validate-campus.py                   schema, checksums, seams, caps, clearances, licences
  python -I -X utf8 scripts/world/validate-campus.py --against-source  also verify heights.bin against cached 4-cell DGM1
  python -I -X utf8 scripts/world/validate-campus.py --rebuild         also rebuild campus + derived assets and check byte-identical determinism

Exit code 1 on any failure.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
from jsonschema import Draft202012Validator
from PIL import Image

WORLD_SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = WORLD_SCRIPTS_DIR.parent.parent
CAMPUS_DIR = REPO_ROOT / "assets" / "world" / "campus"
SCHEMA_PATH = WORLD_SCRIPTS_DIR / "schema" / "campus-tile-0.2.schema.json"

sys.path.insert(0, str(WORLD_SCRIPTS_DIR))
from common import (  # noqa: E402
    CHUNK_IX_MAX,
    CHUNK_IX_MIN,
    CHUNK_IY_MAX,
    CHUNK_IY_MIN,
    CHUNK_SIZE,
    E0,
    N0,
    WORLD_BOUNDS_DOC,
    lonlat_to_utm,
    resolve_osm_xml,
)
from buildings_codec import decode_buildings_payload, parse_buildings_json  # noqa: E402

GRID_COLS = CHUNK_IX_MAX - CHUNK_IX_MIN + 1
GRID_ROWS = CHUNK_IY_MAX - CHUNK_IY_MIN + 1
EXPECTED_CHUNKS = GRID_COLS * GRID_ROWS
EXPECTED_SEAMS = (GRID_COLS - 1) * GRID_ROWS + GRID_COLS * (GRID_ROWS - 1)
EXPECTED_CROSS_CELL_SEAMS = sum(
    GRID_ROWS for ix in range(CHUNK_IX_MIN, CHUNK_IX_MAX + 1) if (ix + 1) * CHUNK_SIZE == 507_000
) + sum(
    GRID_COLS for iy in range(CHUNK_IY_MIN, CHUNK_IY_MAX + 1) if (iy + 1) * CHUNK_SIZE == 5_400_000
)
MAX_COLLIDERS_BYTES = 650 * 1024
MAX_ROADS_BYTES = 260 * 1024
MAX_VEGETATION_BYTES = 160 * 1024
MAX_TREES_TOTAL = 5500
MAX_TREES_PER_CHUNK = 240
MAX_COLLIDER_GEOM_ERR_M = 0.05
MAX_COLLIDER_AREA_REL_ERR = 0.01
MIN_SEG_LEN_M = 0.05

failures: list[str] = []
passed = 0


def check(condition: bool, message: str) -> None:
    global passed
    if condition:
        passed += 1
    else:
        failures.append(message)


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def schema_check(schema: dict, name: str, value, label: str) -> None:
    validator = Draft202012Validator({"$ref": f"#/$defs/{name}", "$defs": schema["$defs"]})
    errors = [f"{'/'.join(map(str, e.path))}: {e.message[:200]}" for e in validator.iter_errors(value)]
    check(not errors, f"schema {label}: {errors[:3]}")


def file_check(base: Path, entry: dict) -> bytes:
    data = (base / entry["file"]).read_bytes()
    check(
        len(data) == entry["bytes"] and sha256_bytes(data) == entry["sha256"],
        f"checksum {entry['file']}",
    )
    return data


def _extract_world_ring_xz(flat_ring: list[float], wx: float, wz: float) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for i in range(0, len(flat_ring) - 2, 3):
        x = round(wx + flat_ring[i], 2)
        z = round(wz + flat_ring[i + 2], 2)
        if x == 0.0:
            x = 0.0
        if z == 0.0:
            z = 0.0
        if not pts or pts[-1][0] != x or pts[-1][1] != z:
            pts.append((x, z))
    while len(pts) > 1 and pts[0] == pts[-1]:
        pts.pop()
    return pts


def _poly_area_xz(pts: np.ndarray) -> float:
    if len(pts) < 3:
        return 0.0
    nxt = np.roll(pts, -1, axis=0)
    return float(abs(np.sum(pts[:, 0] * nxt[:, 1] - nxt[:, 0] * pts[:, 1])) * 0.5)


def _pts_to_segs_min_dist(pts: np.ndarray, seg_a: np.ndarray, seg_b: np.ndarray) -> np.ndarray:
    """For each point in pts (P, 2), return min Euclidean distance to segments [seg_a, seg_b] (S, 2)."""
    if len(pts) == 0:
        return np.empty(0, dtype=float)
    if len(seg_a) == 0:
        return np.full(len(pts), np.inf, dtype=float)
    ab = seg_b - seg_a  # (S, 2)
    len_sq = np.sum(ab * ab, axis=1)  # (S,)
    safe_len_sq = np.where(len_sq > 1e-10, len_sq, 1.0)
    ap = pts[:, None, :] - seg_a[None, :, :]  # (P, S, 2)
    t = np.sum(ap * ab[None, :, :], axis=2) / safe_len_sq[None, :]  # (P, S)
    t = np.where(len_sq[None, :] > 1e-10, np.clip(t, 0.0, 1.0), 0.0)
    proj = seg_a[None, :, :] + t[:, :, None] * ab[None, :, :]
    d = np.linalg.norm(pts[:, None, :] - proj, axis=2)  # (P, S)
    return d.min(axis=1)


def _undirected_edge_key(a: tuple[float, float], b: tuple[float, float]) -> tuple[tuple[float, float], tuple[float, float]]:
    return (a, b) if a <= b else (b, a)


OSM_LANE_WIDTH_M = 3.25
OSM_DEFAULT_HALF_WIDTH_M = {
    "motorway": 5.5, "motorway_link": 3.5, "trunk": 5.0, "trunk_link": 3.25,
    "primary": 4.5, "primary_link": 3.0, "secondary": 4.0, "secondary_link": 3.0,
    "tertiary": 3.5, "tertiary_link": 2.5, "unclassified": 3.0, "residential": 3.0,
    "living_street": 2.5, "service": 2.5, "road": 3.0, "busway": 3.0,
    "track": 2.0, "path": 1.5, "footway": 1.25, "cycleway": 1.5,
    "pedestrian": 2.0, "steps": 1.0, "construction": 3.0, "platform": 2.0,
}
OSM_RAIL_HALF_WIDTH_M = 2.5


def _leading_metres(value: str | None) -> float | None:
    if not value:
        return None
    match = re.match(r"^(\d+(?:\.\d+)?)", value.strip())
    if not match:
        return None
    number = float(match.group(1))
    return number if number > 0 else None


def osm_way_half_width(tags: dict) -> float:
    width = _leading_metres(tags.get("width"))
    if width is not None:
        return width * 0.5
    lanes = _leading_metres(tags.get("lanes"))
    if lanes is not None:
        return lanes * OSM_LANE_WIDTH_M * 0.5
    return OSM_DEFAULT_HALF_WIDTH_M.get(tags.get("highway", ""), 2.5)


def osm_corridor_hits(trees: list[tuple[float, float, float]]) -> list[str]:
    """Trees whose trunk disc touches an OSM carriageway or rail track (width-aware)."""
    xml_path = resolve_osm_xml()
    nodes: dict[str, tuple[float, float]] = {}
    ways: list[tuple[list[str], dict[str, str]]] = []
    for _, elem in ET.iterparse(xml_path, events=("end",)):
        if elem.tag == "node":
            nid = elem.attrib.get("id")
            lat, lon = elem.attrib.get("lat"), elem.attrib.get("lon")
            if nid and lat and lon:
                nodes[nid] = (float(lat), float(lon))
            elem.clear()
        elif elem.tag == "way":
            tags = {t.attrib.get("k", ""): t.attrib.get("v", "") for t in elem.findall("tag")}
            if tags.get("highway") or tags.get("railway") in (
                "rail", "light_rail", "tram", "narrow_gauge", "subway", "monorail", "funicular"
            ):
                ways.append(([nd.attrib.get("ref", "") for nd in elem.findall("nd")], tags))
            elem.clear()
    # Group segments in 128 m cells; half widths are at most ~10 m.
    cell = 128.0
    grid: dict[tuple[int, int], list[tuple[float, float, float, float, float]]] = {}
    for refs, tags in ways:
        coords = [nodes[r] for r in refs if r in nodes]
        if len(coords) < 2:
            continue
        lats = np.array([c[0] for c in coords], dtype=float)
        lons = np.array([c[1] for c in coords], dtype=float)
        east, north = lonlat_to_utm(lons, lats)
        xs = np.asarray(east, dtype=float) - E0
        zs = np.asarray(N0, dtype=float) - np.asarray(north, dtype=float)
        if tags.get("highway"):
            half = osm_way_half_width(tags)
        else:
            width_half = _leading_metres(tags.get("width"))
            half = max(OSM_RAIL_HALF_WIDTH_M, width_half / 2) if width_half is not None else OSM_RAIL_HALF_WIDTH_M
        for i in range(1, len(xs)):
            ax, az, bx, bz = float(xs[i - 1]), float(zs[i - 1]), float(xs[i]), float(zs[i])
            x0, x1 = sorted((ax, bx))
            z0, z1 = sorted((az, bz))
            reach = half + 0.7  # include the largest tree trunk radius in candidate cells
            for gx in range(int((x0 - reach) // cell), int((x1 + reach) // cell) + 1):
                for gz in range(int((z0 - reach) // cell), int((z1 + reach) // cell) + 1):
                    grid.setdefault((gx, gz), []).append((ax, az, bx, bz, half))
    hits: list[str] = []
    for x, z, radius in trees:
        segments = grid.get((int(x // cell), int(z // cell)), [])
        for ax, az, bx, bz, half in segments:
            dx, dz = bx - ax, bz - az
            length_sq = dx * dx + dz * dz
            t = max(0.0, min(1.0, ((x - ax) * dx + (z - az) * dz) / length_sq)) if length_sq > 1e-12 else 0.0
            distance = float(np.hypot(x - (ax + t * dx), z - (az + t * dz)))
            if distance <= half + radius:
                hits.append(f"({x:.1f},{z:.1f}) d={distance:.2f} half={half:.2f}")
                break
    return hits


def decode_heights_chunk(raw: bytes, hp: dict, idx: int, width: int, height: int) -> tuple[bytes, np.ndarray]:
    """Decode one chunk to its raw int16 little-endian bytes and signed grid."""
    encoding = hp.get("encoding")
    if encoding == "int16-le":
        stride = width * height * 2
        start = idx * stride
        chunk_raw = raw[start : start + stride]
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


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--campus", type=Path, default=CAMPUS_DIR)
    parser.add_argument(
        "--world-dir",
        type=Path,
        default=None,
        help="Directory holding derived colliders/roads/vegetation.json (defaults to --campus parent)",
    )
    parser.add_argument("--against-source", action="store_true")
    parser.add_argument("--rebuild", action="store_true")
    args = parser.parse_args()

    campus = args.campus.resolve()
    world_dir = args.world_dir.resolve() if args.world_dir is not None else campus.parent
    schema = load_json(SCHEMA_PATH)
    Draft202012Validator.check_schema(schema)

    manifest = load_json(campus / "manifest.json")
    route = load_json(campus / manifest["route"])
    landmarks = load_json(campus / manifest["landmarks"])
    schema_check(schema, "manifest", manifest, "manifest")
    schema_check(schema, "route", route, "route")
    schema_check(schema, "landmarks", landmarks, "landmarks")

    # 1. Chunk count & grid geometry
    chunks = manifest["chunks"]
    check(len(chunks) == EXPECTED_CHUNKS, f"expected {EXPECTED_CHUNKS} chunks, got {len(chunks)}")
    check(manifest["chunkSize"] == CHUNK_SIZE, "manifest chunkSize matches shared bounds")
    check(manifest["regionOriginUtm"] == [float(v) for v in WORLD_BOUNDS_DOC["regionOriginUtm"]], "manifest regionOriginUtm matches shared bounds")
    check(manifest["license"] == "https://www.govdata.de/dl-de/by-2-0", "manifest LGL license URL")
    check(any("dl-de/by-2-0" in a for a in manifest["attribution"]), "manifest LGL attribution")
    check(len(manifest["sources"]) == 12, f"expected 12 LGL archive sources (4 cells x 3), got {len(manifest['sources'])}")

    # 2. heights.bin integrity
    hp = manifest["heightsPack"]
    check(hp["encoding"] in ("int16-le", "int16-le-gradient-zigzag-split"), f"heightsPack encoding {hp['encoding']!r}")
    heights_raw = file_check(campus, hp)
    chunk_stride = hp["gridWidth"] * hp["gridHeight"] * 2
    check(hp["chunkCount"] == EXPECTED_CHUNKS, f"heightsPack.chunkCount == {EXPECTED_CHUNKS}")
    check(len(hp["chunkOrder"]) == EXPECTED_CHUNKS, f"heightsPack.chunkOrder length == {EXPECTED_CHUNKS}")
    check(len(heights_raw) == EXPECTED_CHUNKS * chunk_stride, "heights.bin exact byte length")

    # Verify no duplicate individual terrain.i16 files exist
    stale_i16 = list(campus.rglob("terrain.i16"))
    check(len(stale_i16) == 0, f"unexpected duplicate terrain.i16 files: {len(stale_i16)}")

    e0, n0 = manifest["regionOriginUtm"]
    size = manifest["chunkSize"]
    heights: dict[tuple[int, int], np.ndarray] = {}
    ids_by_chunk: dict[str, set[str]] = {}
    building_ground_rings: dict[str, list[tuple[list[tuple[float, float]], int]]] = {}
    facing = {"roof": [0, 0], "ground": [0, 0]}
    total_buildings = 0
    total_surfaces = 0

    for idx, chunk in enumerate(chunks):
        cid = chunk["id"]
        west, north = chunk["originUtm"]
        check(
            cid == f"c_{chunk['ix']}_{chunk['iy']}"
            and west == chunk["ix"] * size
            and north == (chunk["iy"] + 1) * size,
            f"{cid} grid index",
        )
        check(chunk["worldPosition"] == [west - e0, 0, n0 - north], f"{cid} world position")
        check(hp["chunkOrder"][idx] == cid, f"{cid} heightsPack order")

        t = chunk["terrain"]
        expected_offset = idx * chunk_stride
        check(t["file"] == "heights.bin" and t.get("byteOffset") == expected_offset, f"{cid} terrain pack offset")
        raw_slice, decoded = decode_heights_chunk(heights_raw, hp, idx, t["width"], t["height"])
        check(len(raw_slice) == t["bytes"] and sha256_bytes(raw_slice) == t["sha256"], f"{cid} decoded terrain slice sha256")
        grid = decoded.astype(np.float64) * t["scale"] + t["offset"]
        check(abs(float(grid.min()) - t["minY"]) < 0.006 and abs(float(grid.max()) - t["maxY"]) < 0.006, f"{cid} min/max Y")
        heights[(chunk["ix"], chunk["iy"])] = grid

        for level in chunk["ortho"]:
            file_check(campus, level)
            with Image.open(campus / level["file"]) as image:
                check(image.size == (level["size"], level["size"]), f"{cid} {level['file']} size")

        roof = chunk["roofTexture"]
        file_check(campus, roof)
        with Image.open(campus / roof["file"]) as image:
            check(image.size == (roof["width"], roof["height"]), f"{cid} roof texture size")

        raw_buildings = file_check(campus, chunk["buildings"])
        wire_payload = parse_buildings_json(raw_buildings.decode("utf-8"))
        schema_check(schema, "buildingsFile", wire_payload, f"{cid} buildings")
        try:
            payload = decode_buildings_payload(wire_payload)
        except ValueError as error:
            check(False, f"{cid} buildings geometry: {error}")
            payload = {"buildings": []}
        items = payload["buildings"]
        ids_by_chunk[cid] = {b["id"] for b in items}
        total_buildings += len(items)
        total_surfaces += chunk["buildings"]["surfaces"]
        check(len(items) == chunk["buildings"]["count"], f"{cid} building count")

        x0, z0, x1, z1 = roof["boundsLocal"]
        wx, _, wz = chunk["worldPosition"]
        for b in items:
            ground_list = building_ground_rings.setdefault(b["id"], [])
            for s in b["surfaces"]:
                for ri, r in enumerate(s["rings"]):
                    check(len(r) % 3 == 0, f"{cid} {b['id']} ring triple")
                    if s["kind"] == "ground":
                        ring_xz = _extract_world_ring_xz(r, wx, wz)
                        if len(ring_xz) >= 3:
                            ground_list.append((ring_xz, 1 if ri == 0 else -1))
                if s["kind"] == "roof":
                    for r in s["rings"]:
                        pts = np.asarray(r, dtype=float).reshape(-1, 3)
                        check(
                            x0 <= pts[:, 0].min() and pts[:, 0].max() <= x1
                            and z0 <= pts[:, 2].min() and pts[:, 2].max() <= z1,
                            f"{cid} {b['id']} roof UV bounds",
                        )
                p = np.asarray(s["rings"][0], dtype=float).reshape(-1, 3)
                p = p - p[0]
                normal = np.cross(p, np.roll(p, -1, axis=0)).sum(axis=0) / 2
                area = float(np.linalg.norm(normal))
                if area >= 0.05 and s["kind"] in facing:
                    facing[s["kind"]][1] += 1
                    facing[s["kind"]][0] += int(normal[1] > 0 if s["kind"] == "roof" else normal[1] < 0)

    for kind, (good, total) in facing.items():
        check(good >= 0.995 * total, f"{kind} winding: {good}/{total}")

    # 3. All internal seams (including cross-cell boundaries: 507-5398 <-> 505-5398 / 507-5400 / 505-5400)
    seams_checked = 0
    max_seam_diff = 0.0
    cross_cell_seams = 0
    for (ix, iy), grid in heights.items():
        if (ix + 1, iy) in heights:
            seams_checked += 1
            diff = float(np.abs(grid[:, -1] - heights[(ix + 1, iy)][:, 0]).max())
            max_seam_diff = max(max_seam_diff, diff)
            check(diff <= 0.011, f"east seam c_{ix}_{iy} diff={diff:.4f}m")
            if (ix + 1) * size == 507_000:
                cross_cell_seams += 1
        if (ix, iy + 1) in heights:
            seams_checked += 1
            diff = float(np.abs(grid[0, :] - heights[(ix, iy + 1)][-1, :]).max())
            max_seam_diff = max(max_seam_diff, diff)
            check(diff <= 0.011, f"north seam c_{ix}_{iy} diff={diff:.4f}m")
            if (iy + 1) * size == 5_400_000:
                cross_cell_seams += 1

    check(seams_checked == EXPECTED_SEAMS, f"expected {EXPECTED_SEAMS} seams, checked {seams_checked}")
    check(cross_cell_seams == EXPECTED_CROSS_CELL_SEAMS, f"expected {EXPECTED_CROSS_CELL_SEAMS} cross-cell seams, got {cross_cell_seams}")

    # 4. Landmarks & route
    for mark in landmarks["landmarks"]:
        lon, lat = mark["lonLat"]
        check(9.08 < lon < 9.12 and 48.73 < lat < 48.76, f"landmark {mark['key']} lonLat")
        check(mark["lod2Id"] in ids_by_chunk.get(mark["chunk"], set()), f"landmark {mark['key']} in chunk")

    check(len(route["passThrough"]) >= 5, f"expected >= 5 passThrough corridors, got {len(route['passThrough'])}")
    for pt in route["passThrough"]:
        check(isinstance(pt.get("centerline"), list) and len(pt["centerline"]) >= 2, f"passThrough {pt['buildingId']} centerline")

    # 5. Derived assets: colliders.json, roads.json, vegetation.json + ODbL notices
    osm_source = load_json(REPO_ROOT / "data" / "osm" / "SOURCE.json")
    expected_osm_sha = str(osm_source["rawXmlSha256"]).upper()

    colliders_path = world_dir / "colliders.json"
    colliders_bytes = colliders_path.stat().st_size
    colliders = load_json(colliders_path)
    check(colliders_bytes <= MAX_COLLIDERS_BYTES, f"colliders.json {colliders_bytes} B > {MAX_COLLIDERS_BYTES} B")
    check(len(colliders["ids"]) == total_buildings, f"colliders building count {len(colliders['ids'])} != {total_buildings}")
    check(len(colliders["perimeter"]["tiles"]) == EXPECTED_CHUNKS, f"colliders perimeter tiles == {EXPECTED_CHUNKS}")
    check(len(colliders["perimeter"]["edges"]) == 4, f"expected 4 rectangular perimeter edges, got {len(colliders['perimeter']['edges'])}")
    check(len(colliders["corridors"]) == len(route["passThrough"]), "colliders corridors match passThrough")

    # 5b. Geometric fidelity check for colliders.json vs LoD2 ground rings (G2/G3)
    collider_ids = colliders["ids"]
    fp_by_id: dict[str, list[tuple[np.ndarray, int]]] = {}
    for entry in colliders["footprints"]:
        bid = collider_ids[entry[0]]
        dst = fp_by_id.setdefault(bid, [])
        for ri, flat in enumerate(entry[1]):
            arr = np.asarray(flat, dtype=float).reshape(-1, 2)
            dst.append((arr, 1 if ri == 0 else -1))

    segs_by_id: dict[str, list[tuple[tuple[float, float], tuple[float, float]]]] = {}
    for entry in colliders["segments"]:
        bid = collider_ids[entry[0]]
        closed = entry[1] == 1
        coords = entry[2:]
        pts = [(coords[i], coords[i + 1]) for i in range(0, len(coords) - 1, 2)]
        dst = segs_by_id.setdefault(bid, [])
        n_pts = len(pts)
        for i in range(n_pts if closed else n_pts - 1):
            dst.append((pts[i], pts[(i + 1) % n_pts]))

    corridors_by_id: dict[str, list[tuple[np.ndarray, np.ndarray, float]]] = {}
    for pt in route["passThrough"]:
        cl = np.asarray(pt["centerline"], dtype=float).reshape(-1, 2)
        if len(cl) >= 2:
            corridors_by_id.setdefault(pt["buildingId"], []).append(
                (cl[:-1], cl[1:], float(pt["corridorHalfWidthM"]) + 0.05)
            )

    worst_fp_err = 0.0
    worst_wall_err = 0.0
    worst_area_rel = 0.0
    geom_failures = 0

    for bid, orig_entries in building_ground_rings.items():
        simp_entries = fp_by_id.get(bid, [])
        if len(simp_entries) != len(orig_entries):
            check(False, f"collider footprint ring count {bid}: {len(simp_entries)} != {len(orig_entries)}")
            geom_failures += 1
            continue

        orig_area = 0.0
        simp_area = 0.0
        b_fp_err = 0.0
        for (orig_pts_list, o_sign), (simp_arr, s_sign) in zip(orig_entries, simp_entries):
            orig_arr = np.asarray(orig_pts_list, dtype=float)
            orig_area += o_sign * _poly_area_xz(orig_arr)
            simp_area += s_sign * _poly_area_xz(simp_arr)
            d_o2s = float(_pts_to_segs_min_dist(orig_arr, simp_arr, np.roll(simp_arr, -1, axis=0)).max())
            d_s2o = float(_pts_to_segs_min_dist(simp_arr, orig_arr, np.roll(orig_arr, -1, axis=0)).max())
            b_fp_err = max(b_fp_err, d_o2s, d_s2o)

        area_rel = abs(orig_area - simp_area) / orig_area if orig_area > 1e-6 else 0.0
        worst_fp_err = max(worst_fp_err, b_fp_err)
        worst_area_rel = max(worst_area_rel, area_rel)

        # Exterior wall boundary edges (excluding shared interior party edges)
        edge_counts: dict[tuple[tuple[float, float], tuple[float, float]], int] = {}
        raw_edges: list[tuple[tuple[tuple[float, float], tuple[float, float]], tuple[float, float], tuple[float, float]]] = []
        for orig_pts_list, _ in orig_entries:
            n_r = len(orig_pts_list)
            for i in range(n_r):
                a = orig_pts_list[i]
                b_pt = orig_pts_list[(i + 1) % n_r]
                if ((b_pt[0] - a[0]) ** 2 + (b_pt[1] - a[1]) ** 2) ** 0.5 < MIN_SEG_LEN_M:
                    continue
                k = _undirected_edge_key(a, b_pt)
                edge_counts[k] = edge_counts.get(k, 0) + 1
                raw_edges.append((k, a, b_pt))

        seen_keys: set[tuple[tuple[float, float], tuple[float, float]]] = set()
        boundary_a: list[tuple[float, float]] = []
        boundary_b: list[tuple[float, float]] = []
        for k, a, b_pt in raw_edges:
            if edge_counts[k] > 1 or k in seen_keys:
                continue
            seen_keys.add(k)
            boundary_a.append(a)
            boundary_b.append(b_pt)

        b_segs = segs_by_id.get(bid, [])
        b_wall_err = 0.0
        if boundary_a:
            ba = np.asarray(boundary_a, dtype=float)
            bb = np.asarray(boundary_b, dtype=float)
            orig_wall_verts = np.vstack([ba, bb])
            cors = corridors_by_id.get(bid)
            if cors:
                keep_mask = np.ones(len(orig_wall_verts), dtype=bool)
                for cl_a, cl_b, half_w in cors:
                    keep_mask &= _pts_to_segs_min_dist(orig_wall_verts, cl_a, cl_b) > half_w
                orig_wall_verts = orig_wall_verts[keep_mask]

            if b_segs:
                sa = np.asarray([s[0] for s in b_segs], dtype=float)
                sb = np.asarray([s[1] for s in b_segs], dtype=float)
                if len(orig_wall_verts) > 0:
                    b_wall_err = max(b_wall_err, float(_pts_to_segs_min_dist(orig_wall_verts, sa, sb).max()))
                simp_wall_verts = np.vstack([sa, sb])
                b_wall_err = max(b_wall_err, float(_pts_to_segs_min_dist(simp_wall_verts, ba, bb).max()))
            elif len(orig_wall_verts) > 0:
                b_wall_err = float("inf")

        worst_wall_err = max(worst_wall_err, b_wall_err)
        ok = (
            b_fp_err <= MAX_COLLIDER_GEOM_ERR_M
            and b_wall_err <= MAX_COLLIDER_GEOM_ERR_M
            and area_rel <= MAX_COLLIDER_AREA_REL_ERR
        )
        if not ok:
            geom_failures += 1
            check(
                False,
                f"collider geometry {bid}: fpErr={b_fp_err:.4f}m wallErr={b_wall_err:.4f}m areaErr={area_rel * 100:.2f}%",
            )
    check(
        geom_failures == 0,
        f"collider geometry: {geom_failures} buildings exceeded {MAX_COLLIDER_GEOM_ERR_M}m / {MAX_COLLIDER_AREA_REL_ERR * 100:.0f}% area",
    )

    roads_path = world_dir / "roads.json"
    roads_bytes = roads_path.stat().st_size
    roads = load_json(roads_path)
    check(roads_bytes <= MAX_ROADS_BYTES, f"roads.json {roads_bytes} B > {MAX_ROADS_BYTES} B")
    check(roads["schema"] == "campus-roads/0.1", "roads schema")
    check(roads["license"] == "ODbL 1.0", "roads license")
    check(str(roads["sourceSha256"]).upper() == expected_osm_sha, "roads sourceSha256 matches SOURCE.json")
    check(len(roads["roads"]) > 300, f"roads count too low: {len(roads['roads'])}")
    check(any(r.get("surface") == "gravel" for r in roads["roads"]), "roads includes gravel forest tracks")
    check(len(roads["edgeBarriers"]) > 10, f"edgeBarriers count too low: {len(roads['edgeBarriers'])}")

    veg_path = world_dir / "vegetation.json"
    veg_bytes = veg_path.stat().st_size
    veg = load_json(veg_path)
    check(veg_bytes <= MAX_VEGETATION_BYTES, f"vegetation.json {veg_bytes} B > {MAX_VEGETATION_BYTES} B")
    check(veg["schema"] == "campus-vegetation/0.2", "vegetation schema v2")
    check(veg["license"] == "ODbL 1.0", "vegetation license")
    check(str(veg["sourceSha256"]).upper() == expected_osm_sha, "vegetation sourceSha256 matches SOURCE.json")
    check(len(veg["chunks"]) == EXPECTED_CHUNKS, f"vegetation chunk keys == {EXPECTED_CHUNKS}")
    total_trees = sum(len(v) for v in veg["chunks"].values())
    max_per_chunk = max((len(v) for v in veg["chunks"].values()), default=0)
    check(total_trees == veg["stats"]["total"], "vegetation stats.total exact match")
    check(0 < total_trees <= MAX_TREES_TOTAL, f"vegetation total {total_trees} outside 1..{MAX_TREES_TOTAL}")
    check(max_per_chunk <= MAX_TREES_PER_CHUNK, f"vegetation maxPerChunk {max_per_chunk} > {MAX_TREES_PER_CHUNK}")
    tree_records = [
        (float(t[0]), float(t[1]), float(t[2]) / 100.0)
        for trees in veg["chunks"].values()
        for t in trees
    ]
    road_hits = osm_corridor_hits(tree_records)
    check(
        len(road_hits) == 0,
        f"vegetation on OSM carriageways/rail tracks: {len(road_hits)} hits {road_hits[:5]}",
    )

    for notice_path in (REPO_ROOT / "data/osm/ODbL-NOTICE.md", world_dir / "ODbL-NOTICE.md"):
        text = notice_path.read_text(encoding="utf-8")
        check("© OpenStreetMap contributors" in text and "ODbL" in text, f"ODbL notice {notice_path}")
    world_notice = (world_dir / "ODbL-NOTICE.md").read_text(encoding="utf-8")
    check("dl-de/by-2-0" in world_notice and "www.lgl-bw.de" in world_notice, "world notice LGL attribution")

    # Verify exact original source reconstruction; do not loosen source accuracy.
    sys.path.insert(0, str(WORLD_SCRIPTS_DIR))
    from steep_ground import check_correction
    raw_source_pack = check_correction(campus)

    # 6. Optional source DGM1 accuracy check (full 101x101 grid per chunk, vectorized)
    if args.against_source:
        sys.path.insert(0, str(WORLD_SCRIPTS_DIR))
        from common import ACTIVE_TILE_KEYS, H0, Terrain
        terrain = Terrain(ACTIVE_TILE_KEYS)
        worst = 0.0
        total_vertices = 0
        for chunk in chunks:
            t = chunk["terrain"]
            chunk_raw = raw_source_pack[t["byteOffset"]:t["byteOffset"]+t["bytes"]]
            grid = np.frombuffer(chunk_raw,dtype="<i2").reshape(t["height"],t["width"]).astype(float)*t["scale"] + t["offset"]
            h_rows, w_cols = grid.shape
            spacing = chunk["terrain"]["spacing"]
            col_grid, row_grid = np.meshgrid(
                np.arange(w_cols, dtype=float),
                np.arange(h_rows, dtype=float),
            )
            e_coords = chunk["originUtm"][0] + col_grid.ravel() * spacing
            n_coords = chunk["originUtm"][1] - row_grid.ravel() * spacing
            truth = terrain.sample(e_coords, n_coords).reshape(h_rows, w_cols) - H0
            chunk_err = float(np.abs(truth - grid).max())
            worst = max(worst, chunk_err)
            total_vertices += h_rows * w_cols
            check(chunk_err <= 0.006, f"{chunk['id']} heights.bin differs from 4-cell DGM1 by {chunk_err:.4f} m")
        check(worst <= 0.006, f"heights.bin differs from 4-cell DGM1 by {worst:.4f} m")
        print(f"against-source: {total_vertices} vertices across {len(chunks)} chunks, max error {worst:.4f} m")

    # 7. Optional full determinism rebuild check
    if args.rebuild:
        with tempfile.TemporaryDirectory() as scratch:
            target = Path(scratch) / "campus"
            subprocess.run(
                [sys.executable, "-I", "-X", "utf8", str(WORLD_SCRIPTS_DIR / "build-campus.py"), "--out", str(target)],
                check=True,
            )
            old_map = {p.relative_to(campus).as_posix(): sha256_bytes(p.read_bytes()) for p in campus.rglob("*") if p.is_file()}
            new_map = {p.relative_to(target).as_posix(): sha256_bytes(p.read_bytes()) for p in target.rglob("*") if p.is_file()}
            differing = sorted(k for k in old_map.keys() | new_map.keys() if old_map.get(k) != new_map.get(k))
            check(not differing, f"campus rebuild differs: {differing[:5]}")
            print(f"rebuild campus: {len(new_map)} files compared, {len(differing)} differ")

            # Also verify Node derived builders determinism
            node_exe = os.environ.get("NODE_EXE", "node")
            for name, script, committed in [
                ("colliders", "scripts/build-colliders.mjs", colliders_path),
                ("roads", "scripts/build-roads.mjs", roads_path),
                ("vegetation", "scripts/build-vegetation.mjs", veg_path),
            ]:
                out_file = Path(scratch) / f"{name}.json"
                cmd = [node_exe, str(REPO_ROOT / script), "--campus", str(target), "--out", str(out_file)]
                if name == "vegetation":
                    cmd.extend(["--roads", str(Path(scratch) / "roads.json")])
                subprocess.run(cmd, check=True)
                same = out_file.read_bytes() == committed.read_bytes()
                check(same, f"derived {name}.json rebuild differs from committed file")
                print(f"rebuild {name}.json: identical={same} ({out_file.stat().st_size} B)")

    campus_disk = sum(p.stat().st_size for p in campus.rglob("*") if p.is_file())
    summary = {
        "chunks": len(chunks),
        "seamsChecked": seams_checked,
        "crossCellSeams": cross_cell_seams,
        "maxSeamDiffM": round(max_seam_diff, 5),
        "buildings": total_buildings,
        "surfaces": total_surfaces,
        "campusBytes": campus_disk,
        "heightsBinBytes": len(heights_raw),
        "collidersBytes": colliders_bytes,
        "collidersWorstFpErrM": round(worst_fp_err, 4),
        "collidersWorstWallErrM": round(worst_wall_err, 4),
        "collidersWorstAreaErrPct": round(worst_area_rel * 100, 3),
        "roadsBytes": roads_bytes,
        "roadsCount": len(roads["roads"]),
        "vegetationBytes": veg_bytes,
        "treesTotal": total_trees,
        "treesMaxPerChunk": max_per_chunk,
        "treesOnRoadsOrTracks": len(road_hits),
    }
    print(json.dumps(summary, indent=2))
    print(f"{passed} checks passed, {len(failures)} failed")
    for f in failures:
        print("FAIL " + f, file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
