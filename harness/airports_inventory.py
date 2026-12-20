# SPDX-License-Identifier: GPL-3.0-or-later
"""Read an OSM extract and the OurAirports files, find the airports and write the inventory (docs/AIRPORTS.md).

The rules live in `airports.find_airports`, a pure function. This module does the reading and the writing:
`features_from_xml` and `features_from_pbf` turn an extract into the features the function takes, `read_ourairports`
reads the two CSV files, `discover` joins them for the survey, and `build_inventory` is `./city municipal airports`.
Nothing here uses the network.
"""

import csv
import json
from pathlib import Path

from shapely import Polygon, from_wkb, make_valid
from shapely.geometry import LineString, Point, box, mapping, shape
from shapely.ops import unary_union

from .airports import TAG_PAIRS, find_airports, relevant

OURAIRPORTS = dict(name="OurAirports", url="https://ourairports.com/data/", license="Public domain")
POLYGON_AEROWAYS = {"aerodrome", "heliport", "apron", "terminal", "hangar", "helipad", "fuel"}


def _feature(kind, osm_id, tags, geometry, bounds):
    if geometry.geom_type == "MultiPolygon" and len(geometry.geoms) == 1:
        geometry = geometry.geoms[0]
    if geometry.is_empty or (bounds and not box(*bounds).intersects(geometry)):
        return None
    return dict(osm=f"{kind}/{osm_id}", tags=tags, geometry=mapping(geometry))


def way_geometry(tags, coords):
    """A mapped way as a polygon when it is a closed area by its tags, else a line."""
    closed = len(coords) >= 4 and coords[0] == coords[-1]
    area = tags.get("area") == "yes" or (
        tags.get("aeroway") in POLYGON_AEROWAYS or "building" in tags or "landuse" in tags)
    if closed and area and tags.get("area") != "no":
        polygon = make_valid(Polygon(coords))
        return polygon if polygon.geom_type in {"Polygon", "MultiPolygon"} else None
    return LineString(coords) if len(coords) >= 2 else None


def features_from_xml(path, bounds=None):
    """Features of an OSM XML extract (nodes, ways and multipolygon relations of airport interest)."""
    from .geography_osm import _area_from_relation, _tags, read_extract

    root = read_extract(path)
    nodes = {n.get("id"): (float(n.get("lon")), float(n.get("lat"))) for n in root.findall("node")}
    ways = {w.get("id"): w for w in root.findall("way")}
    relations = {r.get("id"): r for r in root.findall("relation")}
    out = []
    for node in root.findall("node"):
        tags = _tags(node)
        if relevant(tags):
            out.append(_feature("node", node.get("id"), tags, Point(*nodes[node.get("id")]), bounds))
    for key, way in ways.items():
        tags = _tags(way)
        if not relevant(tags):
            continue
        try:
            coords = [nodes[nd.get("ref")] for nd in way.findall("nd")]
        except KeyError:
            continue
        geometry = way_geometry(tags, coords)
        if geometry is not None:
            out.append(_feature("way", key, tags, geometry, bounds))
    for key, relation in relations.items():
        tags = _tags(relation)
        if not relevant(tags) or tags.get("type") != "multipolygon":
            continue
        try:
            geometry = _area_from_relation(relation, ways, nodes)
        except (KeyError, ValueError):
            continue
        # An assembled area carries the tags of its relation without `type`, as osmium returns it.
        out.append(_feature("relation", key, {k: v for k, v in tags.items() if k != "type"}, geometry, bounds))
    return sorted((f for f in out if f), key=lambda f: f["osm"])


def _near(location, bounds, margin=0.05):
    """Whether a node location is within the read bounds plus a margin of about 5 km. A way whose first node is
    farther is skipped before its nodes are copied: a fence or a taxiway is far shorter than the margin."""
    if location is None or not location.valid():
        return False
    west, south, east, north = bounds
    return west - margin <= location.lon <= east + margin and south - margin <= location.lat <= north + margin


def features_from_pbf(path, bounds=None):
    """Features of an OSM PBF extract, read with osmium."""
    import osmium

    factory = osmium.geom.WKBFactory()
    processor = (
        osmium.FileProcessor(str(path))
        .with_locations("flex_mem")
        .with_areas(osmium.filter.TagFilter(*TAG_PAIRS))
        .with_filter(osmium.filter.TagFilter(*TAG_PAIRS))
    )
    out = []
    for obj in processor:
        tags = dict(obj.tags)
        if not relevant(tags):
            continue
        if obj.is_node():
            out.append(_feature("node", obj.id, tags, Point(obj.location.lon, obj.location.lat), bounds))
        elif obj.is_way():
            if bounds and not _near(obj.nodes[0].location if len(obj.nodes) else None, bounds):
                continue
            coords = [(n.lon, n.lat) for n in obj.nodes if n.location.valid()]
            geometry = way_geometry(tags, coords)
            if geometry is not None:
                out.append(_feature("way", obj.id, tags, geometry, bounds))
        elif obj.is_area() and not obj.from_way():
            geometry = from_wkb(factory.create_multipolygon(obj))
            out.append(_feature("relation", obj.orig_id(), tags, geometry, bounds))
    return sorted((f for f in out if f), key=lambda f: f["osm"])


def read_features(path, bounds=None):
    path = Path(path)
    return (features_from_pbf if path.suffix == ".pbf" else features_from_xml)(path, bounds)


def read_ourairports(directory):
    """`{"airports": [...], "runways": [...]}` from the OurAirports CSV files in a folder."""
    directory = Path(directory)
    tables = {}
    for name in ("airports", "runways"):
        path = directory / f"{name}.csv"
        if not path.is_file():
            if name == "airports":
                raise ValueError(f"{path} not found. Download airports.csv and runways.csv from OurAirports.")
            tables[name] = []
            continue
        with path.open(encoding="utf-8-sig", newline="") as stream:
            tables[name] = list(csv.DictReader(stream))
    return tables


def ourairports_source(directory, date=None):
    from .context import digest

    files = {name: digest(Path(directory) / name) for name in ("airports.csv", "runways.csv")
             if (Path(directory) / name).is_file()}
    return dict(OURAIRPORTS, date=date, files=dict(sorted(files.items())))


def discover(path, boundary, profile=None, base=None, ourairports=None, ourairports_date=None):
    """The airport inventory of an extract inside a boundary (a shapely geometry in lon/lat).

    `profile` may set `ourairports_dir` (relative to `base`), `near_km`, `ourairports_radius_km` and
    `ourairports_types`; `ourairports` is a folder that takes precedence over the profile.
    """
    profile = profile or {}
    options = {k: profile[k] for k in ("near_km", "ourairports_radius_km") if k in profile}
    if "ourairports_types" in profile:
        options["ourairports_types"] = tuple(profile["ourairports_types"])
    folder = ourairports or (Path(base or ".") / profile["ourairports_dir"] if profile.get("ourairports_dir") else None)
    near_km = options.get("near_km", 10.0)
    # An airport is "near" through its footprint, which can reach a few kilometres beyond a point. Read a margin.
    margin = (near_km + 5.0) / 111.0
    west, south, east, north = boundary.bounds
    features = read_features(path, (west - margin, south - margin, east + margin, north + margin))
    tables = read_ourairports(folder) if folder else None
    result = find_airports(features, tables, area=boundary, **options)
    result["inputs"] = dict(
        ourairports=ourairports_source(folder, ourairports_date or profile.get("ourairports_date")) if folder else None)
    return result


def build_inventory(args):
    """`./city municipal airports CITY`: write airports.json for a city profile or an extract."""
    from .context import BuildContext, area, digest, write_json
    from .survey import pbf_timestamp, read_boundary

    config = area(args.city)
    sources = None
    if args.map:
        path, boundary = Path(args.map), read_boundary(args.boundary, config["bbox"])
    elif "inventory" in config:
        context = BuildContext(config, args.cache, args.offline)
        spec = json.loads(context.reference(config["inventory"]).read_text())["sources"]
        path = context.fetch(spec["osm"]["key"], spec["osm"]["url"])
        regions = context.fetch(spec["districts"]["key"], spec["districts"]["url"])
        boundary = unary_union(
            [shape(f["geometry"]).buffer(0) for f in json.loads(regions.read_text())["features"]])
        sources = [{**spec[k], **context.records[spec[k]["key"]]} for k in ("osm", "districts")]
    else:
        path = Path(config["_directory"]) / config["osm_file"]
        boundary = read_boundary(args.boundary, config["bbox"])
        sources = [config["source"]] if config.get("source") else None
    profile = config.get("airports") or {}
    result = discover(path, boundary, profile, config["_directory"], args.ourairports, args.ourairports_date)
    info = dict(
        crs="EPSG:4326",
        osm_snapshot=pbf_timestamp(path) if path.suffix == ".pbf" else (config.get("source") or {}).get("date"),
        sources=sources or [], sha256=digest(path), bounds=list(boundary.bounds),
    )
    output = Path(args.out) if args.out else Path(args.output) / config["id"] / "airports.json"
    write_json(output, info | result, pretty=True)
    summary = result["report"]["summary"]
    print(f"{summary['airports']} airports ({summary['mapped']} mapped, {summary['gateways']} gateways), "
          f"{summary['disagreements']} disagreements in {output}")
    if summary["airports"] == 0:
        print("No airport in or near the area. An empty list is written.")
