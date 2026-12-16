# SPDX-License-Identifier: GPL-3.0-or-later
"""Reconcile individual boarding platforms in a dated municipal, GTFS and OSM snapshot."""

import json
import math
import re
from collections import Counter, defaultdict
from datetime import date
from functools import lru_cache
from zipfile import ZipFile

import osmium
from shapely import STRtree, from_wkt
from shapely.geometry import LineString, Point, Polygon

from .inventory_transit import active_services, route_mode, rows
from .traffic_controls import point_feature
from . import city_defaults as defaults


def PROJECT(x, y):
    """Project points consistently within a single municipal survey."""
    if defaults.METRIC_CRS:
        from .buildings import TO_METRIC
        return TO_METRIC(x, y)
    return project.get()(x, y)


from contextvars import ContextVar

project = ContextVar("stop_projection")

FIELDS = dict(
    shelter="paviljonas",
    lighting="apsvietim",
    display="svieslente",
    bench="suoliukas",
    bin="siuksliu_d",
    pad="peronas",
    bay="ivaza",
)
FAMILIES = {
    "stiklinis": "glass",
    "siauro tipo": "narrow",
    "siauros konstrukcijos": "narrow",
    "standartinis": "standard",
    "betoninis": "concrete",
    "fanierinis": "opaque",
    "fanerinis/metalinis": "opaque",
    "fanerinis/kombinuotas": "mixed",
    "kombinuotas": "mixed",
}


def state(value):
    text = (value or "").strip().casefold()
    if text in {"yra", "reikalingas remontas"}:
        return "yes"
    if text in {"none", "no", "absent", *defaults.ABSENT}:
        return "no"
    if text.startswith(("planuoj", "projektuoj", "perspektyv")):
        return "planned"
    return "unknown"


def label(name):
    return re.sub(r"[\W_]+", " ", (name or "").casefold()).removesuffix(" ").removesuffix(" st")


def record(key, xy, **attrs):
    return point_feature(key, xy, "platform", **attrs)


class Nearby:
    def __init__(self, features, anchor=None):
        self.features = features
        self.points = [
            Point(PROJECT(*f["properties"].get(anchor, f["geometry"]["coordinates"]))) for f in features
        ]
        self.tree = STRtree(self.points)

    def candidates(self, xy, radius):
        point = Point(PROJECT(*xy))
        return sorted(
            (point.distance(self.points[i]), int(i))
            for i in self.tree.query(point, predicate="dwithin", distance=radius)
        )


def unique(choices, separation=6):
    return choices and (len(choices) == 1 or choices[1][0] - choices[0][0] >= separation)


def schedule(path, day):
    with ZipFile(path) as archive:
        services = active_services(archive, date.fromisoformat(day))
        routes = {r["route_id"]: (r["route_short_name"], route_mode(r)) for r in rows(archive, "routes")}
        trips = {
            t["trip_id"]: routes[t["route_id"]] for t in rows(archive, "trips") if t["service_id"] in services
        }
        lines = defaultdict(set)
        for t in rows(archive, "stop_times"):
            if t["trip_id"] in trips:
                lines[t["stop_id"]].add(trips[t["trip_id"]])
        for s in rows(archive, "stops"):
            if s["stop_id"] not in lines or s["location_type"] not in ("", "0"):
                continue
            code = s["stop_code"] or s["stop_url"].partition("#stop/")[2]
            yield record(
                "gtfs-platform-" + s["stop_id"],
                [float(s["stop_lon"]), float(s["stop_lat"])],
                name=s["stop_name"],
                platformCode=code,
                gtfsId=s["stop_id"],
                direction=s["stop_desc"],
                routes=sorted({n for n, _ in lines[s["stop_id"]]}),
                modes=sorted({m for _, m in lines[s["stop_id"]]}),
                serviceDate=day,
            )


def osm_platforms(path, bbox):
    west, south, east, north = bbox
    processor = osmium.FileProcessor(str(path), osmium.osm.NODE).with_filter(
        osmium.filter.KeyFilter("public_transport", "highway")
    )
    for node in processor:
        x, y = node.location.lon, node.location.lat
        if not (west <= x <= east and south <= y <= north):
            continue
        tags = node.tags
        if not (
            tags.get("highway") == "bus_stop"
            or (
                tags.get("public_transport") == "platform"
                and (tags.get("bus") == "yes" or tags.get("trolleybus") == "yes")
            )
        ):
            continue
        f = record(
            f"osm-node-{node.id}-platform-0",
            [x, y],
            osmId=node.id,
            name=tags.get("name"),
            source=f"https://www.openstreetmap.org/node/{node.id}",
        )
        f["properties"]["osmEquipment"] = {
            key: tags[tag]
            for key, tag in [("shelter", "shelter"), ("bench", "bench"), ("bin", "bin"), ("lighting", "lit")]
            if tag in tags
        }
        yield f


class Carriageways:
    """Check short matches against surface road axes in the same metric CRS as the join."""

    def __init__(self, path, bbox):
        axes = []
        self.shelters = []
        west, south, east, north = bbox
        processor = (
            osmium.FileProcessor(str(path))
            .with_locations("flex_mem")
            .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
            .with_filter(osmium.filter.KeyFilter("highway", "shelter_type"))
        )
        for way in processor:
            t = way.tags
            if not way.nodes or not way.nodes[0].location.valid():
                continue
            first = way.nodes[0]
            if not (west - 0.02 <= first.lon <= east + 0.02 and south - 0.02 <= first.lat <= north + 0.02):
                continue
            if t.get("shelter_type") == "public_transport" and way.is_closed() and len(way.nodes) >= 4:
                ring = [(n.lon, n.lat) for n in way.nodes if n.location.valid()]
                if len(ring) == len(way.nodes):
                    self.shelters.append((way.id, ring))
            if (
                t.get("highway")
                not in {
                    "primary",
                    "secondary",
                    "tertiary",
                    "residential",
                    "unclassified",
                    "trunk",
                    "service",
                    "living_street",
                    "busway",
                }
                or t.get("area") == "yes"
                or t.get("bridge") == "yes"
                or t.get("tunnel") == "yes"
            ):
                continue
            coords = [PROJECT(n.lon, n.lat) for n in way.nodes if n.location.valid()]
            if len(coords) >= 2:
                axes.append(LineString(coords))
        self.axes = axes
        self.tree = STRtree(axes)

    def separates(self, left, right):
        a, b = Point(PROJECT(*left)), Point(PROJECT(*right))
        if a.distance(b) < 5:
            return False
        join = LineString([a, b])
        return any(
            self.axes[i].distance(a) > 1.8 and self.axes[i].distance(b) > 1.8
            for i in self.tree.query(join, predicate="crosses")
        )


def merge_schedule(stops, scheduled, roads):
    index = Nearby(stops)
    for feed in scheduled:
        p = feed["properties"]
        nearby = index.candidates(feed["geometry"]["coordinates"], 65)
        # The published code is in stop_url in this feed. Keep leading zeros in the scene.
        exact = [
            (d, i)
            for d, i in nearby
            if p["platformCode"]
            and stops[i]["properties"]["platformCode"].zfill(4) == p["platformCode"].zfill(4)
        ]
        candidates = exact or [
            (d, i) for d, i in nearby if d <= 18 and label(stops[i]["properties"]["name"]) == label(p["name"])
        ]
        if unique(candidates) and not roads.separates(
            feed["geometry"]["coordinates"], stops[candidates[0][1]]["geometry"]["coordinates"]
        ):
            target = stops[candidates[0][1]]["properties"]
            if not target.get("gtfsId"):
                target.update({k: p[k] for k in ("gtfsId", "direction", "routes", "modes", "serviceDate")})
                target["gtfsMatch"] = "code and position" if exact else "name and position"
                target["gtfsXY"] = feed["geometry"]["coordinates"]
                continue
        if candidates:
            p["matchReview"] = [stops[i]["id"] for _, i in candidates]
        stops.append(feed)


def merge_mapped(stops, mapped, roads):
    index = Nearby(mapped)
    proposals = defaultdict(list)
    for f in stops:
        p = f["properties"]
        xy = p.get("gtfsXY", f["geometry"]["coordinates"])
        choices = [
            (d, i)
            for d, i in index.candidates(xy, 42)
            if label(mapped[i]["properties"].get("name")) == label(p["name"]) or d <= 3
        ]
        same_side = [
            (d, i) for d, i in choices if not roads.separates(xy, mapped[i]["geometry"]["coordinates"])
        ]
        if unique(same_side):
            distance, i = same_side[0]
            proposals[i].append((distance, f["id"], f))
        elif choices:
            p["osmReview"] = [mapped[i]["id"] for _, i in choices]
    used = set()
    for i, offers in proposals.items():
        offers.sort(key=lambda v: v[:2])
        for _, _, f in offers[1:]:
            f["properties"]["osmReview"] = [mapped[i]["id"]]
        if not unique(offers):
            offers[0][2]["properties"]["osmReview"] = [mapped[i]["id"]]
            continue
        f, node = offers[0][2], mapped[i]
        p = f["properties"]
        p.update({k: node["properties"][k] for k in ("osmId", "osmEquipment")})
        p["sourcePlatformId"] = f["id"]
        p["inventoryXY"] = f["geometry"]["coordinates"]
        f["geometry"] = node["geometry"]
        f["id"] = node["id"]
        used.add(i)
    stops.extend(f for i, f in enumerate(mapped) if i not in used)


def attach_panels(stops, furniture, reviews, roads):
    index = Nearby(stops, "inventoryXY")
    for item in furniture:
        if not re.fullmatch(r"VIL\d+BS", item["code"]) or not item["active"]:
            continue
        frames = [f for f in item["frames"] if f["active"]]
        if not frames:
            continue
        xy = list(from_wkt(item["location"]).coords[0])
        candidates = index.candidates(xy, 14)
        if not unique(candidates, 5):
            continue
        f = stops[candidates[0][1]]
        p = f["properties"]
        if roads.separates(xy, p.get("inventoryXY", f["geometry"]["coordinates"])):
            continue
        if p.get("equipment", {}).get("shelter") in ("no", "planned"):
            continue
        panel = dict(
            code=item["code"],
            xy=xy,
            lit=any(r["illuminated"] is True for r in frames),
            photo=next((r["fileUrl"] for r in frames if r.get("fileUrl")), None),
        )
        p.setdefault("adPanels", []).append(panel)
        review = reviews.get(item["code"])
        if review:
            p.update(roofProfile=review["roof"], shelterFamily=review["family"], reviewPhoto=review["photo"])


def attach_shelter_outlines(stops, roads):
    index = Nearby(stops, "inventoryXY")
    for way, ring in roads.shelters:
        poly = Polygon(ring)
        if not poly.is_valid or poly.is_empty:
            continue
        center = list(poly.centroid.coords[0])
        nearby = index.candidates(center, 18)
        if not unique(nearby, 5):
            continue
        f = stops[nearby[0][1]]
        p = f["properties"]
        if p.get("equipment", {}).get("shelter") in {"no", "planned"} or roads.separates(
            center, p.get("inventoryXY", f["geometry"]["coordinates"])
        ):
            continue
        rectangle = list(Polygon([PROJECT(*xy) for xy in ring]).minimum_rotated_rectangle.exterior.coords)
        edges = sorted((math.dist(a, b), a, b) for a, b in zip(rectangle, rectangle[1:]))
        width, length = edges[0][0], edges[-1][0]
        if 0.6 <= width <= 5 and 1.8 <= length <= 24:
            outline = dict(way=way, center=center, width=round(width, 2), length=round(length, 2), ring=ring)
            p.setdefault("shelterOutlines", []).append(outline)


@lru_cache(maxsize=2)
def catalogue(register, gtfs, osm, ads, day, bbox, reviews_json, receipts):
    from .buildings import projection

    project.set(projection(bbox)[0])
    data = json.loads(register.read_text())
    if (
        not data.get("features")
        or data.get("exceededTransferLimit")
        or data.get("properties", {}).get("exceededTransferLimit")
    ):
        raise ValueError("Incomplete municipal stop register.")
    stops = []
    for f in data["features"]:
        r = f["properties"]
        xy = f["geometry"]["coordinates"]
        code = (r["id"] or "").strip()
        stops.append(
            record(
                "municipal-platform-" + r["globalid"].strip("{}").lower(),
                xy,
                platformCode=code,
                name=r["pavadinimas"],
                registerId=r["OBJECTID"],
                shelterFamily=FAMILIES.get((r["paviljono_tipas"] or "").strip().casefold(), "generic"),
                equipment={k: state(r[v]) for k, v in FIELDS.items()},
            )
        )
    roads = Carriageways(osm, bbox)
    merge_schedule(stops, schedule(gtfs, day), roads)
    merge_mapped(stops, list(osm_platforms(osm, bbox)), roads)
    furniture = json.loads(ads.read_text())
    if not furniture:
        raise ValueError("Empty JCDecaux furniture response.")
    attach_panels(stops, furniture, json.loads(reviews_json), roads)
    attach_shelter_outlines(stops, roads)
    for f in stops:
        p = f["properties"]
        equipment = p.setdefault("equipment", {})
        basis = {}
        for key in FIELDS:
            value = equipment.get(key, "unknown")
            if value != "unknown":
                basis[key] = "City inventory"
            elif (tag := p.get("osmEquipment", {}).get(key)) in {"yes", "no"}:
                value, basis[key] = tag, "OpenStreetMap"
            elif key == "shelter" and p.get("shelterOutlines"):
                value, basis[key] = "yes", "OpenStreetMap"
            elif key == "shelter" and p.get("adPanels"):
                value, basis[key] = "yes", "JCDecaux GEO"
            equipment[key] = value
        p.update(equipmentSource=basis, platformVersion=1)
        if p.get("registerId"):
            for key, tag in p.get("osmEquipment", {}).items():
                if tag in {"yes", "no"} and basis.get(key) == "City inventory" and tag != equipment[key]:
                    p.setdefault("equipmentConflict", {})[key] = tag
    return stops


def load_stops(context, boundary):
    spec = json.loads(context.reference(context.config["transport_stops_file"]).read_text())
    inventory = json.loads(context.reference(spec["inventory"]).read_text())
    sources = [
        spec["register"],
        inventory["sources"]["gtfs"],
        inventory["sources"]["osm"],
        spec["advertising"],
    ]
    paths = [context.fetch(s["key"], s["url"], headers=s.get("headers")) for s in sources]
    crs = [defaults.STOP_CRS, "EPSG:4326", "EPSG:4326", "EPSG:4326"]
    for source, coordinates in zip(sources, crs, strict=True):
        key = source["key"]
        context.records[key] = dict(
            context.records[key], crs=coordinates, terms=source.get("license") or source["terms"]
        )
    receipts = tuple(context.records[s["key"]]["sha256"] for s in sources)
    catalog = catalogue(
        *paths,
        inventory["service_date"],
        tuple(inventory["bbox"]),
        json.dumps(spec["photo_reviews"], sort_keys=True),
        receipts,
    )
    features = [f for f in catalog if boundary.covers(Point(f["geometry"]["coordinates"]))]
    refs = [
        dict(name=s.get("name", s["key"]), url=s["url"], license=s.get("license") or s["terms"])
        for s in sources
    ]
    return features, refs


def coverage(features):
    records = [f["properties"] for f in features]
    return dict(
        platforms=len(records),
        municipal=sum("registerId" in p for p in records),
        gtfs=sum("gtfsId" in p for p in records),
        osm=sum("osmId" in p for p in records),
        municipal_gtfs=sum("registerId" in p and "gtfsId" in p for p in records),
        advertising=sum(bool(p.get("adPanels")) for p in records),
        match_review=[
            f["id"]
            for f in features
            if f["properties"].get("matchReview") or f["properties"].get("osmReview")
        ],
        equipment={key: dict(Counter(p["equipment"][key] for p in records)) for key in FIELDS},
    )


def replace_platforms(features, stops):
    osm_ids = {f["properties"]["osmId"] for f in stops if "osmId" in f["properties"]}
    features[:] = [
        f
        for f in features
        if not (
            f["geometry"]["type"] == "Point"
            and f["properties"]["kind"] == "platform"
            and f["properties"].get("osmId") in osm_ids
        )
    ]
    features.extend(stops)
