# SPDX-License-Identifier: GPL-3.0-or-later
"""Derive a seasonal river track and landing positions from one dated GTFS trip."""

from datetime import date
import math
from zipfile import ZipFile

from shapely import unary_union
from shapely.geometry import LineString, Point, mapping, shape
from shapely.ops import nearest_points

from .hydrography import clip_channel, parts
from .inventory_transit import active_services, rows


def ferry_trip(path, route_id, service_date, *, direction="0", trip_id=None):
    """Choose one operating trip. Multiple departures may share the same source shape."""
    with ZipFile(path) as feed:
        active = active_services(feed, date.fromisoformat(service_date))
        route = next((r for r in rows(feed, "routes") if r["route_id"] == route_id
                      and r["route_type"] == "4"), None)
        if not route:
            raise ValueError(f"No ferry route {route_id}")
        trips = [r for r in rows(feed, "trips") if r["route_id"] == route_id
                 and r["service_id"] in active and r.get("direction_id", "0") == direction
                 and (not trip_id or trip_id == r["trip_id"])]
        if not trips:
            raise ValueError(f"No matching ferry trip on {service_date}")
        if len({r.get("shape_id") for r in trips}) != 1:
            raise ValueError("Several ferry shapes are active. Choose a trip_id")
        trip = trips[0]
        points = sorted((int(r["shape_pt_sequence"]), float(r["shape_pt_lon"]), float(r["shape_pt_lat"]))
                        for r in rows(feed, "shapes") if r["shape_id"] == trip["shape_id"])
        order = sorted((int(r["stop_sequence"]), r["stop_id"]) for r in rows(feed, "stop_times")
                       if r["trip_id"] == trip["trip_id"])
        stops = {r["stop_id"]: r for r in rows(feed, "stops")}
        if len(points) < 2 or len(order) < 2 or any(key not in stops for _, key in order):
            raise ValueError("Incomplete ferry shape or boarding sequence")
        return (route.get("route_short_name") or route_id, LineString([p[1:] for p in points]),
                [stops[key] for _, key in order])


def add_reach(layer, boundary, spec, trip, metric, geographic, signs=None):
    """Keep disconnected reaches separate. Boarding points remain distinct from modelled piers."""
    route, line, stops = trip
    features = layer["features"]
    signs = signs or {"features": []}
    clearance = float(spec.get("clearance_m", 4.5))
    max_walk = float(spec.get("stop_distance_m", 85))
    if not all(math.isfinite(x) and x > 0 for x in (clearance, max_walk)):
        raise ValueError("Expected positive vessel clearance and stop distance")
    if not boundary.intersects(line):
        return 0
    wet = unary_union([metric(shape(f["geometry"])) for f in features if f["properties"]["role"] == "surface"
                       and f["properties"]["waterType"] == "river" and f["properties"].get("name") in {None,spec["river"]}])
    if wet.is_empty:
        return 0
    # Keep the hull inside the mapped shoreline, including GTFS vertices on boarding ramps.
    safe = wet.buffer(-clearance)
    if safe.is_empty:
        return 0
    route_props = dict(kind="water", role="route", name=route+" · "+spec["river"], waterType="passenger route",
                       navigation="Seasonal passenger service", sourceUrl=spec["operator"], date=spec["service_date"],
                       evidence="Published GTFS shape adjusted to mapped open water", navigationSource=spec["navigation_map"])
    reach_in_bounds = metric(line.intersection(boundary))
    layer["routeSignCount"] = sum(metric(shape(f["geometry"])).distance(reach_in_bounds) < 150
                                 for f in signs["features"] if boundary.covers(shape(f["geometry"])))
    full = metric(line)
    length = round(full.length, 2)
    start = round(full.project(metric(Point(spec["start_near"]))), 2)
    layer["view"] = spec.get("view")
    tracks = []
    for part in clip_channel(line, boundary):
        local = metric(part).segmentize(6)
        pts = [pt if safe.covers(pt) else nearest_points(pt, safe)[1] for pt in map(Point, local.coords)]
        # Keep components separate if a changed shoreline or an island breaks a segment.
        clipped = LineString([pt.coords[0] for pt in pts]).intersection(wet)
        for track in parts(clipped, "LineString"):
            if track.length < 5:
                continue
            coords = geographic(track.simplify(.15)).coords
            track = geographic(track) if not wet.covers(metric(LineString(coords))) else LineString(coords)
            tracks.append(track)
    if not tracks:
        return 0
    reach = unary_union([metric(t) for t in tracks])
    for f in features:
        p = f["properties"]
        if p["role"] == "surface" and p["waterType"] == "river" and metric(shape(f["geometry"])).intersects(reach):
            p["navigation"] = "Contains a documented seasonal passenger route"
            p["navigationSource"] = spec["navigation_map"]
    placed = set()
    for i, track in enumerate(tracks):
        features.append(dict(type="Feature", id=f"{spec['route_id']}-{i}", geometry=mapping(track),
                             properties=dict(route_props, hydroId=spec["route_id"], routeLengthM=length, startM=start,
                                             fromM=full.project(metric(Point(track.coords[0]))),
                                             toM=full.project(metric(Point(track.coords[-1]))))))
    if tracks:
        track = unary_union([metric(t) for t in tracks])
        for s in stops:
            position = Point(float(s["stop_lon"]), float(s["stop_lat"]))
            if not boundary.covers(position):
                continue
            target = nearest_points(metric(position), track)[1]
            if metric(position).distance(target) > max_walk:
                continue
            bank = nearest_points(target, wet.boundary)[1]
            # The boarding point and the vessel centre occupy different parts of the berth.
            toward = LineString([target.coords[0], bank.coords[0]])
            pontoon = toward.interpolate(min(4, toward.length))
            fid = "ferry-stop-"+s["stop_id"]
            if fid in placed:
                continue
            placed.add(fid)
            features.append(dict(type="Feature", id=fid, geometry=mapping(geographic(pontoon)),
                                 properties=dict(route_props, hydroId=fid, role="pier", name=s["stop_name"],
                                                 waterType="passenger pier", boardingPosition=list(position.coords[0]),
                                                 evidence="GTFS boarding point; pontoon position estimated on the water")))
    return len(tracks)
