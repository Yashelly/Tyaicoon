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


def _inputs(movements, days, coverage=None):
    dates = list(days)
    if len(set(dates)) != len(dates) or not dates:
        raise ValueError("Expected unique observed dates")
    weekdays = {d: _date(d).weekday() for d in dates}
    if coverage is None:
        coverage = {d: set(range(24)) for d in dates}
    else:
        if set(coverage) - set(dates):
            raise ValueError("Coverage date outside observed days")
        coverage = {d: set(coverage.get(d, ())) for d in dates}
        if any(type(h) is not int or not 0 <= h < 24 for hours in coverage.values() for h in hours):
            raise ValueError("Invalid coverage hour")
    rows = []
    for row in movements:
        if row["date"] not in weekdays:
            raise ValueError("Movement date outside observed days")
        _validate(row)
        if row["minute"] // 60 not in coverage[row["date"]]:
            raise ValueError("Movement outside observed hours")
        rows.append((weekdays[row["date"]], row))
    return weekdays, rows, coverage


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


def reference_profile(movements, days, coverage=None):
    """Count directly from history. Mix entries are [value or null, count] pairs."""
    dates, rows, coverage = _inputs(movements, days, coverage)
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
        observed = sorted(d for d, day in dates.items() if day == w and coverage[d])
        weekdays[str(w)] = {"days": len(observed), **{k: _mix(mix[f"day:{w}"][k]) for k in MIX_FIELDS}}
        if not observed:
            continue
        for h in range(24):
            observed_hour = [d for d in observed if h in coverage[d]]
            if not observed_hour:
                continue
            hour = f"{w}/{h:02d}"
            med = median(hourly[d, h] for d in observed_hour)
            hours[hour] = {
                "median": med,
                "days": len(observed_hour),
                "count": 0,
                **{k: _mix(mix[f"hour:{hour}"][k]) for k in MIX_FIELDS},
            }
            for direction in ("arrival", "departure"):
                slot = f"{hour}/{direction}"
                med = median(counts[d, h, direction] for d in observed_hour)
                slots[slot] = {
                    "median": med,
                    "days": len(observed_hour),
                    "count": _rounded(med),
                    **{k: _mix(mix[f"slot:{slot}"][k]) for k in MIX_FIELDS},
                }
                hours[hour]["count"] += slots[slot]["count"]
    return {"slots": slots, "hours": hours, "weekdays": weekdays}


def _tie(row):
    data = json.dumps(row, sort_keys=True, ensure_ascii=True, separators=(",", ":"))
    return hashlib.sha256(data.encode()).hexdigest()


def _identity(row):
    # Use a public service number or a screened call plus minute across dates. For anonymous
    # movements retain the available identity fields.
    if row["callsign"] or row.get("flight_number"):
        return (row["minute"], row["callsign"] or row["flight_number"])
    return (row["minute"], None, row["airline"], row["type"], row["runway"], row.get("other_iata"))


def typical_week(movements, days, coverage=None):
    """Sample real rows without replacement, balancing slot and weekday mixes."""
    dates, rows, coverage = _inputs(movements, days, coverage)
    by_day, by_slot = defaultdict(list), defaultdict(list)
    for w, row in rows:
        by_day[w].append(row)
        by_slot[_slot(w, row["minute"], row["direction"])].append(row)
    result = []
    for w in range(7):
        if not by_day[w]:
            continue
        day_mix = {k: Counter(_mix_value(r, k) for r in by_day[w]) for k in MIX_FIELDS}
        selected = {k: Counter() for k in MIX_FIELDS}
        selected_count = 0
        chosen = []
        for hour in range(24):
            observed = [d for d in dates if dates[d] == w and hour in coverage[d]]
            if not observed:
                continue
            for direction in ("arrival", "departure"):
                candidates = [(row, _tie(row)) for row in by_slot[f"{w}/{hour:02d}/{direction}"]]
                # Count distinct dates, including observed zero days.
                per_date = Counter(r["date"] for r, _ in candidates)
                target = _rounded(median(per_date[d] for d in observed))
                multiplicities = Counter((r["date"], _identity(r)) for r, _ in candidates)
                limits = {}
                for (_, identity), count in multiplicities.items():
                    limits[identity] = max(limits.get(identity, 0), count)
                used = Counter()
                slot_mix = {k: Counter(_mix_value(r, k) for r, _ in candidates) for k in MIX_FIELDS}
                size = len(candidates)
                local = {k: Counter() for k in MIX_FIELDS}
                chosen_minutes = Counter()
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
                        minute = row["minute"]
                        # Prefer a distinct minute if the mix score is tied.
                        return (
                            -value,
                            chosen_minutes[minute],
                            chosen_minutes[minute - 1] + chosen_minutes[minute + 1],
                            tie,
                        )

                    candidate = min(
                        (c for c in candidates if used[_identity(c[0])] < limits[_identity(c[0])]), key=score
                    )
                    candidates.remove(candidate)
                    row, _ = candidate
                    chosen.append(row)
                    used[_identity(row)] += 1
                    chosen_minutes[row["minute"]] += 1
                    for field in MIX_FIELDS:
                        local[field][_mix_value(row, field)] += 1
                        selected[field][_mix_value(row, field)] += 1
                    selected_count += 1
        for row in chosen:
            result.append(
                {
                    "weekday": w,
                    **{
                        k: row[k]
                        for k in (*FIELDS, "flight_number", "other_airport", "airline_name", "other_iata")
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


def _minimum_distance(expected, size):
    """Best attainable total variation for an integer number of flights."""
    total = sum(expected.values())
    if not total or not size:
        return 0.0 if total == size else 1.0
    quotas = {k: v * size / total for k, v in expected.items()}
    apportioned = Counter({k: math.floor(v) for k, v in quotas.items()})
    remainder = size - sum(apportioned.values())
    order = sorted(quotas, key=lambda k: (-(quotas[k] - apportioned[k]), k is not None, k or ""))
    for k in order[:remainder]:
        apportioned[k] += 1
    return _distance(apportioned, expected)


def check_week(flights, reference, *, absolute=1, relative=0.2, mix=0.2, exact=False):
    """Compare counts and weekday mix using total variation distance.

    Exact mode requires target counts and the closest attainable integer
    weekday mix. Equal-distance integer allocations are accepted.
    """
    if (
        not all(map(math.isfinite, (absolute, relative, mix)))
        or absolute < 0
        or relative < 0
        or not 0 <= mix <= 1
    ):
        raise ValueError("Invalid tolerance")
    if not reference.get("slots") or not any(s["count"] for s in reference["slots"].values()):
        return ["Empty reference profile"]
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
            if delta and (exact or (delta > absolute and delta > relative * target)):
                errors.append(f"{label} {key}: {actual[key]} vs {target}")
    for w, day in reference["weekdays"].items():
        if not day["days"]:
            continue
        for field in ("airline", "type"):
            actual = weekdays[int(w)][field]
            expected = Counter(dict(day[field]))
            distance = _distance(actual, expected)
            target_size = sum(s["count"] for k, s in reference["slots"].items() if k.startswith(f"{w}/"))
            limit = _minimum_distance(expected, target_size) if exact else mix
            if distance > limit + 1e-12:
                errors.append(f"weekday {w} {field} distance {distance:.3f} > {limit:.3f}")
    return errors
