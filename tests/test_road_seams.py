# SPDX-License-Identifier: GPL-3.0-or-later
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from xml.etree import ElementTree as ET

from shapely.geometry import shape

from harness.geography_osm import build_vectors


class RoadSeamsTest(unittest.TestCase):
    def test_only_selected_street_is_whole(self):
        points = {"1": (0.001, 0.001), "2": (0.003, 0.001)}
        ways = {
            k: ET.fromstring(f'<way id="{k}"><nd ref="1"/><nd ref="2"/><tag k="highway" v="service"/></way>')
            for k in ("12", "13")
        }
        ctx = SimpleNamespace(bbox=[0.002, 0, 0.004, 0.002], config={"atlas_join": {"whole_road_ways": ["12"]}})
        nodes = {k: (ET.Element("node", id=k), {}) for k in points}
        with patch("harness.geography_osm.area_document", return_value=(points, ways, {}, nodes)):
            result, _ = build_vectors(ctx)
        lines = {v["id"]: shape(v["geometry"]) for v in result["features"]}
        self.assertAlmostEqual(lines["osm-way-12-road-0"].bounds[0], 0.001)
        self.assertAlmostEqual(lines["osm-way-13-road-0"].bounds[0], 0.002)
