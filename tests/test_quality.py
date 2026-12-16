# SPDX-License-Identifier: GPL-3.0-or-later
import json
from unittest.mock import patch
from subprocess import CompletedProcess

from harness import quality
from test_cli import CityCommands


class DistrictQuality(CityCommands):
    def test_explicit_coverage_and_corruption(self):
        self.build("harbor", "--tiles")
        report = self.root / "qa"
        scene = self.output / "harbor"
        args = ("qa", scene, "--out", report)

        def read():
            return json.loads((report / "report.json").read_text())

        self.cli(*args, "--expect-surface", "harbour")
        self.assertEqual(read()["checks"]["geometry"]["status"], "skipped")
        self.assertTrue(read()["passed"])
        self.assertEqual(read()["checks"]["terrain"]["status"], "passed")
        self.cli(*args, "--max-ground-gap", "10", success=False)
        self.assertEqual(read()["checks"]["terrain"]["status"], "failed")
        self.cli(*args, "--require", "geometry", success=False)
        self.assertFalse(read()["passed"])
        self.cli(*args, "--expect-surface", "lake", success=False)
        self.assertEqual(read()["checks"]["water"]["status"], "failed")
        folder = self.output / "harbor-tiles"
        tile = folder / json.loads((folder / "scene.json").read_text())["tiles"][0]["file"]
        tile.write_text("{}")
        self.cli("qa", folder, "--out", report, "--against", scene, success=False)
        self.assertEqual(read()["checks"]["integrity"]["status"], "failed")
        self.assertNotIn("geometry", read()["checks"])

    def test_runner_and_failure_evidence(self):
        self.assertIn("camera", self.cli("qa", "--list").splitlines())
        self.cli("qa", "--run", "../bad", success=False)
        evidence = {"overlaps": [{"a": "one", "b": "two"}]}
        with patch("subprocess.run", return_value=CompletedProcess([], 1, json.dumps(evidence), "")):
            with self.assertRaises(quality.DiagnosticFailure) as result:
                quality.run_node("qa-browser.mjs")
            self.assertEqual(result.exception.evidence, evidence)
