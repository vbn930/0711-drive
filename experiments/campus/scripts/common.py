"""Shared readers and coordinate transforms for the campus pilot.

Coordinate conventions (see CONTRACT.md):
  source CRS  EPSG:25832 (ETRS89 / UTM 32N) metres, heights DHHN2016 NHN metres
  chunk local x = east, y = up (H - H0), z = south; origin = chunk NW corner
  world       x = E - E0, y = H - H0, z = N0 - N
"""

from __future__ import annotations

import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
from PIL import Image
from pyproj import Transformer

ROOT = Path(__file__).resolve().parent.parent
REPO = ROOT.parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
from fetch import cache_dir  # noqa: E402

Image.MAX_IMAGE_PIXELS = 40_000_000

# Region anchor. Chosen on a 1 km grid corner near the middle of the game loop.
E0, N0, H0 = 508_000.0, 5_399_000.0, 450.0
CHUNK_SIZE = 250

TILE_KEYS = [(507, 5398), (507, 5399), (508, 5398), (508, 5399)]
MOSAIC_W, MOSAIC_S, MOSAIC_E, MOSAIC_N = 507_000, 5_398_000, 509_000, 5_400_000

NS = {
    "core": "http://www.opengis.net/citygml/1.0",
    "bldg": "http://www.opengis.net/citygml/building/1.0",
    "gml": "http://www.opengis.net/gml",
    "xal": "urn:oasis:names:tc:ciq:xsdschema:xAL:2.0",
}

_to_utm = Transformer.from_crs("EPSG:4326", "EPSG:25832", always_xy=True)
_to_wgs = Transformer.from_crs("EPSG:25832", "EPSG:4326", always_xy=True)


def lonlat_to_utm(lon, lat):
    return _to_utm.transform(lon, lat)


def utm_to_lonlat(e, n):
    return _to_wgs.transform(e, n)


class GameMap:
    """Read-only view of the shipped game map and its projection constants."""

    def __init__(self) -> None:
        self.data = json.loads((REPO / "src/data/campus-map.json").read_text(encoding="utf-8"))
        source = json.loads((REPO / "data/osm/SOURCE.json").read_text(encoding="utf-8"))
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


def member(dataset: str, pattern: str) -> Path:
    hits = sorted((cache_dir() / "extracted" / dataset).glob(f"*/{pattern}"))
    if len(hits) != 1:
        raise SystemExit(f"expected one {dataset}/{pattern} in the cache, found {len(hits)}; run fetch.py first")
    return hits[0]


class Terrain:
    """2 km DGM1 mosaic. Row 0 is north; samples sit at pixel centres."""

    def __init__(self) -> None:
        size = MOSAIC_E - MOSAIC_W
        self.grid = np.full((size, size), np.nan, dtype=np.float32)
        self.tile_stats = {}
        for ek, nk in TILE_KEYS:
            path = member("dgm1", f"dgm1_32_{ek}_{nk}_1_bw_*.xyz")
            xyz = np.loadtxt(path, dtype=np.float64)
            col = np.rint(xyz[:, 0] - 0.5 - MOSAIC_W).astype(int)
            row = np.rint(MOSAIC_N - xyz[:, 1] - 0.5).astype(int)
            self.grid[row, col] = xyz[:, 2]
            self.tile_stats[f"{ek}_{nk}"] = {
                "file": path.name,
                "points": int(len(xyz)),
                "x": [float(xyz[:, 0].min()), float(xyz[:, 0].max())],
                "y": [float(xyz[:, 1].min()), float(xyz[:, 1].max())],
                "z": [float(xyz[:, 2].min()), float(xyz[:, 2].max())],
                "fractionalXY": sorted({float(v) for v in np.unique(np.mod(xyz[:, :2], 1.0))}),
                "header": open(path.with_suffix(".csv"), encoding="latin1").read().split("\n")[1].strip(),
            }

    def sample(self, e, n) -> np.ndarray:
        """Bilinear height at UTM positions."""
        col = np.asarray(e, dtype=float) - MOSAIC_W - 0.5
        row = MOSAIC_N - np.asarray(n, dtype=float) - 0.5
        h, w = self.grid.shape
        c0 = np.clip(np.floor(col).astype(int), 0, w - 2)
        r0 = np.clip(np.floor(row).astype(int), 0, h - 2)
        fc = np.clip(col - c0, 0.0, 1.0)
        fr = np.clip(row - r0, 0.0, 1.0)
        g = self.grid
        top = g[r0, c0] * (1 - fc) + g[r0, c0 + 1] * fc
        bottom = g[r0 + 1, c0] * (1 - fc) + g[r0 + 1, c0 + 1] * fc
        return top * (1 - fr) + bottom * fr


class Ortho:
    """2 km DOP20 mosaic, loaded tile by tile on demand (0.2 m pixels)."""

    GSD = 0.2

    def __init__(self) -> None:
        self._cache: dict[tuple[int, int], Image.Image] = {}

    def _tile(self, ek: int, nk: int) -> Image.Image:
        if (ek, nk) not in self._cache:
            with Image.open(member("dop20", f"dop20rgb_32_{ek}_{nk}_1_bw_*.tif")) as image:
                self._cache[(ek, nk)] = image.convert("RGB")
        return self._cache[(ek, nk)]

    def crop(self, west: float, south: float, east: float, north: float) -> Image.Image:
        """Native-resolution crop. Bounds must be multiples of 0.2 m."""
        width = round((east - west) / self.GSD)
        height = round((north - south) / self.GSD)
        canvas = Image.new("RGB", (width, height), (255, 0, 255))
        covered = 0
        for ek, nk in TILE_KEYS:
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
            raise SystemExit(f"ortho crop {west},{south},{east},{north} leaves the source cell")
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


def load_buildings() -> tuple[list[dict], dict]:
    """All LoD2 buildings of the cell, with parts merged into their building."""
    buildings, files = [], {}
    for ek, nk in TILE_KEYS:
        path = member("lod2", f"LoD2_32_{ek}_{nk}_1_BW.gml")
        root = ET.parse(path).getroot()
        envelope = root.find("gml:boundedBy/gml:Envelope", NS)
        count = parts_total = 0
        for node in root.iterfind("core:cityObjectMember/bldg:Building", NS):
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
                if street is not None:
                    label = street.text.strip()
                    # Source quirk: house numbers arrive as e.g. "57, 57A, null".
                    if number is not None and number.text:
                        parts_of_number = [t.strip() for t in number.text.split(",")]
                        cleaned = ", ".join(t for t in parts_of_number if t and t != "null")
                        if cleaned:
                            label += " " + cleaned
                    addresses.append(label)
            buildings.append({
                "id": node.get(f"{{{NS['gml']}}}id"),
                "tile": f"{ek}_{nk}",
                "function": _text(node, "bldg:function"),
                "measuredHeight": max(heights) if heights else None,
                "addresses": addresses,
                "parts": len(parts),
                "surfaces": surfaces,
            })
        files[f"{ek}_{nk}"] = {
            "file": path.name,
            "srsName": envelope.get("srsName"),
            "lowerCorner": [float(v) for v in envelope.find("gml:lowerCorner", NS).text.split()],
            "upperCorner": [float(v) for v in envelope.find("gml:upperCorner", NS).text.split()],
            "buildings": count,
            "buildingParts": parts_total,
        }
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


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
