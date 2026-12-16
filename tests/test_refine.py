# SPDX-License-Identifier: GPL-3.0-or-later
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from harness import scene_tiles as tiles
from harness.atlas_io import read_detail
from harness.context import write_json
from harness.visible_city import assemble, read
from test_scene_tiles import ORIGIN, synthetic


class ReviewedAtlas(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.base = self.root / "base"
        atlas = self.base / "port"
        atlas.mkdir(parents=True)
        scene = synthetic()
        house = scene["buildings"]["features"][0]
        self.host = house["id"]
        house["properties"]["activity"] = {"condition": "under construction"}
        write_json(atlas / "block.json", scene)
        detail = dict(id="block", scene="block.json", title=scene["title"], bbox=scene["bbox"],
                      sha256=hashlib.sha256((atlas / "block.json").read_bytes()).hexdigest())
        write_json(atlas / "scene.json", dict(version=2, kind="street-atlas", title="Port",
                                             bbox=scene["bbox"], details=[detail]))
        sources, extra = tiles.sources_for(atlas / "scene.json")
        tiles.export(sources, self.base / "port-tiles", ORIGIN, **extra)
        self.config = self.root / "settings.json"
        write_json(self.config, dict(city="port", profiles=dict(paint="paint.json", sites="sites.json")))
        write_json(self.root / "sites.json", dict(sites=[dict(disposition="status", condition="complete",
                   targets=[self.host], evidence="Synthetic inspection")]))
        self.art = dict(target=self.host, name="Bay", artist="Fixture", year=2025,
                        sources=["https://example.org/bay"], evidence="Synthetic",
                        edge=0, count=1, anchors=house["geometry"]["coordinates"][0][:2],
                        sill_m=.6, top_fraction=.8, drawing=[["#ffff00",0,[[0,0],[100,0],[100,100],[0,100]]]])
        write_json(self.root / "paint.json", dict(origin=ORIGIN, works=[self.art]))

    def test_owned_leaf_only_reproducible_and_source_unchanged(self):
        files = lambda root: {p.relative_to(root): p.read_bytes() for p in root.rglob("*") if p.is_file()}
        before = files(self.base)
        first = assemble(self.config, self.base, self.root / "first")
        second = assemble(self.config, self.base, self.root / "second")
        self.assertEqual(files(first), files(second))
        self.assertEqual(files(self.base), before)
        self.assertEqual(len(read(first / "audit.json")["changed"]), 1)
        atlas = first / "port"
        detail = read(atlas / "scene.json")["details"][0]
        house = read_detail(atlas, detail)["buildings"]["features"][0]
        self.assertEqual(house["properties"]["activity"]["condition"], "complete")
        self.assertEqual(house["properties"]["wall_art_record"]["name"], "Bay")
        bundle = first / "port-tiles"
        manifest = read(bundle / "scene.json")
        self.assertEqual(manifest["details"][0]["sha256"], detail["sha256"])
        self.assertIn("https://example.org/bay", [s["url"] for s in manifest["sources"]])
        untouched = 0
        for entry in manifest["tiles"]:
            leaf = read(bundle / entry["file"])
            if target := next((b for b in leaf["buildings"] if b["id"] == self.host), None):
                self.assertTrue(target["properties"]["wall_art"])
                rest = read(bundle / entry["props"])["buildings"][self.host]
                self.assertEqual(tiles.merge_feature(target, rest), house)
            else:
                untouched += 1
                self.assertEqual((bundle / entry["file"]).read_bytes(), before[Path("port-tiles",entry["file"])])
        self.assertGreater(untouched, 0)
        with self.assertRaisesRegex(ValueError, "fresh"):
            assemble(self.config, self.base, first)

    def test_missing_target_and_changed_anchors_stop_the_pass(self):
        for changes, error in [({"target":"gone"}, "Unresolved"), ({"edge":1}, "Wall moved")]:
            write_json(self.root / "paint.json", dict(origin=ORIGIN, works=[dict(self.art, **changes)]))
            with self.assertRaisesRegex(ValueError, error):
                assemble(self.config, self.base, self.root / error)
            self.assertFalse((self.root / error).exists())
