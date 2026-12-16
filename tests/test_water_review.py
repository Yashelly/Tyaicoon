# SPDX-License-Identifier: GPL-3.0-or-later
"""Check the output a player can inspect, separately from raw map tag counts."""

import json
import shutil

from test_cli import CityCommands
from harness.context import ROOT
from harness.hydrography import check_water


class WaterReview(CityCommands):
    def test_both_formats_and_cached_requirements(self):
        project = self.root / "port"
        shutil.copytree(ROOT / "examples" / "harbor", project)
        config = project / "area.json"
        self.build(config, "--tiles")
        self.build(config, "--tiles")
        stages = json.loads((self.output / "harbor/stages.json").read_text())
        self.assertEqual(stages["runs"], 0)
        for name in ("harbor", "harbor-tiles"):
            command = ("water", self.output / name, "--expect-surface")
            report = json.loads(self.cli(*command, "harbour"))
            self.assertEqual(report["open_parts"]["surface"], {"harbour": 1})
            self.assertEqual(report["roles"], {"surface": 1, "route": 1, "pier": 2})
            scene = json.loads((self.output / name / "scene.json").read_text())
            self.assertEqual(scene["hydrography"]["scenarioDate"], "2026-06-21")
            self.assertTrue(any("harbor-ferry" in row.get("url", "") for row in scene["sources"]))
            self.assertIn("Missing open river", self.cli(*command, "river", success=False))
        area = json.loads(config.read_text())
        area["water_checks"][0]["at"] = [0, 0]
        config.write_text(json.dumps(area))
        self.assertIn("Missing open harbour surface at", self.build(config, success=False))

    def test_reviewed_track_rejects_land_and_rechecks_edits_after_cache_hit(self):
        project = self.root / "port"
        shutil.copytree(ROOT / "examples" / "harbor", project)
        config = project / "area.json"
        path = project / "water-service.json"
        profile = json.loads(path.read_text())
        self.build(config)
        # Both endpoints lie over water but the line between them crosses a quay.
        profile["track"] = [[-0.0004, -0.0008], [0.0002, -0.0008]]
        path.write_text(json.dumps(profile))
        self.assertIn("open water", self.build(config, success=False))
        profile["track"] = [[-0.0004, -0.001], [0.0002, -0.001]]
        profile["piers"][0]["at"] = [0, 0]
        path.write_text(json.dumps(profile))
        self.assertIn("water-pier-sound-shuttle-west", self.build(config, success=False))
        profile["piers"] = [profile["piers"][1]] * 2
        path.write_text(json.dumps(profile))
        self.assertIn("Duplicate pier", self.build(config, success=False))
        del profile["piers"]
        path.write_text(json.dumps(profile))
        self.build(config)
        scene = json.loads((self.output / "harbor/scene.json").read_text())
        routes = [f for f in scene["hydrography"]["features"] if f["properties"]["role"] == "route"]
        self.assertEqual(routes[0]["geometry"]["coordinates"], profile["track"])

    def test_dry_area(self):
        self.build("orchard")
        cmd = ("water", self.output / "orchard")
        self.assertEqual(json.loads(self.cli(*cmd))["roles"], {})
        self.assertIn("Missing open canal channel", self.cli(*cmd, "--expect-channel", "canal", success=False))

    def test_pond_island_buried_channel_and_missing_river(self):
        pond = dict(type="Polygon", coordinates=[
            [[0, 0], [3, 0], [3, 3], [0, 3], [0, 0]],
            [[1, 1], [1, 2], [2, 2], [2, 1], [1, 1]],
        ])
        stream = dict(type="LineString", coordinates=[[0, 0], [1, 1]])
        layer = dict(features=[
            dict(properties=dict(role="surface", waterType="pond"), geometry=pond),
            dict(properties=dict(role="channel", waterType="river", underground=True, flow="downstream"),
                 geometry=stream),
        ])
        check_water(layer, [dict(role="surface", type="pond", at=[0.5, 0.5])])
        for check in [
            dict(role="surface", type="river"),
            dict(role="channel", type="river"),
            dict(role="surface", type="pond", at=[1.5, 1.5]),
            dict(role="surface", type="pond", at=[1, 91]),
            dict(role="surface", type="pond", near=[1, 1]),
        ]:
            with self.subTest(check=check), self.assertRaises(ValueError):
                check_water(layer, [check])
