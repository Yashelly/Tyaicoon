# SPDX-License-Identifier: GPL-3.0-or-later
import json
import tempfile
import unittest
from pathlib import Path

from harness.context import write_json
from harness.ground_rebase import transfer
from harness.scene_tiles import store


class GroundRebaseTests(unittest.TestCase):
    def test_only_ground_fields_change_and_props_are_preserved(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            for name in ("old", "new"):
                path = root / name
                path.mkdir()
                old = name == "old"
                tile = {
                    "version": 3,
                    "column": 0,
                    "row": 0,
                    "buildings": [{"id": "keep", "geometry": "old" if old else "changed"}],
                    "terrain": {"elevations": [1 if old else 2]},
                    "land_cover": [{"id": "before" if old else "after"}],
                }
                props = {
                    "buildings": {"keep": {"name": "old" if old else "changed"}},
                    "land_cover": {("before" if old else "after"): {"properties": {"cover": "grass"}}},
                }
                tn, ts, tg, _ = store(path, "tile-0-0", tile)
                pn, ps, pg, _ = store(path, "props-0-0", props)
                manifest = {
                    "origin": [25, 54],
                    "tile_size_m": 500,
                    "details": [{"id": "demo", "sha256": name}],
                    "tiles": [
                        {
                            "column": 0,
                            "row": 0,
                            "file": tn,
                            "bytes": ts,
                            "gzip_bytes": tg,
                            "props": pn,
                            "props_bytes": ps,
                            "props_gzip_bytes": pg,
                            "counts": {"land_cover": 1},
                        }
                    ],
                    "terrain": {"datum_m": 1 if old else 2},
                    "totals": {"land_cover": 1},
                    "sources": [],
                    "metrics": {"demo": {"land_cover": {"value": name}, "geography": {"keep": True}}},
                }
                write_json(path / "scene.json", manifest)
            result = transfer(root / "old", root / "new", root / "out")
            manifest = json.loads((root / "out/scene.json").read_text())
            tile = json.loads((root / "out" / manifest["tiles"][0]["file"]).read_text())
            props = json.loads((root / "out" / manifest["tiles"][0]["props"]).read_text())
            self.assertEqual(tile["buildings"][0]["geometry"], "old")
            self.assertEqual(tile["terrain"]["elevations"], [2])
            self.assertEqual(tile["land_cover"][0]["id"], "after")
            self.assertEqual(props["buildings"]["keep"]["name"], "old")
            self.assertIn("after", props["land_cover"])
            self.assertEqual(result["added"], 1)
            self.assertEqual(result["excluded"], 1)
