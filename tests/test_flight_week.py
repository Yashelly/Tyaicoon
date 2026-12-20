# SPDX-License-Identifier: GPL-3.0-or-later
import copy
import json
import random
import unittest
from datetime import date, timedelta

from harness.flight_week import check_week, reference_profile, typical_week


def movement(day, minute=600, direction="arrival", airline="AAA", aircraft="JETA", runway="09"):
    return {
        "date": day,
        "minute": minute,
        "direction": direction,
        "runway": runway,
        "airline": airline,
        "type": aircraft,
        "callsign": None,
    }


class FlightWeekTests(unittest.TestCase):
    def setUp(self):
        self.days = [(date(2026, 1, 5) + timedelta(days=n)).isoformat() for n in range(28)]

    def test_medians_include_zero_days_and_round_halves_up(self):
        rows = [movement(self.days[0], 601), movement(self.days[7], 602)]
        ref = reference_profile(rows, self.days)
        self.assertEqual(ref["slots"]["0/10/arrival"]["median"], 0.5)
        self.assertEqual(ref["slots"]["0/10/arrival"]["count"], 1)
        self.assertEqual(ref["slots"]["0/10/departure"]["count"], 0)
        self.assertEqual(ref["weekdays"]["1"]["days"], 4)
        week = typical_week(rows, self.days)
        self.assertEqual(len(week), 1)
        self.assertIn(week[0]["minute"], (601, 602))
        self.assertEqual(week[0]["weekday"], 0)
        self.assertEqual(check_week(week, ref), [])

    def test_sampling_balances_sparse_slots_and_is_order_independent(self):
        rows = []
        for i, day in enumerate(self.days):
            for hour in range(24):
                rows.append(
                    movement(
                        day,
                        hour * 60 + i % 7,
                        airline=("AAA" if i // 7 % 2 else "BBB"),
                        aircraft=("JETA" if i // 7 % 2 else "JETB"),
                        runway=("09" if i // 7 % 2 else "27"),
                    )
                )
        week = typical_week(rows, self.days)
        self.assertEqual(len(week), 7 * 24)
        self.assertEqual(check_week(week, reference_profile(rows, self.days)), [])
        shuffled = rows[:]
        random.Random(42).shuffle(shuffled)
        self.assertEqual(week, typical_week(shuffled, self.days[::-1]))
        originals = {(r["minute"], r["direction"], r["runway"], r["airline"], r["type"]) for r in rows}
        self.assertTrue(
            all(
                (r["minute"], r["direction"], r["runway"], r["airline"], r["type"]) in originals for r in week
            )
        )
        self.assertTrue(all("date" not in r for r in week))

    def test_reference_is_json_safe_and_independent_of_sample(self):
        rows = [movement(d, airline=None, aircraft=None) for d in self.days]
        ref = reference_profile(rows, self.days)
        self.assertEqual(ref, json.loads(json.dumps(ref)))
        self.assertEqual(ref["weekdays"]["0"]["airline"], [[None, 4]])
        week = typical_week(rows, self.days)
        bad = copy.deepcopy(week)
        bad[0]["minute"] += 60
        errors = check_week(bad, ref, absolute=0, relative=0)
        self.assertTrue(any("slots" in e for e in errors))
        self.assertTrue(any("hours" in e for e in errors))
        bad = copy.deepcopy(week)
        bad[0]["airline"] = "ZZZ"
        bad[0]["type"] = "OTHER"
        errors = check_week(bad, ref)
        self.assertTrue(any("airline distance" in e for e in errors))
        self.assertTrue(any("type distance" in e for e in errors))

    def test_count_requires_both_absolute_and_relative_tolerance(self):
        rows = [movement(d) for d in self.days for _ in range(10)]
        ref = reference_profile(rows, self.days)
        week = typical_week(rows, self.days)
        self.assertEqual(check_week(week[:-1], ref), [])
        errors = check_week(week[:-4], ref)
        self.assertTrue(any("slots" in e for e in errors))
        self.assertTrue(any("hours" in e for e in errors))

    def test_invalid_inputs_and_tampered_rows(self):
        with self.assertRaises(ValueError):
            typical_week([movement("2025-01-01")], self.days)
        with self.assertRaises(ValueError):
            reference_profile([], self.days + self.days[:1])
        with self.assertRaises(ValueError):
            typical_week([movement(self.days[0], 1440)], self.days)
        ref = reference_profile([], self.days)
        row = {
            "weekday": 0,
            "minute": -1,
            "direction": "arrival",
            "runway": "09",
            "airline": None,
            "type": None,
            "callsign": None,
        }
        self.assertTrue(check_week([row], ref))
        row["minute"] = 0
        row["weekday"] = 7
        self.assertTrue(check_week([row], ref))
        with self.assertRaises(ValueError):
            check_week([], ref, mix=1.1)

    def test_partial_week_and_empty_history(self):
        days = ["2026-01-05", "2026-01-12"]
        self.assertEqual(typical_week([], days), [])
        ref = reference_profile([], days)
        self.assertEqual(ref["weekdays"]["1"]["days"], 0)
        self.assertEqual(check_week([], ref), ["Empty reference profile"])

    def test_no_duplicate_flight_from_different_dates(self):
        days = self.days[:22:7]
        rows = []
        for day in days:
            for minute in (490, 495, 510, 520, 535):
                row = movement(day, minute)
                row["callsign"] = f"F{minute}"
                rows.append(row)
        week = typical_week(rows, days)
        self.assertEqual([r["minute"] for r in week], [490, 495, 510, 520, 535])
        self.assertEqual(check_week(week, reference_profile(rows, days), exact=True), [])

    def test_simultaneous_distinct_and_real_repeated_identities(self):
        days = self.days[:15:7]
        rows = []
        for day in days:
            for callsign in ("A", "A", "B"):
                row = movement(day, 510)
                row["callsign"] = callsign
                rows.append(row)
        week = typical_week(rows, days)
        self.assertEqual(sorted(r["callsign"] for r in week), ["A", "A", "B"])

    def test_hour_target_is_sum_of_directional_targets(self):
        days = self.days[:15:7]
        rows = [movement(days[0], direction="arrival"), movement(days[1], direction="departure")]
        ref = reference_profile(rows, days)
        self.assertEqual(ref["hours"]["0/10"]["median"], 1)
        self.assertEqual(ref["hours"]["0/10"]["count"], 0)
        rows = [movement(days[0], direction="arrival"), movement(days[1], direction="departure")]
        ref = reference_profile(rows, days[:2])
        self.assertEqual(ref["hours"]["0/10"]["median"], 1)
        self.assertEqual(ref["hours"]["0/10"]["count"], 2)
        self.assertEqual(check_week(typical_week(rows, days[:2]), ref, exact=True), [])

    def test_exact_detects_one_of_five_count_and_carrier(self):
        days = self.days[:15:7]
        rows = [movement(day, minute=600 + n, airline="AAA") for day in days for n in range(5)]
        ref = reference_profile(rows, days)
        week = typical_week(rows, days)
        self.assertEqual(check_week(week, ref, exact=True), [])
        self.assertTrue(check_week(week[:-1], ref, exact=True))
        bad = copy.deepcopy(week)
        bad[0]["airline"] = "BBB"
        self.assertTrue(any("airline distance" in e for e in check_week(bad, ref, exact=True)))

    def test_coverage_counts_only_observed_dates_and_hours(self):
        days = self.days[:15:7]
        coverage = {days[0]: {10}, days[1]: {10, 11}, days[2]: {11}}
        rows = [movement(days[0], 600), movement(days[2], 660)]
        ref = reference_profile(rows, days, coverage=coverage)
        self.assertEqual(ref["slots"]["0/10/arrival"]["days"], 2)
        self.assertEqual(ref["slots"]["0/10/arrival"]["median"], 0.5)
        self.assertEqual(ref["slots"]["0/11/arrival"]["days"], 2)
        self.assertNotIn("0/12", ref["hours"])
        week = typical_week(rows, days, coverage=coverage)
        self.assertEqual(len(week), 2)
        self.assertEqual(check_week(week, ref, exact=True), [])
        with self.assertRaises(ValueError):
            typical_week([movement(days[0], 660)], days, coverage=coverage)
        with self.assertRaises(ValueError):
            reference_profile([], days, coverage={days[0]: {24}})


if __name__ == "__main__":
    unittest.main()
