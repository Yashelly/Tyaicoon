# SPDX-License-Identifier: GPL-3.0-or-later
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from harness import opening_board as board


class OpeningBoardTest(unittest.TestCase):
    def setUp(self):
        self.row = dict(
            shot="tower",
            style="orbit",
            bearing=20,
            distance=5.1,
            eye=0.18,
            aim=0.2,
            title_y=0.3,
            greeting_y=0.72,
            offset=0,
        )
        self.rows = {"tower": {"status": "proposed", "id": "tower", "_spec": "private"}}

    def test_strict_director_response(self):
        self.assertEqual(board.validate([self.row], self.rows), [self.row])
        for bad in (
            {"shot": "other"},
            {"style": "unsafe"},
            {"bearing": True},
            {"eye": float("nan")},
            {"greeting_y": 0.2},
            {"text": "replacement"},
            {"offset": -0.9},
            {"distance": "5"},
        ):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                board.validate([{**self.row, **bad}], self.rows)
        with self.assertRaises(ValueError):
            board.validate([self.row] * 9, self.rows)
        with self.assertRaises(ValueError):
            board.validate([self.row], {"tower": {"status": "rejected"}})

    def test_director_only_sees_summary(self):
        self.assertNotIn("_spec", json.dumps(board.brief(self.rows, {})))

    def test_exclude_detached_scenery(self):
        near = {"vertices": [[1, 0, 0]]}
        far = {"center": [55, 1, 1]}
        tile = {
            "architecture": [{"target": "abc", "parts": [near, far]}, {"target": "def"}],
            "terrain": {"columns": 5},
            "buildings": [{"id": "abc"}, {"id": "def"}],
        }
        board.isolate(tile, {"target": "abc", "height_m": 20})
        self.assertEqual(tile["architecture"], [{"target": "abc", "parts": [near]}])
        self.assertEqual(tile["buildings"], [{"id": "abc"}])

    def test_bad_output_cannot_write_shot(self):
        with tempfile.TemporaryDirectory() as d:
            config = Path(d) / "config.json"
            config.write_text(json.dumps({"opening": {"prefer": ["tower"], "greetings": [{"text": "Hi"}]}}))
            args = SimpleNamespace(area=d, config=config, only=None, out=d, director="local-model")
            with (
                patch.object(board.op, "Tiles"),
                patch.object(board, "proposals", return_value=self.rows),
                patch.object(board.subprocess, "run", return_value=SimpleNamespace(stdout="[]")),
                self.assertRaises(ValueError),
            ):
                board.command(args)
            self.assertFalse((Path(d) / "board.json").exists())
