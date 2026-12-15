# SPDX-License-Identifier: GPL-3.0-or-later
import json
import tempfile
import unittest
from pathlib import Path

from shapely.geometry import LineString, box

from harness.context import digest
from harness.street_coverage import city_areas, measure, read_build, road_attributes, street_class, summarize


class StreetCoverageTest(unittest.TestCase):
    def test_overlap_counts_once_and_unbuilt_area_has_a_baseline(self):
        districts = [box(0, -5, 50, 5), box(50, -5, 100, 5)]
        ways = [
            (10, "road", LineString([(0, 0), (100, 0)])),
            (11, "road", LineString([(0, 0), (100, 0)])),
            (12, "path", LineString([(0, 1), (100, 1)])),
        ]
        first = box(0, -5, 40, 5)
        second = box(30, -5, 60, 5)
        pending = box(80, -5, 100, 5)
        city, districts, areas = measure(
            ways,
            districts,
            [
                (first, {(10, "road", "scene_matched"): [first], (10, "road", "mapped_width"): [first]}),
                (second, {(10, "road", "scene_matched"): [second]}),
                (pending, {}),
            ],
        )
        self.assertEqual(city["road"]["baseline_km"], 0.2)
        self.assertEqual(city["road"]["scene_matched_km"], 0.06)
        self.assertEqual(city["road"]["mapped_width_km"], 0.04)
        self.assertEqual(city["road"]["remaining_km"], 0.14)
        self.assertEqual(city["road"]["matched_pct"], 30)
        self.assertEqual(city["path"]["scene_matched_km"], 0)
        self.assertEqual(summarize(districts[1])["road"]["scene_matched_km"], 0.01)
        self.assertEqual(summarize(areas[2])["road"]["baseline_km"], 0.04)
        self.assertEqual(summarize(areas[2])["road"]["scene_matched_km"], 0)

    def test_fallback_width_does_not_count_as_mapped_width(self):
        attributes = road_attributes({"lanes": 2, "surface": "asphalt", "width": 6, "widthStatus": "derived"})
        self.assertEqual(
            attributes,
            {"mapped_width": False, "width_with_method": True, "mapped_lanes": True, "mapped_surface": True},
        )
        self.assertEqual(street_class("primary"), "road")
        self.assertEqual(street_class("steps"), "path")
        self.assertIsNone(street_class("construction"))

    def test_bundle_requires_matching_checksum_and_bounds(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = {
                "id": "test",
                "title": "Test",
                "bbox": [0, 0, 1, 1],
                "road_views": [{"id": "block"}, {"id": "pending"}],
            }

            def project(x, y):
                return x, y

            record, _, _ = read_build(config, root, project)
            self.assertEqual(record["build_status"], "unbuilt")
            self.assertEqual(record["missing_street_view_ids"], ["block", "pending"])

            area = root / "test"
            area.mkdir()
            scene = area / "scene.json"
            scene.write_text(
                json.dumps(
                    {"bbox": config["bbox"], "geography": {"features": []}, "road_views": [{"id": "block"}]}
                )
            )
            manifest = area / "sources.json"
            manifest.write_text(
                json.dumps({"area": "test", "bbox": config["bbox"], "scene_sha256": digest(scene)})
            )
            record, _, _ = read_build(config, root, project)
            self.assertEqual(record["build_status"], "verified_bundle")
            self.assertEqual(record["street_view_ids"], ["block"])
            self.assertEqual(record["missing_street_view_ids"], ["pending"])
            scene.write_text(scene.read_text() + "\n")
            with self.assertRaisesRegex(ValueError, "disagree"):
                read_build(config, root, project)

    def test_discovers_unbuilt_areas_inside_city_without_importing_catalogs(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, config in {
                "inside": {"id": "inside", "title": "Inside", "bbox": [0, 0, 1, 1]},
                "outside": {"id": "outside", "title": "Outside", "bbox": [2, 2, 3, 3]},
                "catalog": [{"id": "catalog-item"}],
            }.items():
                (root / f"{name}.json").write_text(json.dumps(config))
            configs = list(city_areas(root, box(-1, -1, 1, 1)))
            self.assertEqual([config["id"] for config in configs], ["inside"])
