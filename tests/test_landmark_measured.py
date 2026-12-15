# SPDX-License-Identifier: GPL-3.0-or-later
import unittest

from shapely.geometry import Polygon

from harness.architecture import Model
from harness.landmark_generic import massing_proxy
from harness.landmark_measured import measured_massing

HOST = [(-30, -20), (30, -20), (30, 20), (-30, 20), (-30, -20)]
TOWER = {"t0": (-10, -10), "t1": (10, -10), "t2": (10, 10), "t3": (-10, 10), "tc": (0, 0)}


def params(top):
    return {
        "fill": {"height_m": 24, "facade": "bands"},
        "parts": [{"ring": ["t0", "t1", "t2", "t3"], "base_m": 20, "facade": "curtain", "top": top}],
    }


def heights(model):
    return [v[1] for part in model.parts for v in part["vertices"]]


class MeasuredMassingTest(unittest.TestCase):
    def build(self, top):
        model = Model()
        measured_massing(model, dict(ring=HOST, id="test", anchors=TOWER, params=params(top)))
        return model

    def test_flat_part_rises_above_the_fill(self):
        model = self.build({"height_m": 61})
        self.assertAlmostEqual(max(heights(model)), 61.02, places=2)
        self.assertEqual([p["height_m"] for p in model.massing["parts"]], [24, 61])

    def test_plane_roof_rises_along_its_bearing_and_is_clamped(self):
        # Rising due east at 0.5 m per metre from 80 m at the centre, clamped to 78-84 m.
        model = self.build(
            {
                "plane": {"origin": "tc", "z0_m": 80, "rise_per_m": 0.5, "bearing_deg": 90},
                "min_m": 78,
                "max_m": 84,
            }
        )
        roof = [
            v for part in model.parts if part["color"] == "#5d6468" for v in part["vertices"] if v[1] > 70
        ]
        east = max(v[1] for v in roof if v[0] > 9)
        west = min(v[1] for v in roof if v[0] < -9)
        self.assertAlmostEqual(east, 84.02, places=2)
        self.assertAlmostEqual(west, 78.02, places=2)

    def test_far_city_gets_every_part(self):
        spec = dict(
            recipe="measured_massing",
            target="test",
            params=params({"height_m": 61}),
            anchors={k: v for k, v in TOWER.items()},
        )
        pieces = massing_proxy(spec, Polygon(HOST), lambda lon, lat: (lon, lat))
        self.assertEqual(sorted(round(p["height"]) for p in pieces), [24, 61])


if __name__ == "__main__":
    unittest.main()
