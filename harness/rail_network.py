# SPDX-License-Identifier: GPL-3.0-or-later
"""Join a reviewed rail timetable and directed track paths to an existing tiled city."""

import argparse
import json
import math
from pathlib import Path

from .rail_station import _coordinate, _seconds, validate_rail_station


def compile_network(spec):
    """Expand shared track references once per service at runtime, never per tile."""
    tracks = spec["tracks"]
    if spec["version"] != 1 or not tracks:
        raise ValueError("Expected rail network version 1 and mapped tracks")
    for line, track in tracks.items():
        if (len(track) < 2 or not all(map(_coordinate, track))
                or any(a == b for a, b in zip(track, track[1:]))):
            raise ValueError(f"Bad railway geometry for {line}")
    stations = {}
    for station in spec["stations"]:
        validate_rail_station(station, connected=True)
        if station["id"] in stations:
            raise ValueError("Duplicate rail station")
        stations[station["id"]] = station
    by_call = {}
    for key, station in stations.items():
        for call in station["calls"]:
            identity = (station["date"], call["number"], key)
            if identity in by_call:
                raise ValueError(f"Duplicate station call {identity}")
            by_call[identity] = call
    journeys = []
    used = set()
    for service in spec["services"]:
        line, number, date = service["line"], service["number"], service["date"]
        if (date, number) in used:
            raise ValueError(f"Duplicate rail service {number}")
        used.add((date, number))
        track = tracks[line]
        marks = []
        last = -1
        for key in service["stations"]:
            call = by_call.pop((date, number, key), None)
            if not call or _seconds(call["arrival"]) <= last:
                raise ValueError(f"Missing or out-of-order call for {number} at {key}")
            last = _seconds(call["departure"])
            marks.append(track.index(stations[key]["stop"]))
        if len(marks) < 2:
            raise ValueError(f"Train {number} needs two distinct stops")
        reverse = marks[0] > marks[-1]
        if any((a <= b if reverse else a >= b) for a, b in zip(marks, marks[1:])):
            raise ValueError(f"Disconnected stop order for {number}")
        stops = [dict(station=key, at=abs(at - marks[0])) for key, at in zip(service["stations"], marks)]
        trip = dict(number=number, date=date, line=line, reverse=reverse,
                    start=min(marks), end=max(marks), stops=stops)
        offset = service.get("runningOffset", 0)
        if type(offset) not in (int, float) or not math.isfinite(offset):
            raise ValueError("Invalid running track offset")
        if offset:
            trip["runningOffset"] = offset
        if family := service.get("family"):
            cars = {"ej575": 2, "ej": 2, "730ml": 3, "flirt": 3, "620m": 1}.get(family)
            if not cars:
                raise ValueError("Unknown railway vehicle family")
            if cars == 1:
                trip["consist"] = {**stations[service["stations"][0]].get("consist", {}),
                                   "style": "dmu", "cars": 1, "family": family}
            else:
                trip["consist"] = {"style": "regional", "cars": cars, "family": family}
        elif service.get("regional"):
            trip["consist"] = {"style": "regional", "cars": 2}
        journeys.append(trip)
    if by_call:
        raise ValueError(f"Unpaired station call {next(iter(by_call))}")
    return {"rail_stations": list(stations.values()),
            "rail_network": {"version": 1, "gaugeMm": spec["gaugeMm"], "tracks": tracks, "journeys": journeys}}


def attach(scene, spec):
    update = compile_network(spec)
    west, south, east, north = scene["bbox"]
    for line, path in update["rail_network"]["tracks"].items():
        if any(not (west <= x <= east and south <= y <= north) for x, y in path):
            raise ValueError(f"Rail corridor {line} leaves the scene")
    scene.pop("rail_station", None)
    scene.update(update)
    for view in spec.get("landmarks", []):
        landmarks = scene.setdefault("landmarks", [])
        landmarks[:] = [old for old in landmarks if old["id"] != view["id"]]
        landmarks.append(view)
    return scene


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profile", type=Path)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.resolve() == args.manifest.resolve():
        parser.error("Choose a separate output manifest")
    scene = attach(json.loads(args.manifest.read_bytes()), json.loads(args.profile.read_bytes()))
    args.out.write_text(json.dumps(scene, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(len(scene["rail_stations"]), "stations,", len(scene["rail_network"]["journeys"]), "trains")


if __name__ == "__main__":
    main()
