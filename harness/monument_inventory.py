# SPDX-License-Identifier: GPL-3.0-or-later
"""Consolidate the reviewed public-art records in detailed scene bundles."""

import json
from collections import Counter
from pathlib import Path

from shapely.geometry import GeometryCollection, LineString, Point, box, shape

from .context import ROOT, BuildContext, area, write_json
from .geography_osm import _tags, area_document, bbox_key, public_art_candidate

SHARED = {"bust", "stele", "stone", "cross", "portrait"}
DETAIL = {"wall_plaque", "paving_tile"}


def classify(feature, model, research):
    if model:
        recipe = model["recipe"]
        decision = "detail" if recipe in DETAIL else "adapted" if recipe in SHARED else "individual"
        return model.get("detail_level", decision), model["observed"], model["sources"]
    if research.get("host"):
        return "detail", research["reason"], research["sources"]
    if research.get("reason"):
        return research.get("decision", "insufficient"), research["reason"], research.get("sources", [])
    props = feature["properties"]
    form = props.get("public_art")
    if props.get("indoor"):
        return "omit", "Indoor work outside the exterior camera study.", []
    if form == "stolperstein":
        return "omit", "Small brass pavement block; the inscription is below pedestrian-view resolution.", []
    if form == "plaque":
        return (
            "insufficient",
            "A supporting wall and a clear mapped sidewalk view could not both be established.",
            [],
        )
    if form in {"mural", "mosaic", "graffiti", "relief"}:
        return (
            "insufficient",
            "The map point does not establish a supporting face, its extent and the image composition.",
            [],
        )
    if form in {"bust", "stone", "stele", "cross"}:
        return (
            "insufficient",
            "The map identifies a form; its support or a clear approach still needs confirmation.",
            [],
        )
    return (
        "insufficient",
        "The mapped position alone does not establish the exterior silhouette, scale and mounting.",
        [],
    )


def add_occurrence(records, key, entry, area_id):
    if key in records:
        if area_id in records[key]["areas"]:
            raise ValueError(f"Duplicate monument occurrence in {area_id}: {key}")
        records[key]["areas"].append(area_id)
        records[key]["occurrences"][area_id] = entry
    else:
        records[key] = {"id": key, "areas": [area_id], "occurrences": {area_id: entry}}


def mapped_records(context):
    """Include tagged ways and relations even when the viewer has no model for them."""
    coords, ways, relations, points = area_document(context, include_points=True)
    bounds = box(*context.bbox)
    result = {}

    def way_geometry(way):
        vertices = [coords[ref] for node in way.findall("nd") if (ref := node.get("ref")) in coords]
        if len(vertices) < 2:
            return Point(vertices[0]) if vertices else GeometryCollection()
        return LineString(vertices)

    def collect(kind, obj, tags, geometry):
        if not bounds.intersects(geometry):
            return
        pos = geometry.intersection(bounds).representative_point()
        key = f"{kind}/{obj.get('id')}"
        result[key] = dict(tags=tags, position=[pos.x, pos.y], date=obj.get("timestamp"))

    for osm_id, (obj, tags) in points.items():
        if public_art_candidate(tags):
            collect("node", obj, tags, Point(coords[osm_id]))
    for way in ways.values():
        tags = _tags(way)
        if public_art_candidate(tags):
            collect("way", way, tags, way_geometry(way))
    for relation in relations.values():
        tags = _tags(relation)
        if not public_art_candidate(tags):
            continue
        members = []
        for member in relation.findall("member"):
            ref = member.get("ref")
            if member.get("type") == "way" and ref in ways:
                members.append(way_geometry(ways[ref]))
            elif member.get("type") == "node" and ref in coords:
                members.append(Point(coords[ref]))
        collect("relation", relation, tags, GeometryCollection(members))
    return result


def write_index(report, path):
    lines = [
        "# Public art review",
        "",
        "Review date "
        + report["reviewed"]
        + ". "
        + f"{report['unique_works']} unique works across {len(report['areas'])} detailed scenes. "
        + "Names in map records follow the source language.",
        "",
        "| Area | Individual | Adapted | Site detail | Omitted | Evidence needed |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    levels = ("individual", "adapted", "detail", "omit", "insufficient")
    for area_id, area_record in report["areas"].items():
        counts = area_record["decisions"]
        lines.append("| " + area_id + " | " + " | ".join(str(counts.get(k, 0)) for k in levels) + " |")
    for area_id, area_record in report["areas"].items():
        if not area_record["occurrences"]:
            continue
        lines.extend(["", "## " + area_id, "", "| Work | Treatment | Reason |", "| --- | --- | --- |"])
        for work in report["works"]:
            entry = work["occurrences"].get(area_id)
            if not entry:
                continue
            name = entry["name"].replace("|", " / ")
            label = f"[{name}]({entry['map_url']})" if entry.get("map_url") else name
            reason = entry["reason"].replace("|", " / ")
            lines.append(f"| {label} | {entry['decision']} | {reason} |")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def inventory(args):
    review = json.loads((Path(args.review)).read_text())
    works, areas = {}, {}
    unconfigured, unbuilt = [], []
    for path in sorted((ROOT / "configs").glob("*.json")):
        config = json.loads(path.read_text())
        if (
            not isinstance(config, dict)
            or "bbox" not in config
            or "id" not in config
            or config.get("kind") == "municipal_streets"
        ):
            continue
        if args.areas and config["id"] not in args.areas:
            continue
        if "monuments_file" not in config:
            unconfigured.append(config["id"])
            continue
        config = area(str(path))
        directory = Path(args.builds) / config["id"]
        if not (directory / "scene.json").exists():
            unbuilt.append(config["id"])
            continue
        scene = json.loads((directory / "scene.json").read_text())
        catalog = {e["target"]: e for e in config.get("monuments", [])}
        models = {e["target"]: e for e in scene.get("architecture", [])}
        matched = set()
        decisions = Counter()
        context = BuildContext(config, args.cache, offline=True)
        raw = mapped_records(context)
        seen = set()
        for f in scene["geography"]["features"]:
            p = f["properties"]
            if p.get("kind") != "memorial":
                continue
            key = f"{p['osmType']}/{p['osmId']}"
            seen.add(key)
            spec = catalog.get(f["id"])
            research = review.get(key, {})
            if spec:
                if f["id"] not in models:
                    raise ValueError(f"Rebuild {config['id']} before reviewing {key}")
                matched.add(f["id"])
            host = research.get("host")
            if host and host not in models:
                raise ValueError(f"Missing modeled support for {key}: {host}")
            status, reason, sources = classify(f, spec, research)
            decisions[status] += 1
            origin = shape(f["geometry"]).centroid
            entry = dict(
                name=(spec or {}).get("name") or p.get("name") or "Unnamed work",
                position=[round(origin.x, 8), round(origin.y, 8)],
                map_date=p.get("sourceTimestamp"),
                decision=status,
                reason=reason,
                sources=sources,
                map_url="https://www.openstreetmap.org/" + key,
            )
            tags = raw.get(key, {}).get("tags", {})
            entry["map_attributes"] = {
                k: tags[k]
                for k in (
                    "artwork_type",
                    "memorial",
                    "material",
                    "height",
                    "level",
                    "indoor",
                    "artist_name",
                    "wikidata",
                    "wikimedia_commons",
                    "website",
                    "panoramax",
                    "mapillary",
                )
                if k in tags
            }
            if spec:
                entry["view"] = spec["id"]
            if host:
                entry["architecture_target"] = host
            add_occurrence(works, key, entry, config["id"])
        for key in sorted(raw.keys() - seen):
            obj = raw[key]
            add_occurrence(
                works,
                key,
                dict(
                    name=obj["tags"].get("name:en") or obj["tags"].get("name") or "Unnamed work",
                    position=obj["position"],
                    map_date=obj["date"],
                    map_url="https://www.openstreetmap.org/" + key,
                    decision="insufficient",
                    reason="Mapped outline or relation needs a reviewed support and approach.",
                ),
                config["id"],
            )
            decisions["insufficient"] += 1
        if matched != set(catalog):
            raise ValueError(f"Missing catalog targets in {config['id']}")
        for key, study in review.items():
            if study.get("area") != config["id"]:
                continue
            model = models[study["host"]]
            entry = dict(
                name=study["name"],
                position=model["origin"],
                decision="detail",
                reason=study["reason"],
                sources=model["sources"],
                architecture_target=study["host"],
            )
            add_occurrence(works, key, entry, config["id"])
            decisions["detail"] += 1
        receipt = context.records[f"osm-{bbox_key(context.bbox)}.xml"]
        areas[config["id"]] = dict(
            decisions=decisions,
            occurrences=sum(decisions.values()),
            osm_sha256=receipt["sha256"],
            source_date=receipt["cached_at_utc"],
        )
    if args.areas and set(args.areas) != set(areas):
        raise ValueError(f"Unbuilt or unknown requested areas: {sorted(set(args.areas) - set(areas))}")
    report = dict(
        areas=areas,
        unconfigured_areas=unconfigured,
        unbuilt_areas=unbuilt,
        unique_works=len(works),
        occurrences=sum(v["occurrences"] for v in areas.values()),
        crs="EPSG:4326",
        reviewed="2026-12-05",
        map_terms="OpenStreetMap contributors, ODbL 1.0",
        works=[works[key] for key in sorted(works)],
    )
    write_json(Path(args.output), report)
    if args.markdown:
        write_index(report, args.markdown)
    print(f"{len(areas)} areas, {len(works)} works, {report['occurrences']} occurrences. {args.output}")
