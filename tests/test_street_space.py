# SPDX-License-Identifier: GPL-3.0-or-later
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from shapely.geometry import shape

from harness.geography_osm import build_vectors
from harness.street_space import StreetIndex, street_properties


class StreetSpaceTests(unittest.TestCase):
    def test_railway_platform_deck_keeps_the_mapped_alignment(self):
        xml = """<osm><node id="1" lat="53.630" lon="5.125"/>
        <node id="2" lat="53.630" lon="5.126"/>
        <way id="10"><nd ref="1"/><nd ref="2"/><tag k="railway" v="platform"/>
        <tag k="public_transport" v="platform"/></way></osm>"""
        deck = {"width_m": 2.4, "name": "North Platform", "evidence": "Estimated width"}
        with TemporaryDirectory() as temp:
            path = Path(temp) / "area.osm"
            path.write_text(xml)
            context = SimpleNamespace(
                bbox=(5.12, 53.62, 5.13, 53.64),
                config={"platform_decks": {"10": deck}},
                fetch=lambda key, url: path,
            )
            features, _ = build_vectors(context)
        geometry = {f["id"]: shape(f["geometry"]) for f in features["features"]}
        line = geometry["osm-way-10-platform-0"]
        face = geometry["osm-way-10-platform-deck-0"]
        self.assertEqual(line.geom_type, "LineString")
        self.assertTrue(face.contains(line.centroid))
        self.assertAlmostEqual((face.bounds[3] - face.bounds[1]) * 111200, 2.4, places=4)

    def test_numeric_width_and_transit_in_way_order(self):
        tags = {
            "highway": "primary",
            "lanes": "4",
            "width": "13 m",
            "psv:lanes:backward": "yes|designated",
            "bus:lanes:forward": "yes|designated",
        }
        props = street_properties(tags)
        self.assertEqual((props["width"], props["widthStatus"]), (13, "observed"))
        self.assertEqual(props["transitLanes"], [0, 3])
        self.assertEqual(props["transitLanesFromCount"], [])
        self.assertEqual(street_properties({"highway": "steps"})["widthStatus"], "estimated")
        self.assertEqual(street_properties({"highway": "primary", "lanes": "4"})["widthStatus"], "derived")

    def test_counted_bus_lanes_take_the_kerb_lanes_of_their_direction(self):
        both = street_properties(
            {"highway": "primary", "lanes": "4", "lanes:psv:forward": "1", "lanes:psv:backward": "1"}
        )
        self.assertEqual((both["transitLanes"], both["transitLanesFromCount"]), ([0, 3], [0, 3]))
        self.assertEqual(
            street_properties({"highway": "primary", "lanes": "5", "lanes:bus:forward": "1"})["transitLanes"],
            [4],
        )
        self.assertEqual(
            street_properties({"highway": "secondary", "lanes": "2", "oneway": "yes", "lanes:bus": "1"})[
                "transitLanes"
            ],
            [1],
        )
        self.assertEqual(
            street_properties({"highway": "secondary", "lanes": "2", "oneway": "-1", "lanes:bus": "1"})[
                "transitLanes"
            ],
            [0],
        )
        # No direction on a two-way way, every lane, or no lane count: nothing is assumed.
        for tags in (
            {"lanes": "4", "lanes:bus": "1"},
            {"lanes": "2", "oneway": "yes", "lanes:bus": "2"},
            {"lanes:bus:forward": "1"},
        ):
            self.assertEqual(street_properties({"highway": "primary", **tags})["transitLanes"], [])
        # A lane array and a count for the same lane: the array is the evidence.
        mapped = street_properties(
            {
                "highway": "primary",
                "lanes": "2",
                "oneway": "yes",
                "bus:lanes": "none|designated",
                "lanes:bus": "1",
            }
        )
        self.assertEqual((mapped["transitLanes"], mapped["transitLanesFromCount"]), ([1], []))
        # is a contraflow lane, not a lane of the cars' direction.
        pylimo = street_properties(
            {
                "highway": "primary",
                "lanes": "2",
                "vehicle:backward": "no",
                "bus:backward": "designated",
                "lanes:bus:backward": "1",
            }
        )
        self.assertEqual(
            (pylimo["motorDirections"], pylimo["transitLanes"], pylimo["contraflowBusLanes"]),
            ([True, False], [], 1),
        )

    def test_traffic_role_and_access_tags_survive_in_raw_road_properties(self):
        props = street_properties(
            {
                "highway": "service",
                "access": "destination",
                "motor_vehicle": "private",
                "motorcar:forward": "no",
            }
        )
        self.assertEqual(props["trafficRole"], "restricted-access")
        self.assertEqual(props["access"], "destination")
        self.assertEqual(props["motor_vehicle"], "private")
        self.assertEqual(props["motorcar:forward"], "no")
        self.assertEqual(street_properties({"highway": "residential"})["trafficRole"], "local-through")
        self.assertEqual(street_properties({"highway": "service"})["trafficRole"], "local-access")

    def test_allowed_directional_motorcar_override_keeps_renderer_role(self):
        props = street_properties({"highway": "residential", "access": "no", "motorcar:forward": "yes"})
        self.assertEqual(props["motorDirections"], [True, False])
        self.assertEqual(props["trafficRole"], "local-through")

    def test_parallel_side_and_grade(self):
        index = StreetIndex((0, 0, 0.001, 0.001))
        road = [(0, 0), (0.001, 0)]
        north = [(0, 0.00004), (0.001, 0.00004)]
        south = [(0, -0.00004), (0.001, -0.00004)]
        tags = {"highway": "residential", "sidewalk": "both", "cycleway": "lane"}
        path = {"highway": "footway", "footway": "sidewalk"}
        index.add_path(north, path, "7")
        index.add_path(south, {**path, "layer": "1"}, "8")
        index.add_path([(0.0005, -0.001), (0.0005, 0.001)], path, "9")
        props = street_properties(tags)
        index.match(road, tags, props)
        self.assertEqual(props["sidewalk"], {"left": "separate", "right": "yes"})
        self.assertEqual(props["mappedSidePaths"], {"sidewalk": {"left": ["osm-way-7"]}})
        self.assertEqual(props["cycleway"], {"left": "lane", "right": "lane"})

    def test_bicycle_space_in_estimated_and_tagged_widths(self):
        road = {"highway": "secondary", "lanes": "2", "cycleway": "lane"}
        self.assertEqual(street_properties(road)["width"], 9.3)
        self.assertEqual(street_properties({**road, "width": "8"})["width"], 8)
        self.assertEqual(street_properties({**road, "oneway": "yes"})["width"], 7.85)
        path = {"highway": "path", "bicycle": "designated", "foot": "designated", "segregated": "yes"}
        self.assertEqual(street_properties(path)["width"], 4.5)

    def test_extract_clipped_features_and_topological_crossing(self):
        xml = """<osm>
          <node id="1" lat="0.5" lon="-1"/>
          <node id="2" lat="0.5" lon="0.5" timestamp="2025-01-01T12:00:00Z"><tag k="highway" v="crossing"/></node>
          <node id="3" lat="0.5" lon="2"/>
          <node id="4" lat="0.6" lon="0.5"><tag k="natural" v="tree"/></node>
          <node id="5" lat="2" lon="2"><tag k="natural" v="tree"/></node>
          <node id="6" lat="0.4" lon="0.5"><tag k="highway" v="bus_stop"/></node>
          <way id="10"><nd ref="1"/><nd ref="2"/><nd ref="3"/><tag k="highway" v="primary"/>
            <tag k="lanes" v="3"/><tag k="surface" v="asphalt"/></way>
        </osm>"""
        with TemporaryDirectory() as temp:
            path = Path(temp) / "area.osm"
            path.write_text(xml)
            context = SimpleNamespace(bbox=(0, 0, 1, 1), config={}, fetch=lambda key, url: path)
            collection, metrics = build_vectors(context)
        self.assertEqual(metrics["vectorCounts"], {"road": 1, "tree": 1, "platform": 1, "crossing": 1})
        features = {f["id"]: f for f in collection["features"]}
        props = features["osm-node-2-crossing-0"]["properties"]
        self.assertEqual((props["roadId"], props["roadWidth"], props["roadBearing"]), ("osm-way-10", 9.6, 90))
        self.assertEqual(props["sourceTimestamp"], "2025-01-01T12:00:00Z")
        road = features["osm-way-10-road-0"]
        self.assertEqual(road["geometry"]["coordinates"][0], (0, 0.5))
        self.assertEqual(road["geometry"]["coordinates"][-1], (1, 0.5))
