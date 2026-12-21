# SPDX-License-Identifier: GPL-3.0-or-later
import unittest

from harness import experience


class SeasonTest(unittest.TestCase):
    scene = {"bbox": [0, 0, 0.01, 0.01]}
    south = dict(spring="09-01", summer="12-01", autumn="03-01", winter="06-01")

    def test_calendar_is_optional_and_preserved_in_the_manifest(self):
        self.assertNotIn("seasons", experience.derive(self.scene))
        block = experience.derive(self.scene, {"seasons": self.south})
        experience.validate(block, self.scene)
        self.assertEqual(block["seasons"], self.south)
        self.assertEqual(block["origin"]["seasons"], "configured")

    def test_invalid_calendar(self):
        invalid = [None, {}, dict(self.south, fall="03-01")]
        for day in (3, "3-01", "02-29", "04-31", "W09-1", "06-01", "08-01"):
            invalid.append(dict(self.south, autumn=day))
        for starts in invalid:
            with self.subTest(starts=starts), self.assertRaisesRegex(ValueError, "experience.seasons"):
                experience.validate(experience.derive(self.scene, {"seasons": starts}), self.scene)


class WeatherTest(unittest.TestCase):
    scene = {"bbox": [0, 0, 0.01, 0.01]}
    snow = {"url": "/api/snow", "stations": ["00101", "00102"], "hours": 24, "attribution": "Synthetic"}

    def test_snow_feed_is_optional_and_preserved_in_the_manifest(self):
        self.assertNotIn("weather", experience.derive(self.scene))
        block = experience.derive(self.scene, {"weather": {"snow": self.snow}})
        experience.validate(block, self.scene)
        self.assertEqual(block["weather"], {"snow": self.snow})
        self.assertEqual(block["origin"]["weather"], "configured")

    def test_invalid_snow_feed(self):
        invalid = [None, {"rain": {}}, {"snow": {"stations": ["00101"]}}]
        for change in (
            {"stations": []},
            {"stations": "00101"},
            {"stations": [101]},
            {"stations": ["0101"]},
            {"stations": ["00101"] * 9},
            {"hours": 0},
            {"hours": "24"},
            {"interval": 60},
            {"colour": "white"},
        ):
            invalid.append({"snow": dict(self.snow, **change)})
        for weather in invalid:
            with self.subTest(weather=weather), self.assertRaisesRegex(ValueError, "experience.weather"):
                experience.validate(experience.derive(self.scene, {"weather": weather}), self.scene)
