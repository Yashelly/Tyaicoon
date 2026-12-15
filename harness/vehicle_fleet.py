# SPDX-License-Identifier: GPL-3.0-or-later
"""Compile the configured vehicle catalogue and dated display examples."""

import json
from datetime import date
from zipfile import ZipFile

from .inventory_transit import active_services, route_mode, rows


def resolve_liveries(profile):
    """Expand city-owned paint schemes for offline consumers of the catalogue."""
    for model in profile["models"]:
        if "livery" in model:
            scheme = profile["liveries"][model["livery"]]
            model["paint"] = scheme["body"]
            model["finish"] = scheme


def compile_fleet(context, geography):
    profile = json.loads(context.reference(context.config["vehicle_fleet_file"]).read_text())
    resolve_liveries(profile)
    platform = next(
        f["properties"]
        for f in geography["features"]
        if f["properties"].get("platformCode") == context.config["fleet_demo_stop"]
    )
    stops = json.loads(context.reference(context.config["transport_stops_file"]).read_text())
    inventory = json.loads(context.reference(stops["inventory"]).read_text())
    feed = inventory["sources"]["gtfs"]
    with ZipFile(context.fetch(feed["key"], feed["url"])) as schedule:
        services = active_services(schedule, date.fromisoformat(platform["serviceDate"]))
        routes = {r["route_id"]: r for r in rows(schedule, "routes")}
        trips = {r["trip_id"]: r for r in rows(schedule, "trips") if r["service_id"] in services}
        displays = {}
        for call in rows(schedule, "stop_times"):
            if call["stop_id"] != platform["gtfsId"] or call["trip_id"] not in trips:
                continue
            trip = trips[call["trip_id"]]
            route = routes[trip["route_id"]]
            name = route["route_short_name"]
            key = (route_mode(route), name)
            if key not in displays or call["departure_time"] < displays[key]["time"]:
                displays[key] = dict(
                    mode=key[0],
                    route=name,
                    destination=trip["trip_headsign"],
                    trip=trip["trip_id"],
                    time=call["departure_time"],
                )
    profile["demo"] = dict(
        platform=platform["platformCode"],
        name=platform["name"],
        date=platform["serviceDate"],
        displays=list(sorted(displays.values(), key=lambda d: (d["route"] != "1G", d["route"], d["time"]))),
    )
    return profile
