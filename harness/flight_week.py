# SPDX-License-Identifier: GPL-3.0-or-later
"""Build and independently check a representative local-time week of movements.

Input rows contain date, minute, direction, runway, airline, type and callsign.
Dates are local ISO dates. Output replaces date with weekday (Monday = 0).
Reference counts include every observed date, including dates with zero flights.
"""

import hashlib
import json
import math
import re
from collections import Counter, defaultdict
from datetime import date
from statistics import median

FIELDS = ("minute", "direction", "runway", "airline", "type", "callsign")
MIX_FIELDS = ("airline", "type", "runway")


def _date(value):
    parsed = date.fromisoformat(value)
    if parsed.isoformat() != value:
        raise ValueError("Expected an ISO local date")
    return parsed


def _inputs(movements, days):
    dates = list(days)
    if len(set(dates)) != len(dates) or not dates:
        raise ValueError("Expected unique observed dates")
    weekdays = {d: _date(d).weekday() for d in dates}
    rows = []
    for row in movements:
        if row["date"] not in weekdays:
            raise ValueError("Movement date outside observed days")
        _validate(row)
        rows.append((weekdays[row["date"]], row))
    return weekdays, rows


def _label(value):
    return isinstance(value, str) and 0 < len(value) <= 100 and value == value.strip() and value.isprintable()


def _mix_value(row, field):
    # Keep a board label distinct from an ICAO code in the carrier distribution.
    if field == "airline" and not row["airline"] and row.get("airline_name"):
        return "name:" + row["airline_name"]
    return row[field]


def _validate(row):
    if type(row["minute"]) is not int or not 0 <= row["minute"] < 1440:
        raise ValueError("Invalid local minute")
    if row["direction"] not in ("arrival", "departure"):
        raise ValueError("Invalid direction")
    if row["runway"] is not None and (not isinstance(row["runway"], str) or not row["runway"]):
        raise ValueError("Invalid runway")
    if any(row[k] is not None and not isinstance(row[k], str) for k in ("airline", "type", "callsign")):
        raise ValueError("Invalid movement identity")
    if row.get("airline_name") is not None and not _label(row["airline_name"]):
        raise ValueError("Invalid airline label")
    if row.get("other_iata") is not None:
        if not isinstance(row["other_iata"], str) or not re.fullmatch(r"[A-Z]{3}", row["other_iata"]):
            raise ValueError("Invalid other airport IATA code")


def _slot(w, minute, direction):
    return f"{w}/{minute // 60:02d}/{direction}"


def _hour(w, minute):
    return f"{w}/{minute // 60:02d}"


def _rounded(value):
    return math.floor(value + 0.5)


def _mix(counter):
    return [[key, counter[key]] for key in sorted(counter, key=lambda x: (x is not None, x or ""))]


def reference_profile(movements, days):
    """Count directly from history. Mix entries are [value or null, count] pairs."""
    dates, rows = _inputs(movements, days)
    counts, hourly = Counter(), Counter()
    mix = defaultdict(lambda: {k: Counter() for k in MIX_FIELDS})
    for w, row in rows:
        counts[row["date"], row["minute"] // 60, row["direction"]] += 1
        hourly[row["date"], row["minute"] // 60] += 1
        for scope in (
            f"day:{w}",
            f"hour:{_hour(w, row['minute'])}",
            f"slot:{_slot(w, row['minute'], row['direction'])}",
        ):
            for field in MIX_FIELDS:
                mix[scope][field][_mix_value(row, field)] += 1

    slots, hours, weekdays = {}, {}, {}
    for w in range(7):
        observed = sorted(d for d, day in dates.items() if day == w)
        weekdays[str(w)] = {"days": len(observed), **{k: _mix(mix[f"day:{w}"][k]) for k in MIX_FIELDS}}
        if not observed:
            continue
        for h in range(24):
            hour = f"{w}/{h:02d}"
            med = median(hourly[d, h] for d in observed)
            hours[hour] = {
                "median": med,
                "count": _rounded(med),
                **{k: _mix(mix[f"hour:{hour}"][k]) for k in MIX_FIELDS},
            }
            for direction in ("arrival", "departure"):
                slot = f"{hour}/{direction}"
                med = median(counts[d, h, direction] for d in observed)
                slots[slot] = {
                    "median": med,
                    "count": _rounded(med),
                    **{k: _mix(mix[f"slot:{slot}"][k]) for k in MIX_FIELDS},
                }
    return {"slots": slots, "hours": hours, "weekdays": weekdays}


def _tie(row):
    data = json.dumps(row, sort_keys=True, ensure_ascii=True, separators=(",", ":"))
    return hashlib.sha256(data.encode()).hexdigest()


def typical_week(movements, days):
    """Sample real rows without replacement, balancing slot and weekday mixes."""
    dates, rows = _inputs(movements, days)
    by_day, by_slot = defaultdict(list), defaultdict(list)
    for w, row in rows:
        by_day[w].append(row)
        by_slot[_slot(w, row["minute"], row["direction"])].append(row)
    day_counts = {w: sum(day == w for day in dates.values()) for w in range(7)}
    result = []
    for w in range(7):
        if not day_counts[w]:
            continue
        day_mix = {k: Counter(_mix_value(r, k) for r in by_day[w]) for k in MIX_FIELDS}
        selected = {k: Counter() for k in MIX_FIELDS}
        selected_count = 0
        for hour in range(24):
            for direction in ("arrival", "departure"):
                candidates = [(row, _tie(row)) for row in by_slot[f"{w}/{hour:02d}/{direction}"]]
                # Count distinct dates, including observed zero days.
                per_date = Counter(r["date"] for r, _ in candidates)
                target = _rounded(median(per_date[d] for d in dates if dates[d] == w))
                slot_mix = {k: Counter(_mix_value(r, k) for r, _ in candidates) for k in MIX_FIELDS}
                size = len(candidates)
                local = {k: Counter() for k in MIX_FIELDS}
                for n in range(target):

                    def score(candidate):
                        row, tie = candidate
                        value = 0.0
                        for field in MIX_FIELDS:
                            v = _mix_value(row, field)
                            # Prefer the largest proportional deficit in this slot and across the day.
                            local_goal = (n + 1) * slot_mix[field][v] / size
                            day_goal = (selected_count + 1) * day_mix[field][v] / len(by_day[w])
                            value += (local_goal - local[field][v]) + (day_goal - selected[field][v])
                        return (-value, tie)

                    candidate = min(candidates, key=score)
                    candidates.remove(candidate)
                    row, _ = candidate
                    for field in MIX_FIELDS:
                        local[field][_mix_value(row, field)] += 1
                        selected[field][_mix_value(row, field)] += 1
                    selected_count += 1
                    result.append(
                        {
                            "weekday": w,
                            **{
                                k: row[k]
                                for k in (
                                    *FIELDS,
                                    "flight_number",
                                    "other_airport",
                                    "airline_name",
                                    "other_iata",
                                )
                                if k in row
                            },
                        }
                    )
    return sorted(result, key=lambda r: (r["weekday"], r["minute"], r["direction"], _tie(r)))


def _distance(actual, expected):
    total = sum(expected.values())
    observed = sum(actual.values())
    if not total or not observed:
        return 0.0 if total == observed else 1.0
    return 0.5 * sum(abs(actual[k] / observed - expected[k] / total) for k in actual.keys() | expected.keys())


def check_week(flights, reference, *, absolute=1, relative=0.2, mix=0.2):
    """Compare counts and weekday mix using total variation distance."""
    if (
        not all(map(math.isfinite, (absolute, relative, mix)))
        or absolute < 0
        or relative < 0
        or not 0 <= mix <= 1
    ):
        raise ValueError("Invalid tolerance")
    errors = []
    slots, hours = Counter(), Counter()
    weekdays = defaultdict(lambda: {k: Counter() for k in MIX_FIELDS})
    for i, row in enumerate(flights):
        try:
            _validate(row)
            w = row["weekday"]
            if type(w) is not int or not 0 <= w <= 6 or not reference["weekdays"][str(w)]["days"]:
                raise ValueError("Invalid or unobserved weekday")
            slot, hour = _slot(w, row["minute"], row["direction"]), _hour(w, row["minute"])
            if slot not in reference["slots"] or hour not in reference["hours"]:
                raise ValueError("Unobserved hour")
            slots[slot] += 1
            hours[hour] += 1
            for field in MIX_FIELDS:
                weekdays[w][field][_mix_value(row, field)] += 1
        except (KeyError, TypeError, ValueError) as error:
            errors.append(f"flight {i}: {error}")
    for label, actual in (("slots", slots), ("hours", hours)):
        expected = reference[label]
        for key in sorted(set(expected) | set(actual)):
            target = expected.get(key, {}).get("count", 0)
            delta = abs(actual[key] - target)
            if delta > absolute and delta > relative * target:
                errors.append(f"{label} {key}: {actual[key]} vs {target}")
    for w, day in reference["weekdays"].items():
        if not day["days"]:
            continue
        for field in ("airline", "type"):
            distance = _distance(weekdays[int(w)][field], Counter(dict(day[field])))
            if distance > mix + 1e-12:
                errors.append(f"weekday {w} {field} distance {distance:.3f} > {mix}")
    return errors
