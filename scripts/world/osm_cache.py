"""Shared local cache name for the pinned v0.4-east OpenStreetMap extract."""

from __future__ import annotations

import os
from pathlib import Path

OSM_CACHE_FILENAME = "campus-v04-east-raw.osm.xml"


def cache_dir() -> Path:
    override = os.environ.get("VD_GEODATA_CACHE")
    return Path(override) if override else Path.home() / ".cache" / "vaihingen-drive-geodata"


def cache_osm_path() -> Path:
    return cache_dir() / "osm" / OSM_CACHE_FILENAME
