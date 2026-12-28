"""Evidence for hybrid texturing: OSM attributes, CC0 textures, open photos.

  python -I probe_hybrid.py osm       OSM facade/roof tag coverage
  python -I probe_hybrid.py textures  pinned CC0 textures -> 512 px fixtures
  python -I probe_hybrid.py photos    licence metadata for landmark photos

Public unauthenticated endpoints only. Responses are cached under
<cache>/hybrid/ so a re-run does not query the services again (--refresh does).
"""

from __future__ import annotations

import argparse
import hashlib
import html
import io
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from common import ROOT, GameMap, lonlat_to_utm, write_json  # noqa: E402
from fetch import cache_dir  # noqa: E402

USER_AGENT = "campus-geodata-probe/1.0"
OSM_URL = "https://api.openstreetmap.org/api/0.6/map?bbox=9.091,48.742,9.112,48.754"
OSM_TAGS = ["building:levels", "building:material", "building:colour", "building:facade:material",
            "building:facade:colour", "roof:shape", "roof:material", "roof:colour", "roof:levels", "height",
            "amenity", "name", "addr:housenumber"]

# key -> (provider, asset id, download url, sha256 of download, metres per repeat (w, h), creation method)
TEXTURES = {
    "glass_ribbon": ("ambientCG", "Facade006", "https://ambientcg.com/get?file=Facade006_1K-JPG.zip",
                     None, (20.0, 28.0), "PBRProcedural"),
    "glass_curtain": ("ambientCG", "Facade001", "https://ambientcg.com/get?file=Facade001_1K-JPG.zip",
                      None, (20.0, 35.0), "PBRProcedural"),
    "punched_brick": ("ambientCG", "Facade018A", "https://ambientcg.com/get?file=Facade018A_1K-JPG.zip",
                      None, (19.0, 19.0), "PBRProcedural"),
    "facade_tiles": ("Poly Haven", "rectangular_facade_tiles",
                     "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/rectangular_facade_tiles/"
                     "rectangular_facade_tiles_diff_1k.jpg", None, (2.0, 2.0), "photo scan"),
    "red_brick": ("Poly Haven", "red_brick_plaster_patch_02",
                  "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/red_brick_plaster_patch_02/"
                  "red_brick_plaster_patch_02_diff_1k.jpg", None, (1.5, 1.5), "photo scan"),
    "metal_cladding": ("Poly Haven", "corrugated_iron",
                       "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/corrugated_iron/"
                       "corrugated_iron_diff_1k.jpg", None, (1.12, 1.12), "photo scan"),
}

PHOTOS = {
    "nwz_towers": ["Pfaffenwaldring 55 57 Universität Stuttgart 2015 01.jpg", "V57 Universität Stuttgart.jpg",
                   "Landappbw 97885 1819 Universität Naturwissenschaftliches Zentrum Stuttgart-Vaihingen.jpg",
                   "UniStuttgartNWZ2.jpg"],
    "mensa": ["Mensa Vaihingen Universität Stuttgart.jpg",
              "Landappbw 97884 1819 Universität Mensa Stuttgart-Vaihingen.jpg"],
    "internationales_zentrum": ["Internationales Zentrum Universität Stuttgart 1.jpg"],
    "sternwarte": ["Universitätssternwarte Pfaffenwald Stuttgart-Vaihingen 2015 01.jpg"],
    "raumfahrtzentrum": ["Raumfahrtzentrum Baden-Württemberg Universität Stuttgart 2015 01.jpg"],
}

# Approximate points (lon, lat) used only to count street-level imagery nearby.
STREET_POINTS = {
    "nwz_towers": (9.1041, 48.7449), "mensa_underpass": (9.1031, 48.7465),
    "informatik_u38": (9.1066, 48.7452), "internationales_zentrum": (9.1022, 48.7441),
    "pfaffenwaldring_47": (9.1044, 48.7469),
}


def now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def fetch(url: str, name: str, refresh: bool, pause: float = 0.0) -> tuple[bytes, str]:
    """Return (body, retrieval time), cached on disk."""
    target = cache_dir() / "hybrid" / name
    stamp = target.with_suffix(target.suffix + ".retrieved")
    if target.is_file() and stamp.is_file() and not refresh:
        return target.read_bytes(), stamp.read_text().strip()
    target.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(4):
        try:
            time.sleep(pause)
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(request, timeout=120) as response:
                body = response.read()
            break
        except urllib.error.HTTPError as error:
            if error.code != 429 or attempt == 3:
                raise
            time.sleep(min(int(error.headers.get("Retry-After") or 60), 90))
    target.write_bytes(body)
    stamp.write_text(now())
    return body, stamp.read_text()


def inside(point, ring) -> bool:
    x, y = point
    hit = False
    for (xi, yi), (xj, yj) in zip(ring, np.roll(ring, 1, axis=0)):
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            hit = not hit
    return hit


def probe_osm(refresh: bool) -> None:
    body, retrieved = fetch(OSM_URL, "osm_campus.osm", refresh)
    root = ET.fromstring(body)
    nodes = {n.get("id"): (float(n.get("lon")), float(n.get("lat"))) for n in root.iter("node")}
    ways = {w.get("id"): w for w in root.iter("way")}

    def tags(element):
        return {t.get("k"): t.get("v") for t in element.findall("tag")}

    def centre(way):
        pts = [nodes[r.get("ref")] for r in way.findall("nd") if r.get("ref") in nodes]
        return np.mean(pts, axis=0) if pts else None

    items = []
    for way in ways.values():
        t = tags(way)
        if "building" in t or "building:part" in t:
            items.append((t, centre(way), "way"))
    for relation in root.iter("relation"):
        t = tags(relation)
        if "building" in t:
            outers = [ways[m.get("ref")] for m in relation.findall("member")
                      if m.get("type") == "way" and m.get("role") == "outer" and m.get("ref") in ways]
            if outers:
                items.append((t, centre(outers[0]), "relation"))

    game = GameMap()
    loop = game.route_utm()["loop"]

    def scope(predicate):
        chosen = [(t, c) for t, c, _ in items if c is not None and predicate(t, c)]
        total = len(chosen)
        return {
            "buildings": total,
            "tags": {k: {"count": sum(k in t for t, _ in chosen),
                         "percent": round(100 * sum(k in t for t, _ in chosen) / max(total, 1), 1)}
                     for k in OSM_TAGS},
        }

    def on_campus(t, c):
        return inside(lonlat_to_utm(*c), loop)

    values = {}
    for key in ("building", "building:material", "building:colour", "roof:shape", "roof:material", "amenity"):
        counts: dict[str, int] = {}
        for t, c, _ in items:
            if key in t and c is not None and on_campus(t, c):
                counts[t[key]] = counts.get(t[key], 0) + 1
        values[key] = dict(sorted(counts.items(), key=lambda kv: -kv[1])[:12])

    report = {
        "source": OSM_URL, "retrievedAtUtc": retrieved,
        "sha256": hashlib.sha256(body).hexdigest(),
        "license": "ODbL 1.0", "attribution": "© OpenStreetMap contributors",
        "includes": "ways tagged building or building:part, and building multipolygon relations",
        "bbox": scope(lambda t, c: True),
        "insideGameLoop": scope(on_campus),
        "valuesInsideGameLoop": values,
    }
    write_json(ROOT / "reports/osm_facade_coverage.json", report)
    for name in ("bbox", "insideGameLoop"):
        s = report[name]
        print(name, s["buildings"], {k: v["percent"] for k, v in s["tags"].items()})


def probe_textures(refresh: bool) -> None:
    out = ROOT / "fixtures/textures"
    out.mkdir(parents=True, exist_ok=True)
    manifest_path = out / "textures.json"
    pinned = {}
    if manifest_path.is_file():
        pinned = json.loads(manifest_path.read_text(encoding="utf-8"))["textures"]
    entries = {}
    for key, (provider, asset, url, _, repeat, method) in TEXTURES.items():
        body, retrieved = fetch(url, f"textures/{asset}{'.zip' if provider == 'ambientCG' else '.jpg'}", refresh)
        digest = hashlib.sha256(body).hexdigest()
        if key in pinned and pinned[key]["sourceSha256"] != digest and not refresh:
            raise SystemExit(f"{asset}: download differs from the pinned checksum")
        if provider == "ambientCG":
            with zipfile.ZipFile(io.BytesIO(body)) as bundle:
                body_image = bundle.read(f"{asset}_1K-JPG_Color.jpg")
        else:
            body_image = body
        with Image.open(io.BytesIO(body_image)) as image:
            image.convert("RGB").resize((512, 512), Image.Resampling.LANCZOS).save(out / f"{key}.jpg", quality=82)
        data = (out / f"{key}.jpg").read_bytes()
        entries[key] = {
            "file": f"{key}.jpg", "provider": provider, "asset": asset,
            "assetPage": (f"https://ambientcg.com/a/{asset}" if provider == "ambientCG"
                          else f"https://polyhaven.com/a/{asset}"),
            "downloadUrl": url, "sourceSha256": digest, "retrievedAtUtc": retrieved,
            "license": "CC0 1.0", "creationMethod": method, "metresPerRepeat": list(repeat),
            "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(),
        }
        print(key, asset, method, len(data))
    write_json(manifest_path, {
        "schema": "campus-textures/0.1",
        "licenseEvidence": ["https://docs.ambientcg.com/license/", "https://polyhaven.com/license"],
        "note": "Colour maps only, resized to 512 px. ambientCG repeat sizes are estimates and tunable.",
        "textures": entries,
        "rules": {
            "order": "first match wins: landmarkOverrides by LoD2 id, then byFunction",
            "landmarkOverrides": {
                "DEBW_5221000QfQm": "glass_ribbon", "DEBW_5221000Qfvo": "glass_ribbon",
                "DEBW_5221000Qh4s": "glass_curtain", "DEBW_5221000Qycz": "glass_curtain",
            },
            "byFunction": [
                {"prefix": "31001_1", "texture": "punched_brick"},
                {"prefix": "31001_302", "minHeight": 25, "texture": "glass_ribbon"},
                {"prefix": "31001_302", "texture": "glass_curtain"},
                {"prefix": "31001_2", "texture": "metal_cladding"},
                {"prefix": "", "texture": "facade_tiles"},
            ],
        },
    })


def plain(value) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", str(value or "")))).strip()


def probe_photos(refresh: bool) -> None:
    titles = [t for group in PHOTOS.values() for t in group]
    query = {
        "action": "query", "format": "json", "titles": "|".join("File:" + t for t in titles),
        "prop": "imageinfo", "iiprop": "extmetadata|url|size|sha1",
    }
    url = "https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode(query)
    body, retrieved = fetch(url, "commons_selected.json", refresh)
    pages = {p["title"][5:]: p for p in json.loads(body)["query"]["pages"].values()}
    landmarks = {}
    for landmark, group in PHOTOS.items():
        rows = []
        for title in group:
            page = pages.get(title)
            if not page or "imageinfo" not in page:
                raise SystemExit(f"Commons file not found: {title}")
            info = page["imageinfo"][0]
            meta = {k: plain(v.get("value")) for k, v in info["extmetadata"].items()}
            license_name = meta.get("LicenseShortName", "")
            share_alike = "SA" in license_name
            rows.append({
                "title": title, "page": info["descriptionurl"].split("?")[0], "license": license_name,
                "licenseUrl": meta.get("LicenseUrl"), "author": meta.get("Artist"),
                "attributionRequired": meta.get("AttributionRequired") == "true", "shareAlike": share_alike,
                "credit": None if license_name == "CC0" else
                f"{meta.get('Attribution') or meta.get('Artist')}, {license_name}, via Wikimedia Commons",
                "size": [info["width"], info["height"]], "sha1": info["sha1"],
                "taken": meta.get("DateTimeOriginal"),
            })
        landmarks[landmark] = rows

    street = {}
    for key, (lon, lat) in STREET_POINTS.items():
        bbox = f"{lon - 0.0009},{lat - 0.0006},{lon + 0.0009},{lat + 0.0006}"
        url = f"https://api.panoramax.xyz/api/search?bbox={bbox}&limit=1000"
        body, _ = fetch(url, f"panoramax_{key}.json", refresh, pause=1.0)
        features = json.loads(body)["features"]
        street[key] = {
            "bbox": bbox, "items": len(features), "truncatedAtLimit": len(features) >= 1000,
            "licenses": sorted({l.get("title", l.get("href")) for f in features for l in f["links"]
                                if l["rel"] == "license"}),
            "producers": sorted({p["name"] for f in features for p in f.get("providers", [])}),
            "years": sorted({(f["properties"].get("datetime") or "")[:4] for f in features}),
            "panorama360": sum((f["properties"].get("pers:interior_orientation") or {})
                               .get("field_of_view") == 360 for f in features),
        }

    write_json(ROOT / "reports/photo_candidates.json", {
        "retrievedAtUtc": retrieved,
        "wikimediaCommons": landmarks,
        "panoramax": {"api": "https://api.panoramax.xyz/api/search", "nearLandmarks": street},
        "mapillary": {"queried": False, "reason": "the API needs a registered access token",
                      "license": "CC BY-SA 4.0 (ShareAlike)"},
        "noOpenPhotoFound": ["Informatik (Universitätsstraße 38): no facade photo found on Commons"],
        "downloadedIntoRepository": False,
    })
    for key, rows in landmarks.items():
        print(key, [r["license"] for r in rows])
    print({k: (v["items"], v["licenses"]) for k, v in street.items()})


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("what", choices=["osm", "textures", "photos"])
    parser.add_argument("--refresh", action="store_true")
    args = parser.parse_args()
    {"osm": probe_osm, "textures": probe_textures, "photos": probe_photos}[args.what](args.refresh)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
