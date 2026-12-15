# SPDX-License-Identifier: GPL-3.0-or-later
import copy
import json
import tempfile
import unittest
from pathlib import Path

from harness.architecture import Model
from harness.streetscape import Wall, compile_streetscapes


class FrontageTests(unittest.TestCase):
    def test_details_stay_on_outside_of_selected_edge(self):
        model = Model()
        wall = Wall(model, (0, 0), (10, 0))
        wall.box(5, 3, 2, 1, 0.1, "#FFFFFF", offset=0.25)
        self.assertEqual(model.parts[0]["center"], [5, 3, -0.25])

    def test_assignment_uses_id_and_preserves_input(self):
        feature = {
            "id": "cadastre-1",
            "geometry": {
                "type": "Polygon",
                "coordinates": [[[25, 55], [5.001, 55], [5.001, 55.001], [25, 55.001], [25, 55]]],
            },
            "properties": {"height_m": 12, "height_status": "Estimated", "floors": 3},
        }
        buildings = {"features": [feature]}
        original = copy.deepcopy(buildings)
        with tempfile.TemporaryDirectory() as path:

            class Context:
                bbox = [25, 55, 5.001, 55.001]
                config = {"streetscapes_file": "street.json"}
                reference = staticmethod(lambda name: Path(path) / name)

            spec = {
                "target": "cadastre-1",
                "facing_deg": 0,
                "depth_m": 5,
                "variant": "ornamented",
                "silhouette": "curved-pediment",
                "family": "Historic",
                "display_floors": 9,
                "name": "Street corner",
                "body_color": "#EEEEEE",
                "evidence": "Study",
                "map": "https://example.com/map",
                "sources": [],
            }
            Context.reference("street.json").write_text(json.dumps({"frontages": [spec], "sources": {}}))
            (model,) = compile_streetscapes(Context(), buildings)
            self.assertTrue(model["overlay"])
            self.assertEqual(model["name"], "Street corner")
            self.assertEqual(model["target"], "cadastre-1")
            boxes = [part for part in model["parts"] if part["kind"] == "box"]
            vertices = [v for part in model["parts"] if part["kind"] == "mesh" for v in part["vertices"]]
            self.assertTrue(all(part["center"][2] < -55 for part in boxes))
            facade = [
                v
                for part in model["parts"]
                if part["kind"] == "mesh" and part["color"] != "#749B88"
                for v in part["vertices"]
            ]
            self.assertTrue(all(v[2] < -55 for v in facade))
            self.assertEqual(model["massing_height_m"], 10.2)
            self.assertEqual(max(v[1] for v in vertices), 12)
            self.assertTrue(all(part["center"][1] + part["size"][1] / 2 <= 12 for part in boxes))
            self.assertEqual(buildings, original)
            Context.config = {}
            self.assertEqual(compile_streetscapes(Context(), buildings), [])
