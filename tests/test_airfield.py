# SPDX-License-Identifier: GPL-3.0-or-later
import unittest
import xml.etree.ElementTree as ET
from types import SimpleNamespace

from harness.airfield import airfield_surfaces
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
        paint = out["airfield-way-10-markings"].area
        self.assertGreater(paint, 4000)
        lead_in = out["airfield-taxiway-markings"].intersection(runway).area                # taxiway line onto the runway
        self.assertAlmostEqual(out["airfield-way-10"].area + paint + lead_in, runway.area, delta=1)  # asphalt + paint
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
