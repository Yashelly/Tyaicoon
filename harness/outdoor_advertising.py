# SPDX-License-Identifier: GPL-3.0-or-later
"""Compile advertising survey observations and reviewed wall displays into scene features."""

import hashlib
import json
import math
import re
from collections import Counter
from urllib.parse import urlencode

from shapely import STRtree, transform
from shapely.geometry import LineString, Point, Polygon, box, mapping, shape

from .street_space import StreetIndex, _tangent
from .traffic_controls import point_feature

SURVEY_FIELDS = (
    "OBJECTID",
    "ID",
    "HLINK",
    "ADRESAS",
    "GRUPE",
    "TIPAS",
    "PASTABA",
    "PLOKST_PL",
    "PLOKST_SK",
    "FORMATAS",
    "APSVIETIM",
    "STAT_VAIZD",
    "KINT_VAIZD",
    "KONSTR_SP",
    "IR_AUKSTIS",
    "PIL_PLOTIS",
    "ATR_SK",
)
CAPS = {1411: "none", 1412: "dome", 1413: "flat"}
LIGHTING = {1: "external", 2: "backlit", 3: "none"}


def survey_rows(context, spec):
    survey = spec["survey"]
    root = survey["url"] + "/query?"
    prefix = f"{spec['id']}-advertising/v1"

    def query(name, **params):
        url = root + urlencode(dict(f="json", where="1=1", **params))
        response = json.loads(context.fetch(f"{prefix}/{name}.json", url).read_text())
        if "error" in response:
            raise ValueError(f"{survey['name']}: {response['error']}")
        return response

    count = query("count", returnCountOnly="true")["count"]
    for offset in range(0, count, 2000):
        response = query(
            f"page-{offset}",
            outFields=",".join(SURVEY_FIELDS),
            outSR=4326,
            orderByFields="OBJECTID",
            resultOffset=offset,
            resultRecordCount=2000,
        )
        rows = response["features"]
        if len(rows) != min(2000, count - offset):
            raise ValueError(f"Incomplete advertising survey page at {offset}")
        yield from rows


def positive(value, limit):
    return value if isinstance(value, (float, int)) and 0 < value <= limit else None


def appearance(attrs, kind, preset):
    total = positive(attrs["IR_AUKSTIS"], 40)
    area = positive(attrs["PLOKST_PL"], 350)
    width = positive(attrs["PIL_PLOTIS"], 20)
    width_evidence = "Observed" if width else "Estimated"
    faces = positive(attrs["PLOKST_SK"], 3)
    height = preset["height"]
    base = preset["base"]
    cap = CAPS.get(attrs["PASTABA"], "unknown") if kind == "poster-column" else None
    if area and "ratio" in preset and not width:
        ratio = preset["ratio"]
        ratio = 1 if attrs["FORMATAS"] == 3 else ratio
        if (attrs["FORMATAS"] == 2 and ratio > 1) or (attrs["FORMATAS"] == 1 and ratio < 1):
            ratio = 1 / ratio
        height = math.sqrt(area / ratio)
        width = math.sqrt(area * ratio)
        if kind == "poster-column":
            width *= (faces or 3) / math.pi
    if total:
        if preset.get("variant") == "pylon":
            height = total * 0.85
        height = min(height, total * 0.92)
        cap_height = {"none": 0.08, "flat": 0.17, "dome": 0.5, "unknown": 0.15}.get(cap, 0)
        base = max(0.06, total - height - cap_height)
    return {
        "width_m": round(width or preset["width"], 2),
        "height_m": round(height, 2),
        "base_height_m": round(base, 2),
        "total_height_m": round(total or (base + height), 2),
        "faces": faces,
        "support_count": positive(attrs["ATR_SK"], 10),
        "cap": cap,
        "variant": preset.get("variant"),
        "surface_area_m2": area,
        "lighting": LIGHTING.get(attrs["APSVIETIM"], "unknown"),
        "lighting_evidence": "Observed" if attrs["APSVIETIM"] in LIGHTING else "Unknown",
        "width_evidence": width_evidence,
        "height_evidence": "Estimated",
        "base_height_evidence": "Estimated",
        "total_height_evidence": "Observed" if total else "Estimated",
    }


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


def survey_features(rows, survey, boundary, geometry):
    for row in rows:
        attrs = row["attributes"]
        preset = survey["types"].get(str(attrs["TIPAS"]))
        xy = row.get("geometry")
        if not (preset and xy and boundary.covers(Point(xy["x"], xy["y"]))):
            continue
        coords = (xy["x"], xy["y"])
        metric = Point(geometry.project(coords))
        source_id = attrs["ID"] or f"object-{attrs['OBJECTID']}"
        key = f"ad-survey-{source_id.lower()}"
        mount = preset.get("mount", "freestanding" if attrs["GRUPE"] == 1000 else "unknown")
        model = appearance(attrs, preset["kind"], preset)
        rotation, rotation_evidence = geometry.facing(metric)
        conflict = (
            geometry.conflict(metric, model["width_m"], rotation, preset["kind"])
            if mount == "freestanding"
            else None
        )
        if conflict:
            reason = "The surveyed ground anchor overlaps a mapped building or deck"
        elif mount == "shelter":
            reason = "Shelter ad face is represented by the transport-stop layer"
        elif mount != "freestanding":
            reason = "The supporting structure or attachment position is unresolved"
        else:
            reason = None
        yield point_feature(
            key,
            coords,
            preset["kind"],
            id=key,
            source_id=source_id,
            source=survey["url"],
            source_date=str(survey["survey_year"]) if attrs["ID"] else None,
            source_record=attrs["HLINK"],
            source_type=attrs["TIPAS"],
            source_group=attrs["GRUPE"],
            street=(attrs["ADRESAS"] or "").strip(),
            position_evidence="Observed",
            mount=mount,
            mount_evidence="Observed" if mount != "unknown" else "Unknown",
            renderable=reason is None,
            unresolved_reason=reason,
            structure_conflict=conflict,
            rotation_deg=rotation,
            rotation_evidence=rotation_evidence,
            **model,
        )


def wall_anchor(review, building, xy, frame):
    polygon = shape(building["geometry"])
    if polygon.geom_type != "Polygon":
        return None
    local = transform(polygon, lambda x, y: frame.project((x, y)), interleaved=False)
    point = Point(frame.project(xy))
    ends = list(local.exterior.coords)
    edges = [LineString([a, b]) for a, b in zip(ends, ends[1:]) if a != b]
    edge = min(edges, key=lambda segment: segment.distance(point))
    width = review["width_m"]
    if (
        edge.distance(point) > 2
        or edge.length < width + 0.6
        or review["base_height_m"] + review["height_m"] > building["properties"]["height_m"]
    ):
        return None
    at = min(max(edge.project(point), width / 2 + 0.3), edge.length - width / 2 - 0.3)
    target = edge.interpolate(at)
    tx, ty = _tangent(edge, at)
    nx, ny = -ty, tx
    if local.covers(Point(target.x + nx * 0.1, target.y + ny * 0.1)):
        nx, ny = -nx, -ny
    pos = (frame.lon + (target.x + nx * 0.06) / frame.xscale, frame.lat + (target.y + ny * 0.06) / 111200)
    return pos, round(math.degrees(math.atan2(nx, ny)) % 360, 1) % 360


def reviewed_walls(context, spec, boundary, frame, buildings):
    options = json.loads(context.reference(spec["operator_config"]).read_text())["advertising"]
    records = json.loads(
        context.fetch(options["key"], options["url"], headers=options["headers"]).read_text()
    )
    wanted = {row["source_id"]: row for row in spec["walls"]}
    hosts = {feature["id"]: feature for feature in buildings}
    for record in records:
        review = wanted.get(record.get("code"))
        if not review or not record.get("active") or not record.get("location"):
            continue
        xy = tuple(
            float(part) for part in record["location"].removeprefix("POINT (").removesuffix(")").split()
        )
        if not boundary.covers(Point(xy)):
            continue
        building = hosts.get(review["host_building"])
        anchor = wall_anchor(review, building, xy, frame) if building else None
        position, rotation = anchor or (xy, 0)
        key = f"ad-operator-{review['source_id'].lower()}"
        yield point_feature(
            key,
            position,
            "banner",
            id=key,
            source_id=review["source_id"],
            source=options["url"],
            source_record=review["photo"],
            street=record["address"].split("(")[0].strip(),
            mount="building",
            mount_evidence="Observed",
            host_building=review["host_building"],
            width_m=review["width_m"],
            height_m=review["height_m"],
            base_height_m=review["base_height_m"],
            width_evidence="Observed",
            height_evidence="Observed",
            base_height_evidence="Estimated",
            renderable=bool(anchor),
            position_evidence="Derived" if anchor else "Observed",
            unresolved_reason=None
            if anchor
            else "Photographed host façade not verified against a scene footprint",
            source_position=list(xy),
            rotation_deg=rotation,
            rotation_evidence="Derived" if anchor else "Unknown",
            faces=1,
            lighting=review["lighting"],
            lighting_evidence="Observed",
            material="PVC",
        )


def atlas_footprints(path, coordinates, bbox):
    """Select mapped OSM outlines close enough to affect a survey placement."""
    west, south, east, north = bbox
    probes = STRtree([Point(xy) for xy in coordinates])
    import osmium

    processor = (
        osmium.FileProcessor(str(path))
        .with_locations("flex_mem")
        .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
        .with_filter(osmium.filter.KeyFilter("building", "building:part", "man_made"))
    )
    for way in processor:
        tags = way.tags
        bridge = tags.get("man_made") == "bridge"
        building = (tags.get("building") or tags.get("building:part")) not in (None, "no", "construction")
        if not (bridge or building) or not way.is_closed() or len(way.nodes) < 4:
            continue
        if tags.get("location") == "underground" or tags.get("tunnel", "no") != "no":
            continue
        if not way.nodes[0].location.valid():
            continue
        first = way.nodes[0]
        if not (west - 0.01 <= first.lon <= east + 0.01 and south - 0.01 <= first.lat <= north + 0.01):
            continue
        coords = [(n.lon, n.lat) for n in way.nodes if n.location.valid()]
        if len(coords) != len(way.nodes):
            continue
        xs, ys = zip(*coords)
        vicinity = box(min(xs) - 0.0003, min(ys) - 0.0003, max(xs) + 0.0003, max(ys) + 0.0003)
        if len(probes.query(vicinity)):
            yield {"id": f"osm-way-{way.id}", "geometry": mapping(Polygon(coords).buffer(0))}


OSM_TYPES = {
    "column": ("poster-column", 1.3, 2.8, 0.4),
    "billboard": ("billboard", 6, 3, 2),
    "screen": ("billboard", 5, 2.8, 2),
    "board": ("panel", 1.2, 1.75, 0.5),
    "poster_box": ("panel", 1.2, 1.75, 0.5),
    "totem": ("panel", 1.05, 2.6, 0.4),
    "banner": ("banner", 4, 1.2, 2),
    "tarp": ("banner", 4, 2, 2),
    "flag": ("banner", 0.8, 2.3, 1.4),
}


def osm_measure(value):
    match = re.fullmatch(r"(\d+(?:\.\d+)?)\s*m?", (value or "").strip())
    return positive(float(match[1]), 40) if match else None


def osm_features(path, boundary, geometry):
    import osmium

    processor = (
        osmium.FileProcessor(str(path))
        .with_locations("flex_mem")
        .with_filter(osmium.filter.KeyFilter("advertising"))
    )
    for obj in processor:
        kind_tag = obj.tags.get("advertising")
        if kind_tag not in OSM_TYPES or obj.is_relation():
            continue
        if obj.is_node():
            if not obj.location.valid():
                continue
            node = True
            xy = (obj.location.lon, obj.location.lat)
        else:
            node = False
            coords = [(n.lon, n.lat) for n in obj.nodes if n.location.valid()]
            if len(coords) < 2 or len(coords) != len(obj.nodes):
                continue
            xy = tuple(LineString(coords).interpolate(0.5, normalized=True).coords[0])
        if not boundary.covers(Point(xy)):
            continue
        tags = dict(obj.tags)
        kind, width, height, base = OSM_TYPES[kind_tag]
        size = tags.get("size", "")
        stated_width, _, stated_height = size.partition("*")
        stated_width, stated_height = osm_measure(stated_width), osm_measure(stated_height)
        width, height = stated_width or width, stated_height or height
        total = osm_measure(tags.get("height"))
        base_measured = bool(stated_height and total and total >= height)
        if total and total >= height:
            base = total - height
        method = tags.get("support", "")
        freestanding = method in {"ground", "pole", "poles", "post", "posts", "pedestal", "mast"}
        freestanding = freestanding or method == "" and kind_tag in {"column", "totem"}
        if (
            tags.get("location") == "underground"
            or tags.get("indoor") == "yes"
            or tags.get("level", "").startswith("-")
        ):
            mount = "unknown"
            freestanding = False
        elif freestanding:
            mount = "freestanding"
        elif method in {"wall", "wall_mounted", "roof"}:
            mount = "building"
        elif method == "street_furniture:transit_shelter":
            mount = "shelter"
        else:
            mount = "unknown"
        rotation, rotation_evidence = geometry.facing(Point(geometry.project(xy)))
        direction = tags.get("direction", "")
        if direction.isascii() and direction.isdigit() and int(direction) <= 360:
            rotation, rotation_evidence = int(direction) % 360, "Observed"
        conflict = geometry.conflict(Point(geometry.project(xy)), width, rotation, kind)
        if not freestanding:
            reason = "The mapped attachment needs a reviewed host or ground support"
        elif conflict:
            reason = "The mapped ground anchor overlaps a building or deck"
        else:
            reason = None
        lighting = {"no": "none", "backlit": "backlit", "external": "external"}.get(
            tags.get("lit"), "unknown"
        )
        if tags.get("display") == "digital":
            lighting = "digital"
        sides = tags.get("sides", "")
        faces = int(sides) if sides in {"1", "2", "3"} else 2 if tags.get("doublesided") == "yes" else None
        source_id = f"{'node' if node else 'way'}/{obj.id}"
        key = f"ad-osm-{source_id.replace('/', '-')}"
        yield point_feature(
            key,
            xy,
            kind,
            id=key,
            source_id=source_id,
            source=f"https://www.openstreetmap.org/{source_id}",
            position_evidence="Observed" if node else "Derived",
            source_type=kind_tag,
            mount=mount,
            mount_evidence="Observed"
            if method and mount != "unknown"
            else "Estimated"
            if freestanding
            else "Unknown",
            renderable=reason is None,
            unresolved_reason=reason,
            structure_conflict=conflict,
            rotation_deg=rotation,
            rotation_evidence=rotation_evidence,
            width_m=width,
            height_m=height,
            base_height_m=base,
            total_height_m=total,
            width_evidence="Observed" if stated_width else "Estimated",
            faces=faces,
            height_evidence="Observed" if stated_height else "Estimated",
            base_height_evidence="Derived" if base_measured else "Estimated",
            lighting=lighting,
            lighting_evidence="Unknown" if lighting == "unknown" else "Observed",
        )


def creative_catalog(context):
    spec = json.loads(context.reference(context.config["outdoor_advertising_file"]).read_text())
    if not spec.get("creatives"):
        return {}
    creatives = json.loads(context.reference(spec["creatives"]).read_text())["creatives"]
    return {
        kind: sorted(item["id"] for item in creatives if kind in item["kinds"])
        for kind in {"poster-column", "billboard", "panel", "banner"}
    }


def assign_creative(properties, allowed, key):
    if allowed:
        seed = hashlib.sha256(key.encode()).digest()
        properties["creativeId"] = allowed[int.from_bytes(seed[:8], "big") % len(allowed)]
        properties["creative_evidence"] = "Synthetic"


def assign_shelter_creatives(features, catalog, *, missing_only=False):
    """Fill panels even when a district cache was populated outside the city build."""
    allowed = catalog.get("panel")
    if not allowed:
        return 0
    count = 0
    for feature in features:
        for panel in feature["properties"].get("adPanels", []):
            if missing_only and panel.get("creativeId"):
                continue
            assign_creative(panel, allowed, panel["code"])
            count += 1
    return count


def advertising_data(
    context, streets, buildings=(), boundary=None, detailed_features=None, structures_path=None, catalog=None
):
    spec = json.loads(context.reference(context.config["outdoor_advertising_file"]).read_text())
    survey = spec.get("survey")
    if boundary is None:
        boundary = box(*context.bbox)
    rows = list(survey_rows(context, spec)) if survey else []
    if structures_path and rows:
        points = [
            (row["geometry"]["x"], row["geometry"]["y"])
            for row in rows
            if row.get("geometry") and str(row["attributes"]["TIPAS"]) in survey["types"]
        ]
        buildings = [*buildings, *atlas_footprints(structures_path, points, context.bbox)]
    geometry = PlacementGeometry(context.bbox, streets, buildings)
    features = list(survey_features(rows, survey, boundary, geometry)) if survey else []
    refs = []
    if survey:
        refs.append(
            {
                **{key: survey[key] for key in ("name", "url", "license")},
                "source_crs": survey["source_crs"],
                "scene_crs": "EPSG:4326",
            }
        )
    if osm := spec.get("osm"):
        path = context.fetch(osm["key"], osm["url"])
        surveyed = {
            (feature["properties"]["kind"], tuple(feature["geometry"]["coordinates"])) for feature in features
        }
        for feature in osm_features(path, boundary, geometry):
            kind = feature["properties"]["kind"]
            projected = Point(geometry.project(feature["geometry"]["coordinates"]))
            if not any(
                k == kind and projected.distance(Point(geometry.project(xy))) <= 4 for k, xy in surveyed
            ):
                features.append(feature)
        refs.append({"name": "OpenStreetMap advertising", "url": osm["url"], "license": osm["terms"]})
    if spec.get("walls"):
        operator = json.loads(context.reference(spec["operator_config"]).read_text())["advertising"]
        refs.append({key: operator[key] for key in ("name", "url", "license")})
        features.extend(reviewed_walls(context, spec, boundary, geometry.frame, buildings))
    catalog = creative_catalog(context) if catalog is None else catalog
    overrides = detailed_features or {}
    for i, feature in enumerate(features):
        features[i] = feature = overrides.get(feature["id"], feature)
        p = feature["properties"]
        assign_creative(p, catalog.get(p["kind"]), feature["id"])
    features.sort(key=lambda feature: feature["id"])
    if len({feature["id"] for feature in features}) != len(features):
        raise ValueError("Duplicate outdoor advertising IDs")
    return dict(type="FeatureCollection", version=1, features=features), refs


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


def atlas_advertising(scene, context, streets, building_details, structures, regions, boundary):
    ads, refs = advertising_data(
        context, streets, boundary=boundary, detailed_features=building_details, structures_path=structures
    )
    scene["outdoor_advertising"] = ads
    sources = {ref["url"]: ref for ref in scene["sources"]}
    sources.update({ref["url"]: ref for ref in refs})
    scene["sources"] = list(sources.values())
    scene["stats"]["outdoor_advertising"] = advertising_coverage(ads["features"])
    index = STRtree([Point(feature["geometry"]["coordinates"]) for feature in ads["features"]])
    scene["stats"]["advertising_districts"] = [
        dict(
            district=(properties.get("name") or properties["SENIUNIJA"]),
            **advertising_coverage([ads["features"][i] for i in index.query(polygon, predicate="covers")]),
        )
        for properties, polygon in regions
    ]
