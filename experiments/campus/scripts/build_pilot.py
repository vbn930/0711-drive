"""Cut the source tiles into 250 m runtime chunks along the game route.

Outputs fixtures/pilot/ (schema campus-tile 0.1), reports/comparison.json and
two overlay images for visual registration checks. Deterministic for a given
source cache and requirements.txt.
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
from PIL import Image, ImageDraw  # noqa: E402

from common import (CHUNK_SIZE, E0, H0, N0, ROOT, GameMap, Ortho, Terrain, densify,  # noqa: E402
                    footprint_area, footprint_centroid, ground_points, load_buildings, lonlat_to_utm, utm_to_lonlat,
                    write_json)

SPACING = 2.5  # 100 cells per chunk: strides 2, 4, 5, 10 give coarser LODs
ROUTE_BUFFER = 100.0
HEIGHT_SCALE = 0.01

# Landmarks checked by official address. osmWay is an independent second source.
LANDMARKS = [
    {"key": "nwz_i", "label": "NWZ I (Pfaffenwaldring 55)", "address": "Pfaffenwaldring 55", "osmWay": "23691950"},
    {"key": "nwz_ii", "label": "NWZ II (Pfaffenwaldring 57)", "address": "Pfaffenwaldring 57", "osmWay": "23691949"},
    {"key": "informatik", "label": "Informatik (Universitätsstraße 38)", "address": "Universitätsstraße 38",
     "osmWay": None},
    {"key": "pwr47", "label": "Pfaffenwaldring 47", "address": "Pfaffenwaldring 47", "osmWay": None},
    {"key": "iz", "label": "Internationales Zentrum (Pfaffenwaldring 60)", "address": "Pfaffenwaldring 60",
     "osmWay": "23691955"},
    {"key": "hds", "label": "Haus der Studierenden (Pfaffenwaldring 5C)", "address": "Pfaffenwaldring 5C",
     "osmWay": "455293193"},
]


def rounded(values, digits=2):
    return [round(float(v), digits) for v in values]


def digest(path: Path) -> dict:
    data = path.read_bytes()
    return {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def has_address(building: dict, address: str) -> bool:
    for label in building["addresses"]:
        street, _, numbers = label.rpartition(" ")
        wanted_street, _, wanted = address.rpartition(" ")
        if street == wanted_street and wanted.lower() in [n.strip(",").lower() for n in numbers.split()]:
            return True
        # Multi-number labels look like "Pfaffenwaldring 57, 57A".
        if label.split(",")[0].strip().lower() == address.lower():
            return True
    return False


def find_landmark(buildings, address):
    hits = [b for b in buildings if has_address(b, address)]
    if not hits:
        raise SystemExit(f"landmark address not found in LoD2: {address}")
    return max(hits, key=footprint_area)


def polygon_centroid(ring: np.ndarray) -> tuple[np.ndarray, float]:
    """Area-weighted centroid and area (a vertex mean drifts with uneven vertex spacing)."""
    p = ring - ring[0]
    q = np.roll(p, -1, axis=0)
    cross = p[:, 0] * q[:, 1] - q[:, 0] * p[:, 1]
    return ((p + q) * cross[:, None]).sum(axis=0) / (3 * cross.sum()) + ring[0], abs(float(cross.sum())) / 2


def osm_centroid(way_id: str, game: GameMap):
    extract = json.loads((ROOT.parent.parent / "data/osm/campus-extract.json").read_text(encoding="utf-8"))
    nodes = {n["id"]: n for n in extract["nodes"]}
    way = next(w for w in extract["ways"] if w["id"] == way_id)
    ring = np.array([[nodes[i]["lon"], nodes[i]["lat"]] for i in way["nds"][:-1]])
    e, n = lonlat_to_utm(ring[:, 0], ring[:, 1])
    return polygon_centroid(np.column_stack([e, n]))[0]


def select_chunks(route) -> list[tuple[int, int]]:
    points = np.vstack([densify(line, 5.0) for line in route.values()])
    lo = np.floor((points.min(axis=0) - ROUTE_BUFFER) / CHUNK_SIZE).astype(int)
    hi = np.floor((points.max(axis=0) + ROUTE_BUFFER) / CHUNK_SIZE).astype(int)
    chosen = []
    for iy in range(hi[1], lo[1] - 1, -1):
        for ix in range(lo[0], hi[0] + 1):
            west, south = ix * CHUNK_SIZE, iy * CHUNK_SIZE
            dx = np.maximum(np.maximum(west - points[:, 0], 0), points[:, 0] - (west + CHUNK_SIZE))
            dy = np.maximum(np.maximum(south - points[:, 1], 0), points[:, 1] - (south + CHUNK_SIZE))
            if np.hypot(dx, dy).min() <= ROUTE_BUFFER:
                chosen.append((ix, iy))
    return chosen


def chunk_buildings(buildings, west, north):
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


def roof_drape(folder: Path, cid: str, ortho: Ortho, local_buildings, west, north, terrain_level) -> dict:
    """Ortho rectangle covering every roof of the chunk, which may overhang it.

    Buildings belong to one chunk by centroid, so large roofs reach into the
    neighbours. Returns bounds in chunk-local x/z for planar roof UVs.
    """
    xz = [np.asarray(r).reshape(-1, 3)[:, [0, 2]]
          for b in local_buildings for s in b["surfaces"] if s["kind"] == "roof" for r in s["rings"]]
    bounds = np.array([0.0, 0.0, CHUNK_SIZE, CHUNK_SIZE])
    if xz:
        p = np.vstack(xz)
        bounds[:2] = np.minimum(bounds[:2], p.min(axis=0))
        bounds[2:] = np.maximum(bounds[2:], p.max(axis=0))
    if np.array_equal(bounds, [0, 0, CHUNK_SIZE, CHUNK_SIZE]):
        return {"file": terrain_level["file"], "boundsLocal": [0, 0, CHUNK_SIZE, CHUNK_SIZE],
                "width": 512, "height": 512, "bytes": terrain_level["bytes"], "sha256": terrain_level["sha256"]}
    # Snap outwards to whole metres so the 0.2 m source crop stays exact.
    x0, z0 = np.floor(bounds[:2])
    x1, z1 = np.ceil(bounds[2:])
    image = ortho.crop(west + x0, north - z1, west + x1, north - z0)
    density = 512 / CHUNK_SIZE
    scale = min(density, 1024 / max(x1 - x0, z1 - z0))
    size = (round((x1 - x0) * scale), round((z1 - z0) * scale))
    path = folder / "ortho_roof.jpg"
    image.resize(size, Image.Resampling.LANCZOS).save(path, quality=82)
    return {"file": f"chunks/{cid}/ortho_roof.jpg", "boundsLocal": [int(x0), int(z0), int(x1), int(z1)],
            "width": size[0], "height": size[1], **digest(path)}


def build_chunks(out: Path, chunks, terrain: Terrain, ortho: Ortho, buildings, detail_ids) -> list[dict]:
    centroids = {b["id"]: footprint_centroid(b) for b in buildings}
    entries = []
    for ix, iy in chunks:
        cid = f"c_{ix}_{iy}"
        west, south = ix * CHUNK_SIZE, iy * CHUNK_SIZE
        east, north = west + CHUNK_SIZE, south + CHUNK_SIZE
        folder = out / "chunks" / cid
        folder.mkdir(parents=True)

        n = round(CHUNK_SIZE / SPACING) + 1
        es = west + np.arange(n) * SPACING
        ns = north - np.arange(n) * SPACING
        heights = terrain.sample(*np.meshgrid(es, ns))
        encoded = np.rint((heights - H0) / HEIGHT_SCALE).astype("<i2")
        (folder / "terrain.i16").write_bytes(encoded.tobytes())

        image = ortho.crop(west, south, east, north)
        levels = [512] + ([image.width] if cid in detail_ids else [])
        textures = []
        for size in levels:
            name = f"ortho_{size}.jpg"
            scaled = image if size == image.width else image.resize((size, size), Image.Resampling.LANCZOS)
            scaled.save(folder / name, quality=82)
            textures.append({"file": f"chunks/{cid}/{name}", "size": size,
                             "metresPerPixel": CHUNK_SIZE / size, **digest(folder / name)})

        inside = sorted(
            (b for b in buildings
             if west <= centroids[b["id"]][0] < east and south <= centroids[b["id"]][1] < north),
            key=lambda b: b["id"])
        payload = {"schema": "campus-tile/0.1", "chunk": cid, "buildings": chunk_buildings(inside, west, north)}
        (folder / "buildings.json").write_text(
            json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")

        roof_texture = roof_drape(folder, cid, ortho, payload["buildings"], west, north, textures[0])
        entries.append({
            "id": cid, "ix": ix, "iy": iy,
            "originUtm": [west, north],
            "boundsUtm": [west, south, east, north],
            "worldPosition": [west - E0, 0, N0 - north],
            "terrain": {
                "file": f"chunks/{cid}/terrain.i16", "encoding": "int16-le", "width": n, "height": n,
                "spacing": SPACING, "scale": HEIGHT_SCALE, "offset": 0.0,
                "minY": round(float(encoded.min()) * HEIGHT_SCALE, 2),
                "maxY": round(float(encoded.max()) * HEIGHT_SCALE, 2),
                **digest(folder / "terrain.i16"),
            },
            "ortho": textures,
            "roofTexture": roof_texture,
            "buildings": {
                "file": f"chunks/{cid}/buildings.json", "count": len(inside),
                "surfaces": sum(len(b["surfaces"]) for b in payload["buildings"]),
                **digest(folder / "buildings.json"),
            },
        })
    return entries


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


# Roads that run underneath a building. LoD2 solids reach the ground there, so a
# viewer must open them. Clearance is an assumption, not a measurement.
PASS_THROUGH = [{
    "buildingId": "DEBW_5221000Qycz", "address": "Pfaffenwaldring 45",
    "evidence": "OSM way 356963670 covered=colonnade; LoD2 footprint contains the loop centreline",
    "assumedClearanceM": 4.5, "corridorHalfWidthM": 5.0,
}]


def covering_buildings(buildings, game: GameMap) -> set[str]:
    """Ids of buildings whose ground polygons contain route centreline points."""
    points = np.vstack([densify(line, 1.0) for line in game.route_utm().values()])
    found = set()
    for b in buildings:
        for s in b["surfaces"]:
            if s["kind"] != "ground":
                continue
            ring = s["rings"][0][:, :2]
            lo, hi = ring.min(axis=0), ring.max(axis=0)
            for x, y in points[((points >= lo) & (points <= hi)).all(axis=1)]:
                a, c = ring, np.roll(ring, -1, axis=0)
                cross = (a[:, 1] > y) != (c[:, 1] > y)
                xs = a[cross, 0] + (y - a[cross, 1]) * (c[cross, 0] - a[cross, 0]) / (c[cross, 1] - a[cross, 1])
                if (x < xs).sum() % 2:
                    found.add(b["id"])
                    break
    return found


def route_payload(game: GameMap, terrain: Terrain) -> dict:
    out = {
        "schema": "campus-tile/0.1",
        "attribution": "© OpenStreetMap contributors (ODbL 1.0); heights: Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0",
        "gameToWorld": game_to_world_affine(game),
        "passThrough": PASS_THROUGH,
    }
    for name, line in game.route_utm().items():
        y = terrain.sample(line[:, 0], line[:, 1]) - H0
        out[name] = [rounded(p) for p in np.column_stack([line[:, 0] - E0, y, N0 - line[:, 1]])]
    spawn = game.to_utm([game.data["spawn"]["position"]])[0]
    out["spawn"] = rounded([spawn[0] - E0, float(terrain.sample(spawn[0], spawn[1])) - H0, N0 - spawn[1]])
    return out


def landmark_records(game: GameMap, buildings) -> list[dict]:
    records = []
    for spec in LANDMARKS:
        b = find_landmark(buildings, spec["address"])
        c = footprint_centroid(b)
        lon, lat = utm_to_lonlat(*c)
        base = float(ground_points(b)[:, 2].min())
        top = max(float(r[:, 2].max()) for s in b["surfaces"] for r in s["rings"])
        record = {
            "key": spec["key"], "label": spec["label"], "lod2Id": b["id"], "addresses": b["addresses"],
            "utm": rounded(c, 1), "lonLat": [round(float(lon), 6), round(float(lat), 6)],
            "world": rounded([c[0] - E0, base - H0, N0 - c[1]]),
            "chunk": f"c_{int(c[0] // CHUNK_SIZE)}_{int(c[1] // CHUNK_SIZE)}",
            "footprintAreaM2": round(footprint_area(b)), "baseNHN": round(base, 2),
            "measuredHeightM": b["measuredHeight"], "roofTopAboveBaseM": round(top - base, 2),
        }
        if spec["osmWay"]:
            record["osmWay"] = spec["osmWay"]
            record["osmMinusLod2CentroidM"] = rounded(osm_centroid(spec["osmWay"], game) - c, 1)
        records.append(record)
    return records


def compare_with_game(game: GameMap, buildings, terrain: Terrain, landmarks) -> dict:
    centres = np.array([footprint_centroid(b) for b in buildings])
    by_key = {r["key"]: r for r in landmarks}
    game_keys = {"nwz_i": "nwz_i", "nwz_ii": "nwz_ii", "informatik": "informatik",
                 "internationales_zentrum": "iz", "haus_der_studierenden": "hds"}
    rows, distances = [], []
    for gb in game.data["buildings"]:
        c, area = polygon_centroid(game.to_utm(gb["polygon"]))
        distances.append(float(np.linalg.norm(centres - c, axis=1).min()))
        key = game_keys.get(gb["landmarkKey"])
        if key:
            real = by_key[key]
            rows.append({
                "gameKey": gb["landmarkKey"], "gameLabel": gb["name"], "gameAddress": gb["address"],
                "gameHeightM": gb["height"], "lod2HeightM": real["measuredHeightM"],
                "centroidOffsetM": round(float(np.linalg.norm(c - np.array(real["utm"]))), 1),
                "gameFootprintM2": round(area),
                "lod2FootprintM2": real["footprintAreaM2"],
            })
    distances = np.array(distances)
    wrong = next(b for b in game.data["buildings"] if b["landmarkKey"] == "informatik")
    centre = polygon_centroid(game.to_utm(wrong["polygon"]))[0]
    actually = buildings[int(np.linalg.norm(centres - centre, axis=1).argmin())]
    heights = terrain.sample(*densify(game.route_utm()["loop"], 1.0).T)
    return {
        "landmarks": rows,
        "gameBuildingLabelledInformatikIsReally": {"lod2Id": actually["id"], "addresses": actually["addresses"],
                                                   "osmWay": wrong["id"]},
        "gameBuildings": {
            "count": len(game.data["buildings"]),
            "nearestLod2CentroidWithin5m": int((distances <= 5).sum()),
            "within10m": int((distances <= 10).sum()),
            "medianM": round(float(np.median(distances)), 2),
        },
        "terrain": {"gameReliefM": 0.0, "realLoopReliefM": round(float(heights.max() - heights.min()), 2)},
    }


def overlay(path: Path, ortho: Ortho, buildings, game: GameMap, landmarks, bounds, mpp: float) -> None:
    west, south, east, north = bounds
    image = ortho.crop(west, south, east, north)
    image = image.resize((round((east - west) / mpp), round((north - south) / mpp)), Image.Resampling.LANCZOS)
    draw = ImageDraw.Draw(image)

    def px(points):
        return [((float(e) - west) / mpp, (north - float(n)) / mpp) for e, n in points]

    for b in buildings:
        for s in b["surfaces"]:
            if s["kind"] == "ground":
                draw.polygon(px(s["rings"][0][:, :2]), outline=(255, 220, 0))
    for line in game.route_utm().values():
        draw.line(px(line), fill=(255, 40, 40), width=2)
    wrong = next(b for b in game.data["buildings"] if b["landmarkKey"] == "informatik")
    ring = px(game.to_utm(wrong["polygon"]))
    draw.polygon(ring, outline=(0, 255, 255), width=3)
    draw.text((ring[0][0] + 4, ring[0][1] + 4), "game 'Informatik'", fill=(0, 255, 255),
              stroke_width=2, stroke_fill=(0, 0, 0))
    for record in landmarks:
        x, y = px([record["utm"]])[0]
        if 0 <= x < image.width and 0 <= y < image.height:
            draw.ellipse((x - 4, y - 4, x + 4, y + 4), fill=(255, 0, 255))
            draw.text((x + 7, y - 6), record["label"].replace("ß", "ss"), fill=(255, 255, 255),
                      stroke_width=2, stroke_fill=(0, 0, 0))
    credit = "DOP20/LoD2: Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 | route: (c) OpenStreetMap contributors"
    draw.text((6, image.height - 14), credit, fill=(255, 255, 255), stroke_width=2, stroke_fill=(0, 0, 0))
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, quality=80)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "fixtures/pilot")
    parser.add_argument("--no-reports", action="store_true", help="only write the chunk fixtures")
    args = parser.parse_args()

    out = args.out.resolve()
    if out.exists():
        if any(out.iterdir()) and not (out / "manifest.json").is_file():
            raise SystemExit(f"refusing to replace {out}: it is not a previous pilot output")
        shutil.rmtree(out)
    out.mkdir(parents=True)

    game, terrain, ortho = GameMap(), Terrain(), Ortho()
    buildings, _ = load_buildings()
    covering = covering_buildings(buildings, game)
    if covering != {p["buildingId"] for p in PASS_THROUGH}:
        raise SystemExit(f"buildings over the route changed, review PASS_THROUGH: {sorted(covering)}")
    landmarks = landmark_records(game, buildings)
    route = game.route_utm()
    chunks = select_chunks(route)
    ids = {f"c_{ix}_{iy}" for ix, iy in chunks}
    detail = {r["chunk"] for r in landmarks if r["key"] in ("nwz_i", "nwz_ii")}
    entries = build_chunks(out, chunks, terrain, ortho, buildings, detail)

    write_json(out / "route.json", route_payload(game, terrain))
    write_json(out / "landmarks.json", {
        "schema": "campus-tile/0.1",
        "attribution": "Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0; OSM cross-check © OpenStreetMap contributors",
        "landmarks": landmarks,
    })
    sources = json.loads((ROOT / "sources.json").read_text(encoding="utf-8"))
    write_json(out / "manifest.json", {
        "schema": "campus-tile/0.1",
        "region": "uni-stuttgart-vaihingen",
        "crs": "EPSG:25832", "verticalDatum": "DHHN2016 (NHN)", "unit": "metre",
        "regionOriginUtm": [E0, N0], "heightOrigin": H0,
        "axes": "x east, y up, z south",
        "chunkSize": CHUNK_SIZE,
        "attribution": [sources["license"]["attribution"], "© OpenStreetMap contributors (route.json only)"],
        "license": sources["license"]["url"],
        "modifications": "Cropped, resampled, re-projected to local coordinates and JPEG-compressed from LGL originals.",
        "sources": {k: {"url": v["url"], "sha256": v["sha256"]} for k, v in sources["datasets"].items()},
        "route": "route.json", "landmarks": "landmarks.json",
        "chunks": entries,
    })

    if not args.no_reports:
        write_json(ROOT / "reports/comparison.json", compare_with_game(game, buildings, terrain, landmarks))
        overlay(ROOT / "reports/overlay_loop.jpg", ortho, buildings, game, landmarks,
                (507300, 5398700, 508300, 5399900), 0.8)
        overlay(ROOT / "reports/overlay_nwz.jpg", ortho, buildings, game, landmarks,
                (507550, 5399030, 507800, 5399190), 0.2)

    total = sum(p.stat().st_size for p in out.rglob("*") if p.is_file())
    print(f"{len(ids)} chunks, {sum(e['buildings']['count'] for e in entries)} buildings, "
          f"{sum(e['buildings']['surfaces'] for e in entries)} surfaces, {total} bytes in {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
