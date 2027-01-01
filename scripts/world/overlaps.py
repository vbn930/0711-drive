"""Audit LoD2 buildings overlapping OSM roads across all 4 LGL cells.

Can be run standalone to inspect every overlap (public and private/subterranean),
or imported by build-campus.py to enforce that zero unreviewed public-road
overlaps exist.
"""

from __future__ import annotations

import argparse
import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (  # noqa: E402
    ALL_FOUR_CELL_TILE_KEYS,
    E0,
    N0,
    WORLD_MAX_X,
    WORLD_MAX_Z,
    WORLD_MIN_X,
    WORLD_MIN_Z,
    densify,
    load_buildings,
    lonlat_to_utm,
    resolve_osm_xml,
)

# Vehicular + forest track highway classes audited for building-over-road overlaps.
AUDITED_HIGHWAYS = {
    "primary",
    "secondary",
    "tertiary",
    "unclassified",
    "residential",
    "living_street",
    "service",
    "track",
    "busway",
    "road",
}

# ALKIS 53001_1800 bridge-deck solid anomalies that are not real buildings.
# DEBW_B010000BV98 (cell 505-5400, h=1.0 m) is a bridge deck over a forest underpass
# on Magstadter Strasse (way/1461639332, layer=1) straddling the north edge z=-1250.
EXCLUDED_BUILDINGS: dict[str, str] = {
    "DEBW_B010000BV98": (
        "ALKIS 53001_1800 bridge-deck solid anomaly (1.0 m height) on Magstadter Strasse "
        "(way/1461639332 layer=1, way/651653458) at world (-1335, -1249), straddling z=-1250."
    ),
    "DEBW_B010001cq2K": (
        "ALKIS 53001_1800 bridge-deck solid anomaly (1.0 m height) on B 14 overpass ramp "
        "at world (103.4, 377.8); not a building."
    ),
    "DEBW_B010000BUW8": (
        "ALKIS 53001_1800 bridge-deck solid anomaly (1.0 m height) over Dachswaldweg "
        "(way/160035329, 42.7 m, lanes=1) at world (314.2, -6.7); not a building."
    ),
    "DEBW_B010000BV0S": (
        "ALKIS 53001_1800 bridge-deck solid anomaly (1.0 m height) on Weiße Brücke service bridge "
        "(way/23512754, 60.3 m, layer=1) at world (412.6, 523.4); not a building."
    ),
    "DEBW_B010000BV50": (
        "ALKIS 53001_1800 bridge-deck solid anomaly (1.0 m height) on Friedrich-Wertz-Weg bridge "
        "(way/22823898, 62.8 m, width 4 m, layer=1, bridge-ref 7220 583) at world (493.3, -936.0); "
        "not a building."
    ),
}

# Audited public-road pass-throughs opened in colliders.json and route.json.
# Each entry maps to OSM way IDs whose centerlines are extracted in world coords.
PASS_THROUGH_DEFS: list[dict] = [
    {
        "buildingId": "DEBW_5221000Qycz",
        "address": "Pfaffenwaldring 45",
        "wayIds": ["356963670"],
        "useLoopCenterline": True,
        "evidence": "OSM way 356963670 covered=colonnade; LoD2 footprint contains the loop centreline",
        "assumedClearanceM": 4.5,
        "corridorHalfWidthM": 5.0,
    },
    {
        "buildingId": "DEBW_5221000QulG",
        "address": "Nobelstraße (HdM)",
        "wayIds": ["464987477", "464987478"],
        "extendEndsM": 6.0,
        "evidence": "OSM way 464987477 covered=yes (service=driveway) + way 464987478; verified on DOP20",
        "assumedClearanceM": 4.0,
        "corridorHalfWidthM": 3.5,
    },
    {
        "buildingId": "DEBW_5221000Qxmf",
        "address": "Pfaffenwaldring 47",
        "wayIds": ["135177087"],
        "extendEndsM": 6.0,
        "evidence": "OSM way 135177087 covered=building_passage, maxheight=4 m; verified on DOP20",
        "assumedClearanceM": 4.0,
        "corridorHalfWidthM": 3.5,
    },
    {
        "buildingId": "DEBW_5221000QhBs",
        "address": "Allmandstraße 41 (Im Birkhof West)",
        "wayIds": ["68774160", "68774169"],
        "primaryWayId": "68774160",
        "extendEndsM": 6.0,
        "evidence": "OSM way 68774160 tunnel=building_passage (flat DGM1 454.34-454.81 m); verified on DOP20",
        "assumedClearanceM": 4.0,
        "corridorHalfWidthM": 3.5,
    },
    {
        "buildingId": "DEBW_5221000QhBs",
        "address": "Allmandstraße 41 (Im Birkhof East)",
        "wayIds": ["98622652", "23398411"],
        "primaryWayId": "98622652",
        "extendEndsM": 6.0,
        "evidence": "OSM way 98622652 tunnel=building_passage (layer=-1 in OSM, flat surface grade 455.07-455.45 m on DGM1, paved street with sidewalks on DOP20)",
        "assumedClearanceM": 4.0,
        "corridorHalfWidthM": 3.5,
    },
]

# Audited public-surface overlaps inside the world chunks intentionally kept solid.
# Every entry was verified against 0.2 m DOP20 imagery and OSM tags.
REVIEWED_KEEP_SOLID: dict[tuple[str, str], str] = {
    ("DEBW_5221000QyEi", "1071040665"): (
        "Private 3.0 m residential garage/carport (ALKIS 31001_2463) at end of dead-end driveway "
        "10 m from east edge x=+250; verified on DOP20."
    ),
    ("DEBW_5221000QWb4", "574766785"): "0.25 m dead-end service=driveway endpoint snap against facade",
    ("DEBW_5221000QmWo", "122527666"): "0.50 m dead-end service way endpoint snap against facade",
    ("DEBW_5221000Qw5v", "1499092460"): "0.25 m dead-end service=driveway endpoint snap against facade",
    ("DEBW_5221000Qwo2", "504000790"): "0.25 m dead-end service way endpoint snap against facade",
    ("DEBW_5221000QxmU", "249466301"): "0.25 m dead-end service way endpoint snap against facade",
    ("DEBW_5221000R0ho", "519523192"): "0.25 m dead-end service way endpoint snap against facade",
    ("DEBW_5221000QaZg", "1222968176"): (
        "Untagged 119.8 m service way crosses the 10.12 m high, 295 m2 university building "
        "(Pfaffenwaldring, FKFS area) for 10.0 m; solid building, no drivable passage in LoD2/DOP20."
    ),
    ("DEBW_5221000QlGh", "9246159"): (
        "Zusestraße 30 multi-storey P+R car park (31001_2461, 10.85 m high, 4,053.5 m2): "
        "269.0 m internal parking ramp, maxheight 1.9 m."
    ),
    ("DEBW_5221000QlGh", "9246161"): (
        "Zusestraße 30 multi-storey P+R car park: 15.3 m internal ramp connector inside the solid car park."
    ),
    ("DEBW_5221000QlGh", "1421425522"): (
        "Zusestraße 30 multi-storey P+R car park: 5.0 m internal parking ramp, maxheight 1.9 m."
    ),
    ("DEBW_5221000QlGh", "1421425523"): (
        "Zusestraße 30 multi-storey P+R car park: 4.5 m internal parking ramp, maxheight 1.9 m."
    ),
}


def load_osm_ways(osm_xml_path: Path) -> list[dict]:
    """Parse OSM XML and return audited road ways projected to EPSG:25832 UTM."""
    nodes: dict[str, tuple[float, float]] = {}
    ways_raw: list[tuple[str, list[str], dict[str, str]]] = []

    for _, elem in ET.iterparse(osm_xml_path, events=("end",)):
        tag = elem.tag
        if tag == "node":
            nid = elem.attrib.get("id")
            lat = elem.attrib.get("lat")
            lon = elem.attrib.get("lon")
            if nid and lat and lon:
                nodes[nid] = (float(lon), float(lat))
            elem.clear()
        elif tag == "way":
            tags = {t.attrib["k"]: t.attrib["v"] for t in elem.findall("tag")}
            hw = tags.get("highway")
            if hw in AUDITED_HIGHWAYS:
                refs = [nd.attrib["ref"] for nd in elem.findall("nd")]
                ways_raw.append((elem.attrib["id"], refs, tags))
            elem.clear()

    ways_out: list[dict] = []
    for wid, refs, tags in ways_raw:
        coords = [nodes[r] for r in refs if r in nodes]
        if len(coords) < 2:
            continue
        arr = np.array(coords, dtype=float)
        e, n = lonlat_to_utm(arr[:, 0], arr[:, 1])
        utm = np.column_stack([e, n])
        ways_out.append({
            "id": wid,
            "highway": tags.get("highway", ""),
            "name": tags.get("name", ""),
            "covered": tags.get("covered", ""),
            "tunnel": tags.get("tunnel", ""),
            "layer": tags.get("layer", ""),
            "access": tags.get("access", ""),
            "motor_vehicle": tags.get("motor_vehicle", ""),
            "service": tags.get("service", ""),
            "bridge": tags.get("bridge", ""),
            "indoor": tags.get("indoor", ""),
            "tags": tags,
            "utm": utm,
        })
    return ways_out


def is_subterranean_or_private(way: dict) -> bool:
    if way.get("indoor") == "yes":
        return True
    if way.get("access") in ("private", "no"):
        return True
    # Surface building_passage tagged layer=-1 (e.g. way/98622652) is audited as public
    # so it cannot silently bypass review.
    if way.get("tunnel") == "building_passage":
        return False
    layer_str = way.get("layer", "").strip()
    try:
        if layer_str and float(layer_str) < 0:
            return True
    except ValueError:
        pass
    if way.get("tunnel") == "yes" and way.get("service") in ("driveway", "parking_aisle", ""):
        return True
    return False


def _points_in_ring(pts: np.ndarray, ring: np.ndarray) -> np.ndarray:
    x = pts[:, 0][:, None]
    y = pts[:, 1][:, None]
    a = ring
    b = np.roll(ring, -1, axis=0)
    ay = a[:, 1][None, :]
    by = b[:, 1][None, :]
    ax = a[:, 0][None, :]
    bx = b[:, 0][None, :]
    cross = (ay > y) != (by > y)
    denom = np.where(cross, by - ay, 1.0)
    x_int = ax + (y - ay) * (bx - ax) / denom
    hits = cross & (x < x_int)
    return (hits.sum(axis=1) % 2) == 1


def points_in_polygon_with_holes(pts: np.ndarray, rings: list[np.ndarray]) -> np.ndarray:
    inside = _points_in_ring(pts, rings[0][:, :2])
    for hole in rings[1:]:
        inside &= ~_points_in_ring(pts, hole[:, :2])
    return inside


def find_overlaps(
    buildings: list[dict],
    ways: list[dict],
    step_m: float = 1.0,
    only_inside_world: bool = True,
) -> list[dict]:
    """Return every (building, way) overlap with at least one sampled point inside a ground polygon."""
    way_samples = []
    for w in ways:
        pts = densify(w["utm"], step_m)
        if only_inside_world:
            wx = pts[:, 0] - E0
            wz = N0 - pts[:, 1]
            in_world = (
                (wx >= WORLD_MIN_X) & (wx <= WORLD_MAX_X) &
                (wz >= WORLD_MIN_Z) & (wz <= WORLD_MAX_Z)
            )
            if not in_world.any():
                continue
        lo = pts.min(axis=0)
        hi = pts.max(axis=0)
        way_samples.append((w, pts, lo, hi))

    hits: list[dict] = []
    for b in buildings:
        ground_surfs = [s for s in b["surfaces"] if s["kind"] == "ground" and s["rings"]]
        if not ground_surfs:
            continue
        all_ext = np.vstack([s["rings"][0][:, :2] for s in ground_surfs])
        blo, bhi = all_ext.min(axis=0), all_ext.max(axis=0)

        if only_inside_world:
            bwx0, bwx1 = blo[0] - E0, bhi[0] - E0
            bwz0, bwz1 = N0 - bhi[1], N0 - blo[1]
            if bwx1 < WORLD_MIN_X or bwx0 > WORLD_MAX_X or bwz1 < WORLD_MIN_Z or bwz0 > WORLD_MAX_Z:
                continue

        for w, pts, wlo, whi in way_samples:
            if whi[0] < blo[0] or wlo[0] > bhi[0] or whi[1] < blo[1] or wlo[1] > bhi[1]:
                continue
            cand_mask = (
                (pts[:, 0] >= blo[0]) & (pts[:, 0] <= bhi[0]) &
                (pts[:, 1] >= blo[1]) & (pts[:, 1] <= bhi[1])
            )
            cand_idx = np.nonzero(cand_mask)[0]
            if len(cand_idx) == 0:
                continue
            cand_pts = pts[cand_idx]
            inside_any = np.zeros(len(cand_pts), dtype=bool)
            for s in ground_surfs:
                inside_any |= points_in_polygon_with_holes(cand_pts, s["rings"])
            if not inside_any.any():
                continue

            hit_pts = cand_pts[inside_any]
            overlap_m = round(float(len(hit_pts)) * step_m, 1)
            mid_utm = hit_pts.mean(axis=0)
            mid_wx = round(float(mid_utm[0] - E0), 1)
            mid_wz = round(float(N0 - mid_utm[1]), 1)
            in_56 = (
                WORLD_MIN_X <= mid_wx <= WORLD_MAX_X and
                WORLD_MIN_Z <= mid_wz <= WORLD_MAX_Z
            )
            hits.append({
                "buildingId": b["id"],
                "cell": b["cell"],
                "addresses": b["addresses"],
                "function": b["function"],
                "wayId": w["id"],
                "highway": w["highway"],
                "roadName": w["name"],
                "covered": w["covered"],
                "tunnel": w["tunnel"],
                "layer": w["layer"],
                "access": w["access"],
                "service": w["service"],
                "bridge": w["bridge"],
                "publicSurface": not is_subterranean_or_private(w),
                "worldPos": [mid_wx, mid_wz],
                "in56Chunks": in_56,
                "overlapM": overlap_m,
                "sampleCount": int(len(hit_pts)),
            })

    hits.sort(key=lambda h: (not h["publicSurface"], h["cell"], h["buildingId"], int(h["wayId"])))
    return hits


def _extend_polyline_world(pts: np.ndarray, extend_m: float) -> np.ndarray:
    """Extend start and end of a 2D world polyline by extend_m metres."""
    if extend_m <= 0 or len(pts) < 2:
        return pts
    out = pts.copy()
    d0 = out[1] - out[0]
    n0 = float(np.linalg.norm(d0))
    if n0 > 1e-6:
        out[0] = out[0] - (d0 / n0) * extend_m
    d1 = out[-1] - out[-2]
    n1 = float(np.linalg.norm(d1))
    if n1 > 1e-6:
        out[-1] = out[-1] + (d1 / n1) * extend_m
    return out


def build_pass_through_specs(ways: list[dict], loop_world_xz: np.ndarray | None = None) -> list[dict]:
    """Build schema-compliant PassThroughSpec records with explicit world centerlines."""
    ways_by_id = {w["id"]: w for w in ways}
    specs: list[dict] = []
    for entry in PASS_THROUGH_DEFS:
        if entry.get("useLoopCenterline") and loop_world_xz is not None:
            # Extract loop segment near Pfaffenwaldring 45 (-451, -274)
            w = ways_by_id.get(entry["wayIds"][0])
            if w is None:
                raise SystemExit(f"Pass-through way {entry['wayIds'][0]} missing from OSM XML")
            u = w["utm"]
            center = np.column_stack([u[:, 0] - E0, N0 - u[:, 1]])
            center = _extend_polyline_world(center, 8.0)
        else:
            primary_id = entry.get("primaryWayId", entry["wayIds"][0])
            w = ways_by_id.get(primary_id)
            if w is None:
                raise SystemExit(f"Pass-through way {primary_id} missing from OSM XML")
            u = w["utm"]
            center = np.column_stack([u[:, 0] - E0, N0 - u[:, 1]])
            center = _extend_polyline_world(center, float(entry.get("extendEndsM", 6.0)))
        specs.append({
            "buildingId": entry["buildingId"],
            "address": entry["address"],
            "evidence": entry["evidence"],
            "assumedClearanceM": entry["assumedClearanceM"],
            "corridorHalfWidthM": entry["corridorHalfWidthM"],
            "centerline": [[round(float(p[0]), 2), round(float(p[1]), 2)] for p in center],
        })
    return specs


def assert_no_unreviewed_overlaps(buildings: list[dict], ways: list[dict]) -> list[dict]:
    """Fail the build if ANY public-road overlap inside the world chunks is unreviewed."""
    reviewed_pt: set[tuple[str, str]] = {
        (spec["buildingId"], wid)
        for spec in PASS_THROUGH_DEFS
        for wid in spec["wayIds"]
    }
    hits = find_overlaps(buildings, ways, step_m=1.0, only_inside_world=True)
    unreviewed: list[dict] = []
    for h in hits:
        if not h["publicSurface"] or not h["in56Chunks"]:
            continue
        bid, wid = h["buildingId"], h["wayId"]
        if bid in EXCLUDED_BUILDINGS:
            continue
        if (bid, wid) in reviewed_pt:
            continue
        if (bid, wid) in REVIEWED_KEEP_SOLID:
            continue
        unreviewed.append(h)

    if unreviewed:
        lines = [
            f"  {h['buildingId']} ({h['cell']}) {h['addresses']} vs way/{h['wayId']} "
            f"hw={h['highway']} pos={h['worldPos']} overlap={h['overlapM']}m"
            for h in unreviewed
        ]
        raise SystemExit(
            "BUILD GATE FAILED: unreviewed LoD2 building overlapping a public road:\n"
            + "\n".join(lines)
        )
    return hits


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--osm", type=Path, default=None)
    parser.add_argument("--all-4-cells", action="store_true")
    parser.add_argument("--check", action="store_true", help="exit nonzero if any unreviewed public overlap exists")
    parser.add_argument("--json-out", type=Path, default=None)
    args = parser.parse_args()

    osm_path = resolve_osm_xml(args.osm)
    buildings, _ = load_buildings(ALL_FOUR_CELL_TILE_KEYS)
    ways = load_osm_ways(osm_path)

    if args.check:
        hits = assert_no_unreviewed_overlaps(buildings, ways)
        pub_56 = [h for h in hits if h["publicSurface"] and h["in56Chunks"]]
        print(f"Overlap gate PASS: {len(pub_56)} public-surface overlaps inside the world chunks, all reviewed.")
    else:
        hits = find_overlaps(buildings, ways, step_m=1.0, only_inside_world=not args.all_4_cells)
        pub = [h for h in hits if h["publicSurface"]]
        priv = [h for h in hits if not h["publicSurface"]]
        print(f"Total overlaps: {len(hits)} (public surface: {len(pub)}, private/subterranean: {len(priv)})")

    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(hits, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
