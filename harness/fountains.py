# SPDX-License-Identifier: GPL-3.0-or-later
"""Compile mapped and reviewed fountains into a small, sourced scene layer."""

import json
from pathlib import Path

from shapely.geometry import Point, box, mapping, shape


def load_catalog(path):
    value = json.loads(Path(path).read_text(encoding="utf-8"))
    if value.get("version") != 1 or not isinstance(value.get("fountains"), list):
        raise ValueError("Fountain catalog must be version 1 with a fountains array.")
    return value


def _feature(row, geometry):
    props = {
        key: row[key]
        for key in (
            "name",
            "family",
            "water_pattern",
            "basin_material",
            "confidence",
            "operational_status",
            "attributes",
            "sources",
            "render",
            "evidence",
        )
        if key in row
    }
    props.update(kind="fountain", structure="fountain-basin", fountain_id=row["id"])
    if row.get("radius_m") is not None:
        props["radius_m"] = row["radius_m"]
    if row.get("form"):
        props["form"] = row["form"]
    if row.get("osm"):
        props["osm"] = row["osm"]
    return dict(type="Feature", id=row["id"], geometry=mapping(geometry), properties=props)


def catalog_features(catalog, bounds=None):
    """Normalize catalog entries; when bounds is given, clip them to that WGS84 scene rectangle."""
    clip = box(*bounds) if bounds is not None else None
    features, views = [], []
    seen = set()
    for row in catalog["fountains"]:
        if not row.get("id") or row["id"] in seen:
            raise ValueError(f"Missing or duplicate fountain id: {row.get('id')}")
        seen.add(row["id"])
        geometry = shape(row["geometry"])
        if geometry.geom_type not in {"Polygon", "MultiPolygon", "Point"} or geometry.is_empty:
            raise ValueError(f"Unsupported fountain geometry for {row['id']}: {geometry.geom_type}")
        if clip is not None and not clip.covers(geometry):
            if geometry.geom_type == "Point" or not clip.intersects(geometry):
                continue
            geometry = geometry.intersection(clip)
            if geometry.geom_type == "GeometryCollection":
                from shapely.ops import unary_union

                geometry = unary_union([part for part in geometry.geoms if part.area])
            if not geometry.area:
                continue
        features.append(_feature(row, geometry))
        if catalog.get("osm_snapshot"):
            features[-1]["properties"]["source_date"] = catalog["osm_snapshot"]
        position = row.get("position")
        point = Point(position) if position else geometry.representative_point()
        if row.get("review_view"):
            camera = row.get("camera", {"offset": [-20, 12, 20], "target_height_m": 2.0, "min_distance_m": 3})
            if clip is None or clip.covers(point):
                views.append(
                    dict(
                        id=f"fountain-view-{row['id']}",
                        name=row.get("name") or row["id"],
                        lon=point.x,
                        lat=point.y,
                        camera=camera,
                    )
                )
    return features, views


def compile_fountains(context, scene, inherited_catalog=None):
    path = context.config.get("fountains_file") or inherited_catalog
    if not path:
        return
    catalog = load_catalog(context.reference(path))
    features, views = catalog_features(catalog, scene["bbox"])
    scenario_date = catalog.get("scenario_date")
    scene["fountains"] = dict(type="FeatureCollection", version=1, features=features)
    if scenario_date:
        scene["fountains"]["scenarioDate"] = scenario_date
    known_urls = {entry.get("url") for entry in scene.get("sources", [])}
    for source in catalog.get("sources", []):
        if source.get("url") not in known_urls:
            scene.setdefault("sources", []).append(source)
            known_urls.add(source.get("url"))
    scene["fountain_views"] = views
    scene.setdefault("metrics", {})["fountains"] = dict(
        mapped=len(features), rendered=len(features), scene_sites=len(features)
    )
