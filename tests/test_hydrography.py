# SPDX-License-Identifier: GPL-3.0-or-later
import unittest

from shapely.geometry import LineString, Point, Polygon, box, mapping, shape

from harness.hydrography import (
    area_water,
    attributes,
    clip_channel,
    merged_water,
    surface_levels,
    water_layer,
)


class WaterTest(unittest.TestCase):
    def feature(self, oid, geom, tags, linear=False):
        return dict(
            type="Feature",
            id=str(oid),
            geometry=mapping(geom),
            properties=dict(kind="water", osmType="way", osmId=oid, **attributes(tags, linear)),
        )

    def test_island_level_and_outside_grid(self):
        outer = box(0, 0, 1, 1)
        island = box(0.35, 0.35, 0.65, 0.65)
        lake = self.feature(1, Polygon(outer.exterior.coords, [island.exterior.coords]), {"water": "lake"})
        layer = water_layer([lake])
        terrain = dict(bbox=[0, 0, 1, 1], rows=11, columns=11, elevations=[10.0] * 121)
        surface_levels(layer, terrain)
        p = layer["features"][0]["properties"]
        self.assertEqual((p["flow"], p["level"]["east"], p["level"]["north"]), ("still", 0, 0))
        self.assertEqual(terrain["elevations"][60], 10)
        self.assertEqual(terrain["elevations"], [10.0] * 121)
        self.assertAlmostEqual(p["level"]["elevation"], 10.22)

    def test_canals_and_underground(self):
        self.assertFalse(area_water({"landuse": "basin"}))
        self.assertEqual(attributes({"waterway": "canal"}, True)["flow"], "unknown")
        self.assertTrue(attributes({"waterway": "stream", "tunnel": "culvert"}, True)["underground"])
        self.assertEqual(attributes({"waterway": "river", "tidal": "yes"}, True)["flow"], "unknown")
        self.assertEqual(
            attributes({"waterway": "canal", "flow_direction": "backward"}, True)["flow"], "reverse"
        )

    def test_directed_clips_and_channel_association(self):
        river = LineString([(3, 0), (2, 0.2), (1, 0), (0, 0)])
        axes = []
        for i, bounds in enumerate([box(0, -1, 1, 1), box(1, -1, 3, 1)]):
            (part,) = clip_channel(river, bounds)
            self.assertLess(river.project(Point(part.coords[0])), river.project(Point(part.coords[-1])))
            axes.append(self.feature(10 + i, part, {"waterway": "river"}, True))
        layer = water_layer([self.feature(5, box(0.3, -0.4, 2.4, 0.4), {"water": "river"}), *axes])
        self.assertEqual(layer["features"][0]["properties"]["channelIds"], ["osm-way-10", "osm-way-11"])

    def test_overlapping_districts_keep_far_bank_and_common_id(self):
        scenes = []
        for x in [0, 0.5]:
            bounds = box(x, 0, x + 1, 1)
            scenes.append(
                dict(
                    bbox=bounds.bounds, hydrography=water_layer([self.feature(1, bounds, {"water": "lake"})])
                )
            )
        parts = merged_water(scenes)["features"]
        self.assertEqual({f["properties"]["hydroId"] for f in parts}, {"osm-way-1"})
        self.assertAlmostEqual(sum(shape(f["geometry"]).area for f in parts), 1.5)

    def test_configured_river_joins_district_surfaces_without_internal_bank(self):
        bounds = [box(0, 0, 1, 1), box(1, 0, 2, 1)]
        scenes = []
        for i, area in enumerate(bounds, start=1):
            surface = self.feature(i, area, {"water": "river"})
            axis = self.feature(10 + i, LineString([(i, 0.5), (i - 1, 0.5)]), {"waterway": "river"}, True)
            scenes.append(dict(bbox=area.bounds, hydrography=water_layer([surface, axis])))
        level = {"origin": [0, 0], "elevation": 10, "east": 0, "north": 0}
        scenes[-1]["atlas_join"] = {
            "water_surface": {
                "id": "river",
                "name": "River",
                "bbox": [0.25, 0, 2, 1],
                "source_ids": ["osm-way-1", "osm-way-2"],
                "level": level,
            }
        }
        original = scenes[0]["hydrography"]["features"][0]
        original["properties"].update(
            navigation="Known outside crossing",
            level={"origin": [-1, 0], "elevation": 12, "east": 0.01, "north": 0.02},
        )
        records = merged_water(scenes)["features"]
        (surface,) = [f for f in records if f["properties"]["hydroId"] == "river"]
        polygon = shape(surface["geometry"])
        self.assertAlmostEqual(polygon.area, 1.75)
        self.assertAlmostEqual(polygon.boundary.length, 5.5)
        self.assertEqual(surface["properties"]["sourceHydroIds"], ["osm-way-1", "osm-way-2"])
        self.assertEqual(surface["properties"]["channelIds"], ["osm-way-11", "osm-way-12"])
        self.assertEqual(surface["properties"]["level"], level)
        self.assertNotIn("navigation", surface["properties"])
        (outside,) = [f for f in records if f["properties"]["hydroId"] == "osm-way-1"]
        self.assertAlmostEqual(shape(outside["geometry"]).area, 0.25)
        self.assertEqual(outside["properties"], original["properties"])
