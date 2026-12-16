# SPDX-License-Identifier: GPL-3.0-or-later
"""A dated ferry and a fictional river, with an island in the path."""

from pathlib import Path
import tempfile
import unittest
from zipfile import ZipFile

from shapely.geometry import Polygon, mapping, shape

from harness.hydrography import add_water_service
from harness.river_service import ferry_trip


class SeasonalRoute(unittest.TestCase):
    def test_calendar_shape_and_landings(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "service.zip"
            with ZipFile(path, "w") as archive:
                archive.writestr("routes.txt", "route_id,route_type,route_short_name\nf,4,Bay\n")
                archive.writestr("calendar_dates.txt", "service_id,date,exception_type\ns,20260604,1\n")
                archive.writestr("trips.txt", "route_id,service_id,trip_id,shape_id\nf,s,t,x\n")
                archive.writestr("shapes.txt", "shape_id,shape_pt_sequence,shape_pt_lon,shape_pt_lat\n"
                                 "x,1,-.002,0\nx,2,.002,0\n")
                archive.writestr("stops.txt", "stop_id,stop_lon,stop_lat,stop_name\na,-.002,0,One\nb,.002,0,Two\n")
                archive.writestr("stop_times.txt", "trip_id,stop_sequence,stop_id\nt,1,a\nt,2,b\n")
            with self.assertRaisesRegex(ValueError, "No matching ferry"):
                ferry_trip(path, "f", "2026-06-05")
            wet = Polygon([(-.003,-.001),(.003,-.001),(.003,.001),(-.003,.001)],
                          [[(-.0003,-.0002),(.0003,-.0002),(.0003,.0002),(-.0003,.0002)]])
            features = [dict(id="river", geometry=mapping(wet), properties=dict(role="surface", waterType="river"))]
            scene = dict(bbox=list(wet.bounds), hydrography=dict(features=features))
            profile = dict(version=1, scenarioDate="2026-06-04", gtfs_file=path.name, route_id="f",
                           start_near=[-.002,0], river="Bay", navigation_map="urn:test:map",
                           source=dict(name="Fixture", status="Synthetic", date="2026-06-04",
                                       license="GPL-3.0-or-later", url="urn:test:ferry"))
            add_water_service(scene, profile, folder=path.parent)
            self.assertEqual(len([f for f in features if f["properties"]["role"] == "pier"]), 2)
            self.assertGreaterEqual(len([f for f in features if f["properties"]["role"] == "route"]), 2)
            for item in features[1:]:
                self.assertTrue(wet.buffer(1e-10).covers(shape(item["geometry"])))
