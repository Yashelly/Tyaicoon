# SPDX-License-Identifier: GPL-3.0-or-later
"""Estimate missing roadside placements without changing the source routing graph."""

import math
from collections import defaultdict

from shapely.geometry import Point
from shapely.strtree import STRtree

from .street_signs import approach_point
from .street_space import street_properties
from .traffic_controls import point_feature


def place_controls(ways, features, signals, project, boundary):
    controls = defaultdict(list)
    for f in features:
        if f["properties"]["kind"] in {"sign", "regulated"} and f["id"].startswith("osm-node-"):
            controls[f["properties"]["osmId"]].append(f)
    approaches = defaultdict(list)
    for way, tags, coords, refs in ways:
        if tags["highway"] in {"footway", "steps", "cycleway", "path", "track", "bridleway", "pedestrian"}:
            continue
        for i, ref in enumerate(refs):
            if ref in controls:
                approaches[ref].append((way, tags, coords, i))
    surveyed = STRtree([Point(project(f["geometry"]["coordinates"])) for f in signals])
    estimates = []
    cells = defaultdict(list)
    for ref, group in controls.items():
        roads = approaches[ref]
        if not roads:
            continue
        for f in group:
            p = f["properties"]
            direction = p.get("direction")
            if p["kind"] == "regulated":
                point = Point(project(f["geometry"]["coordinates"]))
                if len(surveyed.query(point, predicate="dwithin", distance=35)):
                    continue
                cell = (math.floor(point.x / 35), math.floor(point.y / 35))
                nearby = (q for i in (-1, 0, 1) for j in (-1, 0, 1) for q in cells[cell[0] + i, cell[1] + j])
                if any(point.distance(q) < 35 for q in nearby):
                    continue
                cells[cell].append(point)
                chosen = max(roads, key=lambda row: street_properties(row[1])["width"])
            elif len(roads) == 1 and (direction in ("forward", "backward") or p["evidence"] == "Derived"):
                chosen = roads[0]
            else:
                continue
            way, tags, coords, i = chosen
            # Estimate the roadside on the recorded approach. The source node remains available for inspection.
            reverse = direction == "backward" or (
                direction not in ("forward", "backward") and tags.get("oneway") == "-1"
            )
            if reverse:
                segment = coords[i::-1] if i > 0 else coords[:2][::-1]
            else:
                segment = coords[i : i + 2] if i < len(coords) - 1 else coords[i - 1 : i + 1]
            xy = coords[i]
            vector = (segment[-1][0] - segment[0][0], segment[-1][1] - segment[0][1])
            placement = approach_point(
                [xy, (xy[0] + vector[0], xy[1] + vector[1])], street_properties(tags)["width"]
            )
            if not placement or not boundary.covers(Point(placement[0])):
                continue
            if p["kind"] == "regulated":
                estimates.append(
                    point_feature(
                        f"osm-node-{ref}-estimated-head",
                        placement[0],
                        "signal",
                        osmId=ref,
                        bearing=placement[1],
                        purpose="Illustrative signal at mapped control",
                        source=p["source"],
                        evidence="Estimated",
                        position="Estimated roadside position at a mapped signal-controlled location",
                        appearance="Synthetic",
                        directionBasis="Estimated from roadway",
                        roadId=way,
                    )
                )
            else:
                p.update(bearing=placement[1], directionBasis="Estimated from roadway", roadId=way)
                if p["evidence"] == "Derived":
                    p["position"] = "Estimated at the right edge of the mapped approach"
                    f["geometry"]["coordinates"] = list(placement[0])
    return estimates


def stack_signs(features):
    supports = defaultdict(list)
    for f in features:
        if f["properties"]["kind"] == "sign":
            supports[tuple(f["geometry"]["coordinates"])].append(f)
    for faces in supports.values():
        if len(faces) > 1:
            for index, f in enumerate(sorted(faces, key=lambda item: item["id"])):
                f["properties"]["plateIndex"] = index
