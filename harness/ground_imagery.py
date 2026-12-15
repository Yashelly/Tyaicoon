# SPDX-License-Identifier: GPL-3.0-or-later
"""Acquire georegistered orthophoto tiles for the city base layer.

Source snapshots are immutable cache entries; published JPEGs are derived, content-addressed
assets in the bundle. Rectangles use the scene's equirectangular city frame (x east, z south).
"""

import hashlib
import io
import math
import os
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import urlencode

import numpy as np
from PIL import Image
from pyproj import Transformer

TRANSFORM = Transformer.from_crs(4326, 3857, always_xy=True)


def plan(rect, frame, tile_m=6000, pixels=1536, source_url=None):
    """Partition the city rectangle; requests are isotropic in Web Mercator."""
    if not source_url:
        raise ValueError("An imagery source URL is required")
    x0, z0, x1, z1 = rect
    columns = math.ceil((x1 - x0) / tile_m)
    rows = math.ceil((z1 - z0) / tile_m)
    for row in range(rows):
        for column in range(columns):
            west = x0 + (x1 - x0) * column / columns
            east = x0 + (x1 - x0) * (column + 1) / columns
            north = z0 + (z1 - z0) * row / rows
            south = z0 + (z1 - z0) * (row + 1) / rows
            lon0, lat0 = frame.unproject(west, south)
            lon1, lat1 = frame.unproject(east, north)
            mx0, my0 = TRANSFORM.transform(lon0, lat0)
            mx1, my1 = TRANSFORM.transform(lon1, lat1)
            width = pixels
            height = max(1, round(width * (my1 - my0) / (mx1 - mx0)))
            query = urlencode(
                {
                    "bbox": ",".join(f"{v:.6f}" for v in (mx0, my0, mx1, my1)),
                    "bboxSR": 3857,
                    "imageSR": 3857,
                    "size": f"{width},{height}",
                    "format": "jpg",
                    "f": "image",
                }
            )
            yield dict(
                row=row,
                column=column,
                rect=[west, north, east, south],
                lonlat=[lon0, lat0, lon1, lat1],
                mercator=[mx0, my0, mx1, my1],
                width=width,
                height=height,
                url=source_url.rstrip("/") + "/export?" + query,
            )


def reproject_rows(image, request):
    """Resample an aspect-fitted Mercator export onto the exact linear city rectangle."""
    image = image.convert("RGB")
    width, source_height = image.size
    if (width, source_height) != (request["width"], request["height"]):
        raise ValueError(f"Unexpected imagery dimensions {image.size}")
    _, south, _, north = request["lonlat"]
    mx0, my0, mx1, my1 = request["mercator"]
    # ArcGIS expands the shorter bbox axis to the exact integer image aspect. The
    # expansion is under half a source pixel here; account for it rather than shifting
    # the registration. Confirmed against the service's f=json extent response.
    resolution = max((mx1 - mx0) / width, (my1 - my0) / source_height)
    center_x, center_y = (mx0 + mx1) / 2, (my0 + my1) / 2
    actual_x0, actual_y1 = center_x - width * resolution / 2, center_y + source_height * resolution / 2
    lat = north - (np.arange(source_height) + 0.5) / source_height * (north - south)
    _, y = TRANSFORM.transform(np.zeros(source_height), lat)
    source_row = np.clip((actual_y1 - y) / resolution - 0.5, 0, source_height - 1)
    lower = np.floor(source_row).astype(int)
    upper = np.minimum(lower + 1, source_height - 1)
    weight = (source_row - lower).astype(np.float32)[:, None, None]
    pixels = np.asarray(image, dtype=np.uint8)
    remapped = np.round(pixels[lower] * (1 - weight) + pixels[upper] * weight).astype(np.uint8)
    x = mx0 + (np.arange(width) + 0.5) * (mx1 - mx0) / width
    source_column = np.clip((x - actual_x0) / resolution - 0.5, 0, width - 1)
    left = np.floor(source_column).astype(int)
    right = np.minimum(left + 1, width - 1)
    horizontal = (source_column - left).astype(np.float32)[None, :, None]
    result = np.round(remapped[:, left] * (1 - horizontal) + remapped[:, right] * horizontal).astype(np.uint8)
    return Image.fromarray(result, "RGB")


def jpeg(image):
    out = io.BytesIO()
    image.save(out, format="JPEG", quality=87, subsampling=0, optimize=True)
    return out.getvalue()


def webp(image, quality):
    out = io.BytesIO()
    image.save(out, format="WEBP", quality=quality, method=3, exact=True)
    return out.getvalue()


def balance(image, config):
    """One fixed citywide grade; preserve the alpha mask exactly."""
    pixels = np.asarray(image.convert("RGBA")).copy()
    gains = np.asarray(config.get("colour_gain", [1, 1, 1]), dtype=np.float32)
    lift = float(config.get("shadow_lift", 0)) * 255
    rgb = pixels[:, :, :3].astype(np.float32)
    rgb = rgb * gains + (1 - rgb / 255) * lift
    pixels[:, :, :3] = np.clip(np.round(rgb), 0, 255).astype(np.uint8)
    return Image.fromarray(pixels)


def png(image):
    out = io.BytesIO()
    image.save(out, format="PNG", compress_level=1)
    return out.getvalue()


def store(bundle, data, rect, extension="jpg"):
    checksum = hashlib.sha256(data).hexdigest()
    name = f"ground-{checksum[:16]}.{extension}"
    destination = bundle / name
    if not destination.exists():
        with tempfile.NamedTemporaryFile(dir=bundle, delete=False) as stream:
            temporary = stream.name
            try:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
                os.replace(temporary, destination)
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)
    elif hashlib.sha256(destination.read_bytes()).hexdigest() != checksum:
        raise ValueError(f"Ground imagery hash collision: {name}")
    return dict(file=name, sha256=checksum, rect=list(rect))


def edge_connected_white(white):
    """Only white components reaching the overall imagery boundary are no-data candidates."""
    from scipy.ndimage import label

    labels, _ = label(white, structure=np.ones((3, 3), dtype=np.uint8))
    touching = np.unique(np.concatenate((labels[0], labels[-1], labels[:, 0], labels[:, -1])))
    return np.isin(labels, touching[touching != 0])


def build_ground_imagery(context, bundle, rect, frame, config):
    """Acquire and write a reproducible snapshot plus a stitched overview."""
    requests = list(
        plan(rect, frame, config.get("tile_m", 6000), config.get("tile_pixels", 1536), config["source_url"])
    )

    def acquire(request):
        key = "ground-imagery/" + hashlib.sha256(request["url"].encode()).hexdigest() + ".jpg"
        path = context.fetch(key, request["url"])
        with Image.open(path) as source:
            return reproject_rows(source, request)

    columns = max(request["column"] for request in requests) + 1
    rows = max(request["row"] for request in requests) + 1
    overview_size = int(config.get("overview_pixels", 1024))
    # A coarse global mask identifies near-white source gaps connected to the outside
    # of the total coverage, not to an arbitrary tile edge or an isolated white roof.
    mask_size = 384
    white = np.zeros((rows * mask_size, columns * mask_size), dtype=bool)
    tiles = [None] * len(requests)
    scratch = tempfile.TemporaryDirectory(prefix="city-ground-")
    scratch_path = Path(scratch.name)
    with ThreadPoolExecutor(max_workers=4) as executor:
        futures = {executor.submit(acquire, request): index for index, request in enumerate(requests)}
        for future in as_completed(futures):
            index = futures[future]
            request = requests[index]
            image = future.result()
            tiles[index] = store(scratch_path, png(image), request["rect"], "png")
            thumb = np.asarray(image.resize((mask_size, mask_size), Image.Resampling.BOX))
            y = request["row"] * mask_size
            x = request["column"] * mask_size
            white[y : y + mask_size, x : x + mask_size] = np.all(thumb >= 249, axis=2)
            image.close()
    missing = edge_connected_white(white)
    overview = Image.new("RGBA", (overview_size, overview_size), (0, 0, 0, 0))
    transparent = False
    for index, request in enumerate(requests):
        row, column = request["row"], request["column"]
        coarse = missing[
            row * mask_size : (row + 1) * mask_size, column * mask_size : (column + 1) * mask_size
        ]
        with Image.open(scratch_path / tiles[index]["file"]) as source:
            image = source.convert("RGBA")
        if coarse.any():
            expanded = Image.fromarray(coarse.astype(np.uint8) * 255).resize(
                image.size, Image.Resampling.NEAREST
            )
            pixels = np.asarray(image).copy()
            is_white = np.all(pixels[:, :, :3] >= 249, axis=2)
            pixels[:, :, 3][(np.asarray(expanded) != 0) & is_white] = 0
            if np.any(pixels[:, :, 3] == 0):
                transparent = True
                image = Image.fromarray(pixels)
        image = balance(image, config)
        if not coarse.any():
            image = image.convert("RGB")
        tiles[index] = store(
            bundle, webp(image, int(config.get("webp_quality", 80))), request["rect"], "webp"
        )
        left = round(column * overview_size / columns)
        right = round((column + 1) * overview_size / columns)
        top = round(row * overview_size / rows)
        bottom = round((row + 1) * overview_size / rows)
        overview.paste(image.resize((right - left, bottom - top), Image.Resampling.LANCZOS), (left, top))
        image.close()
    overview_entry = store(
        bundle,
        webp(overview if transparent else overview.convert("RGB"), int(config.get("webp_quality", 80))),
        rect,
        "webp",
    )
    scratch.cleanup()
    return dict(
        overview=overview_entry,
        tiles=tiles,
        source=dict(
            name=config.get("source_name"),
            url=config["source_url"],
            license=config.get("license"),
            license_url=config.get("license_url"),
            license_evidence=config.get("license_evidence"),
            map_credit=config.get("map_credit"),
        ),
    )
