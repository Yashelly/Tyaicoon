# SPDX-License-Identifier: GPL-3.0-or-later
"""Extract and reconcile OpenStreetMap candidates in a municipal polygon."""

import re
import unicodedata
from collections import defaultdict

import osmium
from shapely import from_wkb, transform
from shapely.errors import GEOSException
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union
from shapely.strtree import STRtree

CATEGORY_FIELDS = (
    (
        "amenity",
        {
            "arts_centre",
            "bus_station",
            "college",
            "courthouse",
            "ferry_terminal",
            "fire_station",
            "hospital",
            "library",
            "marketplace",
            "place_of_worship",
            "police",
            "school",
            "theatre",
            "townhall",
            "university",
        },
    ),
    ("tourism", {"attraction", "gallery", "hotel", "museum", "viewpoint"}),
    ("leisure", {"park", "sports_centre", "stadium"}),
    ("railway", {"station", "halt"}),
    ("aeroway", {"aerodrome", "terminal"}),
    ("shop", {"mall"}),
    ("office", {"government"}),
    ("landuse", {"industrial", "retail"}),
    (
        "building",
        {
            "cathedral",
            "chapel",
            "church",
            "commercial",
            "hotel",
            "office",
            "retail",
            "stadium",
            "train_station",
        },
    ),
)


def normalized(name):
    value = unicodedata.normalize("NFKC", name.casefold())
    return re.sub(r"[^\w]+", " ", value).strip()


def names(tags):
    return sorted(
        {
            part.strip()
            for key in ("name", "name:local", "name:lt", "name:en", "alt_name", "official_name", "bridge:name")
            for part in tags.get(key, "").split(";")
            if part.strip()
        }
    )


class CityScanner(osmium.SimpleHandler):
    def __init__(self, boundary, pinned_features, atlas_names=(), atlas_features=None):
        super().__init__()
        self.boundary = boundary
        self.atlas_features = atlas_features or {}
        self.atlas_names = atlas_names
        self.pinned_features = {**self.atlas_features, **pinned_features}
        self.places = []
        self.bridges = []

    def role(self, tags):
        mapped = category(tags)
        if mapped or not self.atlas_names or not tags.get("building") or not tags.get("name"):
            return mapped
        if any(normalized(label) in self.atlas_names for label in names(tags)):
            return "architecture_site"
        return None

    def node(self, feature):
        if feature.location.valid() and (
            feature.tags.get("name") or f"node/{feature.id}" in self.pinned_features
        ):
            geometry = Point(feature.location.lon, feature.location.lat)
            self.place("node", feature, geometry)

    def way(self, feature):
        tags = feature.tags
        bridge = tags.get("man_made") == "bridge" or tags.get("bridge") not in (
            None,
            "no",
            "construction",
            "proposed",
        )
        candidate = f"way/{feature.id}" in self.pinned_features or tags.get("name") and self.role(tags)
        if tags.get("highway") in {"proposed", "construction"} or not (bridge or candidate):
            return
        coords = [(n.lon, n.lat) for n in feature.nodes if n.location.valid()]
        if len(coords) < 2:
            return
        geometry = LineString(coords)
        if not self.boundary.intersects(geometry):
            return
        if tags.get("man_made") == "bridge" and len(coords) >= 4 and coords[0] == coords[-1]:
            geometry = Polygon(coords).buffer(0)
        if bridge and not geometry.is_empty:
            self.bridges.append((f"way/{feature.id}", geometry, dict(tags)))
        elif candidate:
            closed = len(coords) >= 4 and coords[0] == coords[-1]
            point = Polygon(coords).buffer(0).representative_point() if closed else geometry
            self.place("way", feature, point)

    def area(self, feature):
        if feature.from_way():
            return
        if f"relation/{feature.orig_id()}" not in self.pinned_features and not (
            feature.tags.get("name") and self.role(feature.tags)
        ):
            return
        try:
            geometry = from_wkb(osmium.geom.WKBFactory().create_multipolygon(feature))
        except (RuntimeError, ValueError, GEOSException):
            return
        self.place("relation", feature, geometry.representative_point(), feature.orig_id())

    def place(self, kind, feature, geometry, feature_id=None):
        tags = dict(feature.tags)
        source_id = f"{kind}/{feature_id if feature_id is not None else feature.id}"
        role = self.role(tags)
        pinned_name = self.pinned_features.get(source_id)
        if pinned_name:
            tags.setdefault("name", pinned_name)
            role = role or ("architecture_site" if source_id in self.atlas_features else "street_frontage")
        point = geometry if geometry.geom_type == "Point" else geometry.interpolate(0.5, normalized=True)
        if role and not point.is_empty and self.boundary.covers(point):
            self.places.append((source_id, point, tags, role))


def category(tags):
    for key, values in CATEGORY_FIELDS:
        if tags.get(key) in values:
            return tags[key]
    if tags.get("historic") not in {None, "no", "yes"}:
        return tags["historic"]
    return None


def collect(path, boundary, pinned_features, atlas_names=(), atlas_features=None):
    reader = CityScanner(boundary, pinned_features, atlas_names, atlas_features)
    reader.apply_file(str(path), locations=True, idx="flex_mem")
    return reader.places, reader.bridges


def bridge_groups(bridges, project, unproject):
    geometries = [transform(b[1], project, interleaved=False) for b in bridges]
    tree = STRtree(geometries)
    parents = list(range(len(bridges)))

    def group(index):
        while parents[index] != index:
            index = parents[index]
        return index

    for i, geometry in enumerate(geometries):
        first = bridges[i][2]
        for j in tree.query(geometry.buffer(25)):
            j = int(j)
            if j <= i:
                continue
            other = geometries[j]
            second = bridges[j][2]
            labels = {normalized(n) for n in names(first)} & {normalized(n) for n in names(second)}
            both_named = bool(names(first) and names(second))
            if both_named and not labels and first.get("bridge:name") and second.get("bridge:name"):
                continue
            if first.get("layer", "1") != second.get("layer", "1"):
                continue
            overlap = (
                geometry.intersection(other.buffer(18)).length / max(geometry.length, 1)
                if geometry.geom_type == "LineString"
                else 0
            )
            reverse = (
                other.intersection(geometry.buffer(18)).length / max(other.length, 1)
                if other.geom_type == "LineString"
                else 0
            )
            if geometry.distance(other) <= 25 and (
                labels
                or overlap >= 0.63
                and reverse >= 0.63
                or overlap >= 0.75
                and other.geom_type != "LineString"
                or reverse >= 0.75
                and geometry.geom_type != "LineString"
                or geometry.touches(other)
                and not both_named
            ):
                parents[group(j)] = group(i)
    groups = defaultdict(list)
    for i in range(len(bridges)):
        groups[group(i)].append(i)
    for indices in groups.values():
        members = [bridges[i] for i in indices]
        union = unary_union([geometries[i] for i in indices])
        point = transform(union.centroid, unproject, interleaved=False)
        yield point, members, union


def bridge_modes(members):
    modes = set()
    for _, _, tags in members:
        road = tags.get("highway")
        if tags.get("railway"):
            modes.add("rail")
        if road in {"path", "footway", "cycleway", "steps", "bridleway", "pedestrian"}:
            modes.add("cycling" if road == "cycleway" else "walking")
            if tags.get("bicycle") in {"yes", "designated"}:
                modes.add("cycling")
        elif road:
            modes.add("road")
    return sorted(modes)
