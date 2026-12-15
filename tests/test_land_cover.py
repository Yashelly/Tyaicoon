# SPDX-License-Identifier: GPL-3.0-or-later
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import patch

from shapely.geometry import LineString, Point, box, mapping, shape

from harness.context import BuildContext
from harness.land_cover import build_land_cover


class LandCoverTests(unittest.TestCase):
    def test_incomplete_relation_uses_receipted_fallback_or_reports_missing(self):
        bbox = (5.27, 53.68, 5.275, 53.685)
        relation = ET.fromstring(
            '<relation id="123"><member type="way" ref="9" role="outer"/>'
            '<tag k="type" v="multipolygon"/><tag k="leisure" v="park"/></relation>'
        )
        polygon = box(5.271, 53.681, 5.274, 53.684)
        with (
            tempfile.TemporaryDirectory() as folder,
            patch("harness.land_cover.area_document", return_value=({}, {}, {"123": relation})),
        ):
            context = BuildContext({"bbox": bbox}, Path(folder), True)
            context.required_cover_ids, context.cover_fallback_eligible_ids = set(), set()
            context.missing_cover_relations, context.used_cover_fallback = [], set()
            context.cover_fallback_relations = {"123": polygon}
            context.cover_fallback_source = {"kind": "country PBF relation geometry", "sha256": "abc"}
            cover, metrics = build_land_cover(context, {"features": []}, {"features": []})
            self.assertEqual(cover["features"][0]["properties"]["geometrySource"]["sha256"], "abc")
            self.assertNotIn("missingRelationIds", metrics)
            context.cover_fallback_relations = {}
            context.used_cover_fallback, context.missing_cover_relations = set(), []
            cover, metrics = build_land_cover(context, {"features": []}, {"features": []})
            self.assertEqual(cover["features"], [])
            self.assertEqual(metrics["missingRelationIds"], ["123"])

    def test_overlap_holes_reservations_and_area_budget(self):
        bbox = (5.27, 53.68, 5.275, 53.685)
        nodes, ways = {}, {}

        def rectangle(key, bounds, tags):
            way = ET.Element("way", id=str(key), timestamp="2026-01-01T10:00:00Z")
            for index, coord in enumerate(box(*bounds).exterior.coords):
                ref = f"{key}-{index % 4}"
                nodes[ref] = coord
                ET.SubElement(way, "nd", ref=ref)
            for k, v in tags.items():
                ET.SubElement(way, "tag", k=k, v=v)
            ways[str(key)] = way

        grass = (5.2705, 53.6805, 5.2745, 53.6845)
        rectangle(1, grass, {"landcover": "grass"})
        rectangle(2, (5.2711, 53.6811, 5.2715, 53.6815), {})
        rectangle(3, (5.272, 53.682, 5.2724, 53.6824), {"surface": "gravel"})
        rectangle(4, bbox, {"leisure": "park"})
        rectangle(5, bbox, {"amenity": "parking", "parking": "underground", "surface": "asphalt"})
        rectangle(6, bbox, {"highway": "residential", "junction": "roundabout", "surface": "asphalt"})
        relation = ET.fromstring(
            '<relation id="9"><member type="way" ref="1" role="outer"/>'
            '<member type="way" ref="2" role="inner"/><tag k="type" v="multipolygon"/>'
            '<tag k="landcover" v="grass"/></relation>'
        )
        footprint = box(5.273, 53.683, 5.2734, 53.6834)
        path = LineString([(5.27, 53.6837), (5.275, 53.6837)])
        buildings = {"features": [{"geometry": mapping(footprint)}]}
        geography = {"features": [{"geometry": mapping(path), "properties": {"kind": "path", "width": 2}}]}
        with (
            tempfile.TemporaryDirectory() as folder,
            patch("harness.land_cover.area_document", return_value=(nodes, ways, {"9": relation})),
        ):
            cover, metrics = build_land_cover(
                BuildContext({"bbox": bbox}, Path(folder)), buildings, geography
            )
        features = {f["properties"]["cover"]: shape(f["geometry"]) for f in cover["features"]}
        self.assertEqual(len(cover["features"]), 3)
        self.assertTrue(features["lawn"].covers(Point(5.271, 53.681)))
        self.assertFalse(features["lawn"].covers(Point(5.2713, 53.6813)))
        self.assertFalse(features["lawn"].covers(Point(5.2725, 53.6837)))
        self.assertFalse(features["lawn"].covers(footprint.centroid))
        self.assertTrue(features["gravel"].covers(Point(5.2722, 53.6822)))
        self.assertLess(features["gravel"].intersection(features["lawn"]).area, 1e-14)
        self.assertTrue(features["meadow"].covers(Point(5.2713, 53.6813)))
        self.assertEqual(
            next(f for f in cover["features"] if f["properties"]["cover"] == "meadow")["properties"][
                "materialStatus"
            ],
            "Estimated",
        )
        self.assertAlmostEqual(metrics["unknownAreaM2"], 0, delta=0.2)
        self.assertAlmostEqual(
            metrics["areaM2"],
            sum(metrics[k] for k in ("mappedCoverAreaM2", "occupiedAreaM2", "unknownAreaM2")),
            delta=0.2,
        )
