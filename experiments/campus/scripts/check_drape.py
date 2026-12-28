"""Measure how well TrueDOP20 drapes onto LoD2 roofs and the DGM terrain.

Roof registration: project every roof polygon edge onto the orthophoto and find
the horizontal shift that maximises the image gradient across those edges. A
well registered pair peaks at (0, 0). Also measures how far roofs overhang
their 250 m chunk (UV range) and what the route looks like from above
(a top-down image paints tree crowns and bridges onto the ground below).

Writes reports/drape.json. Needs the source cache.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from common import (CHUNK_SIZE, ROOT, GameMap, Ortho, densify, footprint_area, footprint_centroid,  # noqa: E402
                    load_buildings, write_json)

AREA = (507250, 5398750, 508250, 5400000)  # the pilot chunk envelope
GSD = 0.2
SEARCH = 15  # pixels, +-3 m


def main() -> int:
    west, south, east, north = AREA
    ortho, game = Ortho(), GameMap()
    buildings, _ = load_buildings()
    image = np.asarray(ortho.crop(*AREA)).astype(np.float32)
    grey = image @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    gy, gx = np.gradient(grey)
    height, width = grey.shape

    centres = {b["id"]: footprint_centroid(b) for b in buildings}
    selected = [b for b in buildings
                if west + 20 < centres[b["id"]][0] < east - 20 and south + 20 < centres[b["id"]][1] < north - 20]

    def edge_samples(group):
        points, normals = [], []
        for b in group:
            for s in b["surfaces"]:
                if s["kind"] != "roof":
                    continue
                ring = s["rings"][0][:, :2]
                for a, c in zip(ring, np.roll(ring, -1, axis=0)):
                    length = np.linalg.norm(c - a)
                    if length < 3:
                        continue
                    t = np.linspace(0.1, 0.9, int(length / 0.5))
                    points.append(a + (c - a) * t[:, None])
                    d = (c - a) / length
                    normals.append(np.tile([-d[1], d[0]], (len(t), 1)))
        return np.vstack(points), np.vstack(normals)

    def best_shift(group):
        points, normals = edge_samples(group)
        col = np.rint((points[:, 0] - west) / GSD - 0.5).astype(int)
        row = np.rint((north - points[:, 1]) / GSD - 0.5).astype(int)
        keep = (col > SEARCH) & (col < width - SEARCH - 1) & (row > SEARCH) & (row < height - SEARCH - 1)
        col, row, normals = col[keep], row[keep], normals[keep]
        score = np.zeros((2 * SEARCH + 1, 2 * SEARCH + 1))
        for i, drow in enumerate(range(-SEARCH, SEARCH + 1)):
            for j, dcol in enumerate(range(-SEARCH, SEARCH + 1)):
                # image rows grow southwards, so the north normal flips sign
                response = gx[row + drow, col + dcol] * normals[:, 0] - gy[row + drow, col + dcol] * normals[:, 1]
                score[i, j] = np.minimum(np.abs(response), 60).mean()
        i, j = np.unravel_index(score.argmax(), score.shape)
        return {
            "samples": int(len(col)),
            "shiftEastM": round((j - SEARCH) * GSD, 1),
            "shiftNorthM": round(-(i - SEARCH) * GSD, 1),
            "peakOverZeroShift": round(float(score[i, j] / score[SEARCH, SEARCH]), 3),
            "peakOverMedian": round(float(score[i, j] / np.median(score)), 3),
        }

    registration = {"allRoofs": best_shift(selected)}
    for ek, nk in [(507, 5398), (507, 5399), (508, 5398), (508, 5399)]:
        group = [b for b in selected
                 if int(centres[b["id"]][0] // 1000) == ek and int(centres[b["id"]][1] // 1000) == nk]
        if len(group) > 10:
            registration[f"tile_{ek}_{nk}"] = best_shift(group)
    large = sorted(selected, key=footprint_area, reverse=True)[:8]
    registration["largestBuildings"] = [
        {"id": b["id"], "addresses": b["addresses"], **best_shift([b])} for b in large]
    # Control: a deliberately misplaced model must be reported as misplaced.
    moved = [{**b, "surfaces": [{**s, "rings": [r + [1.4, -1.0, 0] for r in s["rings"]]} for s in b["surfaces"]]}
             for b in selected]
    registration["controlMovedEast1.4North-1.0"] = best_shift(moved)

    # How far roofs spill outside the 250 m chunk that owns the building.
    overflow = []
    for b in selected:
        cx, cy = centres[b["id"]]
        cw, cs = cx // CHUNK_SIZE * CHUNK_SIZE, cy // CHUNK_SIZE * CHUNK_SIZE
        roofs = [s["rings"][0] for s in b["surfaces"] if s["kind"] == "roof"]
        if not roofs:
            continue
        p = np.vstack(roofs)
        overflow.append(max(0.0, cw - p[:, 0].min(), p[:, 0].max() - cw - CHUNK_SIZE,
                            cs - p[:, 1].min(), p[:, 1].max() - cs - CHUNK_SIZE))
    overflow = np.array(overflow)

    # What a top-down drape puts on the road surface.
    loop = densify(game.route_utm()["loop"], 1.0)
    col = ((loop[:, 0] - west) / GSD).astype(int)
    row = ((north - loop[:, 1]) / GSD).astype(int)
    rgb = image[row, col]
    vegetation = (2 * rgb[:, 1] - rgb[:, 0] - rgb[:, 2] > 20) & (rgb[:, 1] > rgb[:, 0])
    dark = rgb.mean(axis=1) < 55

    report = {
        "area": AREA, "orthoGsdM": GSD, "buildingsTested": len(selected),
        "roofRegistration": registration,
        "roofOverflowBeyondOwnChunk": {
            "buildings": int(len(overflow)), "crossing": int((overflow > 0).sum()),
            "p95M": round(float(np.percentile(overflow, 95)), 1), "maxM": round(float(overflow.max()), 1),
        },
        "routeCentrelineFromAbove": {
            "samples": int(len(loop)), "vegetationLikeShare": round(float(vegetation.mean()), 3),
            "darkShadowShare": round(float(dark.mean()), 3),
        },
    }
    write_json(ROOT / "reports/drape.json", report)
    import json
    print(json.dumps(report))
    return 0


if __name__ == "__main__":
    Image.MAX_IMAGE_PIXELS = 40_000_000
    raise SystemExit(main())
