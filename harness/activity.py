# SPDX-License-Identifier: GPL-3.0-or-later
"""Building identity, premises and lighting inputs for a dated offline scene."""

import json
from collections import Counter
from xml.etree import ElementTree as ET

from shapely import STRtree, make_valid
from shapely.geometry import Point, Polygon, shape

from .building_activity import mapped_use, standing_building
from .geography_osm import _area_from_relation, _coordinates, _tags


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


def compile_activity(context, scene):
    features = scene["buildings"]["features"]
    shapes = [shape(f["geometry"]) for f in features]
    tree = STRtree(shapes)
    info = {}
    review = []
    config = {}
    fabric = context.config.get("building_fabric_file")
    if fabric:
        spec = json.loads(context.reference(fabric).read_text())
        if spec.get("activity_file"):
            config = json.loads(context.reference(spec["activity_file"]).read_text())
    osm = context.reference(context.config["osm_file"])
    snapshot = context.config["source"]["date"]
    former_sites = {
        f"https://www.openstreetmap.org/{site}": record
        for site, record in context.config.get("former_education_sites", {}).items()
    }
    for f in features:
        p = f["properties"]
        tags = p.pop("_activity_tags", {})
        ref = p.get("osm_attribute_reference") or p.get("footprint_source")
        date = p.pop("_activity_date", None) or snapshot
        date = date[:10]
        raw = tags.get("building:use") or standing_building(tags) or p.get("building_type")
        use = mapped_use(raw)
        cultural_venue = (
            use == "unknown"
            and raw in {None, "yes"}
            and tags.get("amenity") in {"theatre", "concert_hall", "arts_centre"}
        )
        if cultural_venue:
            use = "public"
        info[f["id"]] = a = dict(use=use, condition=condition(tags), addresses=[], premises=[])
        p["activity"] = a
        if tags:
            a.update(source=ref, date=date, mappedType=standing_building(tags))
            if cultural_venue:
                a["useEvidence"] = "Derived from mapped cultural venue"
            elif use != "unknown":
                a["useEvidence"] = (
                    "Mapped building use" if tags.get("building:use") else "Derived from mapped building type"
                )
            if a["condition"] != "unknown":
                a["conditionEvidence"] = "Mapped lifecycle tag"
            if tags.get("name"):
                a["mappedName"] = tags["name"]
        if addr := address(tags):
            a["addresses"].append(dict(label=addr, source=ref, date=date, evidence="Mapped"))
        if former := former_sites.get(ref):
            p["name"] = former["name"]
            a.update(
                use="unknown",
                useEvidence="Education services ceased. Current use unverified.",
                formerEducation=former,
            )
        elif unit := premise(tags, ref, date):
            a["premises"].append(unit)
        if use in {"office", "retail", "hotel", "public", "industrial"} and tags.get("opening_hours"):
            a["hours"] = tags["opening_hours"]

    def owner(point, ref):
        hits = tree.query(point, predicate="covered_by")
        if len(hits) == 1:
            return info[features[int(hits[0])]["id"]]
        if len(hits) > 1:
            review.append(dict(record=ref, candidates=sorted(features[int(i)]["id"] for i in hits)))
        return None

    for geometry, addr, unit, url, date in osm_activity_records(osm, snapshot):
        a = owner(geometry, url)
        if a is not None:
            if addr:
                a["addresses"].append(dict(label=addr, source=url, date=date, evidence="Derived"))
            if unit:
                a["premises"].append(dict(unit, membership="Derived from footprint containment"))
    for spec in scene.get("architecture", []):
        target = spec["target"]
        if target not in info:
            continue
        glazing = (
            config.get("frontage_glazing", [])
            if spec.get("overlay")
            else config.get("glazing", {}).get(target, [])
        )
        roles = {color: "window" for color in glazing}
        facade = config.get("facades", {}).get(target, {})
        for role, colors in facade.get("surfaces", {}).items():
            roles.update({color: role for color in colors})
        for part in spec["parts"]:
            role = roles.get(part["color"].lower())
            if role == "warm aperture" and min((pt[1] for pt in part.get("vertices", [])), default=0) < 17:
                continue
            if role:
                part["illumination"] = role
    counts = Counter()
    for f in features:
        p, a = f["properties"], info[f["id"]]
        # Multiple sources may corroborate a label. Keep each underlying record for inspection.
        a["addresses"].sort(key=lambda r: (r["label"], r["source"], r.get("record", "")))
        a["premises"].sort(key=lambda r: r["source"])
        use = a["use"]
        residential = use == "residential"
        if residential and any(
            unit["category"] not in {"residential", "apartments"} for unit in a["premises"]
        ):
            a["use"] = "mixed"
            a["useEvidence"] = "Derived from residential classification and mapped premises"
        profile = "residential" if residential else use
        if a["condition"] in {"abandoned", "unused", "under construction", "ruined"} or use == "service":
            profile = "dark"
        elif a.get("hours") == "24/7":
            profile = "continuous"
        elif use == "mixed":
            profile = "residential"
        light = dict(profile=profile)
        if a.get("hours") and profile != "dark":
            light["hours"] = a["hours"]
        # Apply a storefront only with explicit ground-floor evidence and an unambiguous schedule.
        hours = {u.get("opening_hours") for u in a["premises"] if u.get("level") == "0"}
        if len(hours) == 1 and None not in hours and profile != "dark":
            light["groundHours"] = hours.pop()
        if facade := config.get("facades", {}).get(f["id"]):
            a["facade"] = {k: v for k, v in facade.items() if k != "surfaces"}
            light["facade"] = facade["style"]
            if facade.get("wash"):
                light["facadeWash"] = facade["wash"]
        p.update(activity=a, buildingLight=light)
        counts[a["use"]] += 1
    scene["metrics"]["building_activity"] = dict(
        uses=dict(counts),
        total=len(features),
        addressed=sum(bool(a["addresses"]) for a in info.values()),
        premises=sum(len(a["premises"]) for a in info.values()),
        ambiguous=review,
        osm_snapshot=snapshot,
    )
    if config.get("window_profiles"):
        scene["window_profiles"] = config["window_profiles"]
    if "clock" not in scene and config.get("clock"):
        scene["clock"] = config["clock"]
