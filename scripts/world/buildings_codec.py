"""Lossless indexed surface-tuple codec for chunk buildings.json (version 1).

Wire format (``geometryEncoding: "indexed-tuples-v1"``):
- each building keeps all metadata and stores a flat ``vertices`` XYZ table;
- each surface is ``[kindIndex, rings]`` where kind 0/1/2 is ground/wall/roof;
- each ring is an ordered list of vertex indices into that building's table.

The decoder accepts legacy files without ``geometryEncoding`` unchanged and
rejects unknown encodings or malformed tables/indices. Values, including signed
zeros, are never quantised. Canonical JSON uses JavaScript-compatible number
spelling (integers without ``.0``, signed zero as ``-0``) so the Python build
and Node codec produce byte-identical output.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

GEOMETRY_ENCODING = "indexed-tuples-v1"
SURFACE_KINDS = ("ground", "wall", "roof")


def _parse_json_int(token: str) -> int | float:
    # Python's int parser loses the sign of JSON's ``-0`` token. Keep it as a
    # negative-zero float so every reader sees the exact parsed value.
    if token == "-0":
        return -0.0
    return int(token)


def parse_buildings_json(text: str) -> Any:
    """Parse chunk buildings JSON without losing signed zeros."""
    return json.loads(text, parse_int=_parse_json_int)


def _number_text(value: Any) -> str:
    if isinstance(value, bool):
        raise ValueError("boolean is not a JSON number")
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("non-finite JSON number")
        if value == 0.0:
            return "-0" if math.copysign(1.0, value) < 0 else "0"
        if value.is_integer():
            return str(int(value))
        text = repr(value)
        if "e" in text or "E" in text:
            mantissa, exponent = text.lower().split("e")
            exponent_value = int(exponent)
            if 1e-6 <= abs(value) < 1e21:
                from decimal import Decimal

                text = format(Decimal(text), "f")
                if "." in text:
                    text = text.rstrip("0").rstrip(".")
            else:
                sign = "+" if exponent_value >= 0 else "-"
                text = f"{mantissa}e{sign}{abs(exponent_value)}"
        return text
    raise ValueError(f"unsupported JSON value {type(value).__name__}")


def _write_json(value: Any, out: list[str]) -> None:
    if value is None:
        out.append("null")
    elif value is True:
        out.append("true")
    elif value is False:
        out.append("false")
    elif isinstance(value, (int, float)):
        out.append(_number_text(value))
    elif isinstance(value, str):
        out.append(json.dumps(value, ensure_ascii=False))
    elif isinstance(value, (list, tuple)):
        out.append("[")
        for index, item in enumerate(value):
            if index:
                out.append(",")
            _write_json(item, out)
        out.append("]")
    elif isinstance(value, dict):
        out.append("{")
        for index, (key, item) in enumerate(value.items()):
            if index:
                out.append(",")
            if not isinstance(key, str):
                raise ValueError("JSON object key must be a string")
            out.append(json.dumps(key, ensure_ascii=False))
            out.append(":")
            _write_json(item, out)
        out.append("}")
    else:
        raise ValueError(f"unsupported JSON value {type(value).__name__}")


def dumps_buildings_json(payload: Any) -> str:
    """Canonical compact JSON plus trailing newline, matching the Node codec."""
    out: list[str] = []
    _write_json(payload, out)
    return "".join(out) + "\n"


def _vertex_key(point: list[Any]) -> tuple[Any, ...]:
    key = []
    for value in point:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError("Invalid indexed vertex")
        if not math.isfinite(value):
            raise ValueError("Invalid indexed vertex")
        sign = 1
        if isinstance(value, float) and value == 0.0:
            sign = -1 if math.copysign(1.0, value) < 0 else 1
        key.append((float(value), sign))
    return tuple(key)


def encode_buildings_payload(doc: dict[str, Any]) -> dict[str, Any]:
    """Return a deep-enough copy of ``doc`` encoded as indexed-tuples-v1."""
    if not isinstance(doc, dict) or not isinstance(doc.get("buildings"), list):
        raise ValueError("Invalid chunk buildings payload")
    result = dict(doc)
    result["geometryEncoding"] = GEOMETRY_ENCODING
    encoded_buildings = []
    for raw in result["buildings"]:
        if not isinstance(raw, dict):
            raise ValueError("Invalid building payload")
        building = dict(raw)
        surfaces = building.get("surfaces")
        if not isinstance(surfaces, list):
            raise ValueError("Invalid building surfaces")
        vertices: list[Any] = []
        seen: dict[tuple[Any, ...], int] = {}
        encoded_surfaces = []
        for surface in surfaces:
            if not isinstance(surface, dict) or set(surface.keys()) != {"kind", "rings"}:
                raise ValueError("Invalid surface metadata for indexed encoding")
            kind = surface["kind"]
            if kind not in SURFACE_KINDS:
                raise ValueError(f"Unknown building surface kind {kind!r}")
            rings = surface["rings"]
            if not isinstance(rings, list):
                raise ValueError("Invalid surface rings")
            indexed_rings = []
            for ring in rings:
                if not isinstance(ring, list) or len(ring) % 3 != 0 or len(ring) < 9:
                    raise ValueError("Invalid surface ring")
                indexed = []
                for offset in range(0, len(ring), 3):
                    point = ring[offset : offset + 3]
                    key = _vertex_key(point)
                    index = seen.get(key)
                    if index is None:
                        index = len(vertices) // 3
                        seen[key] = index
                        vertices.extend(point)
                    indexed.append(index)
                indexed_rings.append(indexed)
            encoded_surfaces.append([SURFACE_KINDS.index(kind), indexed_rings])
        building["vertices"] = vertices
        building["surfaces"] = encoded_surfaces
        encoded_buildings.append(building)
    result["buildings"] = encoded_buildings
    return result


def decode_buildings_payload(doc: Any) -> dict[str, Any]:
    """Expand legacy or indexed-tuples-v1 chunk buildings into surface form."""
    if not isinstance(doc, dict):
        raise ValueError("Invalid chunk buildings payload")
    if "geometryEncoding" not in doc:
        return doc
    mode = doc["geometryEncoding"]
    if mode != GEOMETRY_ENCODING:
        raise ValueError(f"Unknown chunk geometry encoding {mode!r}")
    raw_buildings = doc.get("buildings")
    if not isinstance(raw_buildings, list):
        raise ValueError("Invalid indexed buildings list")
    expanded_buildings = []
    for raw in raw_buildings:
        if not isinstance(raw, dict):
            raise ValueError("Invalid indexed building")
        if "vertices" not in raw:
            raise ValueError("Invalid indexed vertices")
        vertices = raw["vertices"]
        if not isinstance(vertices, list) or len(vertices) % 3 != 0:
            raise ValueError("Invalid indexed vertices")
        for value in vertices:
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                raise ValueError("Invalid indexed vertices")
        vertex_count = len(vertices) // 3
        surfaces = raw.get("surfaces")
        if not isinstance(surfaces, list):
            raise ValueError("Invalid indexed surfaces")
        expanded_surfaces = []
        for surface in surfaces:
            if not isinstance(surface, list) or len(surface) != 2:
                raise ValueError("Invalid indexed surface")
            kind_index, rings = surface
            if isinstance(kind_index, bool) or not isinstance(kind_index, int) or not 0 <= kind_index < len(SURFACE_KINDS):
                raise ValueError("Invalid indexed surface")
            if not isinstance(rings, list):
                raise ValueError("Invalid indexed surface")
            expanded_rings = []
            for ring in rings:
                if not isinstance(ring, list) or len(ring) < 3:
                    raise ValueError("Invalid indexed ring")
                flat: list[Any] = []
                for index in ring:
                    if isinstance(index, bool) or not isinstance(index, int) or not 0 <= index < vertex_count:
                        raise ValueError("Invalid vertex index")
                    base = index * 3
                    flat.append(vertices[base])
                    flat.append(vertices[base + 1])
                    flat.append(vertices[base + 2])
                expanded_rings.append(flat)
            expanded_surfaces.append({"kind": SURFACE_KINDS[kind_index], "rings": expanded_rings})
        building = {key: value for key, value in raw.items() if key not in ("vertices", "surfaces")}
        building["surfaces"] = expanded_surfaces
        expanded_buildings.append(building)
    result = {key: value for key, value in doc.items() if key != "geometryEncoding"}
    result["buildings"] = expanded_buildings
    return result


def load_buildings_file(path: Path | str, default: Any = None) -> Any:
    """Load and decode a chunk buildings file for tools and validation."""
    file_path = Path(path)
    if default is not None and not file_path.is_file():
        return default
    return decode_buildings_payload(parse_buildings_json(file_path.read_text(encoding="utf-8-sig")))
