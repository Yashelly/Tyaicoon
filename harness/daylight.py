# SPDX-License-Identifier: GPL-3.0-or-later
"""Compile hourly satellite irradiance into an offline city daylight profile."""

import json
import math
from datetime import date, datetime, timezone
from pathlib import Path
from urllib.parse import urlencode

from .context import ROOT, BuildContext, area, write_json

FIELDS = ["shortwave_radiation_instant", "direct_normal_irradiance_instant", "diffuse_radiation_instant"]


def refresh(args):
    city = area(args.city)
    spec = city["daylight"]
    lon, lat = city["origin"]
    now = datetime.now(timezone.utc)
    day = date.fromisoformat(args.date) if args.date else now.date()
    query = urlencode(
        dict(
            latitude=lat,
            longitude=lon,
            start_date=day,
            end_date=day,
            models=spec["model"],
            hourly=",".join(FIELDS),
        )
    )
    url = "https://satellite-api.open-meteo.com/v1/archive?" + query
    context = BuildContext(city, args.cache, args.offline)
    edition = now.strftime("%H") if day == now.date() else "archive"
    key = f"daylight/{city['id']}/{spec['model']}/{day}-{edition}.json"
    if args.offline and not (context.cache / key).exists():
        editions = sorted((context.cache / Path(key).parent).glob(f"{day}-*.json"))
        if editions:
            key = editions[-1].relative_to(context.cache).as_posix()
    raw = json.loads(context.fetch(key, url).read_text())
    hourly = raw["hourly"]
    rows = []
    for stamp, *values in zip(hourly["time"], *(hourly[k] for k in FIELDS), strict=True):
        if all(isinstance(v, (int, float)) and math.isfinite(v) and v >= 0 for v in values):
            rows.append([stamp + "Z", *values])
    if not rows:
        raise ValueError(f"No satellite coverage for {day}.")
    output = ROOT / "configs" / f"{city['id']}-daylight.json"
    write_json(
        output,
        dict(
            version=1,
            bbox=city["bbox"],
            latitude=lat,
            longitude=lon,
            timeZone=spec["timeZone"],
            date=spec["scenarioDate"],
            rows=rows,
            fields=["utc", *FIELDS],
            unit="W/m²",
            source=url,
            model=spec["model"],
            grid=[raw["longitude"], raw["latitude"]],
            receipt=context.records[key],
            attribution="DWD / EUMETSAT via Open-Meteo (CC BY 4.0)",
        ),
    )
    print(f"{output}: {len(rows)} hourly samples")


def attach_daylight(context, scene):
    """Include the matching offline profile so exported scenes carry their own evidence."""
    west, south, east, north = context.bbox
    lon, lat = (west + east) / 2, (south + north) / 2
    for path in sorted(Path(context.config["_directory"]).glob("*-daylight.json")):
        profile = json.loads(path.read_text())
        w, s, e, n = profile["bbox"]
        if w <= lon <= e and s <= lat <= n:
            clock = scene.setdefault("clock", {})
            for field in ("timeZone", "date", "latitude", "longitude"):
                clock.setdefault(field, profile[field])
            clock["daylight"] = profile
            receipt = profile["receipt"]
            context.records[receipt["key"]] = receipt
            return
