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
from decimal import Decimal
from pathlib import Path
from typing import Any

GEOMETRY_ENCODING = "indexed-tuples-v1"
SURFACE_KINDS = ("ground", "wall", "roof")
_MAX_SAFE_JS_INTEGER = 9007199254740992


def _parse_json_int(token: str) -> int | float:
    # Python's int parser loses the sign of JSON's ``-0`` token. Keep it as a
    # negative-zero float so every reader sees the exact parsed value.
    if token == "-0":
        return -0.0
    return int(token)


def _reject_json_constant(token: str) -> None:
    raise ValueError(f"Invalid JSON constant {token}")


def parse_buildings_json(text: str) -> Any:
    """Parse strict JSON for chunk buildings without losing signed zeros."""
    return json.loads(text, parse_int=_parse_json_int, parse_constant=_reject_json_constant)


def _is_finite_number(value: Any) -> bool:
    """True for finite numeric values representable in IEEE-754 double range."""
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        try:
            return math.isfinite(float(value))
        except OverflowError:
            return False
    if isinstance(value, float):
        return math.isfinite(value)
    return False


def _integral_number(value: Any) -> int | None:
    """Return the mathematical integer for an integral JSON number, else None."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if not math.isfinite(value) or not value.is_integer():
            return None
        return int(value)
    return None


def _validate_finite_metadata(value: Any, message: str) -> None:
    if value is None or isinstance(value, (str, bool)):
        return
    if isinstance(value, (int, float)):
        if not _is_finite_number(value):
            raise ValueError(message)
        return
    if isinstance(value, (list, tuple)):
        for item in value:
            _validate_finite_metadata(item, message)
        return
    if isinstance(value, dict):
        for key, item in value.items():
            if not isinstance(key, str):
                raise ValueError(message)
            _validate_finite_metadata(item, message)
        return
    raise ValueError(message)


def _number_text_float(value: float) -> str:
    if not math.isfinite(value):
        raise ValueError("non-finite JSON number")
    if value == 0.0:
        # Signed-zero coordinates stay signed; canonical JS writers use rawJSON -0.
        return "-0" if math.copysign(1.0, value) < 0 else "0"
    sign = "-" if value < 0 else ""
    decimal_value = Decimal(repr(abs(value)))
    digits_tuple = decimal_value.as_tuple()
    raw_digits = "".join(str(digit) for digit in digits_tuple.digits)
    exponent = int(digits_tuple.exponent)
    digits = raw_digits.rstrip("0")
    if not digits:
        digits = "0"
    exponent += len(raw_digits) - len(digits)
    k = len(digits)
    n = exponent + k
    if k <= n <= 21:
        body = digits + "0" * (n - k)
    elif 0 < n <= 21:
        body = digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        body = "0." + "0" * (-n) + digits
    else:
        mantissa = digits[0] + ("." + digits[1:] if k > 1 else "")
        exponent_text = n - 1
        body = f"{mantissa}e{'+' if exponent_text >= 0 else '-'}{abs(exponent_text)}"
    return sign + body


def _number_text(value: Any) -> str:
    if isinstance(value, bool):
        raise ValueError("boolean is not a JSON number")
    if isinstance(value, int):
        if abs(value) <= _MAX_SAFE_JS_INTEGER:
            return str(value)
        try:
            converted = float(value)
        except OverflowError:
            raise ValueError("JSON number outside supported finite double range") from None
        if not math.isfinite(converted):
            raise ValueError("JSON number outside supported finite double range")
        return _number_text_float(converted)
    if isinstance(value, float):
        return _number_text_float(value)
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
        if not _is_finite_number(value):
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
    _validate_finite_metadata(
        {key: value for key, value in doc.items() if key != "buildings"},
        "Invalid chunk buildings metadata",
    )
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
        _validate_finite_metadata(
            {key: value for key, value in raw.items() if key not in ("vertices", "surfaces")},
            "Invalid building metadata",
        )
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
            if not _is_finite_number(value):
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
            kind_integral = _integral_number(kind_index)
            if kind_integral is None or not 0 <= kind_integral < len(SURFACE_KINDS):
                raise ValueError("Invalid indexed surface")
            if not isinstance(rings, list):
                raise ValueError("Invalid indexed surface")
            expanded_rings = []
            for ring in rings:
                if not isinstance(ring, list) or len(ring) < 3:
                    raise ValueError("Invalid indexed ring")
                flat: list[Any] = []
                for index in ring:
                    index_integral = _integral_number(index)
                    if index_integral is None or not 0 <= index_integral < vertex_count:
                        raise ValueError("Invalid vertex index")
                    base = index_integral * 3
                    flat.append(vertices[base])
                    flat.append(vertices[base + 1])
                    flat.append(vertices[base + 2])
                expanded_rings.append(flat)
            expanded_surfaces.append({"kind": SURFACE_KINDS[kind_integral], "rings": expanded_rings})
        building = {key: value for key, value in raw.items() if key not in ("vertices", "surfaces")}
        _validate_finite_metadata(building, "Invalid indexed building metadata")
        building["surfaces"] = expanded_surfaces
        expanded_buildings.append(building)
    top_metadata = {key: value for key, value in doc.items() if key not in ("geometryEncoding", "buildings")}
    _validate_finite_metadata(top_metadata, "Invalid chunk buildings metadata")
    result = {key: value for key, value in doc.items() if key != "geometryEncoding"}
    result["buildings"] = expanded_buildings
    return result


def load_buildings_file(path: Path | str, default: Any = None) -> Any:
    """Load and decode a chunk buildings file for tools and validation."""
    file_path = Path(path)
    if default is not None and not file_path.is_file():
        return default
    return decode_buildings_payload(parse_buildings_json(file_path.read_text(encoding="utf-8-sig")))
