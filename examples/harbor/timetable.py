# SPDX-License-Identifier: GPL-3.0-or-later
"""Recreate the fictional one-day shuttle timetable with stable archive bytes."""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def at(seconds):
    return f"{seconds // 3600:02}:{seconds // 60 % 60:02}:{seconds % 60:02}"


def build(path):
    stops = [("West Pier", -0.00155), ("Clock Square", -0.00015), ("East Pier", 0.0015)]
    start = 6 * 3600 - 30
    tables = {
        "agency": [
            "agency_id,agency_name,agency_url,agency_timezone",
            "1,Alder Transit,https://example.org,Etc/UTC",
        ],
        "calendar_dates": ["service_id,date,exception_type", "summer,20260621,1"],
        "routes": ["route_id,agency_id,route_short_name,route_long_name,route_type", "Q,1,Q,Quay Shuttle,3"],
        "stops": ["stop_id,stop_name,stop_lat,stop_lon"],
        "shapes": ["shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence"],
        "trips": ["route_id,service_id,trip_id,trip_headsign,direction_id,shape_id"],
        "stop_times": ["trip_id,arrival_time,departure_time,stop_id,stop_sequence"],
    }
    for i, (name, x) in enumerate(stops, 1):
        tables["stops"].append(f"{i},{name},-0.00039593,{x}")
        tables["shapes"].append(f"east,-0.00039593,{x},{i}")
    for i in range(97):
        tables["trips"].append(f"Q,summer,quay-{i},East Pier,0,east")
        for j, offset in enumerate([0, 24, 52], 1):
            t = start + 600 * i + offset
            tables["stop_times"].append(f"quay-{i},{at(t)},{at(t + 6)},{j},{j}")
    with ZipFile(path, "w") as archive:
        for name, rows in tables.items():
            entry = ZipInfo(name + ".txt", (2026, 1, 1, 0, 0, 0))
            entry.create_system = 3
            archive.writestr(entry, "\n".join(rows) + "\n", compress_type=ZIP_DEFLATED)


if __name__ == "__main__":
    build(Path(__file__).with_name("shuttle.zip"))
