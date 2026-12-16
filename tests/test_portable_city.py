# SPDX-License-Identifier: GPL-3.0-or-later
"""Only fictional profiles and local data. Run with requirements-city.txt."""

import json
import shutil
import unittest
from importlib.util import find_spec

import numpy as np
from test_cli import CityCommands

from harness.context import ROOT


class PortableCity(CityCommands):
    def profile(self, name="orchard", **updates):
        source = ROOT / "examples" / name
        project = self.root / name
        shutil.copytree(source, project)
        profile = project / "area.json"
        doc = json.loads(profile.read_text())
        profile.write_text(json.dumps(doc | updates))
        return profile

    def test_story_facts_and_traffic_survive_packaging(self):
        self.build("harbor", "--tiles")
        tiles = self.output / "harbor-tiles"
        manifest = json.loads((tiles / "scene.json").read_text())
        self.assertIn("roadTraffic", manifest)
        self.assertTrue(manifest["roadTraffic"]["models"])
        self.assertTrue(manifest["trafficNetwork"]["file"])
        self.assertEqual(manifest["facts"]["file"], "facts/manifest.json")
        (tiles / "facts/private.json").write_text("private")
        site = self.root / "site"
        self.cli("package", tiles, "--out", site)
        packaged = site / "generated" / tiles.name
        self.cli("verify", packaged)
        self.assertFalse((packaged / "facts/private.json").exists())
        (packaged / "facts/sources.json").write_text("{}")
        self.assertIn("Checksum mismatch", self.cli("verify", packaged, success=False))

    def test_activity_and_missing_story_target(self):
        profile = self.profile(activity=True, facts=True)
        self.build(profile, "--tiles")
        scene = json.loads((self.output / "orchard/scene.json").read_text())
        self.assertEqual(scene["metrics"]["building_activity"]["total"], 7)
        data = json.loads(profile.read_text())
        profile.write_text(json.dumps(data | {"stories_file": "missing.json"}))
        (profile.parent / "missing.json").write_text('{"unknown":{}}')
        self.assertIn("Unmatched story", self.build(profile, "--tiles", success=False))

    @unittest.skipUnless(find_spec("osmium"), "requires requirements-city.txt")
    def test_survey_filters_fountains_and_links_buildings(self):
        profile = self.profile()
        path = profile.parent / "district.osm"
        path.write_text(
            path.read_text().replace(
                "</osm>",
                """
        <node id="800" lon="-2" lat="39"><tag k="amenity" v="fountain"/></node>
        <node id="801" lon="-2" lat="39"><tag k="amenity" v="fountain"/><tag k="access" v="private"/></node>
        <node id="802" lon="-2" lat="39"><tag k="amenity" v="fuel"/><tag k="brand" v="Example Oil"/></node>
        <node id="803" lon="-2" lat="39"><tag k="historic" v="monument"/><tag k="name" v="Sun Stone"/></node>
        </osm>""",
            )
        )
        out = self.root / "survey"
        self.cli("survey", profile, "--out", out)
        fountains = json.loads((out / "fountains.json").read_text())
        self.assertEqual(len(fountains["fountains"]), 1)
        self.assertEqual(json.loads((out / "fuel.json").read_text())["networks"], {"Example Oil": 1})
        self.assertEqual(len(json.loads((out / "education.json").read_text())["buildings"]), 1)
        results = self.cli("municipal", "discover", "survey", "Sun Stone", "--builds", self.root)
        self.assertEqual(json.loads(results)[0]["id"], "node/803")
        data = json.loads(profile.read_text())
        profile.write_text(json.dumps(data | dict(fountains_file=str(out / "fountains.json"))))
        self.build(profile, "--tiles")
        scene = json.loads((self.output / "orchard-tiles/scene.json").read_text())
        self.assertEqual(len(scene["fountains"]["features"]), 1)

    @unittest.skipUnless(find_spec("laspy"), "requires requirements-city.txt")
    def test_laz_to_terrain_and_roofs(self):
        import laspy
        from pyproj import CRS
        from shapely.geometry import shape

        profile = self.profile()
        self.build(profile)
        scene = json.loads((self.output / "orchard/scene.json").read_text())
        feature = scene["buildings"]["features"][0]
        centre = shape(feature["geometry"]).representative_point()
        w, s, e, n = scene["bbox"]
        level = laspy.LasHeader(point_format=3, version="1.2")
        level.scales = [1e-8, 1e-8, 0.01]
        level.offsets = [-2, 39, 0]
        level.add_crs(CRS.from_epsg(4326))
        cloud = laspy.LasData(level)
        x, y = np.meshgrid(np.linspace(w, e, 25), np.linspace(s, n, 25))
        count = x.size
        cloud.x = np.r_[x.ravel(), np.repeat(centre.x, 4)]
        cloud.y = np.r_[y.ravel(), np.repeat(centre.y, 4)]
        cloud.z = np.r_[np.full(count, 70), np.full(4, 82)]
        cloud.classification = np.r_[np.full(count, 2), np.full(4, 6)].astype("uint8")
        cloud.write(profile.parent / "cloud.laz")
        data = json.loads(profile.read_text())
        data["lidar"] = dict(
            files=["cloud.laz"],
            source=dict(data["source"], url="urn:test:laser"),
            datum="Local",
            z_unit="m",
            cell_m=6,
            max_gap_m=15,
        )
        profile.write_text(json.dumps(data))
        out = self.root / "processed"
        self.cli("lidar", profile, "--out", out)
        report = json.loads((out / "coverage.json").read_text())
        self.assertEqual(report["estimates"][feature["id"]]["height_m"], 12)
        self.build(out / "area.json", "--tiles", "--preview")
        built = json.loads((self.output / "orchard/scene.json").read_text())
        self.assertEqual(set(built["terrain"]["elevations"]), {70})
        self.assertEqual(built["buildings"]["features"][0]["properties"]["height_m"], 12)
        data["lidar"]["surface_crs"] = "EPSG:32630"
        data["terrain_detail_normal"] = dict(bbox=scene["bbox"], width=32, height=32, fade_m=10)
        profile.write_text(json.dumps(data))
        detailed = self.root / "surface"
        self.cli("lidar", profile, "--out", detailed)
        self.build(detailed / "area.json", "--tiles", "--preview")
        district = json.loads((self.output / "orchard/scene.json").read_text())
        self.assertEqual(set(district["terrain"]["elevations"]), {70})
        self.assertEqual(district["terrain_detail_height"]["origin_m"], 70)
        bundle = self.output / "orchard-tiles"
        manifest = json.loads((bundle / "scene.json").read_text())
        leaves = [json.loads((bundle / t["file"]).read_text()) for t in manifest["tiles"]]
        self.assertTrue(any("terrain_detail_normal" in leaf and "terrain_detail_height" in leaf
                            for leaf in leaves))
        self.cli("verify", bundle, "--against", self.output / "orchard")
        data["lidar"].update(cell_m=1, max_gap_m=2)
        profile.write_text(json.dumps(data))
        self.assertIn("max_gap_m", self.cli("lidar", profile, "--out", self.root / "holes", success=False))
        data["lidar"].update(cell_m=6, max_gap_m=15)
        data["lidar"]["crs"] = "EPSG:3857"
        profile.write_text(json.dumps(data))
        self.assertIn(
            "CRS conflicts", self.cli("lidar", profile, "--out", self.root / "conflict", success=False)
        )
