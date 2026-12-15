# SPDX-License-Identifier: GPL-3.0-or-later
import unittest

from harness.architecture import Model
from harness.landmark_construction import construction_site

RING = [(-15, -8), (15, -8), (15, 8), (-15, 8), (-15, -8)]
ANCHORS = {"f0": (-18, -11), "f1": (18, -11), "f2": (18, 11), "f3": (-18, 11), "c": (0, 12)}


def build(stage, **params):
    model = Model()
    construction_site(model, dict(ring=RING, id="test", anchors=ANCHORS, params=dict(stage=stage, **params)))
    return model


def top(model):
    ys = [v[1] for p in model.parts for v in p.get("vertices", [])]
    ys += [p["center"][1] + p["size"][1] / 2 for p in model.parts if p["kind"] == "box"]
    return max(ys)


class ConstructionSiteTest(unittest.TestCase):
    def test_stages_rise_with_their_levels_and_declare_a_body(self):
        self.assertLess(top(build("foundation")), 2.5)
        frame = build("frame", levels=4, floor_m=3.1)
        self.assertAlmostEqual(
            top(frame), 4 * 3.1 + 2, places=4
        )  # the stair core stands 2 m above the top level
        enclosed = build("enclosed", levels=6, floor_m=3.1)
        self.assertAlmostEqual(enclosed.massing["body"]["height_m"], 6 * 3.1 + 1.2, places=4)

    def test_crane_only_when_given_and_fence_on_the_anchor_ring(self):
        without = build("frame", levels=3)
        self.assertFalse(any(p["kind"] == "box" and p["color"] == "#d9b23a" for p in without.parts))
        with_crane = build(
            "frame",
            levels=3,
            crane=dict(at="c", height_m=40, jib_m=35, yaw_deg=45),
            fence=["f0", "f1", "f2", "f3"],
        )
        self.assertGreater(top(with_crane), 40)
        self.assertIn("#9aa6ad", {p["color"] for p in with_crane.parts})

    def test_unknown_stage_is_refused(self):
        with self.assertRaises(ValueError):
            build("demolished")


if __name__ == "__main__":
    unittest.main()
