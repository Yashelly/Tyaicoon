# SPDX-License-Identifier: GPL-3.0-or-later
"""Map common tags to a building use."""

from xml.etree import ElementTree as ET

from shapely import STRtree, make_valid
from shapely.geometry import Point, Polygon, shape

from .geography_osm import _area_from_relation, _coordinates, _tags


USES = {
    "residential": "apartments residential house detached semidetached_house terrace dormitory bungalow",
    "office": "office offices",
    "retail": "retail supermarket kiosk mall",
    "industrial": "industrial warehouse factory",
    "public": "school hospital clinic university college kindergarten civic public government church chapel cathedral",
    "hotel": "hotel hostel guest_house",
    "service": "garage garages shed roof carport service transformer_tower",
    "mixed": "mixed mixed_use",
}
USE_FOR = {tag: category for category, tags in USES.items() for tag in tags.split()}


def building_tags(tags):
    return {
        key: value
        for key, value in tags.items()
        if key
        in {
            "name",
            "name:en",
            "level",
            "building",
            "building:use",
            "disused",
            "abandoned",
            "construction",
            "opening_hours",
            "addr:street",
            "addr:place",
            "addr:housenumber",
            "office",
            "amenity",
            "shop",
            "tourism",
        }
        or key in {"abandoned:building", "disused:building", "demolished:building"}
    }


def standing_building(tags):
    if tags.get("building") == "no" or any(
        tags.get(k) not in (None, "no") for k in ("demolished:building", "razed:building")
    ):
        return None
    return next(
        (
            tags[k]
            for k in ("building", "abandoned:building", "disused:building")
            if tags.get(k) not in (None, "no")
        ),
        None,
    )


def mapped_use(raw):
    categories = {USE_FOR.get(part.strip(), "unknown") for part in (raw or "").split(";")}
    if "unknown" in categories:
        return "unknown"
    return categories.pop() if len(categories) == 1 else "mixed"


def osm_activity_records(path, snapshot):
    root = ET.parse(path).getroot()
    nodes = {e.get("id"): (float(e.get("lon")), float(e.get("lat"))) for e in root.iterfind("node")}
    ways = {e.get("id"): e for e in root.iterfind("way")}
    for element in root:
        kind, key = element.tag, element.get("id")
        tags = _tags(element)
        if kind not in {"node", "way", "relation"} or standing_building(tags):
            continue
        url = f"https://www.openstreetmap.org/{kind}/{key}"
        date = (element.get("timestamp") or snapshot)[:10]
        addr, unit = address(tags), premise(tags, url, date)
        if not (addr or unit):
            continue
        if kind == "node":
            geometry = Point(nodes[key])
        elif kind == "way":
            coords = _coordinates(element, nodes)
            if len(coords) < 4 or coords[0] != coords[-1]:
                continue
            geometry = make_valid(Polygon(coords))
        elif tags.get("type") == "multipolygon" and all(
            m.get("ref") in ways for m in element.findall("member") if m.get("type") == "way"
        ):
            try:
                geometry = _area_from_relation(element, ways, nodes)
            except ValueError:
                continue
        else:
            continue
        if not geometry.is_empty:
            yield geometry, addr, unit, url, date


def condition(tags):
    for key, state in (("abandoned", "abandoned"), ("disused", "unused")):
        if (
            tags.get(key) == "yes"
            or tags.get(key + ":building") not in {None, "no"}
            or tags.get("building") == key
        ):
            return state
    return {"ruins": "ruined", "construction": "under construction"}.get(tags.get("building"), "unknown")


def address(tags):
    street = tags.get("addr:street") or tags.get("addr:place")
    if street and tags.get("addr:housenumber"):
        return street + " " + tags["addr:housenumber"]


def premise(tags, url, date):
    for key in ("shop", "office", "amenity", "tourism"):
        category = tags.get(key)
        if not category or category in {
            "no",
            "vacant",
            "parking",
            "parking_space",
            "bench",
            "waste_basket",
            "bicycle_parking",
            "vending_machine",
            "recycling",
            "artwork",
            "drinking_water",
            "parking_entrance",
            "shelter",
            "post_box",
        }:
            continue
        if key == "tourism" and category not in {"hotel", "hostel", "guest_house", "museum", "gallery"}:
            continue
        if (
            key == "amenity"
            and not tags.get("name")
            and category
            not in {"cafe", "restaurant", "bar", "pub", "fast_food", "pharmacy", "clinic", "school", "bank"}
        ):
            continue
        record = dict(category=category if category != "yes" else key, source=url, evidence="Mapped")
        for field in ("name", "opening_hours", "level"):
            if tags.get(field):
                record[field] = tags[field]
        if date:
            record["date"] = date[:10]
        return record
