# SPDX-License-Identifier: GPL-3.0-or-later
import unittest
from unittest import mock

import shapely
from shapely.errors import GEOSException

from harness import model_surfaces as landmark_next


class RoofFallbackTest(unittest.TestCase):
    ring = [(0, 0), (10, 0), (10, 6), (5, 6.0000001), (0, 6)]

    def test_roof_triangulates_normally(self):
        surfaces = landmark_next._Surfaces()
        surfaces.roof(self.ring, 4.0, "#123456")
        vertices, triangles = surfaces.batches["#123456"]
        self.assertTrue(triangles)
        self.assertTrue(all(abs(v[1] - 4.0) < 1e-9 for v in vertices))

    def test_roof_retries_on_a_snapped_outline_when_geos_fails(self):
        real = shapely.constrained_delaunay_triangles
        calls = []

        def flaky(polygon):
            calls.append(polygon)
            if len(calls) == 1:
                raise GEOSException("IllegalStateException: Unable to find a convex corner")
            return real(polygon)

        surfaces = landmark_next._Surfaces()
        with mock.patch.object(landmark_next, "constrained_delaunay_triangles", side_effect=flaky):
            surfaces.roof(self.ring, 4.0, "#123456")
        self.assertEqual(len(calls), 2)
        self.assertTrue(surfaces.batches["#123456"][1])


if __name__ == "__main__":
    unittest.main()
