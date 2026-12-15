# SPDX-License-Identifier: GPL-3.0-or-later
"""The stepped-wing primitive is independent of the city and orientation."""

import unittest

from harness.architecture import Model
from harness.landmark_ribbon import ribbon_block


class RibbonTests(unittest.TestCase):
    def setUp(self):
        self.part = dict(until=1, height_m=10, rows=3, bay_m=6)
        self.wing = dict(start="a", end="b", width_m=10, sections=[self.part])
        self.frame = dict(
            anchors={"a": [1, 0], "b": [1, -30]},
            params=dict(wings=[self.wing], wall="#eeeeee", roof="#777777", glass="#123456"),
        )

    def test_alignment_and_stair(self):
        self.wing["sections"].insert(0, dict(self.part, until=0.4, rows=4, height_m=13, stair_m=3))
        m = Model()
        ribbon_block(m, self.frame)
        self.assertEqual(m.parts[0]["center"], [1, 5.75, -6])
        self.assertAlmostEqual(m.parts[0]["yaw"], 1.5708, places=4)
        stairs = [p for p in m.parts if p["size"][1] > 15]
        self.assertEqual([p["center"][::2] for p in stairs], [[6, -10.5]])
        self.assertEqual(len([p for p in m.parts if p["color"] == "#123456"]), 18)

    def test_invalid_ranges(self):
        for bad in (
            dict(until=0.5),
            dict(until=1.5),
            dict(rows=0),
            dict(stair_m=31),
            dict(rows=6),
            dict(bay_m=0),
            dict(plant=[1.1]),
        ):
            self.wing["sections"] = [dict(self.part, **bad)]
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                ribbon_block(Model(), self.frame)

    def test_coincident_endpoints(self):
        self.wing["end"] = "a"
        with self.assertRaises(ValueError):
            ribbon_block(Model(), self.frame)
