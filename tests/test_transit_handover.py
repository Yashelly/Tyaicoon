# SPDX-License-Identifier: GPL-3.0-or-later
from unittest import TestCase

from shapely.geometry import LineString, Point

from harness.transit_lanes import handover_projection


class HandoverProjectionTest(TestCase):
    def test_clipped_end_stays_inside_adjacent_gap(self):
        line = LineString([(0, 0), (1000, 0)])
        self.assertAlmostEqual(handover_projection(line, Point(635, 1), 400, 645), 635)
        self.assertAlmostEqual(handover_projection(line, Point(365, 1), 600, 355), 365)
        self.assertAlmostEqual(handover_projection(line, Point(680, 1), 400, 645), 645)

    def test_does_not_jump_to_a_later_pass(self):
        line = LineString([(0, 0), (300, 0), (300, 2), (0, 2)])
        self.assertAlmostEqual(handover_projection(line, Point(80, 2), 80, 600), 80)
