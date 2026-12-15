# SPDX-License-Identifier: GPL-3.0-or-later
import unittest

import numpy as np
from shapely.geometry import box

from harness import base_layer as bl


class AreaClassTests(unittest.TestCase):
    def test_classes(self):
        cases = [
            ({"natural": "water"}, ("water", "water")),
            ({"waterway": "riverbank"}, ("water", "water")),
            ({"landuse": "forest"}, ("green", "forest")),
            ({"natural": "wood"}, ("green", "forest")),
            ({"leisure": "park"}, ("green", "park")),
            ({"landuse": "meadow"}, ("green", "grass")),
            ({"landuse": "cemetery"}, ("green", "cemetery")),
            ({"landuse": "farmland"}, ("landuse", "farm")),
            ({"landuse": "residential"}, ("landuse", "residential")),
            ({"landuse": "retail"}, ("landuse", "commercial")),
            ({"landcover": "grass"}, ("green", "grass")),
            ({"landcover": "trees", "leisure": "park"}, ("green", "forest")),
            ({"amenity": "parking"}, ("estimated_surfaces", "parking")),
            ({"amenity": "parking", "surface": "gravel"}, ("surfaces", "gravel")),
            ({"leisure": "pitch", "surface": "artificial_turf"}, ("surfaces", "turf")),
            ({"leisure": "pitch"}, ("estimated_surfaces", "pitch")),
            ({"leisure": "pitch", "landcover": "grass"}, ("green", "grass")),
            ({"surface": "grass"}, ("green", "grass")),
            ({"building": "yes", "surface": "concrete"}, None),
            ({"parking": "underground", "amenity": "parking"}, None),
            ({"highway": "residential", "surface": "asphalt"}, None),
            ({"building": "yes"}, None),
            ({}, None),
        ]
        for tags, expected in cases:
            with self.subTest(tags=tags):
                self.assertEqual(bl.area_class(tags), expected)

    def test_small_parcels_paint_after_larger_parks(self):
        areas = {("green", "forest"): [box(1, 1, 2, 2)], ("green", "park"): [box(0, 0, 10, 10)]}
        self.assertEqual([cls for cls, _ in bl.ordered_polygons(areas, "green")], ["park", "forest"])

    def test_sample_grids_follows_mesh_triangles(self):
        grid = dict(rect=[0, 0, 1, 1], columns=2, rows=2, values=np.array([[0, 0], [0, 12]]))
        self.assertEqual(bl.sample_grids([grid], 0.25, 0.25), 0)
        self.assertEqual(bl.sample_grids([grid], 0.75, 0.75), 6)


class LineClassTests(unittest.TestCase):
    def test_roads(self):
        self.assertEqual(bl.line_class({"highway": "primary"}), ("road", "primary"))
        self.assertEqual(bl.line_class({"highway": "motorway_link"}), ("road", "major"))
        self.assertEqual(bl.line_class({"highway": "footway"}), ("road", "path"))

    def test_tunnels_and_areas(self):
        self.assertIsNone(bl.line_class({"highway": "residential", "tunnel": "yes"}))
        self.assertEqual(bl.line_class({"highway": "motorway", "tunnel": "yes"}), ("road", "major"))
        self.assertIsNone(bl.line_class({"highway": "residential", "area": "yes"}))

    def test_rail(self):
        self.assertEqual(bl.line_class({"railway": "rail"}), ("rail", "rail"))
        self.assertIsNone(bl.line_class({"railway": "rail", "service": "yard"}))
        self.assertEqual(bl.line_class({"railway": "tram"}), ("rail", "tram"))

    def test_waterways(self):
        self.assertEqual(bl.line_class({"waterway": "river"}), ("river", "river"))
        self.assertIsNone(bl.line_class({"waterway": "stream", "tunnel": "culvert"}))


class EncodingTests(unittest.TestCase):
    def test_round_trip_with_offset(self):
        coords = [(1000.2, 2000.4), (1010.6, 2000.4), (1010.6, 2020.0)]
        flat = bl.encode_line(coords, 1000, 2000)
        self.assertEqual(bl.decode_line(flat, 1000, 2000), [(1000, 2000), (1011, 2000), (1011, 2020)])

    def test_duplicates_removed(self):
        flat = bl.encode_line([(0, 0), (0.2, 0.3), (5, 5), (5.1, 4.9), (9, 9)], 0, 0)
        self.assertEqual(bl.decode_line(flat), [(0, 0), (5, 5), (9, 9)])

    def test_collapsed_line_is_none(self):
        self.assertIsNone(bl.encode_line([(1, 1), (1.2, 0.8), (0.9, 1.1)], 0, 0))

    def test_delta_rows_round_trip(self):
        values = np.array([[3, -2, 5, 0], [-1, -4, -4, 7], [0, 0, 9, -9]])
        flat = bl.delta_rows(values)
        self.assertEqual(len(flat), 12)
        self.assertEqual(flat[:4], [3, -5, 7, -5])
        self.assertEqual(bl.undelta_rows(flat, 4), values.ravel().tolist())


def grid3(values, rect=(0, 0, 100, 100)):
    return dict(rect=list(rect), columns=3, rows=3, values=np.array(values, dtype=float))


class SampleGridsTests(unittest.TestCase):
    def rising(self):
        return [[0, 10, 20]] * 3

    def test_centre_and_quarter(self):
        grids = [grid3(self.rising())]
        self.assertAlmostEqual(bl.sample_grids(grids, 50, 50), 10.0)
        self.assertAlmostEqual(bl.sample_grids(grids, 25, 80), 5.0)
        self.assertAlmostEqual(bl.sample_grids(grids, 100, 100), 20.0)

    def test_outside_is_none(self):
        self.assertIsNone(bl.sample_grids([grid3(self.rising())], 150, 50))

    def test_nan_corner_is_none(self):
        values = [[0, 10, 20], [0, 10, 20], [0, 10, 20]]
        values[0][0] = float("nan")
        self.assertIsNone(bl.sample_grids([grid3(values)], 10, 10))


class ConformTests(unittest.TestCase):
    def setUp(self):
        self.xs = self.zs = np.arange(0, 1001, 100)
        self.grid = np.zeros((len(self.zs), len(self.xs)))
        self.tile = dict(
            rect=[300, 300, 500, 500],
            ground=[300, 300, 500, 500],
            columns=3,
            rows=3,
            values=np.full((3, 3), 5.0),
        )

    def test_rule(self):
        out, metrics = bl.conform(self.grid, self.xs, self.zs, [self.tile])
        self.assertEqual(metrics["offset_m"], 5.0)
        self.assertEqual(metrics["replaced_nodes"], 9)
        self.assertEqual(metrics["tile_grids"], 1)
        shifted = self.grid + metrics["offset_m"]
        # Exposed edge nodes meet the tile; the interior remains below nearby tile ground.
        for j in range(3, 6):
            for i in range(3, 6):
                self.assertAlmostEqual(out[j, i], 5.0 - bl.UNDER_M if i == 4 and j == 4 else 5.0)
        self.assertEqual(metrics["edge_matched_nodes"], 8)
        # Every node lies between the shifted Skadi and the tile height; far nodes equal grid + offset exactly.
        for j, z in enumerate(self.zs):
            for i, x in enumerate(self.xs):
                dx = max(300 - x, 0, x - 500)
                dz = max(300 - z, 0, z - 500)
                distance = float(np.hypot(dx, dz))
                if distance > bl.BLEND_M:
                    self.assertEqual(out[j, i], shifted[j, i])
                elif distance > 0:
                    self.assertGreaterEqual(out[j, i], min(5.0 - bl.UNDER_M, shifted[j, i]) - 1e-9)
                    self.assertLessEqual(out[j, i], max(5.0, shifted[j, i]) + 1e-9)
        self.assertGreater(metrics["blended_nodes"], 0)

    def test_blend_decays_correction(self):
        # Tile higher than the shifted Skadi nearby: the correction fades linearly to zero at BLEND_M.
        grid = self.grid.copy()
        grid[3:6, 3:6] = -5.0  # Skadi dips under the tile; median difference stays 5 only if most nodes agree
        grid[3, 3:6] = 0.0
        grid[4, 3:6] = 0.0  # six of nine nodes at 0 -> offset 5; one row at -5 -> difference 10
        out, metrics = bl.conform(grid, self.xs, self.zs, [self.tile])
        self.assertEqual(metrics["offset_m"], 5.0)
        shifted = grid + 5.0
        self.assertAlmostEqual(out[4, 4], 5.0 - bl.UNDER_M)
        self.assertEqual(out[0, 0], shifted[0, 0])
        self.assertEqual(out[9, 9], shifted[9, 9])

    def test_under_tile_uses_lowest_nearby_height(self):
        # A tile sloping east: the base node takes the lowest tile height within half a step (50 m) west of it.
        tile = dict(self.tile, values=np.array([[0.0, 10.0, 20.0]] * 3))
        out, _ = bl.conform(self.grid, self.xs, self.zs, [tile])
        # Node x = 400 (tile centre, value 10); 50 m west is x = 350 -> 5.
        self.assertAlmostEqual(out[4, 4], 5.0 - bl.UNDER_M)

    def test_exposed_edge_matches_sloped_tile_without_lowering_it(self):
        tile = dict(self.tile, values=np.array([[0.0, 10.0, 20.0]] * 3))
        out, metrics = bl.conform(self.grid, self.xs, self.zs, [tile])
        self.assertAlmostEqual(out[4, 5], 20.0)
        self.assertAlmostEqual(out[4, 4], 5.0 - bl.UNDER_M)
        self.assertEqual(metrics["edge_matched_nodes"], 8)

    def test_detail_coverage_edge_uses_city_lattice_even_inside_tile(self):
        tile = dict(self.tile, values=np.array([[0.0, 10.0, 20.0]] * 3))
        out, metrics = bl.conform(self.grid, self.xs, self.zs, [tile], [[300, 300, 450, 500]])
        self.assertAlmostEqual(out[4, 4], 10.0)
        self.assertGreater(metrics["coverage_boundary_nodes"], 0)

    def test_empty_grids(self):
        out, metrics = bl.conform(self.grid, self.xs, self.zs, [])
        self.assertIs(out, self.grid)
        self.assertEqual(metrics["replaced_nodes"], 0)
        self.assertEqual(metrics["offset_m"], 0.0)

    def test_base_clears_a_narrow_modeled_water_surface(self):
        from shapely.geometry import box, mapping

        class MetricFrame:
            @staticmethod
            def project(x, z):
                return x, z

        feature = {
            "geometry": mapping(box(350, 370, 390, 385)),
            "properties": {
                "role": "surface",
                "sourceHydroIds": ["river-area"],
                "level": {"origin": [350, 370], "elevation": 10, "east": 0.002, "north": 0.001},
            },
        }
        others = {"geometry": mapping(box(450, 470, 490, 485)), "properties": {"role": "surface"}}
        heights = self.grid + 15
        heights[3, 3] = 8
        lowered = bl.clear_water(heights, self.xs, self.zs, {"features": [feature, others]}, MetricFrame())
        self.assertEqual(lowered, 3)
        self.assertEqual(heights[3, 3], 8)
        for row, col in [(3, 4), (4, 3), (4, 4)]:
            self.assertAlmostEqual(
                heights[row, col], 10 + (col * 100 - 350) * 0.002 - (row * 100 - 370) * 0.001 - bl.UNDER_M
            )
        self.assertEqual(np.count_nonzero(heights != 15), 4)


if __name__ == "__main__":
    unittest.main()
