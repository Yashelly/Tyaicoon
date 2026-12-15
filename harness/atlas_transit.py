# SPDX-License-Identifier: GPL-3.0-or-later
"""Extract a single reproducible trip and platform coordinates from the dated feed."""

from collections import defaultdict
from datetime import date
from zipfile import ZipFile

from .inventory_transit import active_services, rows


def journey(path, service_date, config, interchange):
    with ZipFile(path) as archive:
        services = active_services(archive, date.fromisoformat(service_date))
        routes = {r["route_id"] for r in rows(archive, "routes") if r["route_short_name"] == config["route"]}
        trips = {
            t["trip_id"]: t
            for t in rows(archive, "trips")
            if t["service_id"] in services and t["route_id"] in routes
        }
        candidates = defaultdict(dict)
        for t in rows(archive, "stop_times"):
            if t["trip_id"] in trips and t["stop_id"] in (config["board"], config["alight"]):
                candidates[t["trip_id"]][t["stop_id"]] = t
        for trip, pair in sorted(candidates.items()):
            board, alight = pair.get(config["board"]), pair.get(config["alight"])
            if (
                board
                and alight
                and board["departure_time"] == config["departure"]
                and int(board["stop_sequence"]) < int(alight["stop_sequence"])
                and board["pickup_type"] != "1"
                and alight["drop_off_type"] != "1"
            ):
                break
        else:
            raise ValueError("Scheduled study trip missing from the selected feed")
        stops = {
            s["stop_id"]: dict(
                id=s["stop_id"], name=s["stop_name"], xy=[float(s["stop_lon"]), float(s["stop_lat"])]
            )
            for s in rows(archive, "stops")
            if s["stop_id"] in pair or s["stop_name"] == interchange
        }
        points = sorted(
            (int(p["shape_pt_sequence"]), [float(p["shape_pt_lon"]), float(p["shape_pt_lat"])])
            for p in rows(archive, "shapes")
            if p["shape_id"] == trips[trip]["shape_id"]
        )
        coords = [xy for _, xy in points]
        board_stop, alight_stop = stops[config["board"]], stops[config["alight"]]

        def nearest(xy, start):
            return min(
                range(start, len(coords)),
                key=lambda i: ((xy[0] - coords[i][0]) * 0.58) ** 2 + (xy[1] - coords[i][1]) ** 2,
            )

        first = nearest(board_stop["xy"], 0)
        last = nearest(alight_stop["xy"], first)
        return dict(
            route=config["route"],
            date=service_date,
            trip=trip,
            departure=board["departure_time"],
            arrival=alight["arrival_time"],
            board=board_stop,
            alight=alight_stop,
            start=config["start"],
            shape=coords[first : last + 1],
            interchange=[v for v in stops.values() if v["name"] == interchange],
        )
