# SPDX-License-Identifier: GPL-3.0-or-later
"""Discover fountain candidates from a cached OSM extract and apply city review profiles."""

import json
from collections import Counter
from pathlib import Path

import osmium
from shapely import from_wkb
from shapely.geometry import Point, mapping, shape
from shapely.ops import unary_union

from .context import BuildContext, area, write_json
from .survey import pbf_timestamp

INACTIVE_VALUES = {"yes", "construction", "proposed", "abandoned", "disused", "ruins", "demolished"}
DRINKING_TYPES = {"drinking", "drinking_water", "water_point"}


def _inactive(tags):
    """Exclude lifecycle-inactive, private, indoor, or drinking-water objects."""
    lifecycle_keys = ("disused", "abandoned", "demolished", "construction", "proposed", "ruins")
    if any(tags.get(key, "no").casefold() not in {"no", "false", "0", ""} for key in lifecycle_keys):
        return True
    if any(
        key in tags and tags[key].casefold() not in {"no", "false", "0", ""}
        for key in (
            "disused:amenity",
            "abandoned:amenity",
            "demolished:amenity",
            "construction:amenity",
            "proposed:amenity",
        )
    ):
        return True
    if tags.get("status", "").casefold() in {
        "abandoned",
        "disused",
        "demolished",
        "construction",
        "proposed",
    }:
        return True
    if tags.get("access", "").casefold() in {"private", "no"}:
        return True
    if tags.get("indoor", "").casefold() not in {"", "no", "false", "0"}:
        return True
    if tags.get("location", "").casefold() in {"indoor", "underground"}:
        return True
    if tags.get("fountain", "").casefold() in DRINKING_TYPES:
        return True
    if tags.get("type", "").casefold() in DRINKING_TYPES:
        return True
    if tags.get("drinking_water", "").casefold() in {"yes", "designated", "potable"}:
        return True
    return tags.get("amenity") == "drinking_water" or tags.get("man_made") == "drinking_fountain"


def _raw_name(tags):
    return tags.get("name") or tags.get("name:local") or tags.get("name:local")


def _family(tags, geom):
    fountain = tags.get("fountain", "").casefold()
    if tags.get("artwork_type", "").casefold() == "sculpture":
        return "sculptural_fountain"
    return {"splash_pad": "splash_pad", "waterfall": "artificial_waterfall", "nozzle": "nozzle"}.get(
        fountain, "mapped_fountain_candidate"
    )


def _catalog_row(key, geom, tags, override=None):
    override = override or {}
    osm_type, osm_id = key.split("/", 1)
    raw_name = _raw_name(tags)
    # Keep generated labels in English. Any local or untranslated OSM name stays in provenance.
    english_name = tags.get("name:en")
    name = override.get("name") or english_name or f"Fountain candidate {osm_type} {osm_id}"
    point = geom.representative_point()
    attrs = {
        "osm_tags": dict(sorted(tags.items())),
        "original_name": raw_name,
        "geometry_observed": "OSM geometry from the recorded snapshot",
        "operation_status": "unverified",
        "geometry_detail": "mapped geometry is observed; unrepresented jets, lighting, materials and water movement are estimates",
    }
    row = dict(
        id=f"fountain-{osm_type}-{osm_id}",
        name=name,
        osm={"type": osm_type, "id": int(osm_id)},
        geometry=mapping(geom),
        family=override.get("family", _family(tags, geom)),
        water_pattern=override.get("water_pattern", tags.get("fountain", "unspecified")),
        basin_material=override.get("basin_material", "unknown"),
        confidence="mapped_unverified",
        operational_status="unverified",
        attributes=attrs,
        sources=override.get("sources", []) + [f"https://www.openstreetmap.org/{key}"],
    )
    for field in ("render", "review_view", "camera", "position", "radius_m", "evidence"):
        if field in override:
            row[field] = override[field]
    if geom.geom_type == "Point":
        row.setdefault("radius_m", 3)
        row.setdefault("position", [round(point.x, 7), round(point.y, 7)])
    return row


def _named_point_duplicates(rows):
    """Return point-to-area duplicates when geometry and original names both match."""
    polygons = [
        (key, geom, tags)
        for key, (geom, tags) in rows.items()
        if geom.geom_type in {"Polygon", "MultiPolygon"}
    ]
    duplicates = {}
    for key, (geom, tags) in rows.items():
        if geom.geom_type != "Point":
            continue
        point_name = _raw_name(tags) or tags.get("name:en")
        if not point_name:
            continue
        for area_key, polygon, area_tags in polygons:
            area_name = _raw_name(area_tags) or area_tags.get("name:en")
            if (
                area_name
                and area_name.casefold().strip() == point_name.casefold().strip()
                and polygon.covers(geom)
            ):
                duplicates[key] = (area_key, point_name)
                break
    return duplicates


def discover(path, boundary, profile=None):
    """Return mapped fountain candidates; exact OSM IDs are the only review override keys."""
    profile = profile or {}
    overrides = profile.get("overrides", {})
    excluded = profile.get("exclusions", {})
    factory = osmium.geom.WKBFactory()
    processor = (
        osmium.FileProcessor(str(path))
        .with_locations("flex_mem")
        .with_areas(osmium.filter.KeyFilter("amenity"))
        .with_filter(osmium.filter.EntityFilter(osmium.osm.NODE | osmium.osm.AREA))
        .with_filter(osmium.filter.TagFilter(("amenity", "fountain")))
    )
    rows = {}
    for obj in processor:
        key = (
            f"node/{obj.id}"
            if obj.is_node()
            else f"{'way' if obj.from_way() else 'relation'}/{obj.orig_id()}"
        )
        tags = dict(obj.tags)
        if key in excluded or _inactive(tags):
            continue
        if obj.is_node():
            geom = Point(obj.location.lon, obj.location.lat)
        else:
            try:
                geom = from_wkb(factory.create_multipolygon(obj)).buffer(0)
            except Exception:
                continue
        if geom.is_empty or not boundary.covers(geom.representative_point()):
            continue
        if geom.geom_type in {"Polygon", "MultiPolygon"} and not geom.is_valid:
            continue
        rows[key] = (geom, tags)

    # A point inside an area is not enough evidence to erase it: it may be a jet or separately
    # named fountain. Suppress only exact normalized name duplicates, retaining the point OSM ID
    # and original name on the basin as provenance. All other overlaps remain review candidates.
    duplicate_points = _named_point_duplicates(rows)

    merged_names = {}
    for point_key, (area_key, point_name) in duplicate_points.items():
        merged_names.setdefault(area_key, []).append(
            {
                "osm": point_key,
                "original_name": point_name,
                "policy": "same-name point contained by mapped basin",
            }
        )
    result = []
    for key, (geom, tags) in sorted(rows.items()):
        if key in duplicate_points:
            continue
        row = _catalog_row(key, geom, tags, overrides.get(key))
        if key in merged_names:
            row["attributes"]["deduplicated_points"] = merged_names[key]
        result.append(row)
    return result


def build_inventory(args):
    config = area(args.city)
    context = BuildContext(config, args.cache, args.offline)
    inventory = json.loads(context.reference(config["inventory"]).read_text())
    sources = inventory["sources"]
    paths = {
        "osm": context.fetch(sources["osm"]["key"], sources["osm"]["url"]),
        "districts": context.fetch(sources["districts"]["key"], sources["districts"]["url"]),
    }
    boundary = unary_union(
        [
            shape(feature["geometry"]).buffer(0)
            for feature in json.loads(paths["districts"].read_text())["features"]
        ]
    )
    profile_path = (
        context.reference(config["fountains_profile_file"]) if config.get("fountains_profile_file") else None
    )
    profile = json.loads(profile_path.read_text()) if profile_path else {}
    fountains = discover(paths["osm"], boundary, profile)
    snapshot = pbf_timestamp(paths["osm"])
    out = dict(
        version=1,
        city=config["title"],
        crs="EPSG:4326",
        osm_snapshot=snapshot,
        source_date=context.records[sources["osm"]["key"]].get("cached_at_utc", "")[:10],
        scenario_date=profile.get("scenario_date"),
        reviewed_date=profile.get("reviewed_date"),
        sources=[{**sources[key], **context.records[sources[key]["key"]]} for key in paths],
        references=profile.get("references", []),
        exclusions=[
            "Lifecycle-inactive, private, indoor, and drinking-water features are excluded.",
            "City-profile exclusions and overrides are keyed by exact OSM type and ID.",
        ],
        gaps=[
            "OSM features are candidates; operational status is unverified unless independently checked.",
            "A point inside a basin is merged only when the original OSM names match; other overlaps remain separate candidates.",
        ],
        summary=dict(
            candidate_count=len(fountains),
            families=dict(sorted(Counter(f["family"] for f in fountains).items())),
        ),
        fountains=fountains,
    )
    output = (
        Path(args.out)
        if args.out
        else context.reference(config.get("fountains_file", f"{config['id']}-fountains.json"))
    )
    write_json(output, out)
    print(f"{len(fountains)} mapped fountain candidates in {output}")
