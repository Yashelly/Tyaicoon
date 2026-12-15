# SPDX-License-Identifier: GPL-3.0-or-later
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from shapely.geometry import box

from harness.street_graph import direction_masks, node_mask
from harness.street_signs import register_signs, way_signs
from harness.traffic_controls import municipal_signals, osm_controls


class ControlTests(unittest.TestCase):
    def test_inventory_states_and_coincident_heads(self):
        def row(ref, status=4, **changes):
            attrs = dict(
                GlobalID=ref,
                OBJECTID=ref,
                statusas=status,
                atmesta=2,
                demontavimo_data=None,
                patvirtinimas=1,
                paskirtis=1,
                pasukimo_kampas=180,
                irengimo_data=None,
                Atramos_GUID="one",
                Inventorizacinis_nr=ref,
            )
            return dict(attributes=attrs | changes, geometry=dict(x=1, y=1))

        pages = [
            [row("first"), row("second", paskirtis=2), row("gone", status=3)],
            [
                row("new", status=1, patvirtinimas=0),
                row("old", demontavimo_data=1),
                row("rejected", atmesta=1),
            ],
        ]
        with tempfile.TemporaryDirectory() as d:

            def fetch(key, url):
                chunk = pages.pop(0)
                path = Path(d) / "page"
                path.write_text(json.dumps(dict(features=chunk, exceededTransferLimit=bool(pages))))
                return path

            features, stats = municipal_signals(
                SimpleNamespace(
                    config={"id": "place", "traffic_signals": "https://example.test"}, fetch=fetch
                ),
                box(0, 0, 2, 2),
            )
        self.assertEqual(len(features), 2)
        self.assertEqual({f["properties"]["purpose"] for f in features}, {"Vehicle", "Pedestrian"})
        self.assertEqual(stats["records"], 6)

    def test_evidenced_speed_change_has_one_inferred_face_and_no_new_rule(self):
        slow = {"highway": "residential", "name": "Example", "maxspeed": "30"}
        fast = slow | {"maxspeed": "50"}
        ways = [(1, fast, [(0, 1), (1, 1)], [1, 2]), (2, slow, [(1, 1), (2, 1)], [2, 3])]
        signs = list(way_signs(ways, [], box(-1, -1, 3, 3)))
        self.assertEqual(len(signs), 1)
        p = signs[0]["properties"]
        self.assertEqual((p["evidence"], p["code"], p["direction"]), ("Estimated", "LT:329[30]", "forward"))
        self.assertLess(signs[0]["geometry"]["coordinates"][1], 1)
        self.assertEqual(direction_masks(slow), [7, 7])
        observed = list(osm_controls(2, (1, 1), {"traffic_sign": "LT:329[30]"}))
        self.assertFalse(list(way_signs(ways, observed, box(-1, -1, 3, 3))))

    def test_carriageway_specific_direction_and_access(self):
        road = {"highway": "residential", "traffic_sign:forward": "LT:301"}
        self.assertEqual(direction_masks(road), [1, 7])
        self.assertEqual(direction_masks(road | {"highway": "service", "access": "private"}), [0, 0])
        self.assertEqual(
            direction_masks({"highway": "residential", "oneway": "-1", "oneway:bicycle": "no"}), [3, 7]
        )
        self.assertEqual(node_mask({"barrier": "bollard"}), 3)

    def test_geojson_register_preserves_distinct_faces(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "signs.json"
            path.write_text(
                json.dumps(
                    {
                        "features": [
                            {
                                "properties": {"face": i, "KET": code},
                                "geometry": {"type": "Point", "coordinates": [1, 1]},
                            }
                            for i, code in [(1, 204), (2, 329)]
                        ]
                    }
                )
            )
            spec = dict(
                key="signs",
                url="https://example.test/signs",
                terms="CC BY 4.0",
                id_field="face",
                code_field="KET",
            )
            signs = list(register_signs(SimpleNamespace(fetch=lambda k, u: path), box(0, 0, 2, 2), spec))
            self.assertEqual({s["properties"]["code"] for s in signs}, {"204", "329"})
