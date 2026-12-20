# SPDX-License-Identifier: GPL-3.0-or-later
"""Airport records and the coverage report, from a fictional map in the Gulf of Guinea (invented names and codes)."""

import json
import math
import os
import random
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

from test_cli import CityCommands

from harness.airports import find_airports, parse_designator, parse_ref
from harness.airports_inventory import discover, features_from_xml, read_features, read_ourairports
from harness.geo import METRES_PER_DEGREE_LAT, metres_per_degree_lon

AREA = [0.0, 0.0, 0.3, 0.3]


class Map:
    """A small OSM XML document built from metric offsets."""

    def __init__(self):
        self.root = ET.Element("osm", version="0.6")
        self.count = 0

    def _id(self):
        self.count += 1
        return str(self.count)

    @staticmethod
    def _tags(element, tags):
        for key, value in tags.items():
            ET.SubElement(element, "tag", k=key.replace("__", ":"), v=str(value))

    def node(self, lon, lat, **tags):
        node = ET.SubElement(self.root, "node", id=self._id(), lon=f"{lon:.7f}", lat=f"{lat:.7f}")
        self._tags(node, tags)
        return node.get("id")

    def way(self, points, **tags):
        ids = [self.node(lon, lat) for lon, lat in points]
        return self.way_of(ids, **tags)

    def way_of(self, ids, **tags):
        way = ET.SubElement(self.root, "way", id=self._id())
        for ref in ids:
            ET.SubElement(way, "nd", ref=ref)
        self._tags(way, tags)
        return way.get("id")

    def ring(self, lon, lat, east, north, **tags):
        """A closed rectangle with its south-west corner at lon, lat, `east` and `north` degrees wide."""
        corners = [(lon, lat), (lon + east, lat), (lon + east, lat + north), (lon, lat + north), (lon, lat)]
        return self.way(corners, **tags)

    def path(self):
        descriptor, name = tempfile.mkstemp(suffix=".osm")
        os.close(descriptor)
        ET.ElementTree(self.root).write(name, encoding="utf-8", xml_declaration=True)
        return Path(name)


def offset(lon, lat, metres, heading):
    h = math.radians(heading)
    return (lon + metres * math.sin(h) / metres_per_degree_lon(lat), lat + metres * math.cos(h) / METRES_PER_DEGREE_LAT)


def fictional_map():
    m = Map()
    # Alder Heights XXAH: a regional airport with one runway 01/19 drawn from its 01 end, and what a terminal has.
    south = (0.10, 0.10)
    m.ring(0.085, 0.085, 0.03, 0.04, aeroway="aerodrome", name="Alder Heights Airport", icao="XXAH", iata="XAH",
           ele="120", aerodrome="regional")
    m.way([south, offset(*south, 2400, 10)], aeroway="runway", ref="01/19", width="45", surface="asphalt", lit="yes")
    for i, ref in enumerate(["A", "B", None]):
        tags = dict(aeroway="taxiway")
        if ref:
            tags["ref"] = ref
        m.way([offset(*south, 600 + 100 * i, 10), offset(*south, 600 + 100 * i, 100)], **tags)
    for i in range(4):
        m.node(*offset(*south, 700 + 10 * i, 100), aeroway="navigationaid", navigationaid="papi")
    m.way([offset(*south, -50, 10), offset(*south, -900, 10)], aeroway="navigationaid", navigationaid="als")
    m.node(*offset(*south, 900, 100), aeroway="windsock")
    m.node(*offset(*south, 300, 100), aeroway="tower")
    m.ring(0.1, 0.105, 0.001, 0.001, building="hangar")
    m.ring(0.102, 0.105, 0.001, 0.001, aeroway="terminal")
    for ref in ("1", "2", None):
        tags = dict(aeroway="parking_position")
        if ref:
            tags["ref"] = ref
        m.node(0.103 + 0.0002 * (int(ref) if ref else 5), 0.106, **tags)
    m.node(0.1025, 0.1055, aeroway="gate", ref="G1")
    m.node(0.1026, 0.1056, aeroway="jet_bridge")
    m.node(0.101, 0.101, aeroway="holding_position")
    m.node(0.100, 0.099, aeroway="helipad", ref="H1")
    m.ring(0.084, 0.084, 0.032, 0.042, barrier="fence")
    m.node(0.105, 0.1045, amenity="fuel", **{"fuel__jet_a1": "yes"})
    # Birch Reach XXBR: a parallel pair. The southern runway is drawn from the west, the northern one from the east.
    # The point aerodrome has no ele and its runways no width.
    west = (0.20, 0.20)
    m.node(*west, aeroway="aerodrome", name="Birch Reach Airfield", icao="XXBR")
    m.way([west, offset(*west, 1500, 90)], aeroway="runway", ref="09R/27L", surface="asphalt")
    north = offset(*west, 300, 0)
    m.way([offset(*north, 1500, 90), north], aeroway="runway", ref="09L/27R", surface="asphalt")
    # An airfield with no code, no aerodrome name and a runway without ref.
    grass = (0.05, 0.25)
    m.way([grass, offset(*grass, 800, 128)], aeroway="runway", surface="grass")
    m.ring(0.045, 0.245, 0.01, 0.01, aeroway="aerodrome")
    # A heliport mapped as an area and a lone helipad outside every aerodrome.
    m.ring(0.15, 0.05, 0.001, 0.001, aeroway="heliport", name="Cedar Pad Heliport")
    m.node(0.25, 0.05, aeroway="helipad")
    return m


def oa_rows():
    airport = dict(
        id="1", ident="XXAH", type="medium_airport", name="Alder Heights Intl", latitude_deg="0.1", longitude_deg="0.1",
        elevation_ft="400", iata_code="XAH", icao_code="XXAH", gps_code="XXAH")
    birch = dict(id="2", ident="XXBR", type="small_airport", name="Birch Reach", latitude_deg="0.2",
                 longitude_deg="0.2", elevation_ft="650", iata_code="", icao_code="", gps_code="XXBR")
    gateway = dict(id="3", ident="XXGW", type="large_airport", name="Gateway Intl", latitude_deg="0.15",
                   longitude_deg="0.45", elevation_ft="30", iata_code="XGW", icao_code="XXGW", gps_code="XXGW")
    far = dict(id="4", ident="XXFA", type="small_airport", name="Far Strip", latitude_deg="2.0", longitude_deg="2.0",
               elevation_ft="10", iata_code="", icao_code="", gps_code="XXFA")
    closed = dict(id="5", ident="XXCL", type="closed", name="Closed Strip", latitude_deg="0.12",
                  longitude_deg="0.12", elevation_ft="10", iata_code="", icao_code="", gps_code="")
    blank = {key: "" for key in ("id", "airport_ident", "length_ft", "width_ft", "surface", "lighted", "closed")}
    blank.update({f"{e}_{k}": "" for e in ("le", "he") for k in (
        "ident", "latitude_deg", "longitude_deg", "elevation_ft", "heading_degT", "displaced_threshold_ft")})
    runway_a = dict(blank, id="10", airport_ident="XXAH", length_ft="7874", width_ft="148", surface="ASP", lighted="1",
                    closed="0", le_ident="01", he_ident="19", le_heading_degT="15", he_heading_degT="195",
                    le_elevation_ft="390", he_elevation_ft="410", he_displaced_threshold_ft="300")
    runway_g = dict(blank, id="11", airport_ident="XXGW", length_ft="9843", width_ft="148", surface="CON", lighted="1",
                    closed="0", le_ident="09", he_ident="27", le_latitude_deg="0.15", le_longitude_deg="0.44",
                    he_latitude_deg="0.15", he_longitude_deg="0.46", le_heading_degT="90", he_heading_degT="270")
    runway_b = dict(blank, id="12", airport_ident="XXBR", length_ft="3000", surface="GRS", closed="0", lighted="1",
                    le_ident="09L", he_ident="27R", le_heading_degT="90", he_heading_degT="270")
    return dict(airports=[far, closed, gateway, birch, airport], runways=[runway_g, runway_a, runway_b])


def by_id(result):
    return {a["id"]: a for a in result["airports"]}


class AirportsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.path = fictional_map().path()
        cls.features = features_from_xml(cls.path)
        cls.result = find_airports(cls.features, oa_rows(), area=AREA)
        cls.airports = by_id(cls.result)
        cls.report = {e["id"]: e for e in cls.result["report"]["airports"]}

    @classmethod
    def tearDownClass(cls):
        cls.path.unlink()

    def test_airports_found(self):
        self.assertEqual(self.result["version"], 1)
        ids = sorted(self.airports)
        self.assertEqual(ids[:3], ["XXAH", "XXBR", "XXGW"])
        self.assertEqual(len(ids), 6, ids)
        kinds = {i: a["kind"]["value"] for i, a in self.airports.items()}
        self.assertEqual(kinds["XXAH"], "regional_airport")
        self.assertEqual(kinds["XXGW"], "international_airport")
        self.assertEqual(sum(1 for k in kinds.values() if k == "heliport"), 2)   # the area and the lone pad
        self.assertEqual(self.result["report"]["summary"]["gateways"], 1)
        self.assertNotIn("XXFA", self.airports)                                   # beyond the radius
        self.assertNotIn("XXCL", self.airports)                                   # closed

    def test_identity(self):
        a = self.airports["XXAH"]
        self.assertEqual(a["icao"], dict(value="XXAH", status="observed", source=a["icao"]["source"]))
        self.assertTrue(a["icao"]["source"].startswith("osm:way/"))
        self.assertEqual(a["iata"]["value"], "XAH")
        self.assertEqual(a["name"]["value"], "Alder Heights Airport")        # OSM name wins over OurAirports
        self.assertEqual(a["elevation_m"], dict(value=120.0, status="observed", source=a["elevation_m"]["source"]))
        self.assertEqual(a["ourairports"]["match"], "icao")
        # OurAirports fills the elevation OSM lacks, with its own source.
        b = self.airports["XXBR"]
        self.assertEqual(b["elevation_m"]["value"], 198.1)
        self.assertEqual(b["elevation_m"]["source"], "ourairports:airports:XXBR")
        self.assertEqual(b["ourairports"]["match"], "icao")

    def test_local_id_when_no_icao(self):
        local = [a for i, a in self.airports.items() if i.startswith("local-")]
        self.assertEqual(len(local), 3)
        airfield = next(a for a in local if a["runways"] and a["runways"][0]["surface"]["value"] == "grass")
        self.assertEqual(airfield["icao"]["status"], "missing")
        self.assertEqual(airfield["kind"]["value"], "airfield")
        self.assertEqual(airfield["kind"]["status"], "estimated")
        self.assertIn("No ICAO code", airfield["notes"][0])
        # The runway has no ref: its designators are estimated from the heading.
        ends = airfield["runways"][0]["ends"]
        self.assertEqual([e["designator"]["status"] for e in ends], ["estimated", "estimated"])
        self.assertEqual([e["designator"]["value"] for e in ends], ["13", "31"])

    def test_runway_with_ref(self):
        runway = self.airports["XXAH"]["runways"][0]
        self.assertEqual(runway["designators"], "01/19")
        low, high = runway["ends"]
        self.assertEqual((low["designator"]["value"], high["designator"]["value"]), ("01", "19"))
        self.assertEqual(low["designator"]["status"], "observed")
        self.assertAlmostEqual(low["true_heading_deg"]["value"], 10.0, delta=0.1)
        self.assertAlmostEqual(high["true_heading_deg"]["value"], 190.0, delta=0.1)
        self.assertEqual(low["true_heading_deg"]["status"], "derived")
        self.assertAlmostEqual(runway["length_m"]["value"], 2400, delta=5)
        self.assertEqual(runway["width_m"]["value"], 45.0)
        self.assertEqual(runway["surface"]["value"], "asphalt")
        self.assertEqual(runway["lit"], dict(value=True, status="observed", source=runway["lit"]["source"]))
        # OurAirports gives the end elevations and the displaced threshold of the 19 end; the 01 end has none.
        self.assertEqual(low["elevation_m"]["value"], 118.9)
        self.assertEqual(high["displaced_threshold_m"], dict(value=91.4, status="observed",
                         source="ourairports:runways:10"))
        self.assertEqual(low["displaced_threshold_m"]["status"], "estimated")
        end, threshold = high["runway_end"]["value"], high["threshold"]["value"]
        moved = math.hypot((threshold[0] - end[0]) * metres_per_degree_lon(0.1),
                           (threshold[1] - end[1]) * METRES_PER_DEGREE_LAT)
        self.assertAlmostEqual(moved, 91.4, delta=0.5)
        self.assertEqual(low["threshold"]["value"], low["runway_end"]["value"])

    def test_parallel_runways_and_way_direction(self):
        runways = self.airports["XXBR"]["runways"]
        self.assertEqual([r["designators"] for r in runways], ["09L/27R", "09R/27L"])
        for runway in runways:
            first, second = runway["ends"]
            self.assertAlmostEqual(first["true_heading_deg"]["value"], 90.0, delta=0.5)
            self.assertAlmostEqual(second["true_heading_deg"]["value"], 270.0, delta=0.5)
            self.assertTrue(first["designator"]["value"].startswith("09"))
        # The 09L/27R way is drawn from the east, so its first node is the 27R end; the ends still come in order.
        north = runways[0]["ends"]
        self.assertEqual(north[0]["designator"]["value"], "09L")
        self.assertLess(north[0]["runway_end"]["value"][0], north[1]["runway_end"]["value"][0])
        self.assertEqual(runways[1]["width_m"]["status"], "estimated")

    def test_estimated_parallel_suffixes(self):
        m = Map()
        origin = (0.1, 0.1)
        m.node(*origin, aeroway="aerodrome")
        m.way([origin, offset(*origin, 1500, 90)], aeroway="runway")
        north = offset(*origin, 300, 0)
        m.way([offset(*north, 1500, 90), north], aeroway="runway")   # the northern one is drawn from the east
        result = find_airports(features_from_xml(m.path()))
        names = sorted(r["designators"] for r in result["airports"][0]["runways"])
        # Looking east along 09, the northern runway is on the left.
        self.assertEqual(names, ["09L/27R", "09R/27L"])
        pair = {r["designators"]: r for r in result["airports"][0]["runways"]}
        northern = max(pair.values(), key=lambda r: r["ends"][0]["runway_end"]["value"][1])
        self.assertEqual(northern["designators"], "09L/27R")

    def test_gateway_without_geometry(self):
        gateway = self.airports["XXGW"]
        self.assertEqual(gateway["geometry"], "ourairports_only")
        self.assertEqual(gateway["reference_point"]["status"], "observed")
        self.assertEqual(gateway["reference_point"]["source"], "ourairports:airports:XXGW")
        self.assertEqual(gateway["osm"], [])
        runway = gateway["runways"][0]
        self.assertEqual(runway["geometry"], "ourairports")
        self.assertEqual(runway["ends"][0]["true_heading_deg"], dict(value=90.0, status="observed",
                         source="ourairports:runways:11"))
        self.assertAlmostEqual(runway["length_m"]["value"], 3000.0, delta=0.1)
        self.assertEqual(self.report["XXGW"]["coverage"]["runways"]["status"], "missing")

    def test_disagreements_are_reported_not_resolved(self):
        rows = [d for e in self.result["report"]["airports"] for d in e["disagreements"]]
        found = {(d["airport"], d["field"]): d for d in rows}
        headings = [d for d in rows if d["field"] == "heading"]
        self.assertEqual([(d["airport"], d["end"]) for d in headings], [("XXAH", "01"), ("XXAH", "19")])
        self.assertTrue(all(d["kept"] == "osm" for d in headings))
        self.assertAlmostEqual(headings[0]["difference"], 5.0, delta=0.2)
        self.assertNotIn(("XXAH", "length"), found)                         # 2400 m against 2400 m
        length = found[("XXBR", "length")]
        self.assertEqual(length["ourairports"], 914.4)
        self.assertEqual(self.airports["XXBR"]["runways"][0]["length_m"]["source"][:4], "osm:")
        # The heading the record keeps is the mapped one.
        self.assertAlmostEqual(self.airports["XXAH"]["runways"][0]["ends"][0]["true_heading_deg"]["value"], 10.0, delta=0.1)
        self.assertEqual(self.result["report"]["summary"]["disagreements"], sum(
            len(e["disagreements"]) for e in self.result["report"]["airports"]))

    def test_coverage_counts_and_fallbacks(self):
        items = self.report["XXAH"]["coverage"]
        self.assertEqual(items["stands"]["count"], 3)
        self.assertEqual(items["stands"]["detail"], dict(with_ref=2, without_ref=1))
        self.assertEqual(items["gates"]["count"], 1)
        self.assertEqual(items["jet_bridges"]["count"], 1)
        self.assertEqual(items["holding_positions"]["count"], 1)
        self.assertEqual(items["taxiway_names"]["detail"], dict(with_ref=2, without_ref=1, refs=["A", "B"]))
        self.assertEqual(items["taxiways"]["count"], 3)
        self.assertEqual(items["navaid_papi"]["count"], 4)
        self.assertEqual(items["navaid_als"]["count"], 1)
        self.assertEqual(items["navaid_rwe"]["status"], "missing")
        self.assertEqual(items["tower"]["count"], 1)
        self.assertEqual(items["windsocks"]["count"], 1)
        self.assertEqual(items["hangars"]["count"], 1)
        self.assertEqual(items["terminals"]["count"], 1)
        self.assertEqual(items["fuel"]["count"], 1)
        self.assertEqual(items["helipads"]["count"], 1)                       # inside the aerodrome: a pad, not a heliport
        fence = items["perimeter_fence"]
        self.assertEqual(fence["count"], 1)
        self.assertTrue(fence["detail"]["closed_ring_around_airport"])
        for name in self.report["XXAH"]["missing"]:
            self.assertEqual(items[name]["fallback"]["status"], "estimated")
            self.assertTrue(items[name]["fallback"]["rule"])
        for name, item in items.items():
            if item["status"] == "observed":
                self.assertIsNone(item["fallback"], name)
        self.assertIn("navaid_rwe", self.report["XXAH"]["missing"])
        empty = self.report["XXBR"]
        self.assertEqual({"stands", "tower", "navaid_papi", "perimeter_fence"} & set(empty["missing"]),
                         {"stands", "tower", "navaid_papi", "perimeter_fence"})

    def test_coverage_counts_what_the_map_tags_not_what_a_register_fills(self):
        # The 09L/27R record takes `lit` from OurAirports (observed there); the map has no `lit` tag.
        north = self.airports["XXBR"]["runways"][0]
        self.assertEqual(north["lit"], dict(value=True, status="observed", source="ourairports:runways:12"))
        self.assertEqual(self.report["XXBR"]["coverage"]["runways"]["detail"]["with_lit"], 0)
        self.assertEqual(self.report["XXAH"]["coverage"]["runways"]["detail"]["with_lit"], 1)
        for airport in (a for a in self.airports.values() if a["runways"]):
            mapped = [r for r in airport["runways"] if r["osm"]]
            detail = self.report[airport["id"]]["coverage"]["runways"]["detail"]
            for key, field in (("with_lit", "lit"), ("with_width", "width_m"), ("with_surface", "surface")):
                self.assertEqual(detail[key], sum(
                    1 for r in mapped if r[field]["status"] == "observed" and r[field]["source"].startswith("osm:")))

    def test_heliport_reports_only_what_applies(self):
        heliports = [a for a in self.airports.values() if a["kind"]["value"] == "heliport"]
        self.assertEqual(len(heliports), 2)
        for heliport in heliports:
            items = self.report[heliport["id"]]["coverage"]
            self.assertNotIn("stands", items)
            self.assertIn("helipads", items)
        pad = next(h for h in heliports if h["helipads"])
        self.assertEqual(pad["kind"]["status"], "derived")                       # a helipad outside every aerodrome

    def test_output_is_deterministic(self):
        first = json.dumps(self.result, sort_keys=True)
        shuffled = list(self.features)
        random.Random(7).shuffle(shuffled)
        rows = oa_rows()
        rows["airports"].reverse()
        again = find_airports(shuffled, rows, area=AREA)
        self.assertEqual(first, json.dumps(again, sort_keys=True))
        self.assertEqual(json.dumps(self.result), json.dumps(find_airports(self.features, oa_rows(), area=AREA)))

    def test_open_data_only(self):
        result = find_airports(self.features, None, area=AREA)
        self.assertEqual(result["report"]["summary"]["gateways"], 0)
        xxah = by_id(result)
        self.assertEqual(len(xxah), 5)
        self.assertNotIn("XXGW", xxah)
        self.assertEqual(xxah["XXAH"]["runways"][0]["ends"][0]["elevation_m"]["status"], "estimated")

    def test_empty_inputs(self):
        for result in (find_airports([], None, area=AREA), find_airports([], None), find_airports([], {}, area=AREA)):
            self.assertEqual(result["airports"], [])
            self.assertEqual(result["report"]["summary"]["airports"], 0)
            self.assertEqual(result["version"], 1)
        # An area with other objects only.
        m = Map()
        m.way([(0.1, 0.1), (0.1, 0.11)], highway="residential")
        self.assertEqual(find_airports(features_from_xml(m.path()), None, area=AREA)["airports"], [])

    def test_far_airport_is_outside_the_area(self):
        result = find_airports(self.features, None, area=[0.6, 0.6, 0.7, 0.7])
        self.assertEqual(result["airports"], [])
        self.assertEqual(result["report"]["summary"]["outside_area"], 5)

    def test_military_and_duplicates(self):
        m = Map()
        m.node(0.1, 0.1, aeroway="aerodrome", military="airfield", name="Pine Field")
        m.ring(0.19, 0.19, 0.04, 0.04, landuse="military")
        m.node(0.2, 0.2, aeroway="aerodrome", name="Fenced Field")
        # One airport mapped twice: an area with a code and a node inside it with the same code.
        m.ring(0.05, 0.05, 0.02, 0.02, aeroway="aerodrome", icao="XXDD", name="Dup Field")
        m.node(0.06, 0.06, aeroway="aerodrome", icao="XXDD", iata="XDD")
        result = find_airports(features_from_xml(m.path()), None, area=AREA)
        kinds = {a["id"]: a["kind"] for a in result["airports"]}
        self.assertEqual(sorted(k["value"] for k in kinds.values()), ["military", "military", "regional_airport"])
        self.assertEqual(sorted(k["status"] for k in kinds.values()), ["derived", "estimated", "observed"])
        dup = next(a for a in result["airports"] if a["id"] == "XXDD")
        self.assertEqual(len(dup["osm"]), 2)
        self.assertEqual(dup["iata"]["value"], "XDD")
        self.assertEqual(dup["reference_point"]["status"], "observed")       # the mapped node beats the area centre

    def test_relation_and_pbf_readers_agree_with_xml(self):
        import osmium
        from osmium.osm import mutable

        m = Map()
        corners = [m.node(0.1, 0.1), m.node(0.12, 0.1), m.node(0.12, 0.12), m.node(0.1, 0.12)]
        outer = m.way_of(corners + [corners[0]])
        relation = ET.SubElement(m.root, "relation", id="900")
        ET.SubElement(relation, "member", type="way", ref=outer, role="outer")
        for k, v in (("type", "multipolygon"), ("aeroway", "aerodrome"), ("icao", "XXRL")):
            ET.SubElement(relation, "tag", k=k, v=v)
        m.way([(0.101, 0.101), offset(0.101, 0.101, 1200, 45)], aeroway="runway", ref="05/23")
        xml = features_from_xml(m.path())
        self.assertEqual({f["osm"] for f in xml if f["tags"].get("aeroway") == "aerodrome"}, {"relation/900"})
        self.assertEqual(by_id(find_airports(xml, None))["XXRL"]["runways"][0]["designators"], "05/23")
        with tempfile.TemporaryDirectory() as folder:
            pbf = Path(folder) / "x.pbf"
            writer = osmium.SimpleWriter(str(pbf))
            tags = lambda e: {t.get("k"): t.get("v") for t in e.findall("tag")}  # noqa: E731
            for e in sorted(m.root.findall("node"), key=lambda e: int(e.get("id"))):
                writer.add_node(mutable.Node(id=int(e.get("id")), tags=tags(e),
                                             location=(float(e.get("lon")), float(e.get("lat")))))
            for e in sorted(m.root.findall("way"), key=lambda e: int(e.get("id"))):
                writer.add_way(mutable.Way(id=int(e.get("id")), tags=tags(e),
                                           nodes=[int(n.get("ref")) for n in e.findall("nd")]))
            writer.add_relation(mutable.Relation(id=900, tags=tags(relation), members=[("w", int(outer), "outer")]))
            writer.close()
            pbf_features = read_features(pbf)
        self.assertEqual([(f["osm"], f["tags"], f["geometry"]["type"]) for f in pbf_features],
                         [(f["osm"], f["tags"], f["geometry"]["type"]) for f in xml])
        self.assertEqual(json.dumps(find_airports(xml, None), sort_keys=True),
                         json.dumps(find_airports(pbf_features, None), sort_keys=True))

    def test_heliport_keys_and_names(self):
        def pad(osm, lon, lat, **tags):
            return dict(osm=osm, tags=dict(aeroway="helipad", **tags),
                        geometry=dict(type="Point", coordinates=[lon, lat]))

        def place(osm, name, west, south, size, **tags):
            ring = [[west, south], [west + size, south], [west + size, south + size], [west, south + size],
                    [west, south]]
            return dict(osm=osm, tags=dict(name=name, **tags), geometry=dict(type="Polygon", coordinates=[ring]))

        hospital = place("way/500", "Birch Hospital", 0.10, 0.10, 0.004, amenity="hospital")
        campus = place("way/501", "Birch Care Campus", 0.099, 0.099, 0.0055, amenity="clinic")
        features = [
            hospital, campus,
            pad("node/10", 0.1015, 0.1015),                     # in the hospital and in the larger campus
            pad("node/9", 0.1016, 0.1015),                      # within 150 m of node/10: one heliport, key by number
            pad("node/20", 0.15, 0.15),                         # far from every named place
            pad("node/30", 0.2, 0.2, name="Own Name"),
            pad("node/40", 0.1050, 0.1020),                     # outside both places, 55 m from the campus edge
            place("way/502", "Far Hotel", 0.3, 0.3, 0.001, tourism="hotel"),
        ]
        result = find_airports(features, None, area=AREA)
        found = {a["id"]: a for a in result["airports"]}
        self.assertEqual(sorted(found), ["local-node-20", "local-node-30", "local-node-40", "local-node-9"])
        self.assertIn("local-node-9", found)                   # 9 before 10 by number, not by text
        self.assertNotIn("local-node-10", found)
        self.assertEqual(len(found["local-node-9"]["helipads"]), 2)
        for heliport in found.values():
            self.assertEqual(heliport["kind"]["value"], "heliport")
            self.assertIn("No ICAO code", heliport["notes"][0])
        self.assertEqual(found["local-node-9"]["name"], dict(
            value="Birch Hospital", status="derived", source="osm:way/500 name of the enclosing named place"))
        self.assertEqual(found["local-node-30"]["name"]["status"], "observed")
        self.assertEqual(found["local-node-30"]["name"]["value"], "Own Name")
        self.assertEqual(found["local-node-20"]["name"]["status"], "missing")      # too far from any named place
        near = found["local-node-40"]["name"]
        self.assertEqual((near["value"], near["status"]), ("Birch Care Campus", "derived"))
        self.assertIn("nearest", near["source"])
        # Keys do not change when unrelated features are added or the others are left out.
        alone = find_airports([hospital, pad("node/30", 0.2, 0.2, name="Own Name")], None, area=AREA)
        self.assertEqual([a["id"] for a in alone["airports"]], ["local-node-30"])
        more = find_airports(features + [pad("node/1", 0.25, 0.05), place("way/1", "Elsewhere", 0.25, 0.04, 0.003,
                                                                       amenity="hospital")], None, area=AREA)
        self.assertEqual(set(found) - {"local-node-1"}, {a["id"] for a in more["airports"]} - {"local-node-1"})
        self.assertEqual(json.dumps(find_airports(list(reversed(features)), None, area=AREA)),
                         json.dumps(result))

    def test_area_as_geojson_geometry(self):
        from shapely.geometry import box, mapping

        expected = json.dumps(find_airports(self.features, oa_rows(), area=box(*AREA)), sort_keys=True)
        self.assertEqual(expected, json.dumps(find_airports(self.features, oa_rows(), area=mapping(box(*AREA))),
                                              sort_keys=True))
        self.assertEqual(expected, json.dumps(self.result, sort_keys=True))

    def test_helpers(self):
        self.assertEqual(parse_ref("09L/27R"), ["09L", "27R"])
        self.assertEqual(parse_ref("1-19"), ["01", "19"])
        self.assertIsNone(parse_ref("N/S"))
        self.assertIsNone(parse_ref("00/18"))
        self.assertEqual(parse_designator("9r"), "09R")
        self.assertIsNone(parse_designator("H1"))

    def test_reader_discovers_from_files(self):
        with tempfile.TemporaryDirectory() as folder:
            for name, key in (("airports", "airports"), ("runways", "runways")):
                rows = oa_rows()[key]
                fields = sorted({k for row in rows for k in row})
                (Path(folder) / f"{name}.csv").write_text(
                    ",".join(fields) + "\n" + "\n".join(",".join(r.get(f, "") for f in fields) for r in rows) + "\n")
            tables = read_ourairports(folder)
            self.assertEqual(len(tables["airports"]), 5)
            from shapely.geometry import box

            result = discover(self.path, box(*AREA), ourairports=Path(folder), ourairports_date="2026-12-20")
            self.assertEqual(result["inputs"]["ourairports"]["date"], "2026-12-20")
            self.assertEqual(sorted(result["inputs"]["ourairports"]["files"]), ["airports.csv", "runways.csv"])
            self.assertEqual(result["airports"], self.result["airports"])
            with self.assertRaises(ValueError):
                read_ourairports(Path(folder) / "missing")
        self.assertEqual(read_features(self.path), self.features)


def write_tables(folder):
    folder.mkdir(exist_ok=True)
    for name in ("airports", "runways"):
        rows = oa_rows()[name]
        fields = sorted({k for row in rows for k in row})
        (folder / f"{name}.csv").write_text(
            ",".join(fields) + "\n" + "\n".join(",".join(r.get(f, "") for f in fields) for r in rows) + "\n")


class AirportCommands(CityCommands):
    """The command and the survey on the bundled examples and on a fictional area."""

    def area(self):
        fictional_map().path().rename(self.root / "gulf.osm")
        (self.root / "area.json").write_text(json.dumps(dict(
            id="gulf", title="Gulf of Guinea test area", bbox=AREA, osm_file="gulf.osm",
            source=dict(name="Invented test map", url="urn:test:gulf", license="CC0-1.0", date="2026-12-20",
                        status="Synthetic"),
            airports=dict(ourairports_dir="oa"))))
        write_tables(self.root / "oa")
        return self.root / "area.json"

    def test_examples_without_an_airport_write_an_empty_list(self):
        for name in ("harbor", "orchard"):
            out = self.output / f"{name}.json"
            self.assertIn("0 airports", self.cli("municipal", "airports", name, "--out", out))
            first = out.read_bytes()
            self.cli("municipal", "airports", name, "--out", out)
            self.assertEqual(first, out.read_bytes())
            data = json.loads(first)
            self.assertEqual((data["version"], data["airports"]), (1, []))
            self.assertEqual(data["inputs"], dict(ourairports=None))

    def test_command_with_ourairports_and_survey(self):
        config = self.area()
        out = self.output / "airports.json"
        said = self.cli("municipal", "airports", config, "--out", out, "--ourairports", self.root / "oa",
                        "--ourairports-date", "2026-12-20")
        self.assertIn("6 airports (5 mapped, 1 gateways), 4 disagreements", said)
        data = json.loads(out.read_text())
        self.assertEqual(data["sources"][0]["name"], "Invented test map")
        self.assertEqual(data["inputs"]["ourairports"]["license"], "Public domain")
        self.assertEqual(sorted(a["id"] for a in data["airports"])[:3], ["XXAH", "XXBR", "XXGW"])
        # The same inventory sits beside the others in a survey; the profile names the OurAirports folder.
        study = self.root / "study"
        self.cli("survey", config, "--out", study)
        survey = json.loads((study / "airports.json").read_text())
        self.assertEqual(survey["airports"], data["airports"])
        # Open data only: no OurAirports, so no gateway and no OurAirports fill.
        document = json.loads(config.read_text())
        del document["airports"]
        config.write_text(json.dumps(document))
        plain = self.output / "plain.json"
        self.cli("municipal", "airports", config, "--out", plain, "--map", self.root / "gulf.osm")
        self.assertEqual(len(json.loads(plain.read_text())["airports"]), 5)


if __name__ == "__main__":
    unittest.main()
