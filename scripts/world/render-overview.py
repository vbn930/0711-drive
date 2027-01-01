"""Render a top-down overview of all campus chunks over the LGL TrueDOP20 orthophoto.

Overlays:
  - chunk grid + LGL 2 km cell boundaries (507-5398 / 505-5398 / 507-5400 / 505-5400)
  - LoD2 buildings (yellow; audited pass-through buildings highlighted in magenta)
  - OSM paved roads (light cream/white), gravel forest tracks (orange), parking areas (blue), edge barriers (red ticks)
  - Compact v2 vegetation trees (bright green broadleaf, deep teal-green conifer)
  - All 14 v0.3 fast-travel seeds (cyan dots)

Usage:
  uv run --no-project --with-requirements scripts/world/requirements.txt python -I -X utf8 scripts/world/render-overview.py --out <path.jpg>
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from buildings_codec import load_buildings_file  # noqa: E402
from common import (  # noqa: E402
    ACTIVE_TILE_KEYS,
    CHUNK_SIZE,
    E0,
    N0,
    REPO_ROOT,
    WORLD_MAX_X,
    WORLD_MAX_Z,
    WORLD_MIN_X,
    WORLD_MIN_Z,
    Ortho,
)

FAST_TRAVEL_POINTS = [
    ("spawn", -185, -45),
    ("nwz", -296, -116),
    ("informatik", -119, -137),
    ("mensa", -447, -245),
    ("bib", -285, -188),
    ("allmand_i", -600.1, -74.3),
    ("guesthouse", 9, -260),
    ("underpass", -454.4, -231.5),
    ("allmand_w", -972, 403),
    ("fraunhofer", -667, 413),
    ("hlrs", -845, 499),
    ("dlr_mpa", -426, -543),
    ("iswa", -1421, -768),
    ("pfaffenwald", -476, -809),
]


def render_region(
    ortho: Ortho,
    manifest: dict,
    route: dict,
    roads: dict,
    veg: dict,
    campus_dir: Path,
    bounds_world: tuple[float, float, float, float],
    mpp: float,
    out_path: Path,
    draw_chunk_grid: bool = True,
    draw_labels: bool = True,
) -> None:
    w_min_x, w_min_z, w_max_x, w_max_z = bounds_world
    utm_west = w_min_x + E0
    utm_east = w_max_x + E0
    utm_north = N0 - w_min_z
    utm_south = N0 - w_max_z

    img = ortho.crop(utm_west, utm_south, utm_east, utm_north)
    target_w = round((w_max_x - w_min_x) / mpp)
    target_h = round((w_max_z - w_min_z) / mpp)
    img = img.resize((target_w, target_h), Image.Resampling.LANCZOS).convert("RGBA")

    overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    def px(x: float, z: float) -> tuple[float, float]:
        return ((x - w_min_x) / mpp, (z - w_min_z) / mpp)

    # 1. Parking areas (translucent blue)
    for flat in roads.get("parkingAreas", []):
        pts = [px(flat[i], flat[i + 1]) for i in range(0, len(flat), 2)]
        if len(pts) >= 3:
            draw.polygon(pts, fill=(40, 120, 255, 85), outline=(80, 170, 255, 190))

    # 2. Roads (paved = off-white/red-tinted, gravel = bright orange)
    for r in roads.get("roads", []):
        pts = [px(p[0], p[1]) for p in r["points"]]
        if r.get("closed") and len(pts) >= 3:
            pts.append(pts[0])
        if len(pts) < 2:
            continue
        is_gravel = r.get("surface") == "gravel"
        col = (255, 145, 40, 230) if is_gravel else (255, 240, 210, 215)
        width = max(1, round((r.get("halfWidth", 2.0) * 1.4) / mpp))
        draw.line(pts, fill=col, width=width)

    # 3. LoD2 Buildings from the 56 chunks
    pass_ids = {p["buildingId"] for p in route.get("passThrough", [])}
    for ch in manifest["chunks"]:
        ox, _, oz = ch["worldPosition"]
        if ox + CHUNK_SIZE < w_min_x or ox > w_max_x or oz + CHUNK_SIZE < w_min_z or oz > w_max_z:
            continue
        bdata = load_buildings_file(campus_dir / ch["buildings"]["file"])
        for b in bdata["buildings"]:
            is_pt = b["id"] in pass_ids
            fill = (255, 0, 220, 145) if is_pt else (255, 215, 0, 110)
            outline = (255, 60, 240, 255) if is_pt else (255, 230, 40, 230)
            for s in b["surfaces"]:
                if s["kind"] != "ground":
                    continue
                ring = s["rings"][0]
                pts = [px(ox + ring[i], oz + ring[i + 2]) for i in range(0, len(ring), 3)]
                if len(pts) >= 3:
                    draw.polygon(pts, fill=fill, outline=outline)

    # 4. Trees (compact v2 tuples)
    tree_r = max(1.5, 2.2 / mpp)
    for tuples in veg.get("chunks", {}).values():
        for x, z, _r_cm, _h_dm, kind_bit in tuples:
            if not (w_min_x <= x <= w_max_x and w_min_z <= z <= w_max_z):
                continue
            tx, tz = px(x, z)
            col = (20, 190, 90, 215) if kind_bit == 1 else (95, 240, 80, 215)
            draw.ellipse((tx - tree_r, tz - tree_r, tx + tree_r, tz + tree_r), fill=col)

    # 5. Edge barriers (red squares)
    for eb in roads.get("edgeBarriers", []):
        if not (w_min_x <= eb["x"] <= w_max_x and w_min_z <= eb["z"] <= w_max_z):
            continue
        bx, bz = px(eb["x"], eb["z"])
        draw.rectangle((bx - 3, bz - 3, bx + 3, bz + 3), fill=(255, 40, 40, 255), outline=(255, 255, 255, 255))

    # 6. 56-chunk grid & 4 LGL cell borders
    if draw_chunk_grid:
        for gx in range(int(WORLD_MIN_X), int(WORLD_MAX_X) + 1, CHUNK_SIZE):
            if w_min_x <= gx <= w_max_x:
                x0, y0 = px(gx, max(w_min_z, WORLD_MIN_Z))
                x1, y1 = px(gx, min(w_max_z, WORLD_MAX_Z))
                is_cell_edge = (gx + E0) == 507_000
                draw.line([(x0, y0), (x1, y1)], fill=(0, 240, 255, 230) if is_cell_edge else (255, 255, 255, 95), width=3 if is_cell_edge else 1)
        for gz in range(int(WORLD_MIN_Z), int(WORLD_MAX_Z) + 1, CHUNK_SIZE):
            if w_min_z <= gz <= w_max_z:
                x0, y0 = px(max(w_min_x, WORLD_MIN_X), gz)
                x1, y1 = px(min(w_max_x, WORLD_MAX_X), gz)
                is_cell_edge = (N0 - gz) == 5_400_000
                draw.line([(x0, y0), (x1, y1)], fill=(0, 240, 255, 230) if is_cell_edge else (255, 255, 255, 95), width=3 if is_cell_edge else 1)

    # 7. Fast-travel seeds
    if draw_labels:
        for label, fx, fz in FAST_TRAVEL_POINTS:
            if not (w_min_x <= fx <= w_max_x and w_min_z <= fz <= w_max_z):
                continue
            tx, tz = px(fx, fz)
            draw.ellipse((tx - 5, tz - 5, tx + 5, tz + 5), fill=(0, 255, 255, 255), outline=(0, 0, 0, 255), width=2)
            draw.text((tx + 7, tz - 6), label, fill=(255, 255, 255, 255), stroke_width=2, stroke_fill=(0, 0, 0, 255))

        # Cell labels & legend
        chunks_n = len(manifest["chunks"])
        cols = int(round((w_max_x - w_min_x) / CHUNK_SIZE))
        rows = int(round((w_max_z - w_min_z) / CHUNK_SIZE))
        area_km2 = (w_max_x - w_min_x) * (w_max_z - w_min_z) / 1_000_000
        legend = (
            f"{chunks_n} chunks ({cols}x{rows}, {area_km2:.2f} km2) | Cyan lines: LGL 4-cell seams (505/507 x 5398/5400) | "
            "Cream: paved roads | Orange: gravel tracks | Yellow: LoD2 (Magenta: 5 pass-throughs) | "
            f"Green: {len([1 for ts in veg.get('chunks', {}).values() for _ in ts])} trees | "
            f"Red sq: {len(roads.get('edgeBarriers', []))} edge barriers | DOP20/LoD2: LGL dl-de/by-2-0 | OSM ODbL 1.0"
        )
        draw.rectangle((0, img.height - 26, img.width, img.height), fill=(0, 0, 0, 185))
        draw.text((8, img.height - 20), legend, fill=(255, 255, 255, 255))

    final = Image.alpha_composite(img, overlay).convert("RGB")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    final.save(out_path, quality=88)
    print(f"Saved {out_path} ({final.width}x{final.height}, {out_path.stat().st_size} B)")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", type=Path, required=True)
    args = parser.parse_args()

    campus_dir = REPO_ROOT / "assets/world/campus"
    manifest = json.loads((campus_dir / "manifest.json").read_text(encoding="utf-8"))
    route = json.loads((campus_dir / "route.json").read_text(encoding="utf-8"))
    roads = json.loads((REPO_ROOT / "assets/world/roads.json").read_text(encoding="utf-8"))
    veg = json.loads((REPO_ROOT / "assets/world/vegetation.json").read_text(encoding="utf-8"))
    ortho = Ortho(ACTIVE_TILE_KEYS)

    # 1. Full top-down overview at 1.0 m/px
    render_region(
        ortho, manifest, route, roads, veg, campus_dir,
        (WORLD_MIN_X, WORLD_MIN_Z, WORLD_MAX_X, WORLD_MAX_Z),
        1.0,
        args.out_dir / "v0.3-overview-campus.jpg",
        draw_chunk_grid=True,
        draw_labels=True,
    )

    # 2. Detail crop: Pfaffenwald forest tracks + LGL 4-cell seam intersection (x -1250..-250, z -1250..-500 @ 0.6 m/px)
    render_region(
        ortho, manifest, route, roads, veg, campus_dir,
        (-1250, -1250, -250, -500),
        0.6,
        args.out_dir / "v0.3-detail-pfaffenwald-seam.jpg",
        draw_chunk_grid=True,
        draw_labels=True,
    )

    # 3. Detail crop: South campus (Allmandring IV, Fraunhofer, HLRS, HdM, Im Birkhof, filled SE cell)
    render_region(
        ortho, manifest, route, roads, veg, campus_dir,
        (-1250, 0, 250, 750),
        0.8,
        args.out_dir / "v0.3-detail-south-campus-se.jpg",
        draw_chunk_grid=True,
        draw_labels=True,
    )

    # 4. New eastern column (FKFS, Greenteam hall, B14 border)
    render_region(
        ortho, manifest, route, roads, veg, campus_dir,
        (250, -1250, 500, 750),
        0.8,
        args.out_dir / "v0.3-detail-east-column.jpg",
        draw_chunk_grid=True,
        draw_labels=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
