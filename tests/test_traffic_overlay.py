# SPDX-License-Identifier: GPL-3.0-or-later
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from deploy.traffic_overlay import install, prepare


class TrafficReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.city = Path(tmp.name) / "tiles"
        self.stage = self.city.parent / "staged"
        self.city.mkdir()
        self.stage.mkdir()

        def asset(prefix, data):
            body = json.dumps(data).encode()
            sha = hashlib.sha256(body).hexdigest()
            name = f"{prefix}-{sha[:16]}.json"
            (self.stage / name).write_bytes(body)
            return dict(file=name, sha256=sha)

        net = asset("traffic-network", {"lanes": []})
        trips = asset("transit", {"trips": []})
        for item in (net, trips):
            (self.city / item["file"]).write_bytes((self.stage / item["file"]).read_bytes())
        inputs = dict(liveTransit=trips["sha256"], trafficNetwork=net["sha256"])
        scene = dict(trafficNetwork=net, liveTransit=trips, tiles=["unchanged"])
        self.manifest = self.city / "scene.json"
        self.manifest.write_text(json.dumps(scene))
        scene["vehicleFleet"] = {}
        scene["liveTransit"]["models"] = ["compact"]
        scene["transitJunctions"] = asset("transit-lanes", dict(network=net, timetable=trips["file"],
            version=2, laneSequences={"a": {}}))
        scene["transitSetbacks"] = dict(asset("transit-setbacks", dict(inputs=inputs)), inputs=inputs)
        (self.stage / "scene.json").write_text(json.dumps(scene))
        self.expected = scene

    def test_patch_preserves_the_original_scene_and_rejects_mismatches(self):
        install(self.city)
        prepare(self.city, self.stage, self.city / "traffic")
        original = self.manifest.read_bytes()
        self.manifest.write_bytes(original + b" ")
        with self.assertRaisesRegex(ValueError, "another city"):
            install(self.city)
        self.manifest.write_bytes(original)
        install(self.city)
        self.assertEqual(json.loads(self.manifest.read_bytes()), self.expected)
        self.assertFalse((self.city / "traffic").exists())

    def test_modified_lane_data_cannot_be_installed(self):
        prepare(self.city, self.stage, self.city / "traffic")
        original = self.manifest.read_bytes()
        (self.city / "traffic" / self.expected["transitJunctions"]["file"]).write_bytes(b"{}")
        with self.assertRaisesRegex(ValueError, "Invalid traffic asset"):
            install(self.city)
        self.assertEqual(self.manifest.read_bytes(), original)
