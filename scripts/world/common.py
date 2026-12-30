"""Shared multi-cell geodata readers and coordinate transforms for v0.3 campus builds.

Self-contained production module under scripts/world/ (does not import from experiments/campus/).

Coordinate conventions:
  source CRS  EPSG:25832 (ETRS89 / UTM 32N) metres, heights DHHN2016 NHN metres
  chunk local x = east, y = up (H - H0), z = south; origin = chunk NW corner
  world       x = E - E0, y = H - H0, z = N0 - N
"""

from __future__ import annotations

import hashlib
import json
import os
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
from PIL import Image
from pyproj import Transformer

WORLD_SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = WORLD_SCRIPTS_DIR.parent.parent

Image.MAX_IMAGE_PIXELS = 40_000_000

# Tile grid limits live in one shared JSON constant (also read by src/world/worldBounds.ts).
WORLD_BOUNDS_DOC = json.loads((REPO_ROOT / "data/world-bounds.json").read_text(encoding="utf-8"))

# Region anchor (identical to v0.2 campus-tile/0.1)
E0, N0 = (float(v) for v in WORLD_BOUNDS_DOC["regionOriginUtm"])
H0 = 450.0
CHUNK_SIZE = int(WORLD_BOUNDS_DOC["chunkSize"])

CHUNK_IX_MIN, CHUNK_IX_MAX = int(WORLD_BOUNDS_DOC["chunkIxMin"]), int(WORLD_BOUNDS_DOC["chunkIxMax"])
CHUNK_IY_MIN, CHUNK_IY_MAX = int(WORLD_BOUNDS_DOC["chunkIyMin"]), int(WORLD_BOUNDS_DOC["chunkIyMax"])

WORLD_MIN_X = CHUNK_IX_MIN * CHUNK_SIZE - E0
WORLD_MAX_X = (CHUNK_IX_MAX + 1) * CHUNK_SIZE - E0
WORLD_MIN_Z = N0 - (CHUNK_IY_MAX + 1) * CHUNK_SIZE
WORLD_MAX_Z = N0 - CHUNK_IY_MIN * CHUNK_SIZE

# 3 km x 3 km active mosaic spanning all 4 LGL 2 km cells (505-5398, 507-5398, 505-5400, 507-5400)
# Covers E 506,000..509,000 and N 5,398,000..5,401,000 (with generous margin around the tile grid).
ACTIVE_TILE_KEYS: list[tuple[int, int]] = [
    (ek, nk)
    for ek in (506, 507, 508)
    for nk in (5398, 5399, 5400)
]
MOSAIC_W, MOSAIC_S, MOSAIC_E, MOSAIC_N = 506_000, 5_398_000, 509_000, 5_401_000

# All 16 1-km tiles across the 4 LGL 2 km cells (for full-cell auditing if requested).
ALL_FOUR_CELL_TILE_KEYS: list[tuple[int, int]] = [
    (ek, nk)
    for ek in (505, 506, 507, 508)
    for nk in (5398, 5399, 5400, 5401)
]

NS = {
    "core": "http://www.opengis.net/citygml/1.0",
    "bldg": "http://www.opengis.net/citygml/building/1.0",
    "gml": "http://www.opengis.net/gml",
    "xal": "urn:oasis:names:tc:ciq:xsdschema:xAL:2.0",
}

_to_utm = Transformer.from_crs("EPSG:4326", "EPSG:25832", always_xy=True)
_to_wgs = Transformer.from_crs("EPSG:25832", "EPSG:4326", always_xy=True)


def cache_dir() -> Path:
    override = os.environ.get("VD_GEODATA_CACHE")
    return Path(override) if override else Path.home() / ".cache" / "vaihingen-drive-geodata"


def resolve_osm_xml(explicit: Path | None = None) -> Path:
    candidates = [
        explicit,
        Path(os.environ["OSM_RAW_XML"]) if os.environ.get("OSM_RAW_XML") else None,
        REPO_ROOT / "data" / "osm" / "campus-raw.osm.xml",
        cache_dir() / "osm" / "campus-v03-raw.osm.xml",
    ]
    for p in candidates:
        if p is not None and p.is_file():
            return p
    raise SystemExit("Raw v0.3 OSM XML not found; run scripts/world/fetch-osm.py first.")


def lonlat_to_utm(lon, lat):
    return _to_utm.transform(lon, lat)


def utm_to_lonlat(e, n):
    return _to_wgs.transform(e, n)


def utm_to_world(e, n):
    return e - E0, N0 - n


def world_to_utm(x, z):
    return x + E0, N0 - z


def cell_for_1km(ek: int, nk: int) -> str:
    ce = ek if ek % 2 == 1 else ek - 1
    cn = nk if nk % 2 == 0 else nk - 1
    return f"{ce}-{cn}"


def chunk_grid() -> list[tuple[int, int]]:
    """Canonical chunk order: north-to-south (iy desc), west-to-east (ix asc)."""
    return [
        (ix, iy)
        for iy in range(CHUNK_IY_MAX, CHUNK_IY_MIN - 1, -1)
        for ix in range(CHUNK_IX_MIN, CHUNK_IX_MAX + 1)
    ]


def member(dataset: str, pattern: str) -> Path:
    hits = sorted((cache_dir() / "extracted" / dataset).glob(f"*/{pattern}"))
    if len(hits) != 1:
        raise SystemExit(
            f"expected one {dataset}/{pattern} in cache ({cache_dir()}), found {len(hits)}; run fetch-lgl.py first"
        )
    return hits[0]


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def digest_file(path: Path) -> dict:
    data = path.read_bytes()
    return {"bytes": len(data), "sha256": sha256_bytes(data)}


class GameMap:
    """Read-only view of the shipped v0.2 game map and its legacy affine projection."""

    def __init__(self) -> None:
        self.data = json.loads((REPO_ROOT / "src/data/campus-map.json").read_text(encoding="utf-8"))
        source = json.loads((REPO_ROOT / "data/osm/SOURCE.json").read_text(encoding="utf-8"))
        self.origin = source["origin"]
        self.kx = source["projection"]["xPerDegLon"]
        self.kz = source["projection"]["zPerDegLat"]

    def to_lonlat(self, x, z):
        return self.origin["lon"] + x / self.kx, self.origin["lat"] + z / self.kz

    def to_utm(self, points) -> np.ndarray:
        pts = np.asarray(points, dtype=float)
        lon, lat = self.to_lonlat(pts[:, 0], pts[:, 1])
        e, n = lonlat_to_utm(lon, lat)
        return np.column_stack([e, n])

    def route_utm(self) -> dict[str, np.ndarray]:
        loop = self.to_utm(self.data["loop"]["points"])
        return {
            "loop": np.vstack([loop, loop[:1]]),
            "spur": self.to_utm(self.data["spur"]["points"]),
        }


def densify(line: np.ndarray, step: float) -> np.ndarray:
    out = [line[0]]
    for a, b in zip(line[:-1], line[1:]):
        n = max(1, int(np.ceil(np.linalg.norm(b - a) / step)))
        out.extend(a + (b - a) * (i / n) for i in range(1, n + 1))
    return np.array(out)


class Terrain:
    """3 km x 3 km DGM1 mosaic covering all world chunks across 4 LGL cells.

    Row 0 is north (MOSAIC_N - 0.5); col 0 is west (MOSAIC_W + 0.5).
    """

    def __init__(self, tile_keys: list[tuple[int, int]] = ACTIVE_TILE_KEYS) -> None:
        width = MOSAIC_E - MOSAIC_W
        height = MOSAIC_N - MOSAIC_S
        self.grid = np.full((height, width), np.nan, dtype=np.float32)
        self.tile_stats: dict[str, dict] = {}
        for ek, nk in tile_keys:
            path = member("dgm1", f"dgm1_32_{ek}_{nk}_1_bw_*.xyz")
            raw = np.fromstring(path.read_bytes().decode("ascii"), sep=" ", dtype=np.float64).reshape(-1, 3)
            col = np.rint(raw[:, 0] - 0.5 - MOSAIC_W).astype(int)
            row = np.rint(MOSAIC_N - raw[:, 1] - 0.5).astype(int)
            self.grid[row, col] = raw[:, 2]
            self.tile_stats[f"{ek}_{nk}"] = {
                "cell": cell_for_1km(ek, nk),
                "file": path.name,
                "points": int(len(raw)),
                "z": [float(raw[:, 2].min()), float(raw[:, 2].max())],
            }
        if np.isnan(self.grid).any():
            missing = int(np.isnan(self.grid).sum())
            raise SystemExit(f"Terrain mosaic has {missing} NaN cells")

    def sample(self, e, n) -> np.ndarray:
        """Bilinear height (NHN metres) at UTM positions."""
        col = np.asarray(e, dtype=float) - MOSAIC_W - 0.5
        row = MOSAIC_N - np.asarray(n, dtype=float) - 0.5
        h, w = self.grid.shape
        c0 = np.clip(np.floor(col).astype(int), 0, w - 2)
        r0 = np.clip(np.floor(row).astype(int), 0, h - 2)
        fc = np.clip(col - c0, 0.0, 1.0)
        fr = np.clip(row - r0, 0.0, 1.0)
        g = self.grid
        top = g[r0, c0] * (1.0 - fc) + g[r0, c0 + 1] * fc
        bottom = g[r0 + 1, c0] * (1.0 - fc) + g[r0 + 1, c0 + 1] * fc
        return top * (1.0 - fr) + bottom * fr


class Ortho:
    """3 km x 3 km DOP20 mosaic (0.2 m pixels), loaded 1 km tile by tile on demand."""

    GSD = 0.2

    def __init__(self, tile_keys: list[tuple[int, int]] = ACTIVE_TILE_KEYS) -> None:
        self._tile_keys = list(tile_keys)
        self._cache: dict[tuple[int, int], Image.Image] = {}

    def _tile(self, ek: int, nk: int) -> Image.Image:
        if (ek, nk) not in self._cache:
            with Image.open(member("dop20", f"dop20rgb_32_{ek}_{nk}_1_bw_*.tif")) as image:
                self._cache[(ek, nk)] = image.convert("RGB")
        return self._cache[(ek, nk)]

    def crop(self, west: float, south: float, east: float, north: float) -> Image.Image:
        """Native-resolution crop (0.2 m GSD). Bounds must be multiples of 0.2 m."""
        width = round((east - west) / self.GSD)
        height = round((north - south) / self.GSD)
        canvas = Image.new("RGB", (width, height), (255, 0, 255))
        covered = 0
        for ek, nk in self._tile_keys:
            tw, ts = ek * 1000, nk * 1000
            x0, x1 = max(west, tw), min(east, tw + 1000)
            y0, y1 = max(south, ts), min(north, ts + 1000)
            if x0 >= x1 or y0 >= y1:
                continue
            box = tuple(round(v / self.GSD) for v in (x0 - tw, ts + 1000 - y1, x1 - tw, ts + 1000 - y0))
            part = self._tile(ek, nk).crop(box)
            canvas.paste(part, (round((x0 - west) / self.GSD), round((north - y1) / self.GSD)))
            covered += part.width * part.height
        if covered != width * height:
            raise SystemExit(f"ortho crop {west},{south},{east},{north} leaves the active mosaic")
        return canvas


def _ring(element) -> np.ndarray:
    pos_list = element.find("gml:LinearRing/gml:posList", NS)
    if pos_list is not None:
        values = [float(v) for v in pos_list.text.split()]
    else:
        values = [float(v) for pos in element.findall("gml:LinearRing/gml:pos", NS) for v in pos.text.split()]
    points = np.array(values, dtype=float).reshape(-1, 3)
    if len(points) > 1 and np.allclose(points[0], points[-1]):
        points = points[:-1]
    return points


def _surfaces(node) -> list[dict]:
    out = []
    for bounded in node.findall("bldg:boundedBy", NS):
        for surface in bounded:
            kind = surface.tag.rsplit("}", 1)[1].replace("Surface", "").lower()
            for polygon in surface.iter(f"{{{NS['gml']}}}Polygon"):
                exterior = polygon.find("gml:exterior", NS)
                out.append({
                    "kind": kind,
                    "rings": [_ring(exterior)] + [_ring(i) for i in polygon.findall("gml:interior", NS)],
                })
    return out


def _text(node, path: str):
    found = node.find(path, NS)
    return found.text.strip() if found is not None and found.text else None


def load_buildings(tile_keys: list[tuple[int, int]] = ACTIVE_TILE_KEYS) -> tuple[list[dict], dict]:
    """Load LoD2 buildings across the requested 1 km tiles, deduplicated by GML ID."""
    buildings_by_id: dict[str, dict] = {}
    files: dict[str, dict] = {}
    for ek, nk in tile_keys:
        path = member("lod2", f"LoD2_32_{ek}_{nk}_1_BW.gml")
        root = ET.parse(path).getroot()
        envelope = root.find("gml:boundedBy/gml:Envelope", NS)
        count = parts_total = 0
        for node in root.iterfind("core:cityObjectMember/bldg:Building", NS):
            bid = node.get(f"{{{NS['gml']}}}id")
            if not bid or bid in buildings_by_id:
                continue
            parts = node.findall("bldg:consistsOfBuildingPart/bldg:BuildingPart", NS)
            count += 1
            parts_total += len(parts)
            surfaces, heights = _surfaces(node), []
            for item in [node] + parts:
                value = _text(item, "bldg:measuredHeight")
                if value is not None:
                    heights.append(float(value))
            for part in parts:
                surfaces.extend(_surfaces(part))
            addresses = []
            for address in node.findall("bldg:address", NS):
                street = address.find(".//xal:ThoroughfareName", NS)
                number = address.find(".//xal:ThoroughfareNumber", NS)
                if street is not None and street.text:
                    label = street.text.strip()
                    if number is not None and number.text:
                        parts_of_number = [t.strip() for t in number.text.split(",")]
                        cleaned = ", ".join(t for t in parts_of_number if t and t != "null")
                        if cleaned:
                            label += " " + cleaned
                    addresses.append(label)
            buildings_by_id[bid] = {
                "id": bid,
                "tile": f"{ek}_{nk}",
                "cell": cell_for_1km(ek, nk),
                "function": _text(node, "bldg:function"),
                "measuredHeight": max(heights) if heights else None,
                "addresses": addresses,
                "parts": len(parts),
                "surfaces": surfaces,
            }
        files[f"{ek}_{nk}"] = {
            "cell": cell_for_1km(ek, nk),
            "file": path.name,
            "srsName": envelope.get("srsName") if envelope is not None else None,
            "buildings": count,
            "buildingParts": parts_total,
        }
    buildings = [buildings_by_id[k] for k in sorted(buildings_by_id)]
    return buildings, files


def ground_points(building: dict) -> np.ndarray:
    rings = [s["rings"][0] for s in building["surfaces"] if s["kind"] == "ground"]
    return np.vstack(rings) if rings else np.vstack([r for s in building["surfaces"] for r in s["rings"]])


def footprint_centroid(building: dict) -> np.ndarray:
    """Area-weighted centroid (E, N) of the ground polygons."""
    total, acc = 0.0, np.zeros(2)
    for surface in building["surfaces"]:
        if surface["kind"] != "ground":
            continue
        ring = surface["rings"][0][:, :2]
        base = ring[0].copy()
        p = ring - base
        q = np.roll(p, -1, axis=0)
        cross = p[:, 0] * q[:, 1] - q[:, 0] * p[:, 1]
        area = cross.sum() / 2
        if abs(area) < 1e-6:
            continue
        centre = ((p + q) * cross[:, None]).sum(axis=0) / (6 * area) + base
        total += abs(area)
        acc += centre * abs(area)
    return acc / total if total else ground_points(building)[:, :2].mean(axis=0)


def footprint_area(building: dict) -> float:
    area = 0.0
    for surface in building["surfaces"]:
        if surface["kind"] != "ground":
            continue
        p = surface["rings"][0][:, :2] - surface["rings"][0][0, :2]
        q = np.roll(p, -1, axis=0)
        area += abs((p[:, 0] * q[:, 1] - q[:, 0] * p[:, 1]).sum() / 2)
    return area


def write_json(path: Path, value, compact: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if compact:
        text = json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n"
    else:
        text = json.dumps(value, ensure_ascii=False, indent=1) + "\n"
    path.write_text(text, encoding="utf-8", newline="\n")
