# SPDX-License-Identifier: GPL-3.0-or-later
import unittest

from shapely.geometry import box, mapping

from harness.tree_inventory import clear_obstacles, match_inventory, street_clearance, woodland_fill


def identity(x, y):
    return x, y


def point(name, x, y):
    return dict(id=name, geometry=dict(type="Point", coordinates=[x, y]),
                properties=dict(trunk_diameter_m=.35))


class Inventory(unittest.TestCase):
    def test_isolated_and_ambiguous_neighbours(self):
        observations = [point("a",0,0), point("b",10,0), point("c",50,0)]
        inventory = [([x,0],dict(ref=i)) for i,x in enumerate((.1,10.2,10.6))]
        matches, ambiguous = match_inventory(observations, inventory, identity, "ref")
        self.assertEqual(matches, {0:0})
        self.assertEqual(ambiguous, {1:[1,2]})

    def test_thinning_keeps_identical_trees_and_sparse_fill_respects_observations(self):
        land = dict(features=[dict(id="wood", geometry=mapping(box(0,0,90,90)),
                                   properties=dict(cover="woodland"))])
        mapped = [point("mapped",40,40)]
        self.assertFalse(list(woodland_fill(land, mapped, identity, identity)))
        full = {t["id"]: t for t in woodland_fill(land, mapped, identity, identity, ["wood"])}
        thin = list(woodland_fill(land, mapped, identity, identity, ["wood"], 2))
        self.assertGreater(len(full), len(thin))
        self.assertTrue(thin)
        for tree in thin:
            self.assertEqual(full[tree["id"]], tree)
            x, y = tree["geometry"]["coordinates"]
            self.assertGreater((x-40)**2+(y-40)**2, 81)
            self.assertEqual(tree["properties"]["evidence"]["position"], "Synthetic")

    def test_review_only_removes_confirmed_ground_conflicts(self):
        road = dict(id="r", properties=dict(kind="road", width=4),
                    geometry=dict(type="LineString", coordinates=[[0,0],[10,0]]))
        water = dict(id="lake", properties=dict(kind="water"), geometry=mapping(box(20,0,30,10)))
        geo = dict(features=[road,water])
        trees = [point("a",1,1),point("b",1,4),point("c",1,0),point("d",21,3)]
        clear = clear_obstacles(trees, {"features":[]}, geo)
        kept, withheld = street_clearance(clear, geo, {"r":["a","b"]}, identity)
        self.assertEqual([x["id"] for x in kept], ["b","c"])
        self.assertEqual([x["id"] for x in withheld], ["a"])
        road["properties"]["bridge"] = True
        with self.assertRaisesRegex(ValueError, "ground street"):
            street_clearance(clear, geo, {"r":["a"]}, identity)
