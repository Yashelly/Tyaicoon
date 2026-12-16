# SPDX-License-Identifier: GPL-3.0-or-later
"""Building identity, premises and lighting inputs for a dated offline scene."""

import json
from collections import Counter
from xml.etree import ElementTree as ET

from shapely import STRtree, make_valid
from shapely.geometry import Point, Polygon, shape

from .building_activity import mapped_use, standing_building
from .geography_osm import _area_from_relation, _coordinates, _tags


from .osm_activity import address, premise, condition, osm_activity_records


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
