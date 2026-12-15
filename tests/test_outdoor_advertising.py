# SPDX-License-Identifier: GPL-3.0-or-later
import json
import tempfile
import unittest
from pathlib import Path

from shapely.geometry import Point, box

from harness.outdoor_advertising import PlacementGeometry, advertising_data, survey_features


class AdvertisingTest(unittest.TestCase):
    def test_city_fills_missing_shelter_art_without_replacing_district_choices(self):
        from harness.outdoor_advertising import assign_shelter_creatives

        panels = [dict(code="A"), dict(code="B", creativeId="district-choice")]
        cached = [dict(properties=dict(adPanels=panels))]
        self.assertEqual(assign_shelter_creatives(cached, {}, missing_only=True), 0)
        catalog = {"panel": ["poster"]}
        self.assertEqual(assign_shelter_creatives(cached, catalog, missing_only=True), 1)
        self.assertEqual(panels[0], dict(code="A", creativeId="poster", creative_evidence="Synthetic"))
        self.assertEqual(panels[1]["creativeId"], "district-choice")
        self.assertEqual(assign_shelter_creatives(cached, catalog, missing_only=True), 0)

    def test_billboard_face_intersecting_building_is_retained_for_review(self):
        bbox = (-0.01, -0.01, 0.01, 0.01)
        structure = {"id": "test-façade", "geometry": box(0.00002, -0.001, 0.001, 0.001).__geo_interface__}
        geometry = PlacementGeometry(bbox, [], [structure])
        survey = {
            "url": "https://example.test/27",
            "survey_year": 2018,
            "types": {"1100": {"kind": "billboard", "width": 10, "height": 4, "base": 3}},
        }
        attributes = dict(
            OBJECTID=1,
            ID="test",
            HLINK=None,
            ADRESAS=None,
            GRUPE=1000,
            TIPAS=1100,
            PASTABA=None,
            PLOKST_PL=None,
            PLOKST_SK=2,
            FORMATAS=None,
            APSVIETIM=1,
            IR_AUKSTIS=7,
            PIL_PLOTIS=None,
            ATR_SK=2,
        )
        rows = [dict(geometry=dict(x=0, y=0), attributes=attributes)]
        (feature,) = survey_features(rows, survey, box(*bbox), geometry)
        props = feature["properties"]
        self.assertFalse(props["renderable"])
        self.assertEqual(props["structure_conflict"], "test-façade")
        self.assertEqual(props["total_height_evidence"], "Observed")
        self.assertEqual(props["lighting"], "external")

    def test_detailed_scene_surface_road_sets_panel_facing(self):
        road = {
            "id": "test-road",
            "geometry": {"type": "LineString", "coordinates": [(0, -0.01), (0, 0.01)]},
            "properties": {"kind": "road", "highway": "secondary", "tunnel": False},
        }
        geometry = PlacementGeometry((-0.01, -0.01, 0.01, 0.01), [road], [])
        self.assertEqual(geometry.facing(Point(geometry.project((0.0001, 0)))), (270, "Estimated"))

    def test_osm_only_config_in_another_city(self):
        class Context:
            config = {"outdoor_advertising_file": "advertising.json"}
            bbox = (11.57, 48.13, 11.59, 48.15)

            def reference(self, name):
                return Path(folder) / name

            def fetch(self, key, url):
                return Path(folder) / key

        with tempfile.TemporaryDirectory() as folder:
            context = Context()
            context.reference("advertising.json").write_text(
                json.dumps(
                    {
                        "osm": {
                            "key": "city.osm",
                            "url": "https://example.test/munich.osm",
                            "terms": "ODbL 1.0, © OpenStreetMap contributors",
                        },
                    }
                )
            )
            context.reference("city.osm").write_text("""<?xml version="1.0"?>
<osm version="0.6">
  <node id="14" lat="48.14" lon="11.58">
    <tag k="advertising" v="column"/><tag k="lit" v="no"/>
  </node>
  <node id="15" lat="48.16" lon="11.58"><tag k="advertising" v="column"/></node>
  <node id="16" lat="48.14" lon="11.581">
    <tag k="advertising" v="banner"/><tag k="support" v="wall"/>
  </node>
</osm>
""")
            layer, sources = advertising_data(context, [])
        column, banner = layer["features"]
        self.assertEqual(column["id"], "ad-osm-node-14")
        self.assertTrue(column["properties"]["renderable"])
        self.assertEqual(column["properties"]["lighting"], "none")
        self.assertFalse(banner["properties"]["renderable"])
        self.assertEqual(banner["properties"]["mount"], "building")
        self.assertEqual(sources[0]["name"], "OpenStreetMap advertising")
