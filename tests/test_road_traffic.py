# SPDX-License-Identifier: GPL-3.0-or-later
import json
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from harness.road_traffic import compile_traffic, weekly_profile


def reference_week():
    start = datetime(2026, 11, 23, tzinfo=timezone.utc)
    for hour in range(168):
        date = int((start + timedelta(hours=hour)).timestamp() * 1000)
        yield dict(measurementpoint=1, datefrom=date, hourfrom=hour % 24, count=20, divisor=40)


class RoadTrafficProfileTests(unittest.TestCase):
    def test_city_profile_can_run_offline_with_declared_hourly_demand(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            context = SimpleNamespace(config={"road_traffic_file": "demand.json"}, reference=root.joinpath)
            weekly = [[0.1 if hour < 6 else 0.7 for hour in range(24)] for _ in range(7)]
            profile = {
                "weeklyDemand": {"weekly": weekly, "evidence": "Estimated tutorial scenario."},
                "fleet": "fleet.json",
                "mix": {"car": 1},
                "speedReference": {"freeKmh": 35},
                "behaviour": {"ambientDemand": {"localAccess": 0.12}},
            }
            (root / "fleet.json").write_text(
                json.dumps(
                    {
                        "models": [
                            {"id": "car", "body": "sedan", "length": 4.3, "width": 1.8, "height": 1.5}
                        ],
                        "palette": [{"family": "white", "weight": 100, "tones": ["#ffffff"]}],
                    }
                )
            )
            (root / "demand.json").write_text(json.dumps(profile))
            result = compile_traffic(context)
            self.assertEqual(result["weekly"], weekly)
            self.assertEqual(result["source"]["evidence"], profile["weeklyDemand"]["evidence"])
            self.assertEqual(result["detectors"], [])
            self.assertEqual(result["behaviour"], profile["behaviour"])
            weekly[2].pop()
            (root / "demand.json").write_text(json.dumps(profile))
            with self.assertRaisesRegex(ValueError, "7 × 24"):
                compile_traffic(context)

    def test_detector_weights_are_independent_of_sample_count(self):
        rows = list(reference_week())
        rows[0]["count"] = 10
        second = dict(rows[0], measurementpoint=2, count=40)
        values, used, detectors = weekly_profile([*rows, second, second])
        self.assertEqual(values[0][0], 0.75)
        self.assertEqual(values[0][1], 1)
        self.assertEqual(used, 170)
        self.assertEqual(detectors[2]["coveredHours"], 1)
        self.assertIsNone(detectors[2]["weekly"][0][1])

    def test_sparse_holdout_does_not_invent_a_missing_hour(self):
        rows = list(reference_week())
        rows[5]["divisor"] = 37
        with self.assertRaisesRegex(ValueError, "Missing hour"):
            weekly_profile(rows)
        values, used, _ = weekly_profile(rows, require_full_week=False)
        self.assertEqual(used, 167)
        self.assertIsNone(values[0][5])


if __name__ == "__main__":
    unittest.main()
