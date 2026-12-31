"""Build the v0.3 Campus Vaihingen tile set (schema campus-tile/0.2) for the shared world grid.

Outputs into assets/world/campus/ (by default):
  - manifest.json  (campus-tile/0.2, with heightsPack + optional replacements hook)
  - heights.bin    (single packed height file for all grid chunks)
  - route.json     (campus-tile/0.2, with multi-corridor passThrough centerlines)
  - landmarks.json (campus-tile/0.2)
  - chunks/c_<ix>_<iy>/{ortho_512.jpg, [ortho_1250.jpg], [ortho_roof.jpg], buildings.json}

Deterministic: two runs from the same cache produce byte-identical outputs.
Enforces the 4-cell building-over-road overlap audit gate before building.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from common import (  # noqa: E402
    ACTIVE_TILE_KEYS,
    CHUNK_SIZE,
    E0,
    H0,
    N0,
    REPO_ROOT,
    WORLD_SCRIPTS_DIR,
    GameMap,
    Ortho,
    Terrain,
    chunk_grid,
    digest_file,
    footprint_area,
    footprint_centroid,
    ground_points,
    load_buildings,
    lonlat_to_utm,
    resolve_osm_xml,
    sha256_bytes,
    utm_to_lonlat,
    write_json,
)
from buildings_codec import dumps_buildings_json, encode_buildings_payload  # noqa: E402
from steep_ground import apply_correction  # noqa: E402
from overlaps import (  # noqa: E402
    EXCLUDED_BUILDINGS,
    assert_no_unreviewed_overlaps,
    build_pass_through_specs,
    load_osm_ways,
)

SPACING = 2.5  # 101 x 101 samples per 250 m chunk; strides 2, 4, 5, 10 divide 100 evenly
HEIGHT_SCALE = 0.01
SCHEMA_VERSION = "campus-tile/0.2"
HEIGHTS_ENCODING = "int16-le-gradient-zigzag-split"


def encode_heights_blob(chunk_grids: list[np.ndarray]) -> bytes:
    """Lossless gradient/zigzag 16-bit coding split into one global low and high byte plane."""
    lows: list[bytes] = []
    highs: list[bytes] = []
    for encoded in chunk_grids:
        v = encoded.astype(np.int32, copy=False)
        rows, cols = v.shape
        pred = np.zeros_like(v)
        pred[0, 0] = 0
        if cols > 1:
            pred[0, 1:] = v[0, :-1]
        if rows > 1:
            pred[1:, 0] = v[:-1, 0]
            if cols > 1:
                pred[1:, 1:] = v[:-1, 1:] + v[1:, :-1] - v[:-1, :-1]
        diff = (v - pred) & 0xFFFF
        signed = ((diff + 0x8000) & 0xFFFF) - 0x8000
        zz = ((signed << 1) ^ (signed >> 15)) & 0xFFFF
        lows.append((zz & 0xFF).astype(np.uint8).tobytes())
        highs.append(((zz >> 8) & 0xFF).astype(np.uint8).tobytes())
    return b"".join(lows) + b"".join(highs)

LANDMARKS = [
    {"key": "nwz_i", "label": "NWZ I (Pfaffenwaldring 55)", "address": "Pfaffenwaldring 55", "osmWay": "23691950"},
    {"key": "nwz_ii", "label": "NWZ II (Pfaffenwaldring 57)", "address": "Pfaffenwaldring 57", "osmWay": "23691949"},
    {"key": "informatik", "label": "Informatik (Universitätsstraße 38)", "address": "Universitätsstraße 38", "osmWay": None},
    {"key": "pwr47", "label": "Pfaffenwaldring 47", "address": "Pfaffenwaldring 47", "osmWay": None},
    {"key": "iz", "label": "Internationales Zentrum (Pfaffenwaldring 60)", "address": "Pfaffenwaldring 60", "osmWay": "23691955"},
    {"key": "hds", "label": "Haus der Studierenden (Pfaffenwaldring 5C)", "address": "Pfaffenwaldring 5C", "osmWay": "455293193"},
]


def rounded(values, digits: int = 2) -> list[float]:
    return [round(float(v), digits) for v in values]


def has_address(building: dict, address: str) -> bool:
    for label in building["addresses"]:
        street, _, numbers = label.rpartition(" ")
        wanted_street, _, wanted = address.rpartition(" ")
        if street == wanted_street and wanted.lower() in [n.strip(",").lower() for n in numbers.split()]:
            return True
        if label.split(",")[0].strip().lower() == address.lower():
            return True
    return False


def find_landmark(buildings: list[dict], address: str) -> dict:
    hits = [b for b in buildings if has_address(b, address)]
    if not hits:
        raise SystemExit(f"landmark address not found in LoD2: {address}")
    return max(hits, key=footprint_area)


def polygon_centroid(ring: np.ndarray) -> tuple[np.ndarray, float]:
    p = ring - ring[0]
    q = np.roll(p, -1, axis=0)
    cross = p[:, 0] * q[:, 1] - q[:, 0] * p[:, 1]
    return ((p + q) * cross[:, None]).sum(axis=0) / (3 * cross.sum()) + ring[0], abs(float(cross.sum())) / 2


def osm_centroid(way_id: str) -> np.ndarray:
    extract = json.loads((REPO_ROOT / "data/osm/campus-extract.json").read_text(encoding="utf-8"))
    nodes = {n["id"]: n for n in extract["nodes"]}
    way = next(w for w in extract["ways"] if w["id"] == way_id)
    ring = np.array([[nodes[i]["lon"], nodes[i]["lat"]] for i in way["nds"][:-1]])
    e, n = lonlat_to_utm(ring[:, 0], ring[:, 1])
    return polygon_centroid(np.column_stack([e, n]))[0]


def chunk_buildings(buildings: list[dict], west: float, north: float) -> list[dict]:
    out = []
    for b in buildings:
        surfaces = []
        for s in b["surfaces"]:
            if s["kind"] == "closure":
                continue
            rings = []
            for ring in s["rings"]:
                local = np.column_stack([ring[:, 0] - west, ring[:, 2] - H0, north - ring[:, 1]])
                rings.append(rounded(local.ravel()))
            surfaces.append({"kind": s["kind"], "rings": rings})
        out.append({
            "id": b["id"],
            "addresses": b["addresses"],
            "function": b["function"],
            "measuredHeight": b["measuredHeight"],
            "baseY": round(float(ground_points(b)[:, 2].min()) - H0, 2),
            "surfaces": surfaces,
        })
    return out


def roof_drape(folder: Path, cid: str, ortho: Ortho, local_buildings: list[dict], west: float, north: float, terrain_level: dict) -> dict:
    """Ortho rectangle covering every roof of the chunk, which may overhang it."""
    xz = [
        np.asarray(r).reshape(-1, 3)[:, [0, 2]]
        for b in local_buildings
        for s in b["surfaces"]
        if s["kind"] == "roof"
        for r in s["rings"]
    ]
    bounds = np.array([0.0, 0.0, CHUNK_SIZE, CHUNK_SIZE])
    if xz:
        p = np.vstack(xz)
        bounds[:2] = np.minimum(bounds[:2], p.min(axis=0))
        bounds[2:] = np.maximum(bounds[2:], p.max(axis=0))
    if np.array_equal(bounds, [0, 0, CHUNK_SIZE, CHUNK_SIZE]):
        return {
            "file": terrain_level["file"],
            "boundsLocal": [0, 0, CHUNK_SIZE, CHUNK_SIZE],
            "width": 512,
            "height": 512,
            "bytes": terrain_level["bytes"],
            "sha256": terrain_level["sha256"],
        }
    x0, z0 = np.floor(bounds[:2])
    x1, z1 = np.ceil(bounds[2:])
    image = ortho.crop(west + x0, north - z1, west + x1, north - z0)
    density = 512 / CHUNK_SIZE
    scale = min(density, 1024 / max(x1 - x0, z1 - z0))
    size = (round((x1 - x0) * scale), round((z1 - z0) * scale))
    path = folder / "ortho_roof.jpg"
    image.resize(size, Image.Resampling.LANCZOS).save(path, quality=82)
    return {
        "file": f"chunks/{cid}/ortho_roof.jpg",
        "boundsLocal": [int(x0), int(z0), int(x1), int(z1)],
        "width": size[0],
        "height": size[1],
        **digest_file(path),
    }


def game_to_world_affine(game: GameMap) -> dict:
    gx, gz = np.meshgrid(np.linspace(-400, 500, 19), np.linspace(-450, 600, 22))
    source = np.column_stack([gx.ravel(), gz.ravel()])
    utm = game.to_utm(source)
    world = np.column_stack([utm[:, 0] - E0, N0 - utm[:, 1]])
    design = np.column_stack([source, np.ones(len(source))])
    solution, *_ = np.linalg.lstsq(design, world, rcond=None)
    residual = np.linalg.norm(design @ solution - world, axis=1)
    return {
        "worldX": rounded(solution[:, 0], 8),
        "worldZ": rounded(solution[:, 1], 8),
        "usage": "worldX = a*gameX + b*gameZ + c; worldZ likewise",
        "maxResidualM": round(float(residual.max()), 4),
    }


def build_chunks(
    out: Path,
    chunks: list[tuple[int, int]],
    terrain: Terrain,
    ortho: Ortho,
    buildings: list[dict],
    detail_ids: set[str],
) -> tuple[list[dict], dict]:
    centroids = {b["id"]: footprint_centroid(b) for b in buildings}
    n = round(CHUNK_SIZE / SPACING) + 1
    chunk_terrain_bytes = n * n * 2

    entries: list[dict] = []
    packed_chunks: list[np.ndarray] = []
    chunk_order: list[str] = []

    for idx, (ix, iy) in enumerate(chunks):
        cid = f"c_{ix}_{iy}"
        west, south = ix * CHUNK_SIZE, iy * CHUNK_SIZE
        east, north = west + CHUNK_SIZE, south + CHUNK_SIZE
        folder = out / "chunks" / cid
        folder.mkdir(parents=True, exist_ok=True)

        es = west + np.arange(n) * SPACING
        ns = north - np.arange(n) * SPACING
        heights = terrain.sample(*np.meshgrid(es, ns))
        encoded = np.rint((heights - H0) / HEIGHT_SCALE).astype("<i2")
        raw_terrain = encoded.tobytes()
        assert len(raw_terrain) == chunk_terrain_bytes
        packed_chunks.append(encoded)
        chunk_order.append(cid)

        image = ortho.crop(west, south, east, north)
        levels = [512] + ([image.width] if cid in detail_ids else [])
        textures = []
        for size in levels:
            name = f"ortho_{size}.jpg"
            scaled = image if size == image.width else image.resize((size, size), Image.Resampling.LANCZOS)
            scaled.save(folder / name, quality=82)
            textures.append({
                "file": f"chunks/{cid}/{name}",
                "size": size,
                "metresPerPixel": CHUNK_SIZE / size,
                **digest_file(folder / name),
            })

        inside = sorted(
            (
                b for b in buildings
                if west <= centroids[b["id"]][0] < east and south <= centroids[b["id"]][1] < north
            ),
            key=lambda b: b["id"],
        )
        payload = {
            "schema": SCHEMA_VERSION,
            "chunk": cid,
            "buildings": chunk_buildings(inside, west, north),
        }
        encoded_payload = encode_buildings_payload(payload)
        (folder / "buildings.json").write_text(
            dumps_buildings_json(encoded_payload),
            encoding="utf-8",
            newline="\n",
        )

        roof_texture = roof_drape(folder, cid, ortho, payload["buildings"], west, north, textures[0])
        entries.append({
            "id": cid,
            "ix": ix,
            "iy": iy,
            "originUtm": [west, north],
            "boundsUtm": [west, south, east, north],
            "worldPosition": [west - E0, 0, N0 - north],
            "terrain": {
                "file": "heights.bin",
                "byteOffset": idx * chunk_terrain_bytes,
                "encoding": "int16-le",
                "width": n,
                "height": n,
                "spacing": SPACING,
                "scale": HEIGHT_SCALE,
                "offset": 0.0,
                "minY": round(float(encoded.min()) * HEIGHT_SCALE, 2),
                "maxY": round(float(encoded.max()) * HEIGHT_SCALE, 2),
                "bytes": chunk_terrain_bytes,
                "sha256": sha256_bytes(raw_terrain),
            },
            "ortho": textures,
            "roofTexture": roof_texture,
            "buildings": {
                "file": f"chunks/{cid}/buildings.json",
                "count": len(inside),
                "surfaces": sum(len(b["surfaces"]) for b in payload["buildings"]),
                **digest_file(folder / "buildings.json"),
            },
        })

    heights_bin_path = out / "heights.bin"
    heights_blob = encode_heights_blob(packed_chunks)
    assert len(heights_blob) == len(packed_chunks) * chunk_terrain_bytes
    heights_bin_path.write_bytes(heights_blob)

    heights_pack = {
        "file": "heights.bin",
        "encoding": HEIGHTS_ENCODING,
        "chunkCount": len(entries),
        "gridWidth": n,
        "gridHeight": n,
        "spacing": SPACING,
        "scale": HEIGHT_SCALE,
        "offset": 0.0,
        "chunkOrder": chunk_order,
        "bytes": len(heights_blob),
        "sha256": sha256_bytes(heights_blob),
    }
    return entries, heights_pack


def route_payload(game: GameMap, terrain: Terrain, pass_through: list[dict]) -> dict:
    out = {
        "schema": SCHEMA_VERSION,
        "attribution": "© OpenStreetMap contributors (ODbL 1.0); heights: Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0",
        "gameToWorld": game_to_world_affine(game),
        "passThrough": pass_through,
    }
    for name, line in game.route_utm().items():
        y = terrain.sample(line[:, 0], line[:, 1]) - H0
        out[name] = [rounded(p) for p in np.column_stack([line[:, 0] - E0, y, N0 - line[:, 1]])]
    spawn = game.to_utm([game.data["spawn"]["position"]])[0]
    out["spawn"] = rounded([spawn[0] - E0, float(terrain.sample(spawn[0], spawn[1])) - H0, N0 - spawn[1]])
    return out


def landmark_records(buildings: list[dict]) -> list[dict]:
    records = []
    for spec in LANDMARKS:
        b = find_landmark(buildings, spec["address"])
        c = footprint_centroid(b)
        lon, lat = utm_to_lonlat(*c)
        base = float(ground_points(b)[:, 2].min())
        top = max(float(r[:, 2].max()) for s in b["surfaces"] for r in s["rings"])
        record = {
            "key": spec["key"],
            "label": spec["label"],
            "lod2Id": b["id"],
            "addresses": b["addresses"],
            "utm": rounded(c, 1),
            "lonLat": [round(float(lon), 6), round(float(lat), 6)],
            "world": rounded([c[0] - E0, base - H0, N0 - c[1]]),
            "chunk": f"c_{int(c[0] // CHUNK_SIZE)}_{int(c[1] // CHUNK_SIZE)}",
            "footprintAreaM2": round(footprint_area(b)),
            "baseNHN": round(base, 2),
            "measuredHeightM": b["measuredHeight"],
            "roofTopAboveBaseM": round(top - base, 2),
        }
        if spec["osmWay"]:
            record["osmWay"] = spec["osmWay"]
            record["osmMinusLod2CentroidM"] = rounded(osm_centroid(spec["osmWay"]) - c, 1)
        records.append(record)
    return records


def verify_osm_pin(osm_path: Path) -> str:
    source = json.loads((REPO_ROOT / "data/osm/SOURCE.json").read_text(encoding="utf-8"))
    actual = hashlib.sha256(osm_path.read_bytes()).hexdigest().upper()
    expected = str(source["rawXmlSha256"]).upper()
    if actual != expected:
        raise SystemExit(f"OSM XML SHA-256 mismatch: expected {expected}, got {actual}")
    return actual


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=REPO_ROOT / "assets/world/campus")
    parser.add_argument("--osm", type=Path, default=None)
    args = parser.parse_args()

    out = args.out.resolve()
    if out.exists():
        if any(out.iterdir()) and not (out / "manifest.json").is_file():
            raise SystemExit(f"refusing to replace {out}: it is not a previous campus output")
        shutil.rmtree(out)
    out.mkdir(parents=True)

    osm_path = resolve_osm_xml(args.osm)
    verify_osm_pin(osm_path)

    print("Loading 4-cell LGL terrain, buildings, and OSM ways...", flush=True)
    game = GameMap()
    terrain = Terrain(ACTIVE_TILE_KEYS)
    ortho = Ortho(ACTIVE_TILE_KEYS)
    all_buildings, _ = load_buildings(ACTIVE_TILE_KEYS)
    osm_ways = load_osm_ways(osm_path)

    # Mandatory Track A gate: fail on any unreviewed public-road overlap across all 4 cells.
    assert_no_unreviewed_overlaps(all_buildings, osm_ways)
    print("Overlap audit gate passed.", flush=True)

    # Filter out reviewed non-building bridge-deck anomalies (e.g. DEBW_B010000BV98)
    buildings = [b for b in all_buildings if b["id"] not in EXCLUDED_BUILDINGS]
    excluded_count = len(all_buildings) - len(buildings)
    if excluded_count:
        print(f"Excluded {excluded_count} reviewed bridge-deck solid anomaly(ies): {sorted(EXCLUDED_BUILDINGS)}", flush=True)

    route_utm = game.route_utm()
    loop_world_xz = np.column_stack([route_utm["loop"][:, 0] - E0, N0 - route_utm["loop"][:, 1]])
    pass_through = build_pass_through_specs(osm_ways, loop_world_xz)

    landmarks = landmark_records(buildings)
    chunks = chunk_grid()
    detail = {r["chunk"] for r in landmarks if r["key"] in ("nwz_i", "nwz_ii")}
    entries, heights_pack = build_chunks(out, chunks, terrain, ortho, buildings, detail)

    write_json(out / "route.json", route_payload(game, terrain, pass_through))
    write_json(out / "landmarks.json", {
        "schema": SCHEMA_VERSION,
        "attribution": "Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert); OSM cross-check © OpenStreetMap contributors",
        "landmarks": landmarks,
    })

    sources_doc = json.loads((WORLD_SCRIPTS_DIR / "sources.json").read_text(encoding="utf-8"))
    flat_sources = {
        f"{cell}:{ds}": {"url": spec["url"], "sha256": spec["sha256"]}
        for cell in sources_doc["tileCells"]
        for ds, spec in sources_doc["cells"][cell].items()
    }
    write_json(out / "manifest.json", {
        "schema": SCHEMA_VERSION,
        "region": "uni-stuttgart-vaihingen",
        "crs": "EPSG:25832",
        "verticalDatum": "DHHN2016 (NHN)",
        "unit": "metre",
        "regionOriginUtm": [E0, N0],
        "heightOrigin": H0,
        "axes": "x east, y up, z south",
        "chunkSize": CHUNK_SIZE,
        "attribution": [
            sources_doc["license"]["attribution"],
            "© OpenStreetMap contributors (route.json only)",
        ],
        "license": sources_doc["license"]["url"],
        "modifications": "Cropped, resampled, packed, re-projected to local coordinates and JPEG-compressed from LGL originals.",
        "sources": flat_sources,
        "heightsPack": heights_pack,
        "replacements": [],
        "route": "route.json",
        "landmarks": "landmarks.json",
        "chunks": entries,
    })

    # Apply the reproducible gameplay road-bed correction after exact source generation.
    apply_correction(out,terrain)

    # Override root `.gitattributes` (`assets/world/** text eol=lf`) so binary payloads
    # are never CRLF/LF-mangled by Git on commit or checkout.
    (out / ".gitattributes").write_text(
        "*.bin -text -eol -diff -merge\n*.jpg -text -eol -diff -merge\n*.json text eol=lf\n",
        encoding="utf-8",
        newline="\n",
    )

    total_bytes = sum(p.stat().st_size for p in out.rglob("*") if p.is_file())
    total_bldgs = sum(e["buildings"]["count"] for e in entries)
    total_surfs = sum(e["buildings"]["surfaces"] for e in entries)
    distinct_roof = sum(1 for e in entries if e["roofTexture"]["file"] != e["ortho"][0]["file"])
    print(
        f"Built {len(entries)} chunks, {total_bldgs} buildings, {total_surfs} surfaces, "
        f"{distinct_roof} distinct roof textures, heights.bin={heights_pack['bytes']} B, "
        f"total={total_bytes} B ({total_bytes / (1024 * 1024):.2f} MiB) in {out}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
