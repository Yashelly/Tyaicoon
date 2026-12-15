# SPDX-License-Identifier: GPL-3.0-or-later
"""Check the location of displays in multi-district tile exports."""

import math
from collections import Counter

from shapely import STRtree, transform
from shapely.geometry import LineString, shape

from .street_space import StreetIndex, _tangent


class PlacementGeometry:
    def __init__(self, bbox, streets, buildings):
        self.frame = StreetIndex(bbox)
        self.project = self.frame.project
        self.axes = []
        self.footprints = []
        self.footprint_ids = []
        for feature in buildings:
            self.add_footprint(feature)
        for feature in streets:
            props = feature["properties"]
            kind = props.get("kind")
            highway = props.get("highway")
            geometry = feature["geometry"]
            if kind == "bridge" and props.get("structure") == "deck-outline":
                self.add_footprint(feature)
            elif (
                kind in {"road", "bridge"}
                and highway
                and props.get("tunnel") in (None, False, "no")
                and geometry["type"] == "LineString"
            ):
                line = LineString([self.project(xy) for xy in geometry["coordinates"]])
                if line.length > 0:
                    self.axes.append(line)
                    if kind == "bridge" or props.get("bridge") is True:
                        self.footprints.append(line.buffer(max(1, (props.get("width") or 6) / 2)))
                        self.footprint_ids.append(feature["id"])
        self.axis_index = STRtree(self.axes)
        self.footprint_index = STRtree(self.footprints)

    def add_footprint(self, feature):
        self.footprints.append(
            transform(shape(feature["geometry"]), lambda x, y: self.project((x, y)), interleaved=False)
        )
        self.footprint_ids.append(feature["id"])

    def conflict(self, point, width, rotation, kind):
        if kind == "poster-column":
            clearance = point.buffer(width / 2)
        else:
            angle = math.radians(rotation)
            dx, dy = math.cos(angle) * width / 2, -math.sin(angle) * width / 2
            clearance = LineString([(point.x - dx, point.y - dy), (point.x + dx, point.y + dy)]).buffer(0.12)
        hits = self.footprint_index.query(clearance, predicate="intersects")
        return min((self.footprint_ids[i] for i in hits), default=None)

    def facing(self, point):
        if not len(self.axis_index):
            return 0, "Synthetic"
        line = self.axes[self.axis_index.nearest(point)]
        at = line.project(point)
        target = line.interpolate(at)
        if point.distance(target) > 85:
            return 0, "Synthetic"
        tx, ty = _tangent(line, at)
        nx, ny = -ty, tx
        if nx * (target.x - point.x) + ny * (target.y - point.y) < 0:
            nx, ny = -nx, -ny
        return round(math.degrees(math.atan2(nx, ny)) % 360, 1) % 360, "Estimated"


def advertising_coverage(features):
    features = [f["properties"] for f in features]
    visible = [p for p in features if p["renderable"]]
    return {
        "records": len(features),
        "renderable": len(visible),
        "kinds": dict(Counter(p["kind"] for p in features)),
        "renderable_kinds": dict(Counter(p["kind"] for p in visible)),
        "lighting": dict(Counter(p["lighting"] for p in visible)),
        "withheld": dict(Counter(p["unresolved_reason"] for p in features if not p["renderable"])),
    }
