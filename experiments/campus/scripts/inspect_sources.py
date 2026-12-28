"""Empirically verify CRS, units, axes, height reference, nodata and extent.

Writes reports/inspection.json and exits non-zero if any check fails.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from common import (MOSAIC_E, MOSAIC_N, MOSAIC_S, MOSAIC_W, ROOT, TILE_KEYS, GameMap, Terrain,  # noqa: E402
                    densify, ground_points, load_buildings, member, utm_to_lonlat, write_json)

checks: list[dict] = []


def check(name: str, passed, detail) -> None:
    checks.append({"name": name, "passed": bool(passed), "detail": detail})


def inspect_terrain(terrain: Terrain) -> dict:
    for key, s in terrain.tile_stats.items():
        ek, nk = (int(v) for v in key.split("_"))
        check(f"dgm1 {key} complete 1000x1000 grid", s["points"] == 1_000_000, s["points"])
        check(f"dgm1 {key} extent matches file name",
              s["x"] == [ek * 1000 + 0.5, ek * 1000 + 999.5] and s["y"] == [nk * 1000 + 0.5, nk * 1000 + 999.5],
              {"x": s["x"], "y": s["y"]})
        check(f"dgm1 {key} pixel-centre registration", s["fractionalXY"] == [0.5], s["fractionalXY"])
        check(f"dgm1 {key} CRS and height system declared",
              "ETRS89_UTM32" in s["header"] and "DE_DHHN2016_NH" in s["header"], s["header"])
    grid = terrain.grid
    missing = int(np.isnan(grid).sum())
    sentinels = int((grid < 0).sum())
    check("dgm1 mosaic has no holes or sentinel values", missing == 0 and sentinels == 0,
          {"nan": missing, "negative": sentinels})
    step_x = float(np.abs(np.diff(grid, axis=1)).max())
    step_y = float(np.abs(np.diff(grid, axis=0)).max())
    seam = max(float(np.abs(grid[:, 999] - grid[:, 1000]).max()), float(np.abs(grid[999] - grid[1000]).max()))
    check("dgm1 1 km seams are continuous", seam < 3.0, {"maxSeamStepM": seam, "maxStepAnywhereM": max(step_x, step_y)})
    return {
        "tiles": terrain.tile_stats,
        "heightRangeM": [float(grid.min()), float(grid.max())],
        "resolutionM": 1.0,
        "nodataCells": missing + sentinels,
    }


def inspect_ortho() -> dict:
    tiles = {}
    for ek, nk in TILE_KEYS:
        key = f"{ek}_{nk}"
        path = member("dop20", f"dop20rgb_32_{key}_1_bw_*.tif")
        world = [float(v) for v in path.with_suffix(".tfw").read_text().split()]
        header, row = path.with_suffix(".csv").read_text(encoding="latin1").splitlines()[:2]
        meta = dict(zip(header.split(";"), row.split(";")))
        with Image.open(path) as image:
            size, mode = image.size, image.mode
            scale, tie = image.tag_v2.get(33550), image.tag_v2.get(33922)
            geokeys = 34735 in image.tag_v2
            compression = image.info.get("compression")
            pixels = np.asarray(image.convert("RGB"))
        white = float(np.all(pixels == 255, axis=2).mean())
        check(f"dop20 {key} 5000x5000 RGB", size == (5000, 5000) and mode == "RGB", [size, mode])
        check(f"dop20 {key} 0.2 m, square, north-up", world[:4] == [0.2, 0.0, 0.0, -0.2], world[:4])
        check(f"dop20 {key} origin matches file name",
              np.allclose(world[4:], [ek * 1000 + 0.1, nk * 1000 + 999.9])
              and tie is not None and np.allclose(tie[3:5], [ek * 1000, nk * 1000 + 1000]),
              {"tfwUpperLeftPixelCentre": world[4:], "tiffTiepoint": list(tie[3:5]) if tie else None})
        check(f"dop20 {key} CRS 25832 in sidecar CSV", meta["Koordinatenreferenzsystem_Lage"] == "25832",
              meta["Koordinatenreferenzsystem_Lage"])
        tiles[key] = {
            "file": path.name, "size": list(size), "mode": mode, "compression": compression,
            "tiffScale": list(scale) if scale else None, "hasGeoKeyDirectory": geokeys,
            "whiteBackgroundFraction": white, "metadata": meta,
        }
    return {"tiles": tiles, "resolutionM": 0.2, "declaredBackgroundValue": 255}


def inspect_buildings(buildings, files, terrain: Terrain) -> dict:
    for key, info in files.items():
        ek, nk = (int(v) for v in key.split("_"))
        lo, hi = info["lowerCorner"], info["upperCorner"]
        check(f"lod2 {key} CRS and height system", info["srsName"] == "urn:adv:crs:ETRS89_UTM32*DE_DHHN2016_NH",
              info["srsName"])
        # Buildings are assigned whole to one tile, so footprints may spill over its edge.
        check(f"lod2 {key} axis order is (E, N, H) near the named tile",
              ek * 1000 - 200 <= lo[0] < hi[0] <= ek * 1000 + 1200
              and nk * 1000 - 200 <= lo[1] < hi[1] <= nk * 1000 + 1200 and 300 < lo[2] < hi[2] < 700,
              {"lower": lo, "upper": hi})
    deltas, heights = [], []
    inside = 0
    for b in buildings:
        pts = ground_points(b)
        if not ((pts[:, 0] > MOSAIC_W + 1) & (pts[:, 0] < MOSAIC_E - 1)
                & (pts[:, 1] > MOSAIC_S + 1) & (pts[:, 1] < MOSAIC_N - 1)).all():
            continue
        inside += 1
        base = float(pts[:, 2].min())
        deltas.append(base - float(terrain.sample(pts[:, 0], pts[:, 1]).min()))
        roof = max(ring[:, 2].max() for s in b["surfaces"] for ring in s["rings"])
        heights.append(roof - base)
    deltas = np.array(deltas)
    median = float(np.median(deltas))
    within = float((np.abs(deltas) <= 1.0).mean())
    check("lod2 base height agrees with dgm1 (same vertical datum, metres)", abs(median) < 0.5 and within > 0.8,
          {"medianDeltaM": median, "shareWithin1m": within})
    return {
        "files": files,
        "buildings": len(buildings),
        "buildingParts": sum(b["parts"] for b in buildings),
        "buildingsWithAddress": sum(bool(b["addresses"]) for b in buildings),
        "surfaces": {k: sum(s["kind"] == k for b in buildings for s in b["surfaces"])
                     for k in ("ground", "wall", "roof", "closure")},
        "baseMinusTerrainM": {"compared": inside, "median": median,
                              "p05": float(np.percentile(deltas, 5)), "p95": float(np.percentile(deltas, 95)),
                              "shareWithin1m": within},
        "heightAboveBaseM": {"median": float(np.median(heights)), "max": float(np.max(heights))},
    }


def inspect_route(terrain: Terrain) -> dict:
    game = GameMap()
    out = {}
    for name, line in game.route_utm().items():
        dense = densify(line, 1.0)
        e, n = dense[:, 0], dense[:, 1]
        inside = (e >= MOSAIC_W) & (e <= MOSAIC_E) & (n >= MOSAIC_S) & (n <= MOSAIC_N)
        check(f"game {name} lies inside source cell 507-5398", inside.all(), int((~inside).sum()))
        z = terrain.sample(e, n)
        step = np.linalg.norm(np.diff(dense, axis=0), axis=1)
        along = np.concatenate([[0], np.cumsum(step)])
        # Grade over a 20 m window so single-metre noise does not dominate.
        marks = np.arange(0, along[-1], 1.0)
        profile = np.interp(marks, along, z)
        grade = np.abs(profile[20:] - profile[:-20]) / 20.0 if len(profile) > 20 else np.array([0.0])
        lon, lat = utm_to_lonlat(np.array([e.min(), e.max()]), np.array([n.min(), n.max()]))
        out[name] = {
            "boundsUtm": [float(e.min()), float(n.min()), float(e.max()), float(n.max())],
            "boundsLonLat": [float(lon[0]), float(lat[0]), float(lon[1]), float(lat[1])],
            "lengthUtmM": float(along[-1]),
            "gameLengthM": game.data["meta"]["loopLengthMeters" if name == "loop" else "spurLengthMeters"],
            "terrainHeightM": [float(z.min()), float(z.max())],
            "maxGradePercent20m": float(grade.max() * 100),
        }
    return out


def main() -> int:
    terrain = Terrain()
    buildings, files = load_buildings()
    report = {
        "crs": "EPSG:25832", "verticalDatum": "DHHN2016 (NHN), EPSG:7837", "linearUnit": "metre",
        "sourceExtentUtm": [MOSAIC_W, MOSAIC_S, MOSAIC_E, MOSAIC_N],
        "dgm1": inspect_terrain(terrain),
        "dop20": inspect_ortho(),
        "lod2": inspect_buildings(buildings, files, terrain),
        "route": inspect_route(terrain),
    }
    report["checks"] = checks
    write_json(ROOT / "reports/inspection.json", report)
    failed = [c for c in checks if not c["passed"]]
    print(f"{len(checks) - len(failed)}/{len(checks)} checks passed")
    for c in failed:
        print("FAIL", c["name"], c["detail"])
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
