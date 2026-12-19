# SPDX-License-Identifier: GPL-3.0-or-later
import math
import unittest

from shapely.geometry import Polygon

from harness.geo import (
    METRES_PER_DEGREE_LAT,
    METRES_PER_DEGREE_LON_EQUATOR,
    cumulative,
    metres_per_degree_lon,
    polygon_rings,
)
from harness.scene_tiles import METRES_LAT, METRES_LON_EQUATOR


class GeoTest(unittest.TestCase):
    def test_the_tile_frame_uses_the_shared_constants(self):
        self.assertEqual((METRES_LAT, METRES_LON_EQUATOR), (METRES_PER_DEGREE_LAT, METRES_PER_DEGREE_LON_EQUATOR))

    def test_a_degree_of_longitude_shrinks_with_latitude(self):
        self.assertEqual(metres_per_degree_lon(0), METRES_PER_DEGREE_LON_EQUATOR)
        self.assertEqual(metres_per_degree_lon(60), 111320 * math.cos(math.radians(60)))

    def test_cumulative_distance_along_a_polyline(self):
        self.assertEqual(cumulative([(0, 0), (3, 4), (3, 10)]), [0.0, 5.0, 11.0])

    def test_rings_run_counter_clockwise_outside_and_clockwise_in_holes(self):
        # A fictional courtyard block, drawn clockwise, with a square courtyard.
        block = Polygon([(0, 0), (0, 10), (10, 10), (10, 0)], [[(4, 4), (6, 4), (6, 6), (4, 6)]])
        outside, hole = list(polygon_rings(block))
        self.assertGreater(Polygon(outside).exterior.is_ccw, 0)
        self.assertFalse(Polygon(hole).exterior.is_ccw)

    def test_the_opening_frame_is_the_tile_frame(self):
        from harness.opening import Frame as OpeningFrame
        from harness.scene_tiles import Frame as TileFrame

        origin = (21.0122, 52.2498)
        opening, tiles = OpeningFrame(*origin), TileFrame(origin)
        for lon, lat in ((21.0, 52.24), (21.03, 52.26), (21.0122, 52.2598)):
            x, y = opening.xy(lon, lat)
            tx, tz = tiles.project(lon, lat)
            self.assertAlmostEqual(x, tx, places=6)
            self.assertAlmostEqual(y, -tz, places=6)  # y grows north, z south
            back = opening.lonlat(x, y)
            self.assertAlmostEqual(back[0], lon, places=12)
            self.assertAlmostEqual(back[1], lat, places=12)


if __name__ == "__main__":
    unittest.main()
