# SPDX-License-Identifier: GPL-3.0-or-later
"""Compile road traffic calibration from a dated source and a city profile."""

import json
from collections import Counter, defaultdict
from datetime import datetime, timezone
from statistics import median

from .context import digest
from .vehicle_fleet import resolve_liveries

WEEK_HOURS = [(day, hour) for day in range(7) for hour in range(24)]


def detector_profiles(rows):
    stations = defaultdict(list)
    for row in rows:
        if row["count"] is not None and row["count"] >= 0 and row["divisor"]:
            stations[row["measurementpoint"]].append(row)

    for measurementpoint, station in sorted(stations.items()):
        divisor = Counter(row["divisor"] for row in station).most_common(1)[0][0]
        comparable = [row for row in station if row["divisor"] == divisor]
        counts = sorted(row["count"] for row in comparable)
        peak = counts[int((len(counts) - 1) * 0.95)]
        if not peak:
            continue
        bins = defaultdict(list)
        for row in comparable:
            # datefrom carries the source calendar date on this table. hourfrom
            # carries the local clock bucket, independent of the date encoding.
            day = datetime.fromtimestamp(row["datefrom"] / 1000, timezone.utc).weekday()
            hour = row["hourfrom"]
            if not isinstance(hour, int) or not 0 <= hour < 24:
                raise ValueError(f"Invalid source hour for traffic detector {measurementpoint}")
            bins[day, hour].append(row["count"])
        levels = {hour: min(1, median(values) / peak) for hour, values in bins.items()}
        yield measurementpoint, levels, len(comparable), divisor, peak


def weekly_profile(rows, *, require_full_week=True):
    """Aggregate equally weighted detectors, retaining their individual coverage."""
    detectors = {}
    bins = defaultdict(list)
    used = 0
    for measurementpoint, levels, count, divisor, peak in detector_profiles(rows):
        for hour, level in levels.items():
            bins[hour].append(level)
        detectors[measurementpoint] = dict(
            weekly=[
                [round(levels[day, hour], 4) if (day, hour) in levels else None for hour in range(24)]
                for day in range(7)
            ],
            usedRows=count,
            coveredHours=len(levels),
            sourceDivisor=divisor,
            normalizationCount=peak,
        )
        used += count
    if require_full_week and not all(bins[hour] for hour in WEEK_HOURS):
        raise ValueError("Missing hour in the road traffic reference week")
    weekly = [
        [round(median(bins[day, hour]), 4) if bins[day, hour] else None for hour in range(24)]
        for day in range(7)
    ]
    return weekly, used, detectors


def read_features(context, source):
    path = context.fetch(source["key"], source["url"])
    payload = json.loads(path.read_text())
    if payload.get("exceededTransferLimit") or "features" not in payload:
        raise ValueError(f"Incomplete road traffic response: {source['key']}")
    return payload["features"], {**source, "sha256": digest(path)}


def compile_traffic(context):
    config = json.loads(context.reference(context.config["road_traffic_file"]).read_text())
    if "weeklyDemand" in config:
        declared = config["weeklyDemand"]
        profile = declared.get("weekly") if isinstance(declared, dict) else None
        if (
            "source" in config
            or "segmentSource" in config
            or not isinstance(profile, list)
            or len(profile) != 7
            or any(not isinstance(day, list) or len(day) != 24 for day in profile)
            or any(type(v) not in (int, float) or not 0 <= v <= 1 for day in profile for v in day)
            or not isinstance(declared.get("evidence"), str)
            or not declared["evidence"].strip()
        ):
            raise ValueError(
                "Provide either detector sources or a documented Monday-first 7 × 24 weeklyDemand in [0, 1]."
            )
        source = {"method": "Configured weekly demand", "evidence": declared["evidence"]}
        evidence = declared["evidence"]
        detectors = {}
    else:
        features, source = read_features(context, config["source"])
        profile, used, detectors = weekly_profile([feature["attributes"] for feature in features])
        source = {**source, "usedRows": used}
        evidence = "Relative hourly demand derived from detector counts."
    result = dict(
        version=2,
        weekly=profile,
        source=source,
        speedReference=config["speedReference"],
        mix=config["mix"],
        evidence=evidence + " Local road densities, queues and body mix are estimated.",
    )
    if "segmentSource" in config:
        segments, result["segmentSource"] = read_features(context, config["segmentSource"])
        reversed_points = set(config["segmentSource"].get("reverseGeometry", []))
        for segment in segments:
            attributes = segment["attributes"]
            measurementpoint = attributes["measurementpoint"]
            if measurementpoint not in detectors:
                continue
            detector = detectors[measurementpoint]
            if "paths" in detector:
                raise ValueError(f"Multiple calibration segments for traffic detector {measurementpoint}")
            paths = segment["geometry"]["paths"]
            travel_paths = (
                [path[::-1] for path in reversed(paths)] if measurementpoint in reversed_points else paths
            )
            detector.update(name=attributes["segment_name"], travelPaths=travel_paths)
    result["detectors"] = [{"measurementpoint": key, **detector} for key, detector in detectors.items()]
    for field in ("behaviour", "references"):
        if field in config:
            result[field] = config[field]
    fleet = json.loads(
        (context.reference(context.config["road_traffic_file"]).parent / config["fleet"]).read_text()
    )
    resolve_liveries(fleet)
    result["models"] = [model for model in fleet["models"] if model["id"] in config["mix"]]
    result["palette"] = fleet["palette"]
    if {m["id"] for m in result["models"]} != set(config["mix"]) or not result["models"]:
        raise ValueError("Provide a fleet model for every member of the traffic mix")
    if any(v <= 0 for v in config["mix"].values()):
        raise ValueError("Traffic weights must be positive")
    if not result["palette"] or any(not item.get("tones") for item in result["palette"]):
        raise ValueError("Provide a fleet palette with paint tones")
    for model in result["models"]:
        if any(model[k] <= 0 for k in ("length", "height", "width")):
            raise ValueError("Fleet dimensions must be positive metres")
    return result
