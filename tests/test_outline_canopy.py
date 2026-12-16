# SPDX-License-Identifier: GPL-3.0-or-later
import unittest

from shapely.geometry import Point, Polygon

from harness.fuel_stations import forecourt


class FuelOutline(unittest.TestCase):
    def test_irregular_site_and_ordinary_cover(self):
        shape = Polygon([(-24,-15), (24,-15), (24,-5), (-8,-5), (-8,15), (-24,15)])
        profile = dict(networks={}, neutral=dict(fascia="#ababab", stripe="#ff0000", cap="#ffffff"))
        row = dict(osm="way/1", name="Port", network="Demo", address="", origin=[0,0],
                   length=48, width=30, yaw=0, placement="fuel-building",
                   outline=[[x/111320,-z/111132] for x,z in shape.exterior.coords])
        ordinary = forecourt(row, profile, "synthetic")
        profile["outline_canopies"] = True
        result = forecourt(row, profile, "synthetic")
        self.assertEqual(result["fuel_station"]["canopy"], "mapped-outline")
        meshes = [part for part in result["parts"] if part["kind"] == "mesh"]
        self.assertTrue(meshes)
        for mesh in meshes:
            for x,y,z in mesh["vertices"]:
                self.assertTrue(shape.buffer(.01).covers(Point(x,z)))
        rectangle = [[x/111320,-z/111132] for x,z in shape.envelope.exterior.coords]
        self.assertEqual(ordinary, forecourt(dict(row, outline=rectangle), profile, "synthetic"))
        with self.assertRaisesRegex(ValueError, "Invalid canopy"):
            forecourt(dict(row, outline=[[0,0]]*4), profile, "synthetic")
