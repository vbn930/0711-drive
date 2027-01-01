"""Validate the committed pilot tile set. Needs no source cache by default.

  python -I validate_pilot.py                   schema, checksums, seams, landmarks
  python -I validate_pilot.py --against-source  also resample DGM1 from the cache
  python -I validate_pilot.py --rebuild         also rebuild and compare bytes

Writes reports/metrics.json. Exit code 1 on any failure.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from jsonschema import Draft202012Validator
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
PILOT = ROOT / "fixtures/pilot"

failures: list[str] = []
passed = 0


def check(condition, message: str) -> None:
    global passed
    if condition:
        passed += 1
    else:
        failures.append(message)


def load(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def schema_check(schema, name: str, value, label: str) -> None:
    validator = Draft202012Validator({"$ref": f"#/$defs/{name}", "$defs": schema["$defs"]})
    errors = [f"{'/'.join(map(str, e.path))}: {e.message[:200]}" for e in validator.iter_errors(value)]
    check(not errors, f"schema {label}: {errors[:3]}")


def file_check(entry: dict) -> bytes:
    data = (PILOT / entry["file"]).read_bytes()
    check(len(data) == entry["bytes"] and hashlib.sha256(data).hexdigest() == entry["sha256"],
          f"checksum {entry['file']}")
    return data


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--against-source", action="store_true")
    parser.add_argument("--rebuild", action="store_true")
    args = parser.parse_args()

    schema = load(ROOT / "schema/campus-tile.schema.json")
    Draft202012Validator.check_schema(schema)
    manifest = load(PILOT / "manifest.json")
    route = load(PILOT / manifest["route"])
    landmarks = load(PILOT / manifest["landmarks"])
    schema_check(schema, "manifest", manifest, "manifest")
    schema_check(schema, "route", route, "route")
    schema_check(schema, "landmarks", landmarks, "landmarks")

    e0, n0 = manifest["regionOriginUtm"]
    size = manifest["chunkSize"]
    heights, ids_by_chunk, metrics = {}, {}, []
    facing = {"roof": [0, 0], "ground": [0, 0]}  # [correctly oriented, total]
    degenerate = 0
    for chunk in manifest["chunks"]:
        cid, west, north = chunk["id"], chunk["originUtm"][0], chunk["originUtm"][1]
        check(cid == f"c_{chunk['ix']}_{chunk['iy']}" and west == chunk["ix"] * size
              and north == (chunk["iy"] + 1) * size, f"{cid} grid index")
        check(chunk["worldPosition"] == [west - e0, 0, n0 - north], f"{cid} world position")

        t = chunk["terrain"]
        raw = file_check(t)
        check(len(raw) == t["width"] * t["height"] * 2, f"{cid} terrain length")
        check((t["width"] - 1) * t["spacing"] == size, f"{cid} terrain spans the chunk")
        grid = np.frombuffer(raw, dtype="<i2").reshape(t["height"], t["width"]) * t["scale"] + t["offset"]
        check(abs(grid.min() - t["minY"]) < 0.006 and abs(grid.max() - t["maxY"]) < 0.006, f"{cid} height range")
        heights[(chunk["ix"], chunk["iy"])] = grid

        texture_bytes = []
        for level in chunk["ortho"]:
            file_check(level)
            with Image.open(PILOT / level["file"]) as image:
                check(image.size == (level["size"], level["size"]), f"{cid} {level['file']} dimensions")
            texture_bytes.append(level["bytes"])

        roof = chunk["roofTexture"]
        file_check(roof)
        with Image.open(PILOT / roof["file"]) as image:
            check(image.size == (roof["width"], roof["height"]), f"{cid} roof texture dimensions")

        raw_buildings = file_check(chunk["buildings"])
        payload = json.loads(raw_buildings)
        schema_check(schema, "buildingsFile", payload, f"{cid} buildings")
        items = payload["buildings"]
        ids_by_chunk[cid] = {b["id"] for b in items}
        check(len(items) == chunk["buildings"]["count"], f"{cid} building count")
        rings = [r for b in items for s in b["surfaces"] for r in s["rings"]]
        check(all(len(r) % 3 == 0 for r in rings), f"{cid} ring triples")
        x0, z0, x1, z1 = roof["boundsLocal"]
        roof_points = [np.asarray(r).reshape(-1, 3) for b in items for s in b["surfaces"]
                       if s["kind"] == "roof" for r in s["rings"]]
        check(all(x0 <= p[:, 0].min() and p[:, 0].max() <= x1 and z0 <= p[:, 2].min() and p[:, 2].max() <= z1
                  for p in roof_points), f"{cid} roof UVs leave the roof texture")
        if rings:
            xyz = np.concatenate([np.asarray(r, dtype=float) for r in rings]).reshape(-1, 3)
            check(xyz[:, [0, 2]].min() > -200 and xyz[:, [0, 2]].max() < size + 200
                  and -30 < xyz[:, 1].min() and xyz[:, 1].max() < 150, f"{cid} coordinates are chunk-local metres")
        for b in items:
            for s in b["surfaces"]:
                p = np.asarray(s["rings"][0], dtype=float).reshape(-1, 3)
                p = p - p[0]
                normal = np.cross(p, np.roll(p, -1, axis=0)).sum(axis=0) / 2  # Newell, length = area
                area = float(np.linalg.norm(normal))
                if area < 0.05:
                    degenerate += 1
                    continue
                if s["kind"] in facing:
                    facing[s["kind"]][1] += 1
                    facing[s["kind"]][0] += normal[1] > 0 if s["kind"] == "roof" else normal[1] < 0
        metrics.append({
            "chunk": cid, "buildings": len(items), "surfaces": chunk["buildings"]["surfaces"],
            "wallRoofTriangles": sum(sum(len(r) // 3 for r in s["rings"]) - 2 + 2 * (len(s["rings"]) - 1)
                                     for b in items for s in b["surfaces"] if s["kind"] != "ground"),
            "terrainTriangles": 2 * (t["width"] - 1) * (t["height"] - 1),
            "transferBytes": {
                "terrainGzip": len(gzip.compress(raw, 9)),
                "buildingsGzip": len(gzip.compress(raw_buildings, 9)),
                "ortho512": texture_bytes[0],
                "roofTexture": 0 if roof["file"] == chunk["ortho"][0]["file"] else roof["bytes"],
            },
            "gpuTextureBytesWithMips": int((512 * 512 + (0 if roof["file"] == chunk["ortho"][0]["file"]
                                                         else roof["width"] * roof["height"])) * 4 * 4 / 3),
        })

    for kind, (good, total) in facing.items():
        check(good >= 0.995 * total, f"{kind} winding: only {good}/{total} face outward")

    seams = 0
    for (ix, iy), grid in heights.items():
        if (ix + 1, iy) in heights:
            seams += 1
            check(np.array_equal(grid[:, -1], heights[(ix + 1, iy)][:, 0]), f"east seam c_{ix}_{iy}")
        if (ix, iy + 1) in heights:
            seams += 1
            check(np.array_equal(grid[0, :], heights[(ix, iy + 1)][-1, :]), f"north seam c_{ix}_{iy}")

    for mark in landmarks["landmarks"]:
        lon, lat = mark["lonLat"]
        check(9.09 < lon < 9.12 and 48.73 < lat < 48.76,
              f"{mark['key']} is not on Campus Stuttgart-Vaihingen: {mark['lonLat']}")
        check(mark["lod2Id"] in ids_by_chunk.get(mark["chunk"], set()), f"{mark['key']} missing from its chunk")
        e, n = mark["utm"]
        check(abs(mark["world"][0] - (e - e0)) < 0.1 and abs(mark["world"][2] - (n0 - n)) < 0.1,
              f"{mark['key']} world coordinates")

    chunk_boxes = [c["boundsUtm"] for c in manifest["chunks"]]
    for name in ("loop", "spur"):
        outside = [p for p in route[name]
                   if not any(w <= p[0] + e0 <= ea and s <= n0 - p[2] <= no for w, s, ea, no in chunk_boxes)]
        check(not outside, f"route {name}: {len(outside)} vertices outside the chunk set")

    if args.against_source:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from common import H0, Terrain
        terrain = Terrain()
        rng = np.random.default_rng(25832)
        worst = 0.0
        for chunk in manifest["chunks"]:
            grid = heights[(chunk["ix"], chunk["iy"])]
            rows, cols = rng.integers(0, grid.shape[0], 200), rng.integers(0, grid.shape[1], 200)
            spacing = chunk["terrain"]["spacing"]
            truth = terrain.sample(chunk["originUtm"][0] + cols * spacing, chunk["originUtm"][1] - rows * spacing) - H0
            worst = max(worst, float(np.abs(truth - grid[rows, cols]).max()))
        check(worst <= 0.006, f"terrain differs from DGM1 by {worst} m")
        print(f"against source: {200 * len(manifest['chunks'])} random vertices, max error {worst:.4f} m")

    if args.rebuild:
        with tempfile.TemporaryDirectory() as scratch:
            target = Path(scratch) / "pilot"
            subprocess.run([sys.executable, "-I", str(Path(__file__).with_name("build_pilot.py")),
                            "--out", str(target), "--no-reports"], check=True)
            old = {p.relative_to(PILOT).as_posix(): p.read_bytes() for p in PILOT.rglob("*") if p.is_file()}
            new = {p.relative_to(target).as_posix(): p.read_bytes() for p in target.rglob("*") if p.is_file()}
            differing = sorted(k for k in old.keys() | new.keys() if old.get(k) != new.get(k))
            check(not differing, f"rebuild differs: {differing[:5]}")
            print(f"rebuild: {len(new)} files compared, {len(differing)} differ")

    disk = sum(p.stat().st_size for p in PILOT.rglob("*") if p.is_file())
    totals = {
        "chunks": len(metrics), "seamsChecked": seams, "fixtureBytesOnDisk": disk,
        "buildings": sum(m["buildings"] for m in metrics),
        "wallRoofTriangles": sum(m["wallRoofTriangles"] for m in metrics),
        "terrainTriangles": sum(m["terrainTriangles"] for m in metrics),
        "degenerateSurfaces": degenerate,
        "outwardFacing": {k: f"{good}/{total}" for k, (good, total) in facing.items()},
        "transferBytes": sum(sum(m["transferBytes"].values()) for m in metrics),
        "gpuTextureBytesAllChunks": sum(m["gpuTextureBytesWithMips"] for m in metrics),
    }
    (ROOT / "reports/metrics.json").write_text(
        json.dumps({"totals": totals, "chunks": metrics}, indent=1) + "\n", encoding="utf-8", newline="\n")

    print(json.dumps(totals))
    print(f"{passed} checks passed, {len(failures)} failed")
    for failure in failures:
        print("FAIL " + failure)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
