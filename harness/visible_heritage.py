# SPDX-License-Identifier: GPL-3.0-or-later
"""Apply source-backed building refinements to owned atlas scenes."""

from collections import Counter
import copy
import hashlib
import json
import math
from pathlib import Path

from shapely import constrained_delaunay_triangles, get_parts, make_valid, set_precision, transform
from shapely.geometry import shape
from shapely.geometry.polygon import orient

from .architecture import Model
from .building_fabric import validate_roof_plan
from .city_roofs import ROOF_CLASS
from .landmark_next import _Surfaces, _sides
from .visible_settings import catalog, metric

DEFAULT_CONFIG = catalog("heritage")


def footprint_digest(geometry):
    data = json.dumps(geometry, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(data.encode("utf-8")).hexdigest()


def _load(path):
    document = json.loads(path.read_text())
    if document["schema"] != 1:
        raise ValueError(f"Unknown heritage catalog schema in {path}")
    return document["buildings"]


def _architecture(ident, feature, record):
    """Compile mapped shells, low masonry and separately sourced roof volumes."""
    props = feature["properties"]
    polygon = shape(feature["geometry"])
    origin = [polygon.centroid.x, polygon.centroid.y]
    to_metric = metric(origin)
    ox, oy = to_metric(*origin)
    model = Model()
    surfaces = _Surfaces()
    for volume in record.get("volumes", []):
        level = volume["height_m"]
        bottom = volume.get("base_m", -.8)
        local = _local_polygon(shape(volume["geometry"]), ox, oy, to_metric)
        for part in get_parts(local):
            if part.geom_type != "Polygon" or part.area < .25:
                continue
            polygon = orient(part, sign=1)
            for ring in [polygon.exterior, *polygon.interiors]:
                for side in _sides(list(ring.coords)[:-1]):
                    surfaces.wall(side, 0, 1, bottom, level, volume["wall"])
                    if floors := volume.get("floor_bands"):
                        floor_height = (level - bottom) / floors
                        for index in range(floors):
                            sill = bottom + floor_height * (index + .31)
                            surfaces.wall(side, .025, .975, sill, sill + floor_height * .39, "#596468", .045)
            for triangle in constrained_delaunay_triangles(polygon).geoms:
                points = list(orient(triangle, sign=-1).exterior.coords)[:3]
                surfaces.face(volume["roof"], [(x, level, z) for x, z in points])
    surfaces.finish(model)
    for trace in record.get("traces", []):
        coordinates = trace["coordinates"]
        height = trace["height_m"]
        for a, b in zip(coordinates, coordinates[1:]):
            x1, y1 = to_metric(*a)
            x2, y2 = to_metric(*b)
            dx, dz = x2 - x1, y1 - y2
            distance = math.hypot(dx, dz)
            model.box(
                [(x1 + x2) / 2 - ox, height / 2 - .15, oy - (y1 + y2) / 2],
                [distance + .06, height + .3, trace["width_m"]],
                trace["color"],
                yaw=-math.atan2(dz, dx),
            )
    for shed in record.get("gable_entries", []):
        _gable_entry(model, shed, ox, oy, to_metric)
    if not model.parts:
        raise ValueError(f"Empty heritage model for {ident}")
    return {
        "target": ident,
        "name": props.get("name") or ident,
        "origin": origin,
        "parts": model.parts,
        "evidence": record["evidence"],
        "sources": [record["source"], *record.get("additional_sources", [])],
    }


def _local_polygon(polygon, ox, oy, to_metric):
    def project(x, y):
        east, north = to_metric(x, y)
        return east - ox, oy - north

    local = make_valid(transform(polygon, project, interleaved=False))
    return set_precision(local, .05)


def _gable_entry(model, record, ox, oy, to_metric):
    """Render the exposed entrance only; the earth-cover remains in the terrain."""
    lon, lat = record["entrance"]
    east, north = to_metric(lon, lat)
    x, z = east - ox, oy - north
    yaw = math.radians(record["azimuth_deg"])
    length, width, eave, rise = record["dimensions_m"]

    def point(dx, y, dz):
        return [x + dx * math.sin(yaw) - dz * math.cos(yaw),
                y, z - dx * math.cos(yaw) - dz * math.sin(yaw)]

    shell = [point(dx, level, dz)
             for dx in (0, length) for level in (-.6, eave) for dz in (-width/2, width/2)]
    sides = [[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]]
    model.mesh(shell, sides, "#81776a")
    ridge_a, ridge_b = point(-.15, eave + rise, 0), point(length + .15, eave + rise, 0)
    top = [ridge_a, ridge_b, shell[2], shell[3], shell[6], shell[7]]
    model.mesh(top, [[0, 4, 2], [0, 1, 4], [0, 3, 5], [0, 5, 1], [0, 2, 3], [1, 5, 4]], "#796e64")
    door = [point(-.04, level, dz) for level in (.03, eave - .12) for dz in (-.43, .43)]
    model.mesh(door, [[0, 1, 3], [0, 3, 2]], "#63443c")


def apply(scene, config_path=None, *, window=None):
    """Update an owned detail in place, keeping all footprint and source identities.

    Pass the atlas detail ID as window to constrain changes to the owning
    window. Geometry changes at the owner are rejected.
    """
    buildings = _load(Path(config_path or DEFAULT_CONFIG).resolve())
    result = {"heights": [], "roof_plans": [], "models": []}
    models = {model["target"]: model for model in scene.get("architecture", [])}
    pending = []
    for feature in scene["buildings"]["features"]:
        ident = feature["id"]
        record = buildings.get(ident)
        if not record or (window is not None and record["window"] != window):
            continue
        if footprint_digest(feature["geometry"]) != record["footprint_sha256"]:
            raise ValueError(f"Heritage footprint changed for {ident}; recheck its source alignment")
        props = copy.deepcopy(feature["properties"])
        if height := record.get("height"):
            height_m = height["height_m"]
            status = height["height_status"]
            if not math.isfinite(height_m) or height_m <= 0 or status not in {"Derived", "Estimated", "Observed"}:
                raise ValueError(f"Invalid heritage height for {ident}")
            height_fields = ("height_m", "height_status", "height_source", "height_method", "floors", "floors_source")
            update = {field: height[field] for field in height_fields if field in height}
            if any(props.get(field) != value for field, value in update.items()):
                if props.get("height_status") != "Synthetic":
                    raise ValueError(f"A different source already supplies the height for {ident}")
                props.update(update)
                result["heights"].append(ident)
        if roof := record.get("roof"):
            form = roof["form"]
            plan = copy.deepcopy(roof["plan"])
            if form not in ROOF_CLASS or not props.get("fabric"):
                raise ValueError(f"Invalid heritage roof form or missing fabric for {ident}")
            if form == "flat" and any(run["rise_m"] >= props["height_m"] - .5 for run in plan["runs"]):
                raise ValueError(f"Roof fitting exceeds the shell height for {ident}")
            if feature["geometry"]["type"] == "MultiPolygon" and plan["runs"]:
                raise ValueError(f"The renderer repeats roof runs across multipart footprints: {ident}")
            validate_roof_plan(feature, plan, shape(feature["geometry"]).centroid.y)
            if ident in models or props.get("roof_plan") not in (None, plan):
                raise ValueError(f"A different architecture treatment already supplies the roof for {ident}")
            if props.get("roof_plan") is None:
                props.update(roof_plan=plan, roof_shape=form, roof_source=plan["source"]["url"])
                props["fabric"].update(roof=form)
                props["fabric"].update(roof.get("fabric", {}))
                if finish := roof.get("finish"):
                    props["finish"] = dict(props.get("finish", {}), **finish)
                result["roof_plans"].append(ident)
        model = None
        if spec := record.get("model"):
            model = _architecture(ident, feature, spec)
            if ident in models and models[ident] != model:
                raise ValueError(f"A different model already occupies {ident}")
            if ident not in models:
                result["models"].append(ident)
            else:
                model = None
        pending.append((feature, props, model))
    for feature, props, model in pending:
        feature["properties"].update(props)
        if model:
            scene.setdefault("architecture", []).append(model)
    if result["heights"]:
        stats = scene.get("metrics", {}).get("buildings", {})
        if "height_status_counts" in stats:
            stats["height_status_counts"] = dict(Counter(
                feature["properties"]["height_status"] for feature in scene["buildings"]["features"]
            ))
    return result
