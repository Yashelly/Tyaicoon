# SPDX-License-Identifier: GPL-3.0-or-later
"""Common GTFS readers."""

import csv
from io import TextIOWrapper


def rows(archive, name):
    if name in {"calendar", "calendar_dates"} and f"{name}.txt" not in archive.namelist():
        return
    with archive.open(f"{name}.txt") as member:
        yield from csv.DictReader(TextIOWrapper(member, encoding="utf-8-sig"))


def active_services(archive, day):
    stamp = day.strftime("%Y%m%d")
    weekday = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")[day.weekday()]
    active = {
        r["service_id"]
        for r in rows(archive, "calendar")
        if r["start_date"] <= stamp <= r["end_date"] and r[weekday] == "1"
    }
    for row in rows(archive, "calendar_dates"):
        if row["date"] == stamp:
            (active.add if row["exception_type"] == "1" else active.discard)(row["service_id"])
    return active


def route_mode(row):
    return {"3": "bus", "11": "trolleybus", "800": "trolleybus"}.get(
        row["route_type"], f"gtfs-{row['route_type']}"
    )
