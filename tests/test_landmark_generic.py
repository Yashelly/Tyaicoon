# SPDX-License-Identifier: GPL-3.0-or-later
import unittest

from harness.architecture import Model
from harness.landmark_generic import domed_drum, model_vertices, part_vertices, tiered_tower


def frame(params, anchors=None):
    # A 16 m by 40 m nave, long side along local x, with two west-front anchors and a crossing.
    ring = [[-20, -8], [20, -8], [20, 8], [-20, 8], [-20, -8]]
    return dict(ring=ring, id="building-test", height=18, anchors=anchors or {}, params=params)


TOWER = {
    "tiers": [
        {
            "plan": "square",
            "width_m": 6.0,
            "height_m": 14.0,
            "color": "#e7d3c4",
            "cornice": {"height_m": 0.5, "overhang_m": 0.3, "color": "#f4ece2"},
        },
        {
            "plan": "square",
            "width_m": 5.2,
            "height_m": 6.0,
            "color": "#e7d3c4",
            "openings": {"width_m": 1.2, "height_m": 3.0, "color": "#2e2a28"},
        },
        {"plan": "octagon", "width_m": 4.2, "height_m": 5.0, "color": "#e7d3c4"},
    ],
    "cap": {"kind": "baroque", "height_m": 7.0, "color": "#3f5a4c"},
    "finial": {"height_m": 2.0, "color": "#c9a54a", "cross": True},
}
DOME = {
    "at": "crossing",
    "base_m": 16.0,
    "drum": {"plan": "round", "width_m": 10.0, "height_m": 4.0, "color": "#e9e1d0"},
    "dome": {
        "profile": "hemisphere",
        "height_m": 6.0,
        "color": "#5f7d6b",
        "ribs": {"count": 8, "color": "#c9a54a"},
    },
    "lantern": {
        "width_m": 2.4,
        "height_m": 2.0,
        "color": "#e9e1d0",
        "cap": {"kind": "dome", "height_m": 1.2, "color": "#5f7d6b"},
    },
    "crown": {"height_m": 3.0, "width_m": 2.6, "arches": 8, "color": "#c9a54a"},
    "finial": {"height_m": 1.5, "color": "#c9a54a", "cross": True},
}


def build(recipe, params, anchors=None):
    model = Model()
    recipe(model, frame(params, anchors))
    return model.parts


class GenericRecipeTest(unittest.TestCase):
    def test_vertex_counts_match_the_game_geometry(self):
        # Counts read from three.js r16x: CylinderGeometry(1, 1, 1, 8) = 52, a cone of 8 sides = 35,
        # SphereGeometry(0.5, 20, 10) = 231, BoxGeometry = 24.
        self.assertEqual(part_vertices(dict(kind="cylinder", sides=8, top=1, bottom=1)), 52)
        self.assertEqual(part_vertices(dict(kind="cylinder", sides=8, top=0, bottom=1)), 35)
        self.assertEqual(part_vertices(dict(kind="sphere", sides=20)), 231)
        self.assertEqual(part_vertices(dict(kind="beam", sides=4, radius=0.1)), 28)
        self.assertEqual(part_vertices(dict(kind="box")), 24)

    def test_paired_towers_on_a_gabled_body(self):
        params = {
            "body": {
                "height_m": 16,
                "color": "#e7d3c4",
                "roof": {"kind": "gable", "height_m": 7, "color": "#8a4b3a"},
            },
            **TOWER,
            "towers": [{"at": "north_tower"}, {"at": "south_tower"}],
        }
        parts = build(tiered_tower, params, {"north_tower": [-17, -5], "south_tower": [-17, 5]})
        towers = [p for p in parts if p["kind"] != "mesh"]
        # per tower: 3 tiers, 1 cornice, 4 openings, baroque cap (helm, lantern, onion bulb and tip), finial and cross
        self.assertEqual(len(towers), 2 * (3 + 1 + 4 + 4 + 2))
        per_tower = model_vertices(towers) / 2
        # two square tiers 28 + 28, octagon 52, square cornice 28, openings 4 x 24, helm 153 (16-sided sphere),
        # lantern 52, onion bulb 91 and tip 35, finial 28 and cross 24
        self.assertEqual(per_tower, 28 + 28 + 52 + 28 + 96 + 153 + 52 + 91 + 35 + 28 + 24)
        self.assertLess(per_tower, 700)
        self.assertLess(model_vertices(parts), 1500)
        tops = [p["center"][1] + p.get("height", 0) / 2 for p in towers if p["kind"] == "cylinder"]
        self.assertGreater(max(tops), 25)

    def test_crowned_dome_on_a_drum(self):
        parts = build(domed_drum, {"domes": [DOME]}, {"crossing": [8, 0]})
        vertices = model_vertices(parts)
        # drum 124 (20-sided cylinder), shell 231, rib mesh 216 (8 ribs x 3 x 9 stops), lantern 52, lantern dome 91,
        # crown band 100, 16 arch beams 448, orb 45, finial 28 and cross 24
        self.assertEqual(vertices, 124 + 231 + 216 + 52 + 91 + 100 + 448 + 45 + 28 + 24)
        self.assertLess(vertices, 1700)
        lean = dict(DOME, dome={k: v for k, v in DOME["dome"].items() if k != "ribs"})
        lean.pop("crown")
        self.assertLess(model_vertices(build(domed_drum, {"domes": [lean]}, {"crossing": [8, 0]})), 600)
        drum = parts[0]
        self.assertEqual((drum["center"][0], drum["center"][2]), (8.0, 0.0))

    def test_every_profile_and_cap_builds(self):
        for profile in ("hemisphere", "onion", "pointed"):
            spec = dict(DOME, dome=dict(DOME["dome"], profile=profile))
            self.assertTrue(build(domed_drum, {"domes": [spec]}, {"crossing": [0, 0]}))
        for kind in ("spire", "cone", "pyramid", "dome", "onion", "lantern", "baroque", "flat"):
            params = dict(TOWER, cap=dict(TOWER["cap"], kind=kind))
            self.assertTrue(build(tiered_tower, params))

    def test_hip_and_flat_bodies(self):
        for roof in (
            {"kind": "hip", "height_m": 5, "color": "#7b4a3c"},
            {"kind": "flat", "color": "#777777"},
        ):
            parts = build(tiered_tower, dict(TOWER, body={"height_m": 12, "color": "#dddddd", "roof": roof}))
            self.assertEqual(parts[0]["kind"], "mesh")

    def test_bad_parameters_are_named(self):
        with self.assertRaisesRegex(ValueError, "cap kind"):
            build(tiered_tower, dict(TOWER, cap={"kind": "tulip", "height_m": 3, "color": "#000000"}))
        with self.assertRaisesRegex(ValueError, "unknown anchor 'west'"):
            build(tiered_tower, dict(TOWER, towers=[{"at": "west"}]))
        with self.assertRaisesRegex(ValueError, "missing 'tiers'"):
            build(tiered_tower, {"cap": TOWER["cap"]})
        with self.assertRaisesRegex(ValueError, "dome profile"):
            build(
                domed_drum,
                {"domes": [dict(DOME, dome=dict(DOME["dome"], profile="flat"))]},
                {"crossing": [0, 0]},
            )
        with self.assertRaisesRegex(ValueError, "six-digit"):
            build(tiered_tower, dict(TOWER, cap=dict(TOWER["cap"], color="green")))

    def test_deterministic(self):
        self.assertEqual(
            build(domed_drum, {"domes": [DOME]}, {"crossing": [8, 0]}),
            build(domed_drum, {"domes": [DOME]}, {"crossing": [8, 0]}),
        )


class CombinedChurchTest(unittest.TestCase):
    def test_towers_and_a_dome_in_one_entry(self):
        params = {
            "body": {
                "height_m": 16,
                "color": "#e7d3c4",
                "roof": {"kind": "gable", "height_m": 7, "color": "#8a4b3a"},
            },
            "domes": [DOME],
            **{k: TOWER[k] for k in ("tiers", "cap", "finial")},
            "towers": [{"at": "north_tower"}, {"at": "south_tower"}],
        }
        anchors = {"north_tower": [-17, -5], "south_tower": [-17, 5], "crossing": [8, 0]}
        both = [build(domed_drum, params, anchors), build(tiered_tower, params, anchors)]
        for parts in both:
            solids = [p for p in parts if p["kind"] != "mesh"]
            self.assertEqual(model_vertices(solids), 2 * 615 + 1359 - 216)  # the rib mesh is not a solid
        self.assertEqual(sorted(map(str, both[0])), sorted(map(str, both[1])))


def nave_frame(params, anchors):
    # A 40 m nave along local x (front at x = -20, where the towers stand) with a 10 m chapel on its south side.
    ring = [[-20, -8], [20, -8], [20, 8], [5, 8], [5, 18], [-5, 18], [-5, 8], [-20, 8], [-20, -8]]
    return dict(ring=ring, id="building-test", height=18, anchors=anchors, params=params)


ANCHORS = {"north_tower": [-16, -5], "south_tower": [-16, 5], "crossing": [8, 0], "chapel": [0, 13]}
NAVE = {
    "height_m": 16,
    "color": "#f2ece2",
    "roof": {
        "kind": "gable",
        "height_m": 7,
        "color": "#8a4b3a",
        "start_m": 8,
        "end_m": 0,
        "width_m": 16,
        "offset_m": -5,
    },  # the oriented rectangle spans z -8..18; the nave is z -8..8
    "front": {
        "height_m": 22,
        "color": "#f6f1e8",
        "depth_m": 2,
        "width_m": 14,
        "top": {"kind": "pediment", "height_m": 4},
        "openings": [{"width_m": 2.4, "height_m": 5, "sill_m": 0, "across_m": [0], "color": "#2e2a28"}],
    },
    "wings": {"height_m": 9, "roof": {"kind": "hip", "height_m": 3, "color": "#8a4b3a"}},
}


def build_nave(params):
    model = Model()
    tiered_tower(model, nave_frame(params, ANCHORS))
    return model.parts


class NaveBodyTest(unittest.TestCase):
    def test_roof_starts_behind_the_front_towers(self):
        parts = build_nave({"body": NAVE, **TOWER, "towers": [{"at": "north_tower"}, {"at": "south_tower"}]})
        roof = [v for p in parts if p["kind"] == "mesh" and p["color"] == "#8a4b3a" for v in p["vertices"]]
        nave_roof = [v for v in roof if v[1] >= 16 - 1e-9]  # wings are pitched from 9 m to 12 m
        self.assertTrue(nave_roof)
        self.assertAlmostEqual(
            min(v[0] for v in nave_roof), -12.0, places=6
        )  # 8 m behind the front at x = -20
        self.assertAlmostEqual(max(v[1] for v in nave_roof), 23.0, places=6)
        # The front: a 14 m wall box 22 m high (sunk 1.5 m), its pediment and a door on the outer face.
        front = [p for p in parts if p["kind"] == "box" and p["color"] == "#f6f1e8"]
        self.assertEqual(len(front), 1)
        self.assertEqual([round(v, 6) for v in front[0]["size"]], [14.0, 23.5, 2.0])
        self.assertAlmostEqual(front[0]["center"][0], -19.0, places=6)
        pediment = [
            v for p in parts if p["kind"] == "mesh" and p["color"] == "#f6f1e8" for v in p["vertices"]
        ]
        self.assertEqual(len(pediment), 3 + 3 + 4 + 4)
        self.assertAlmostEqual(max(v[1] for v in pediment), 26.0, places=6)
        door = [p for p in parts if p["kind"] == "box" and p["color"] == "#2e2a28" and p["center"][1] == 2.5]
        self.assertEqual(len(door), 1)
        self.assertLess(door[0]["center"][0], -20)

    def test_the_chapel_is_a_lower_wing(self):
        parts = build_nave({"body": NAVE, **TOWER, "towers": [{"at": "north_tower"}, {"at": "south_tower"}]})
        walls = [v for p in parts if p["kind"] == "mesh" and p["color"] == "#f2ece2" for v in p["vertices"]]
        chapel = [v for v in walls if v[2] > 8.5]
        self.assertTrue(chapel)
        self.assertAlmostEqual(max(v[1] for v in chapel), 9.0, places=6)
        nave = [v for v in walls if v[2] < 7.5]
        self.assertAlmostEqual(max(v[1] for v in nave), 23.0, places=6)  # the gable ends take the wall colour
        self.assertTrue(any(abs(v[1] - 16.0) < 1e-9 for v in nave))
        # The chapel keeps its own small dome: a tower entry with one drum tier and a dome cap.
        chapel_dome = {
            "at": "chapel",
            "base_m": 9,
            "tiers": [{"plan": "octagon", "width_m": 6, "height_m": 2, "color": "#f2ece2"}],
            "cap": {"kind": "dome", "height_m": 3, "color": "#5f6f6a"},
            "finial": None,
        }
        parts = build_nave(
            {"body": NAVE, **TOWER, "towers": [{"at": "north_tower"}, {"at": "south_tower"}, chapel_dome]}
        )
        self.assertTrue([p for p in parts if p["kind"] == "sphere" and p["color"] == "#5f6f6a"])

    def test_front_top_profiles_and_their_cost(self):
        for kind, extra in (("flat", 0), ("pediment", 14), ("curved", 9 * 2 + 8 * 4), ("stepped", 3 * 24)):
            body = dict(
                NAVE, front=dict(NAVE["front"], top={"kind": kind, "height_m": 4, "color": "#e0d0c0"})
            )
            body.pop("wings")
            parts = build_nave({"body": body, **TOWER, "towers": [{"at": "north_tower"}]})
            top = [p for p in parts if p["color"] == "#e0d0c0"]
            self.assertEqual(model_vertices(top), extra, kind)

    def test_without_the_new_keys_the_body_is_unchanged(self):
        # The whole-footprint body: one wall prism, a roof over the full oriented rectangle from end to end.
        body = {
            "height_m": 16,
            "color": "#f2ece2",
            "roof": {"kind": "gable", "height_m": 7, "color": "#8a4b3a"},
        }
        parts = build_nave({"body": body, **TOWER, "towers": [{"at": "north_tower"}]})
        roof = [v for p in parts if p["kind"] == "mesh" and p["color"] == "#8a4b3a" for v in p["vertices"]]
        self.assertAlmostEqual(min(v[0] for v in roof), -20.0, places=6)
        self.assertAlmostEqual(max(v[2] for v in roof), 18.0, places=6)  # over the chapel too, as before

    def test_bad_extents_are_named(self):
        body = dict(NAVE, roof=dict(NAVE["roof"], start_m=30, end_m=15))
        with self.assertRaisesRegex(ValueError, "leave no nave"):
            build_nave({"body": body, **TOWER})
        body = dict(NAVE, front=dict(NAVE["front"], top={"kind": "onion", "height_m": 2}))
        with self.assertRaisesRegex(ValueError, "top kind"):
            build_nave({"body": body, **TOWER})


class DomeJointTest(unittest.TestCase):
    def test_round_drum_turns_with_the_sphere(self):
        parts = build(domed_drum, {"domes": [DOME]}, {"crossing": [8, 0]})
        drum, shell = parts[0], parts[1]
        self.assertAlmostEqual(drum["yaw"], -1.5707963267948966, places=4)  # parts keep 4 decimals
        self.assertEqual(drum["sides"], shell["sides"])
        self.assertAlmostEqual(
            drum["center"][1] + drum["height"] / 2, shell["center"][1]
        )  # drum top = equator
        self.assertAlmostEqual(drum["bottom"], shell["size"][0] / 2)
        with self.assertRaisesRegex(ValueError, "equator"):
            build(domed_drum, {"domes": [DOME], "round_sides": 18}, {"crossing": [8, 0]})

    def test_cornice_and_openings(self):
        spec = dict(
            DOME,
            drum=dict(
                DOME["drum"],
                cornice={"height_m": 0.6, "overhang_m": 0.4, "color": "#f4ece2"},
                openings={"width_m": 1.0, "height_m": 2.0, "count": 8, "color": "#2e2a28"},
            ),
            lantern=dict(DOME["lantern"], openings={"width_m": 0.5, "height_m": 1.2, "color": "#2e2a28"}),
        )
        parts = build(domed_drum, {"domes": [spec]}, {"crossing": [8, 0]})
        cornice = [p for p in parts if p["color"] == "#f4ece2"]
        self.assertEqual(len(cornice), 1)
        self.assertAlmostEqual(cornice[0]["bottom"], 5.4)
        self.assertAlmostEqual(cornice[0]["center"][1] + 0.3, 20.0)
        openings = [p for p in parts if p["kind"] == "box" and p["color"] == "#2e2a28"]
        self.assertEqual(len(openings), 8 + 8)
        drum_openings = [p for p in openings if p["center"][1] < 20]
        for p in drum_openings:  # on the drum's flats, never inside it
            self.assertGreater(((p["center"][0] - 8) ** 2 + p["center"][2] ** 2) ** 0.5, 5 * 0.98)
        with self.assertRaisesRegex(ValueError, "need a count"):
            build(
                domed_drum,
                {
                    "domes": [
                        dict(
                            DOME,
                            drum=dict(
                                DOME["drum"], openings={"width_m": 1, "height_m": 2, "color": "#2e2a28"}
                            ),
                        )
                    ]
                },
                {"crossing": [8, 0]},
            )

    def test_ribs_stand_clear_of_the_shell(self):
        parts = build(domed_drum, {"domes": [DOME]}, {"crossing": [8, 0]})
        ribs = next(p for p in parts if p["kind"] == "mesh")
        for x, y, z in ribs["vertices"]:
            rho = ((x - 8) ** 2 + z**2) ** 0.5
            self.assertGreater((rho / 5) ** 2 + ((y - 20) / 6) ** 2, 1.0)
        self.assertEqual(len(ribs["vertices"]), 8 * 3 * 9)

    def test_crown_core(self):
        spec = dict(DOME, crown=dict(DOME["crown"], core={"color": "#1f2a2a"}, arch_radius_m=0.12))
        parts = build(domed_drum, {"domes": [spec]}, {"crossing": [8, 0]})
        core = [p for p in parts if p["color"] == "#1f2a2a"]
        self.assertEqual(len(core), 1)
        self.assertEqual(core[0]["kind"], "sphere")
        self.assertLess(core[0]["size"][0], DOME["crown"]["width_m"])
        self.assertEqual(model_vertices(core), 153)
        arches = [p for p in parts if p["kind"] == "beam" and p["color"] == "#c9a54a" and p["radius"] == 0.12]
        self.assertEqual(len(arches), 16)

    def test_an_overhanging_cap_is_a_closed_hemisphere(self):
        # The lantern's dome cap is wider than the lantern: no part of it may hang below the lantern's top.
        spec = dict(
            DOME,
            lantern=dict(
                DOME["lantern"], cap={"kind": "dome", "height_m": 1.2, "width_m": 3.0, "color": "#35413d"}
            ),
        )
        parts = build(domed_drum, {"domes": [spec]}, {"crossing": [8, 0]})
        cap = [p for p in parts if p["color"] == "#35413d"]
        self.assertEqual([p["kind"] for p in cap], ["mesh"])
        self.assertEqual(model_vertices(cap), 12 * 3 + 2)  # 12 sides x 3 rings + base centre + top
        lantern_top = 20 + 6 + 2  # drum top + dome + lantern
        self.assertAlmostEqual(min(v[1] for v in cap[0]["vertices"]), lantern_top, places=4)
        # A cap no wider than its support stays the sphere it was.
        parts = build(domed_drum, {"domes": [DOME]}, {"crossing": [8, 0]})
        self.assertEqual([p["kind"] for p in parts if p["color"] == "#5f7d6b"][-1], "sphere")


if __name__ == "__main__":
    unittest.main()
