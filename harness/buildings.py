# SPDX-License-Identifier: GPL-3.0-or-later
"""Small-area metric projection and footprint repair."""

import math

from shapely import make_valid
from shapely.geometry import MultiPolygon


def projection(bbox):
    """Use one local tangent plane for masks and footprints, metres east and north."""
    west, south, east, north = bbox
    lon, lat = (west + east) / 2, (south + north) / 2
    kx, ky = 111320 * math.cos(math.radians(lat)), 111132

    def metres(x, y):
        return (x - lon) * kx, (y - lat) * ky

    def wgs84(x, y):
        return lon + x / kx, lat + y / ky

    return metres, wgs84


def _polygon_parts(geometry):
    if geometry.is_empty:
        return []
    if geometry.geom_type == "Polygon":
        return [geometry]
    if geometry.geom_type in {"MultiPolygon", "GeometryCollection"}:
        return [part for child in geometry.geoms for part in _polygon_parts(child)]
    return []


def _as_polygon(geometry):
    parts = _polygon_parts(make_valid(geometry))
    if not parts:
        return None
    if len(parts) == 1:
        return parts[0]
    return MultiPolygon(parts)


def _estimated_height(area):
    if area < 28:
        return 3.2, "Garage or small-footprint massing rule"
    if area < 115:
        return 6.4, "Small-footprint massing rule"
    if area < 430:
        return 9.6, "Medium-footprint massing rule"
    return 12.8, "Large-footprint massing rule"
