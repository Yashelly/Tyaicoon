# SPDX-License-Identifier: GPL-3.0-or-later
"""Test the handoff from massing to trip demand and from a footprint to a gabled roof."""

import hashlib
import json
import shutil
import unittest
from importlib.util import find_spec

from shapely.geometry import Polygon
from test_cli import CityCommands

from harness.activity_grid import grid
from harness.city_massing_encode import FORMAT_VERSION, Chunk
from harness.context import ROOT, write_json
from harness.far_traffic import _trip_ends
from harness.landmark_generic import massing_proxy


class CityExtras(CityCommands):
    def test_municipal_usage_matches_the_launcher(self):
        help_text = self.cli("municipal", "camera-path", "--help")
        self.assertIn("./city municipal camera-path", help_text)
        self.assertNotIn("municipal municipal", help_text)

    def source_grid(self):
        chunk = Chunk(-1, 0, 1000)
        for x, use in [(-800, 1), (-100, 2), (-600, 0)]:
            ring = [(x, 20), (x + 10, 20), (x + 10, 28), (x, 28)]
            chunk.add(
                [ring],
                [(a, b, 0) for a, b in ring],
                [],
                roof_class=0,
                importance=0,
                flags=0,
                base_dm=0,
                roof_rgb=(0, 0, 0),
                wall_rgb=(0, 0, 0),
                eave=6.4,
                use=use,
            )
        data, _, _ = chunk.encode("m1")
        (self.root / "test.bin").write_bytes(data)
        entry = dict(file="test.bin", sha256=hashlib.sha256(data).hexdigest())
        index = dict(
            kind="city-massing",
            version=FORMAT_VERSION,
            origin=[0, 0],
            chunk_size_m=1000,
            chunks=[dict(column=-1, row=0, m1=entry)],
        )
        path = self.root / "massing-test.json"
        write_json(path, index)
        write_json(
            self.root / "massing.json",
            dict(file=path.name, sha256=hashlib.sha256(path.read_bytes()).hexdigest()),
        )
        return grid(self.root)

    def test_activity_grid(self):
        activity = self.source_grid()
        self.assertEqual(activity["cells"], [[-2, 0, 160, 0], [-1, 0, 0, 160]])
        self.assertEqual(activity["totals_m2"]["unknown"], 160)
        self.assertEqual(activity["buildings"], 3)
        with self.assertRaisesRegex(ValueError, "positive"):
            grid(self.root, 0)
        (self.root / "test.bin").write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "hash mismatch"):
            grid(self.root)

    @unittest.skipUnless(find_spec("scipy"), "Install requirements-city.txt for trip assignment")
    def test_demand(self):
        activity = self.source_grid()
        net = dict(
            origin=[0, 0],
            node_index={1: 0, 2: 1},
            coords={1: (-750, 20), 2: (-50, 20)},
            links=[dict(a=1, b=2, length=700, kind="residential", demand=1)],
            by_segment={1: [0]},
        )
        config = dict(classes={"residential": dict(tripEnds=1)}, trips=dict(externalShare=0))
        weights = _trip_ends(net, config, activity)
        self.assertEqual(list(weights["home"]), [160, 0])
        self.assertEqual(list(weights["work"]), [0, 160])
        net["origin"] = [5, 2]
        with self.assertRaisesRegex(ValueError, "same origin"):
            _trip_ends(net, config, activity)

    def test_hall(self):
        project = self.root / "district"
        shutil.copytree(ROOT / "examples/orchard", project)
        profile = project / "area.json"
        area = json.loads(profile.read_text())
        spec = dict(
            target="building-osm-way-109",
            recipe="gabled_hall",
            evidence="Synthetic",
            sources=[area["source"]],
            params=dict(eave_m=7, peak_m=10, wall="#ddc59b", roof="#93583c"),
        )
        write_json(profile, area | dict(architecture_file="hall.json"))
        write_json(project / "hall.json", [spec])
        self.build(profile, "--tiles")
        self.cli("verify", self.output / "orchard-tiles", "--against", self.output / "orchard")
        scene = json.loads((self.output / "orchard/scene.json").read_text())
        parts = scene["architecture"][0]["parts"]
        self.assertEqual(len(parts), 6)
        self.assertEqual(max(v[1] for part in parts for v in part["vertices"]), 10)
        outline = Polygon([(0, 0), (10, 10), (15, 5), (5, -5)])
        (proxy,) = massing_proxy(spec, outline, None)
        self.assertEqual((proxy["roof"], proxy["height"]), ("gabled", 10))
        spec["params"]["peak_m"] = 6
        with self.assertRaisesRegex(ValueError, "ridge"):
            massing_proxy(spec, outline, None)
