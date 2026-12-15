# SPDX-License-Identifier: GPL-3.0-or-later
import unittest

from shapely.geometry import Polygon, box
from shapely.ops import unary_union

from harness.architecture import Model
from harness.residential import residential_roof


class ResidentialRoofTests(unittest.TestCase):
    def projected_roof(self, parcel, gabled):
        model = Model()
        residential_roof(model, parcel, 6, 3, "#A08063", gabled)
        (mesh,) = model.parts
        vertices = mesh["vertices"]
        triangles = [Polygon([(vertices[i][0], vertices[i][2]) for i in face]) for face in mesh["faces"]]
        self.assertAlmostEqual(max(point[1] for point in vertices), 9)
        self.assertAlmostEqual(min(point[1] for point in vertices), 6)
        return unary_union([tri for tri in triangles if tri.area > 0])

    def test_pitched_roof_preserves_enclosed_courtyard(self):
        parcel = box(0, 0, 30, 25).difference(box(7, 6, 23, 19))
        roof = self.projected_roof(parcel, False)
        self.assertLess(roof.symmetric_difference(parcel).area, 0.001)

    def test_gabled_roof_follows_side_wing(self):
        parcel = box(0, 0, 20, 7).union(box(5, 6, 9, 9))
        roof = self.projected_roof(parcel, True)
        self.assertLess(roof.symmetric_difference(parcel).area, 0.001)
