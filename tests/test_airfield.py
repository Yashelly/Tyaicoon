# SPDX-License-Identifier: GPL-3.0-or-later
import unittest
import xml.etree.ElementTree as ET
from types import SimpleNamespace

from shapely import union_all
from shapely.affinity import rotate, translate
from shapely.geometry import box

from harness.airfield import (AIMING_POINT_TABLE, GLYPHS, _designation, _glyph, airfield_surfaces, designators)
from harness.land_cover import disjoint_cover


def way(wid, refs, **tags):
    w = ET.Element("way", id=str(wid))
    for r in refs:
        ET.SubElement(w, "nd", ref=str(r))
    for k, v in tags.items():
        ET.SubElement(w, "tag", k=k, v=v)
    return w


class AirfieldTest(unittest.TestCase):
    def setUp(self):
        # Metric coordinates directly (to_metric is the identity): a 3 km runway, a taxiway and an apron.
        self.nodes = {"1": (0, 0), "2": (0, 3000), "3": (100, 1500), "4": (0, 1500),
                      "5": (200, 1000), "6": (400, 1000), "7": (400, 1300), "8": (200, 1300)}
        self.ways = {"10": way(10, [1, 2], aeroway="runway", width="50", surface="asphalt"),
                     "11": way(11, [3, 4], aeroway="taxiway"),
                     "12": way(12, [5, 6, 7, 8, 5], aeroway="apron")}

    def run_with(self, config, relations=None):
        context = SimpleNamespace(config=dict(airfield=config) if config is not None else {})
        return airfield_surfaces(context, (self.nodes, self.ways, relations or {}), lambda x, y: (x, y))

    def resolved(self, config, relations=None):
        """Visible metric area per feature after the land-cover resolver, with land_cover.py's -3 offset."""
        rows = sorted((prio - 3, poly.area, fid, props, poly) for fid, props, poly, prio in self.run_with(config, relations))
        return {row[2]: visible for row, visible in disjoint_cover(rows, [])}

    def test_runway_survives_an_apron_relation_drawn_over_it(self):
        # The synthetic apron relation covers the whole runway buffer: the runway asphalt and its paint must stay.
        self.nodes.update({"20": (-100, -50), "21": (300, -50), "22": (300, 3050), "23": (-100, 3050)})
        self.ways["30"] = way(30, [20, 21, 22, 23, 20])
        rel = ET.Element("relation", id="40")
        ET.SubElement(rel, "member", type="way", ref="30", role="outer")
        for k, v in dict(type="multipolygon", aeroway="apron").items():
            ET.SubElement(rel, "tag", k=k, v=v)
        out = self.resolved({"taxiway_width_m": 18, "markings": True}, {"40": rel})
        runway = {fid: (props, poly) for fid, props, poly, _ in self.run_with({"markings": True})}["airfield-way-10"][1]
        paint = sum(poly.area for fid, poly in out.items() if fid.startswith("airfield-way-10-"))
        self.assertGreater(paint, 4000)
        self.assertIn("airfield-way-10-aiming-point", out)
        lead_in = out["airfield-taxiway-markings"].intersection(runway).area                # taxiway line onto the runway
        self.assertAlmostEqual(out["airfield-way-10"].area + paint + lead_in, runway.area, delta=1)  # asphalt + all paint
        self.assertEqual(out["airfield-relation-40"].intersection(runway).area, 0)        # the apron stops at the runway
        self.assertNotIn("airfield-way-11", out)                                            # taxilane inside the apron
        self.assertGreater(out["airfield-taxiway-markings"].area, 0)                        # keeps its yellow line

    def test_surfaces_widths_and_precedence(self):
        out = {fid: (props, poly, prio) for fid, props, poly, prio in self.run_with({"taxiway_width_m": 18, "markings": False})}
        runway, taxiway, apron = out["airfield-way-10"], out["airfield-way-11"], out["airfield-way-12"]
        self.assertAlmostEqual(runway[1].area, 50 * 3000, delta=1)          # flat ends, mapped width
        self.assertIn("Observed", runway[0]["geometryStatus"])
        self.assertIn("Estimated", taxiway[0]["geometryStatus"])            # width from the configuration
        self.assertEqual(apron[0]["cover"], "concrete")
        self.assertLess(apron[2], taxiway[2])                               # the apron wins over taxilanes

    def test_markings_on_the_runway_and_taxiways(self):
        out = {fid: (props, poly) for fid, props, poly, _ in self.run_with({"markings": True})}
        marks = out["airfield-way-10-markings"][1]
        self.assertTrue(marks.within(out["airfield-way-10"][1].buffer(.01)))  # paint stays on the runway
        self.assertGreater(len(getattr(marks, "geoms", [marks])), 40)          # dashes, side stripes, thresholds
        self.assertEqual(out["airfield-taxiway-markings"][0]["cover"], "marking_yellow")

    def test_nothing_without_the_configuration(self):
        self.assertEqual(self.run_with(None), [])


def sym_diff(a, b):
    return a.symmetric_difference(b).area


class RunwayPaintTest(unittest.TestCase):
    """Designators, aiming point, touchdown zone, displaced threshold and hold bars, on fictional runways."""

    WIDTH = 45

    def scene(self, runways, extra_nodes=None, extra_ways=None, config=None, holding=None):
        """runways: [(way id, [(x, y) ...], tags)]; returns {feature id: (properties, polygon)}."""
        nodes, ways, n = {}, {}, 0
        for wid, points, tags in runways:
            refs = []
            for point in points:
                n += 1
                nodes[str(1000 + n)] = point
                refs.append(1000 + n)
            ways[str(wid)] = way(wid, refs, **tags)
        nodes.update(extra_nodes or {})
        ways.update(extra_ways or {})
        config = {"markings": True, **(config or {})}
        context = SimpleNamespace(config=dict(airfield=config))
        self.rows = airfield_surfaces(context, (nodes, ways, {}), lambda x, y: (x, y), holding)
        return {fid: (props, poly) for fid, props, poly, _ in self.rows}

    def runway(self, points, ref, wid=10, **tags):
        return (wid, points, dict(aeroway="runway", width=str(self.WIDTH), surface="asphalt", **({"ref": ref} if ref else {}), **tags))

    def designators_of(self, points, ref, **kwargs):
        return self.scene([self.runway(points, ref)], **kwargs)["airfield-way-10-designators"][1]

    def test_south_to_north_runway_reads_01_at_the_south_end_and_19_at_the_north_end(self):
        paint = self.designators_of([(0, 0), (0, 2000)], "01/19")
        south = _designation("01", self.WIDTH, 48)[0]
        north = rotate(_designation("19", self.WIDTH, 48)[0], 180, origin=(0, 0))    # landing south, seen upright
        north = translate(north, 0, 2000)
        self.assertLess(sym_diff(paint.intersection(box(-50, -1, 50, 1000)), south), 0.01)
        self.assertLess(sym_diff(paint.intersection(box(-50, 1000, 50, 2001)), north), 0.01)

    def test_the_order_of_the_ref_and_the_drawing_direction_do_not_matter(self):
        reference = self.designators_of([(0, 0), (0, 2000)], "01/19")
        for points, ref in (([(0, 0), (0, 2000)], "19/01"), ([(0, 2000), (0, 0)], "01/19"), ([(0, 2000), (0, 0)], "19/01")):
            self.assertLess(sym_diff(self.designators_of(points, ref), reference), 0.01, (points, ref))

    def test_east_west_runway_and_parallel_letters(self):
        # Drawn west to east: 09 at the west end, seen from the west, so upright when rotated a quarter turn clockwise.
        left = self.designators_of([(0, 0), (2000, 0)], "09L/27R")
        west = rotate(_designation("09L", self.WIDTH, 48)[0], -90, origin=(0, 0))
        east = translate(rotate(_designation("27R", self.WIDTH, 48)[0], 90, origin=(0, 0)), 2000, 0)
        self.assertLess(sym_diff(left.intersection(box(-1, -50, 1000, 50)), west), 0.01)
        self.assertLess(sym_diff(left.intersection(box(1000, -50, 2001, 50)), east), 0.01)
        # The sister runway 100 m to the north is 09R/27L: the other letters at the same ends.
        right = self.designators_of([(0, 100), (2000, 100)], "09R/27L")
        self.assertLess(sym_diff(right.intersection(box(-1, 50, 1000, 150)),
                                 translate(rotate(_designation("09R", self.WIDTH, 48)[0], -90, origin=(0, 0)), 0, 100)), 0.01)
        self.assertGreater(sym_diff(left.intersection(box(-1, -50, 1000, 50)), translate(right.intersection(box(-1, 50, 1000, 150)), 0, -100)), 5)

    def test_oblique_runway_takes_the_designator_nearer_its_heading(self):
        self.assertEqual(designators("04/22", 40.0, 220.0), ("04", "22"))
        self.assertEqual(designators("04/22", 220.0, 40.0), ("22", "04"))
        self.assertEqual(designators("36/18", 355.0, 175.0), ("36", "18"))      # across north
        self.assertEqual(designators("9/27", 90.0, 270.0), ("09", "27"))
        self.assertIsNone(designators("09/27", 0.0, 180.0))                    # 90 degrees off: not trusted
        self.assertIsNone(designators("09", 90.0, 270.0))                      # a single value
        self.assertIsNone(designators(None, 90.0, 270.0))
        self.assertIsNone(designators("09/xx", 90.0, 270.0))

    def test_numerals_lie_inside_the_runway_beyond_the_bars_and_clear_of_other_paint(self):
        out = self.scene([self.runway([(0, 0), (0, 2000)], "01L/19R")])
        paint, runway = out["airfield-way-10-designators"][1], out["airfield-way-10"][1]
        self.assertTrue(paint.within(runway.buffer(.01)))
        minx, miny, maxx, maxy = paint.bounds
        self.assertGreaterEqual(miny, 36 + 12 - .01)                     # 12 m after the threshold bars end
        self.assertLessEqual(maxy, 2000 - 48 + .01)
        self.assertLess(maxx - minx, 12)                                  # two digits, centred on the centre line
        self.assertEqual(paint.intersection(out["airfield-way-10-markings"][1]).area, 0)   # no dash through the numerals
        self.assertEqual(out["airfield-way-10-designators"][0]["cover"], "marking")
        self.assertTrue(out["airfield-way-10-designators"][0]["materialStatus"].startswith("Derived"))
        self.assertIn("01L/19R", out["airfield-way-10-designators"][0]["markingRule"])
        # The letter lies between the bars and the number, on the near side: the lowest piece is the letter.
        letter = paint.intersection(box(-10, 0, 10, 48 + 9 + 1.5))
        self.assertAlmostEqual(letter.bounds[1], 48, delta=.01)
        self.assertGreater(paint.intersection(box(-10, 48 + 9 + 3 - .01, 10, 2000)).bounds[1], 48 + 9 + 2.9)

    def test_numerals_shrink_on_a_narrow_runway_but_stay_inside(self):
        narrow = (10, [(0, 0), (0, 1500)], dict(aeroway="runway", width="18", ref="01/19"))
        out = self.scene([narrow])
        south = out["airfield-way-10-designators"][1].intersection(box(-50, 0, 50, 750))
        height = south.bounds[3] - south.bounds[1]
        self.assertAlmostEqual(height, 9 * .6, delta=.01)
        self.assertTrue(out["airfield-way-10-designators"][1].within(out["airfield-way-10"][1].buffer(.01)))

    def test_every_character_is_a_valid_shape_in_its_box(self):
        areas = {}
        for char in GLYPHS:
            shape = _glyph(char, 3.6, 9.0, 1.0)
            self.assertTrue(shape.is_valid and shape.area > 3, char)
            self.assertGreaterEqual(shape.bounds[0], -.001)
            self.assertGreaterEqual(shape.bounds[1], -.001)
            self.assertLessEqual(shape.bounds[2], 3.6 + .001)
            self.assertLessEqual(shape.bounds[3], 9.0 + .001)
            areas[char] = round(shape.area, 2)
        self.assertEqual(set(GLYPHS), set("0123456789LCR"))
        self.assertEqual(len(set(areas.values())), len(areas) - 1, areas)   # only 6 and 9 are the same shape turned over
        self.assertLess(sym_diff(_glyph("9", 3.6, 9, 1), rotate(_glyph("6", 3.6, 9, 1), 180, origin=(1.8, 4.5))), .01)

    def test_aiming_point_and_touchdown_zone_follow_the_table(self):
        for length, begin, size, stripe in ((2000, 300, 45, 6), (3000, 400, 60, 10)):
            out = self.scene([self.runway([(0, 0), (0, length)], "01/19")])
            aiming, runway = out["airfield-way-10-aiming-point"][1], out["airfield-way-10"][1]
            self.assertTrue(aiming.within(runway.buffer(.01)))
            parts = sorted(getattr(aiming, "geoms", [aiming]), key=lambda g: g.bounds[:2])
            self.assertEqual(len(parts), 4)                                       # a pair at each end
            south = [g for g in parts if g.bounds[3] < length / 2]
            for g in south:
                self.assertAlmostEqual(g.bounds[1], begin, delta=.01)
                self.assertAlmostEqual(g.bounds[3] - g.bounds[1], size, delta=.01)
                self.assertAlmostEqual(g.bounds[2] - g.bounds[0], stripe, delta=.01)
            self.assertAlmostEqual(min(g.bounds[0] for g in south if g.bounds[0] > 0), 9, delta=.01)   # 18 m between inner edges
            north = [g for g in parts if g.bounds[1] > length / 2]
            self.assertAlmostEqual(max(g.bounds[3] for g in north), length - begin, delta=.01)         # the same from the far end
        self.assertEqual([row[1] for row in AIMING_POINT_TABLE], [400.0, 300.0])

    def groups(self, zone, below):
        """{start of the group m: [(inner x, outer x) of each stripe on the east side]} for stripes under `below` m."""
        found = {}
        for g in zone.geoms:
            if g.bounds[3] < below and g.bounds[0] > 0:
                found.setdefault(round(g.bounds[1], 1), []).append((round(g.bounds[0], 2), round(g.bounds[2], 2)))
        return {k: sorted(v) for k, v in sorted(found.items())}

    def test_touchdown_zone_groups_of_3_3_2_2_1_1_every_150_m_without_the_one_at_the_aiming_point(self):
        out = self.scene([self.runway([(0, 0), (0, 2000)], "01/19")])
        zone = out["airfield-way-10-touchdown-zone"][1]
        south = self.groups(zone, 1000)
        # Four positions at 1,500-2,400 m with groups of 3, 2, 2, 1; 300 m is the aiming point, so 150, 450 and 600 remain.
        self.assertEqual(sorted(south), [150.0, 450.0, 600.0])
        self.assertEqual([len(v) for v in south.values()], [3, 2, 1])
        self.assertEqual(south[150.0], [(9.0, 10.8), (12.3, 14.1), (15.6, 17.4)])      # 1.8 m stripes, 1.5 m apart, inner edge 9 m
        self.assertEqual(south[450.0][0][0], 9.0)                                       # in line with the aiming point
        self.assertTrue(all(abs(g.bounds[3] - g.bounds[1] - 22.5) < .01 for g in zone.geoms))
        self.assertEqual(len(zone.geoms), 2 * 2 * (3 + 2 + 1))                          # both sides, both ends
        self.assertEqual(zone.intersection(out["airfield-way-10-aiming-point"][1]).area, 0)
        longer = self.scene([self.runway([(0, 0), (0, 3000)], "01/19")])["airfield-way-10-touchdown-zone"][1]
        groups = self.groups(longer, 1500)                                              # six positions; 450 m is within 50 m of the aiming point
        self.assertEqual({k: len(v) for k, v in groups.items()}, {150.0: 3, 300.0: 3, 600.0: 2, 750.0: 1, 900.0: 1})

    def test_touchdown_zone_stripes_stay_separate_and_inside_a_narrower_runway(self):
        narrow = (10, [(0, 0), (0, 2000)], dict(aeroway="runway", width="30", ref="01/19", surface="asphalt"))
        out = self.scene([narrow])
        zone, runway = out["airfield-way-10-touchdown-zone"][1], out["airfield-way-10"][1]
        self.assertTrue(zone.within(runway.buffer(.01)))
        self.assertLessEqual(zone.bounds[2], 15 - 2 + .01)                              # 2 m short of the edge
        stripes = self.groups(zone, 1000)[150.0]
        self.assertTrue(all(b[0] - a[1] > 1.4 for a, b in zip(stripes, stripes[1:])))

    def test_short_or_unpaved_runways_get_designators_only(self):
        for length, tags in ((1000, {}), (1199, {}), (3000, dict(surface="grass"))):
            out = self.scene([(10, [(0, 0), (0, length)], dict(aeroway="runway", width="30", ref="01/19", **{"surface": "asphalt", **tags}))])
            self.assertIn("airfield-way-10-designators", out, length)
            self.assertNotIn("airfield-way-10-aiming-point", out, (length, tags))
            self.assertNotIn("airfield-way-10-touchdown-zone", out, (length, tags))
        out = self.scene([self.runway([(0, 0), (0, 1200)], "01/19")])
        self.assertIn("airfield-way-10-aiming-point", out)                      # 1,200 m is the first paved length with them
        self.assertEqual(len(out["airfield-way-10-touchdown-zone"][1].geoms), 16)   # groups of 3 at 150 m and 1 at 450 m (300 m is the aiming point), both sides, both ends

    def test_without_a_usable_ref_no_designators_and_the_rest_is_unchanged(self):
        base = self.scene([self.runway([(0, 0), (0, 2000)], None)])
        for ref in ("01", "garbage", "09/27"):                                    # single, unreadable, 90 degrees off
            out = self.scene([self.runway([(0, 0), (0, 2000)], ref)])
            self.assertNotIn("airfield-way-10-designators", out, ref)
            self.assertEqual(out["airfield-way-10-markings"][1].wkb, base["airfield-way-10-markings"][1].wkb)
        self.assertNotIn("airfield-way-10-designators", base)
        # Existing paint begins 60 m from the end when no designator stands there.
        self.assertGreaterEqual(base["airfield-way-10-markings"][1].intersection(box(-1, 0, 1, 2000)).bounds[1], 59.99)

    def test_nothing_changes_without_markings_or_the_block(self):
        runways = [self.runway([(0, 0), (0, 2000)], "01/19")]
        off = self.scene(runways, config=dict(markings=False))
        self.assertEqual(set(off), {"airfield-way-10"})
        nodes = {"1": (0, 0), "2": (0, 2000)}
        ways = {"10": way(10, [1, 2], aeroway="runway", width="45", ref="01/19", surface="asphalt")}
        context = SimpleNamespace(config={})
        self.assertEqual(airfield_surfaces(context, (nodes, ways, {}), lambda x, y: (x, y), {"5": {"aeroway": "holding_position"}}), [])

    def test_output_is_deterministic(self):
        runways = [self.runway([(0, 0), (0, 2000)], "01/19"), self.runway([(300, 0), (2300, 400)], "09L/27R", wid=11)]
        first, second = self.scene(runways), self.scene(list(reversed(runways)))
        self.assertEqual(list(first), sorted(first, key=list(first).index))
        self.assertEqual(sorted(first), sorted(second))
        self.assertEqual({k: v[1].wkb for k, v in first.items()}, {k: v[1].wkb for k, v in second.items()})
        self.assertEqual({k: v[0] for k, v in first.items()}, {k: v[0] for k, v in second.items()})

    def test_paint_never_double_counts_and_stays_on_the_runway(self):
        out = self.scene([self.runway([(0, 0), (0, 2000)], "01L/19R"), (11, [(0, 1000), (400, 1000)], dict(aeroway="taxiway"))],
                         config=dict(displaced_thresholds_m={"10": [250, 0]}))
        runway = out["airfield-way-10"][1]
        names = [f for f in out if f.startswith("airfield-way-10-")]
        self.assertEqual(set(names), {f"airfield-way-10-{n}" for n in ("markings", "designators", "aiming-point", "touchdown-zone", "displaced-threshold")})
        for name in names:
            self.assertTrue(out[name][1].within(runway.buffer(.01)), name)
        # Resolved with the land-cover rules: asphalt and all the paint add up to the runway.
        rows = sorted((prio - 3, poly.area, fid, props, poly) for fid, props, poly, prio in self.rows)
        visible = {row[2]: vis for row, vis in disjoint_cover(rows, [])}
        total = sum(v.intersection(runway).area for k, v in visible.items() if k.startswith("airfield-way-10")) + \
            visible["airfield-taxiway-markings"].intersection(runway).area
        self.assertAlmostEqual(total, runway.area, delta=1)

    def displaced(self, **kwargs):
        runways = [self.runway([(0, 0), (0, 2000)], "01/19")]
        return self.scene(runways, **kwargs)

    def check_displaced(self, out):
        runway = out["airfield-way-10"][1]
        bars = out["airfield-way-10-markings"][1]
        self.assertEqual(bars.intersection(box(-20, 0, 20, 305)).area, 0)           # no threshold bars before the threshold
        self.assertGreater(bars.intersection(box(-20, 306, 20, 336)).area, 100)     # they begin 6 m past it
        marks = out["airfield-way-10-displaced-threshold"][1]
        self.assertTrue(marks.within(runway.buffer(.01)))
        self.assertAlmostEqual(marks.bounds[3], 300, delta=.01)                     # the transverse bar at the threshold
        self.assertEqual(len(marks.geoms), 6)                                       # a bar and five arrows (one piece each)
        arrows = [g for g in marks.geoms if g.bounds[2] - g.bounds[0] < 10]
        self.assertEqual(len(arrows), 5)
        for g in arrows:
            self.assertAlmostEqual(g.bounds[3] - g.bounds[1], 45, delta=.01)
        self.assertAlmostEqual(max(g.bounds[3] for g in arrows), 294, delta=.01)
        # An arrowhead points to the threshold: it is wider near its base than at its tip.
        top = arrows[-1] if arrows[-1].bounds[1] > arrows[0].bounds[1] else arrows[0]
        self.assertGreater(top.intersection(box(-9, top.bounds[3] - 15, 9, top.bounds[3] - 14)).area,
                           top.intersection(box(-9, top.bounds[3] - 1, 9, top.bounds[3])).area * 3)
        designators_ = out["airfield-way-10-designators"][1]
        self.assertGreaterEqual(designators_.intersection(box(-50, 0, 50, 1000)).bounds[1], 348 - .01)   # moved with the threshold
        self.assertGreaterEqual(out["airfield-way-10-aiming-point"][1].intersection(box(-50, 0, 50, 1000)).bounds[1], 600 - .01)
        self.assertEqual(bars.intersection(box(-1, 300, 1, 365)).area, 0)           # the centre line waits for the numerals

    def test_displaced_threshold_from_an_overlapping_way(self):
        out = self.displaced(extra_nodes={"90": (0, 0), "91": (0, 300)},
                             extra_ways={"20": way(20, [90, 91], aeroway="runway", runway="displaced_threshold", width="45")})
        self.assertNotIn("airfield-way-20", out)               # its pavement is the runway's own
        self.assertNotIn("airfield-way-20-markings", out)
        self.check_displaced(out)

    def test_displaced_threshold_from_the_configuration(self):
        self.check_displaced(self.displaced(config=dict(displaced_thresholds_m={"10": [300, 0]})))

    def test_displaced_stretch_that_continues_the_runway_keeps_the_threshold_at_the_way_end(self):
        out = self.displaced(extra_nodes={"90": (0, -300), "91": (0, 0)},
                             extra_ways={"20": way(20, [90, 91], aeroway="runway", runway="displaced_threshold", width="45")})
        self.assertIn("airfield-way-20", out)                   # pavement of its own
        self.assertNotIn("airfield-way-20-markings", out)
        marks = out["airfield-way-10-displaced-threshold"][1]
        self.assertGreaterEqual(marks.bounds[1], -300 - .01)
        self.assertLessEqual(marks.bounds[3], 0 + .01)
        self.assertGreater(out["airfield-way-10-markings"][1].intersection(box(-20, 6, 20, 36)).area, 100)
        self.assertGreaterEqual(out["airfield-way-10-designators"][1].bounds[1], 48 - .01)

    def holding(self, taxiway, node, **tags):
        nodes = {"90": node}
        ways = {"30": way(30, [91, 92], aeroway="taxiway")}
        nodes.update({"91": taxiway[0], "92": taxiway[1]})
        runway = self.runway([(0, 0), (0, 2000)], "01/19")
        return self.scene([runway], extra_nodes=nodes, extra_ways=ways,
                          holding={"90": dict(aeroway="holding_position", **tags)})

    def test_holding_position_bars_pattern_a(self):
        out = self.holding([(-300, 500), (-40, 500)], (-80, 500))
        bars = out["airfield-holding-positions"][1]
        taxiway = out["airfield-way-30"][1]
        self.assertTrue(bars.within(taxiway.buffer(.01)))
        self.assertEqual(out["airfield-holding-positions"][0]["cover"], "marking_yellow")
        self.assertTrue(out["airfield-holding-positions"][0]["materialStatus"].startswith("Derived"))
        solid = bars.intersection(box(-81.1, 450, -80.1, 550))                  # on the side away from the runway
        dashed = bars.intersection(box(-79.9, 450, -78.9, 550))                 # on the runway side
        self.assertAlmostEqual(solid.area, 2 * .3 * 18, delta=.05)
        self.assertEqual(len(solid.geoms), 2)
        self.assertGreater(len(dashed.geoms), 8)
        self.assertLess(dashed.area, solid.area * .7)
        # Seen from the other side of the runway the pattern turns round: solid lines now lie to the east.
        east = self.holding([(300, 500), (40, 500)], (80, 500))["airfield-holding-positions"][1]
        self.assertAlmostEqual(east.intersection(box(80.1, 450, 81.1, 550)).area, 2 * .3 * 18, delta=.05)

    def test_holding_position_needs_a_runway_a_taxiway_and_the_runway_type(self):
        self.assertNotIn("airfield-holding-positions", self.holding([(-300, 500), (-40, 500)], (-80, 500), **{"holding_position:type": "intermediate"}))
        self.assertNotIn("airfield-holding-positions", self.holding([(-300, 500), (-40, 500)], (-80, 540)))      # off the taxiway
        self.assertNotIn("airfield-holding-positions", self.holding([(-3000, 500), (-1900, 500)], (-2000, 500)))   # no runway near
        self.assertIn("airfield-holding-positions", self.holding([(-300, 500), (-40, 500)], (-80, 500), **{"holding_position:type": "runway"}))

    def test_holding_nodes_are_read_from_the_extract(self):
        import tempfile
        from pathlib import Path
        from harness.airfield import holding_positions
        xml = ("<osm version='0.6'><node id='1' lon='0' lat='0'><tag k='aeroway' v='holding_position'/>"
               "<tag k='ref' v='A1'/></node><node id='2' lon='0' lat='1'><tag k='aeroway' v='navigationaid'/></node></osm>")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "map.osm"
            path.write_text(xml)
            context = SimpleNamespace(config={"osm_file": "map.osm"}, reference=lambda name: path)
            self.assertEqual(holding_positions(context), {"1": {"aeroway": "holding_position", "ref": "A1"}})
