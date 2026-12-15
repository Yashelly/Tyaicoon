# SPDX-License-Identifier: GPL-3.0-or-later
import unittest

from shapely.geometry import Polygon

from harness.architecture import Model
from harness.landmark_generic import GENERIC, massing_proxy
from harness.landmark_hotel import street_hotel

RING = [(-20, -20), (20, -20), (20, 20), (-20, 20), (-20, -20)]


def hotel(style):
    return dict(
        style=style, wall="#ccbfaa", roof="#546270", outward=[0, -1], wings=[dict(front=True, height_m=22)]
    )


class HotelTests(unittest.TestCase):
    def test_registered_recipes_coexist(self):
        for recipe in ("street_hotel", "construction_site", "measured_massing"):
            self.assertIn(recipe, GENERIC)

    def test_roof_name_is_on_the_street_side_and_above_the_roof(self):
        for ring in (RING, RING[::-1]):
            model = Model()
            street_hotel(model, dict(ring=ring, params=dict(hotel("capped"), word="NOVOTEL")))
            signs = [p for p in model.parts if p["kind"] == "mesh" and min(v[1] for v in p["vertices"]) > 22]
            letters = [v for part in signs for v in part["vertices"]]
            self.assertTrue(letters)
            self.assertTrue(all(y > 22 and z < -19 and abs(x) < 10 for x, y, z in letters))
            self.assertTrue(any(p.get("illumination") == "window" for p in model.parts))
            self.assertFalse(any(p.get("illumination") for p in signs))

    def test_far_silhouette_has_separate_tall_and_low_parts(self):
        params = dict(
            hotel("capped"),
            podium_m=9,
            wings=[
                dict(height_m=30, front=True, clip=[[-40, -40], [40, -40], [40, -5], [-40, -5]]),
                dict(height_m=26, clip=[[-15, -5], [3, -5], [3, 15], [-15, 15]]),
            ],
        )
        host = Polygon(RING)
        pieces = massing_proxy(
            dict(target="hotel", recipe="street_hotel", params=params), host, lambda x, y: (x, y)
        )
        self.assertEqual([p["height"] for p in pieces], [9, 30, 26])
        self.assertTrue(all(host.covers(p["polygon"]) for p in pieces))

    def test_reject_unsupported_shape_instead_of_filling_a_courtyard(self):
        for style in ("stair", "mansard", "capped"):
            with self.assertRaises(ValueError):
                street_hotel(Model(), dict(ring=RING, params=hotel(style), courtyards=[RING]))
            model = Model()
            street_hotel(model, dict(ring=RING, params=hotel(style)))
            self.assertLess(len(model.parts), 100)
        with self.assertRaises(ValueError):
            street_hotel(Model(), dict(ring=RING, params=hotel("unknown")))
