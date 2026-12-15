# SPDX-License-Identifier: GPL-3.0-or-later
"""Sample the Mapzen one-degree Skadi elevation mosaic for configured areas."""

import gzip
import math

import numpy as np
from scipy.ndimage import map_coordinates

SOURCE = dict(
    name="Mapzen Terrain Tiles (Skadi)",
    url="https://registry.opendata.aws/terrain-tiles/",
    license="Attribution varies by contributing dataset. https://github.com/tilezen/joerd/blob/master/docs/attribution.md",
)


def build_skadi_terrain(context, *, seam_blend_m=None):
    west, south, east, north = context.bbox
    if seam_blend_m is not None and (
        type(seam_blend_m) not in (int, float) or not math.isfinite(seam_blend_m) or seam_blend_m <= 0
    ):
        raise ValueError("terrain_seam_blend_m must be a positive distance in metres")
    columns = math.ceil((east - west) * 3600) + 1
    rows = math.ceil((north - south) * 3600) + 1
    lon, lat = np.meshgrid(np.linspace(west, east, columns), np.linspace(north, south, rows))
    elevation = np.full(lon.shape, np.nan)
    tiles = []
    for y in range(math.floor(south), math.ceil(north)):
        for x in range(math.floor(west), math.ceil(east)):
            latitude = f"{'N' if y >= 0 else 'S'}{abs(y):02d}"
            tile = latitude + f"{'E' if x >= 0 else 'W'}{abs(x):03d}"
            url = f"https://s3.amazonaws.com/elevation-tiles-prod/skadi/{latitude}/{tile}.hgt.gz"
            path = context.fetch(f"skadi/{tile}.hgt.gz", url)
            with gzip.open(path, "rb") as stream:
                raw = np.frombuffer(stream.read(), dtype=">i2")
            size = math.isqrt(raw.size)
            if size < 2 or size * size != raw.size:
                raise ValueError(f"Invalid square HGT raster {tile}")
            selected = (lon >= x) & (lon <= x + 1) & (lat >= y) & (lat <= y + 1)
            u = (lon[selected] - x) * (size - 1)
            v = (y + 1 - lat[selected]) * (size - 1)
            i, j = int(np.floor(v.min())), int(np.floor(u.min()))
            window = raw.reshape(size, size)[
                i : int(np.ceil(v.max())) + 1, j : int(np.ceil(u.max())) + 1
            ].astype(float)
            window[window == -32768] = np.nan
            elevation[selected] = map_coordinates(window, [v - i, u - j], order=1, mode="nearest")
            tiles.append(dict(id=tile, samples_per_degree=size - 1))
    if not np.all(np.isfinite(elevation)):
        raise ValueError("Missing Mapzen elevation samples within configured bounds")
    terrain = dict(
        bbox=list(context.bbox),
        columns=columns,
        rows=rows,
        elevations=np.round(elevation, 2).ravel().tolist(),
        source=SOURCE["name"],
        datum="Published terrain mosaic elevations in metres, local vertical agreement unverified",
        coverage={"validFraction": 1.0},
    )
    if seam_blend_m is not None:
        terrain["seamBlendM"] = seam_blend_m
    return terrain, dict(
        sources=[SOURCE],
        terrain=dict(
            tiles=tiles,
            horizontalCRS="EPSG:4326",
            minimumM=float(elevation.min()),
            maximumM=float(elevation.max()),
            interpolation="Bilinear sample of the HGT grid at approximately one arc-second",
            caveats=[
                "Mosaic resolution limits representation of local stairs and retaining walls.",
                "Roof returns are unavailable from this ground elevation source.",
            ],
        ),
    )
