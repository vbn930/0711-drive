"""Shared Python codec for the packed campus heights.bin encodings."""
from __future__ import annotations

import numpy as np

LEGACY = "int16-le"
GRADIENT = "int16-le-gradient-zigzag-split"


def encode_heights_blob(chunk_grids: list[np.ndarray]) -> bytes:
    """Lossless gradient/zigzag 16-bit coding split into one global low and high byte plane."""
    lows: list[bytes] = []
    highs: list[bytes] = []
    for encoded in chunk_grids:
        v = encoded.astype(np.int32, copy=False)
        rows, cols = v.shape
        pred = np.zeros_like(v)
        pred[0, 0] = 0
        if cols > 1:
            pred[0, 1:] = v[0, :-1]
        if rows > 1:
            pred[1:, 0] = v[:-1, 0]
            if cols > 1:
                pred[1:, 1:] = v[:-1, 1:] + v[1:, :-1] - v[:-1, :-1]
        diff = (v - pred) & 0xFFFF
        signed = ((diff + 0x8000) & 0xFFFF) - 0x8000
        zz = ((signed << 1) ^ (signed >> 15)) & 0xFFFF
        lows.append((zz & 0xFF).astype(np.uint8).tobytes())
        highs.append(((zz >> 8) & 0xFF).astype(np.uint8).tobytes())
    return b"".join(lows) + b"".join(highs)


def decode_chunk(encoded: bytes, pack: dict, idx: int, width: int, height: int) -> tuple[bytes, np.ndarray]:
    encoding = pack.get("encoding")
    if encoding == LEGACY:
        stride = width * height * 2
        raw = encoded[idx * stride : (idx + 1) * stride]
        return raw, np.frombuffer(raw, dtype="<i2").reshape(height, width)
    if encoding == GRADIENT:
        n = width * height
        total = n * int(pack["chunkCount"])
        if len(encoded) != total * 2:
            raise ValueError(f"split heights length {len(encoded)} != {total * 2}")
        planes = np.frombuffer(encoded, dtype=np.uint8)
        lo = planes[idx * n : (idx + 1) * n].reshape(height, width).astype(np.int32)
        hi = planes[total + idx * n : total + (idx + 1) * n].reshape(height, width).astype(np.int32)
        zz = lo | (hi << 8)
        delta = (zz >> 1) ^ -(zz & 1)
        values = np.empty((height, width), dtype=np.int32)
        values[0] = np.cumsum(delta[0], dtype=np.int32) & 0xFFFF
        for r in range(1, height):
            prev = values[r - 1]
            inc = np.empty(width, dtype=np.int32)
            inc[0] = prev[0] + delta[r, 0]
            inc[1:] = (prev[1:] - prev[:-1]) + delta[r, 1:]
            values[r] = np.cumsum(inc, dtype=np.int32) & 0xFFFF
        signed = np.where(values >= 0x8000, values - 0x10000, values).astype("<i2")
        return signed.tobytes(), signed
    raise ValueError(f"unsupported heights encoding {encoding!r}")


def decode_pack_raw(encoded: bytes, manifest: dict) -> bytes:
    """Return the concatenated raw little-endian int16 pack in manifest chunk order."""
    pack = manifest["heightsPack"]
    stride = int(pack["gridWidth"]) * int(pack["gridHeight"]) * 2
    out = bytearray()
    for idx, chunk in enumerate(manifest["chunks"]):
        t = chunk["terrain"]
        if t["byteOffset"] != idx * stride or t["bytes"] != stride:
            raise ValueError(f"{chunk['id']} terrain pack offset mismatch")
        raw, _ = decode_chunk(encoded, pack, idx, t["width"], t["height"])
        if len(raw) != t["bytes"]:
            raise ValueError(f"{chunk['id']} decoded byte length mismatch")
        out.extend(raw)
    if len(out) != int(pack["bytes"]):
        raise ValueError(f"decoded pack length {len(out)} != manifest {pack['bytes']}")
    return bytes(out)


def encode_pack_raw(raw: bytes, manifest: dict) -> bytes:
    """Encode a concatenated raw little-endian int16 pack using the manifest encoding."""
    pack = manifest["heightsPack"]
    encoding = pack.get("encoding", LEGACY)
    if encoding == LEGACY:
        return raw
    if encoding != GRADIENT:
        raise ValueError(f"unsupported heights encoding {encoding!r}")
    stride = int(pack["gridWidth"]) * int(pack["gridHeight"]) * 2
    grids = []
    for idx, chunk in enumerate(manifest["chunks"]):
        t = chunk["terrain"]
        if t["byteOffset"] != idx * stride or t["bytes"] != stride:
            raise ValueError(f"{chunk['id']} terrain pack offset mismatch")
        grids.append(np.frombuffer(raw[t["byteOffset"] : t["byteOffset"] + t["bytes"]], dtype="<i2").reshape(t["height"], t["width"]))
    return encode_heights_blob(grids)
