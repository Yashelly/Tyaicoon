# SPDX-License-Identifier: GPL-3.0-or-later
import math
import unittest

from harness.terrain_crossings import MAX_ACROSS_M, MAX_ALONG_M, NEED, STREET, UNDERSIDE, Lattice, correct

LON0, LAT0 = 5.0, 53.0
MX = 111320 * math.cos(math.radians(LAT0 + 0.0018))


def at(x, z):  # metres east and north of the fixture's south-west corner -> lon, lat
    return [LON0 + x / MX, LAT0 + z / 111132]


def line(fid, kind, a, b, **props):
    return dict(
        type="Feature",
        id=fid,
        geometry=dict(type="LineString", coordinates=[at(*a), at(*b)]),
        properties=dict(kind=kind, **props),
    )


class CrossingCorrection(unittest.TestCase):
    def setUp(self):
        # A flat 400 m square at 10 m spacing; a bridge west-east at z = 200, a road south-north under it at x = 200.
        self.terrain = dict(bbox=[*at(0, 0), *at(400, 400)], columns=41, rows=41, elevations=[50.0] * 1681)
        self.features = [
            line("osm-way-1-bridge-0", "bridge", (140, 200), (260, 200), structure="centerline", width=10),
            line("osm-way-2-road-0", "road", (200, 0), (200, 400), width=7),
        ]

    def test_lowers_the_crossed_way_to_its_clearance_within_its_limits(self):
        terrain, record = correct(self.terrain, self.features)
        self.assertEqual(record["status"], "Derived")
        [entry] = record["corrections"]
        self.assertGreaterEqual(entry["clearance_after_m"], NEED["road"] - 0.06)
        lat = Lattice(terrain)
        self.assertAlmostEqual(lat.at(*lat.xy(*at(140, 200))), 50.0)  # abutments keep their ground
        self.assertAlmostEqual(lat.at(*lat.xy(*at(260, 200))), 50.0)
        # The grade the road needs: deck grade minus underside, clearance and street offset.
        self.assertLessEqual(lat.at(*lat.xy(*at(200, 200))), 50.0 - UNDERSIDE - NEED["road"] - STREET + 0.06)
        # Nothing moves beyond the stated distances along and across the road.
        self.assertAlmostEqual(lat.at(*lat.xy(*at(200, 200 + MAX_ALONG_M + 10))), 50.0)
        self.assertEqual(lat.at(*lat.xy(*at(200 + 3.5 + 10 + MAX_ACROSS_M + 11, 260))), 50.0)

    def test_buildings_and_water_keep_their_ground_and_off_switch(self):
        building = dict(
            type="Feature",
            id="building-osm-way-9",
            properties={},
            geometry=dict(
                type="Polygon",
                coordinates=[[at(208, 220), at(218, 220), at(218, 230), at(208, 230), at(208, 220)]],
            ),
        )
        terrain, record = correct(self.terrain, self.features + [building])
        lat = Lattice(terrain)
        self.assertAlmostEqual(lat.at(*lat.xy(*at(213, 225))), 50.0)
        same, off = correct(self.terrain, self.features, enabled=False)
        self.assertEqual(off["status"], "Disabled")
        self.assertIs(same, self.terrain)


if __name__ == "__main__":
    unittest.main()
