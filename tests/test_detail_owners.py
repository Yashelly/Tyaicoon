# SPDX-License-Identifier: GPL-3.0-or-later
import unittest

from shapely.geometry import box, mapping

from harness.detail_owners import apply, kept_outlines, merge, resolve, restore, seam_counts, summary


def square(x, y, size=0.0002):
    return mapping(box(x, y, x + size, y + size))


def scene(*buildings, architecture=(), shells=None):
    out = dict(
        buildings=dict(
            type="FeatureCollection",
            features=[
                dict(type="Feature", id=fid, geometry=geometry, properties={}) for fid, geometry in buildings
            ],
        ),
        architecture=[dict(target=t) for t in architecture],
    )
    if shells:
        out["atlas_join"] = dict(existing_building_shells=shells)
    return out


# Two district boxes overlapping between x = 0.9 and 1.1 (lon/lat units).
WEST, EAST = [0.0, 0.0, 1.1, 1.0], [0.9, 0.0, 2.0, 1.0]


class OwnerRuleTest(unittest.TestCase):
    def run_rule(self, west, east):
        scenes = dict(west=west, east=east)
        summaries = [summary("west", west, WEST), summary("east", east, EAST)]
        removed, rows = resolve(summaries)
        stored = {k: apply(s, removed.get(k)) for k, s in scenes.items()}
        after = [summary("west", stored["west"], WEST), summary("east", stored["east"], EAST)]
        return removed, rows, stored, seam_counts(after)

    def ids(self, scene):
        return [f["id"] for f in scene["buildings"]["features"]]

    def test_same_id_goes_to_the_first_scene_whose_box_covers_the_centroid(self):
        # Centroid at x = 1.05 lies in both boxes: the first configured scene (west) owns it.
        both = ("b-1", square(1.05, 0.5))
        # Centroid at x = 1.15 lies only in the east box, although the west scene emitted it too.
        east_only = ("b-2", square(1.15, 0.5))
        removed, _, stored, counts = self.run_rule(scene(both, east_only), scene(both, east_only))
        self.assertEqual(self.ids(stored["west"]), ["b-1"])
        self.assertEqual(self.ids(stored["east"]), ["b-2"])
        self.assertEqual(counts["ids_in_several_scenes"], 0)

    def test_centroid_outside_every_box_falls_back_to_the_first_holder(self):
        outside = ("b-3", square(1.0, 1.0001))  # north of both boxes, still emitted by both (intersects)
        _, _, stored, _ = self.run_rule(scene(outside), scene(outside))
        self.assertEqual(self.ids(stored["west"]), ["b-3"])
        self.assertEqual(self.ids(stored["east"]), [])

    def test_a_recipe_keeps_its_target_in_its_scene(self):
        both = ("b-1", square(1.05, 0.5))
        _, _, stored, _ = self.run_rule(scene(both), scene(both, architecture=["b-1"]))
        self.assertEqual(self.ids(stored["west"]), [])
        self.assertEqual(self.ids(stored["east"]), ["b-1"])
        self.assertEqual(stored["east"]["architecture"], [dict(target="b-1")])

    def test_dropping_a_same_id_copy_drops_its_duplicate_recipe(self):
        both = ("b-1", square(1.05, 0.5))
        _, _, stored, _ = self.run_rule(scene(both, architecture=["b-1"]), scene(both, architecture=["b-1"]))
        self.assertEqual(self.ids(stored["east"]), [])
        self.assertEqual(stored["east"]["architecture"], [])
        self.assertEqual(stored["west"]["architecture"], [dict(target="b-1")])

    def test_twins_under_different_ids_keep_the_centroid_scene(self):
        grpk = ("building-grpk-a", square(1.0, 0.5))
        osm = ("building-osm-way-1", square(1.00002, 0.50002))
        removed, rows, stored, counts = self.run_rule(scene(grpk), scene(osm))
        self.assertEqual(self.ids(stored["west"]), ["building-grpk-a"])
        self.assertEqual(self.ids(stored["east"]), [])
        self.assertEqual(rows[0]["owner_id"], "building-grpk-a")
        self.assertEqual(counts["overlapping_pairs"], 0)

    def test_twin_group_whose_union_centroid_is_east_goes_east(self):
        # Union centroid at x ~ 1.15: only the east box covers it, so the west copy is left out.
        grpk = ("building-grpk-a", square(1.08, 0.5, 0.14))
        osm = ("building-osm-way-1", square(1.081, 0.5, 0.14))
        _, _, stored, _ = self.run_rule(scene(grpk), scene(osm))
        self.assertEqual(self.ids(stored["west"]), [])
        self.assertEqual(self.ids(stored["east"]), ["building-osm-way-1"])

    def test_reviewed_shell_is_left_out_when_its_host_exists(self):
        host = (
            "building-grpk-h",
            square(1.15, 0.5),
        )  # in the east box only: the centroid rule alone favours east
        shell = ("building-osm-way-9", square(1.15, 0.5))
        _, rows, stored, _ = self.run_rule(
            scene(host), scene(shell, shells={"building-osm-way-9": ["building-grpk-h"]})
        )
        self.assertEqual(self.ids(stored["west"]), ["building-grpk-h"])
        self.assertEqual(self.ids(stored["east"]), [])
        self.assertTrue(rows[0]["reason"].startswith("reviewed shell"))

    def test_a_recipe_on_both_twins_is_not_dropped_and_the_gate_reports_it(self):
        grpk = ("building-grpk-a", square(1.0, 0.5))
        osm = ("building-osm-way-1", square(1.0, 0.5))
        _, _, stored, counts = self.run_rule(
            scene(grpk, architecture=["building-grpk-a"]), scene(osm, architecture=["building-osm-way-1"])
        )
        self.assertEqual(counts["overlapping_pairs"], 1)
        summaries = [summary("west", stored["west"], WEST), summary("east", stored["east"], EAST)]
        allowed = [dict(a="building-osm-way-1", b="building-grpk-a", reason="test")]
        self.assertEqual(seam_counts(summaries, allowed)["overlapping_pairs"], 0)

    def test_small_overlap_is_not_a_twin(self):
        a = ("building-grpk-a", square(1.0, 0.5))
        b = ("building-osm-way-1", square(1.00015, 0.5))  # a quarter of the footprint
        removed, _, stored, counts = self.run_rule(scene(a), scene(b))
        self.assertEqual(removed, {})
        self.assertEqual(counts["overlapping_pairs"], 0)

    def test_unchanged_scene_is_returned_as_is(self):
        s = scene(("b-1", square(0.1, 0.1)))
        self.assertIs(apply(s, {}), s)

    def test_rule_is_deterministic(self):
        both = ("b-1", square(1.05, 0.5))
        grpk = ("building-grpk-a", square(1.0, 0.5))
        osm = ("building-osm-way-1", square(1.00002, 0.50002))
        first = self.run_rule(scene(both, grpk), scene(both, osm))[:2]
        second = self.run_rule(scene(both, grpk), scene(both, osm))[:2]
        self.assertEqual(first, second)


def props(
    height=9.6,
    status="Synthetic",
    context="mixed",
    family="brick",
    roof_shape=None,
    roof_source=None,
    finish=None,
    area=400.0,
):
    out = dict(
        height_m=height,
        height_status=status,
        height_method="m",
        height_source="s",
        footprint_area_m2=area,
        footprint_source="src",
        roof_shape=roof_shape,
        roof_source=roof_source,
        building_type="apartments",
        fabric=dict(context=context, family=family, roof="gabled"),
    )
    if finish:
        out["finish"] = finish
    return out


def featured(fid, geometry, properties):
    return dict(type="Feature", id=fid, geometry=geometry, properties=properties)


SMALL = [0.95, 0.0, 1.1, 1.0]  # a more specific scene than WEST


class MergeTest(unittest.TestCase):
    cell = staticmethod(lambda lon, lat: (0, 0))

    def merged(self, centre, other, centre_configured=True, other_configured=False, other_box=SMALL):
        a = dict(buildings=dict(features=[centre]), architecture=[])
        b = dict(buildings=dict(features=[other]), architecture=[])
        sums = [
            summary("centre", a, WEST, centre_configured),
            summary("district", b, other_box, other_configured),
        ]
        removed, rows = resolve(sums)
        return merge(sums, rows, self.cell), removed

    def test_groups_follow_evidence_rank_and_ties_go_to_the_specific_scene(self):
        centre = featured(
            "building-grpk-a",
            square(1.0, 0.5),
            props(height=6.4, status="Estimated", context="timber", family="timber"),
        )
        district = featured(
            "building-osm-way-1",
            square(0.99999, 0.49999, 0.00022),
            props(height=9.6, status="Synthetic", roof_shape="hipped", roof_source="osm"),
        )
        (changes, records), removed = self.merged(centre, district)
        self.assertEqual(removed, {"district": {"building-osm-way-1": "twin under another id, group owner"}})
        groups = records[0]["groups"]
        self.assertEqual(groups["height"]["scene"], "centre")  # Estimated beats Synthetic
        self.assertEqual(groups["roof"]["scene"], "district")  # mapped roof beats none
        self.assertEqual(groups["facade"]["scene"], "centre")  # configured zone beats the code fallback
        self.assertEqual(groups["outline"]["scene"], "district")  # tie: the smaller scene
        merged, geometry = changes["centre"]["building-grpk-a"]
        self.assertEqual(
            (merged["height_m"], merged["roof_shape"], merged["fabric"]["context"]), (6.4, "hipped", "timber")
        )
        self.assertEqual(geometry, district["geometry"])

    def test_a_scene_default_beats_a_mixed_default_of_a_smaller_scene(self):
        centre = featured("building-osm-way-2", square(1.0, 0.5), props(context="timber", family="timber"))
        district = featured("building-osm-way-2", square(1.0, 0.5), props(context="mixed", family="brick"))
        (changes, records), _ = self.merged(
            centre, district, centre_configured={"default": "timber"}, other_configured={"default": "mixed"}
        )
        self.assertEqual(records[0]["groups"]["facade"]["scene"], "centre")
        self.assertEqual((records[0]["groups"]["facade"]["rank"],), (2,))

    def test_a_zone_and_a_scene_default_tie_and_the_smaller_scene_wins(self):
        centre = featured("building-osm-way-2", square(1.0, 0.5), props(context="office", family="brick"))
        district = featured("building-osm-way-2", square(1.0, 0.5), props(context="timber", family="timber"))
        entry = {"default": "mixed", "zones": [{"bbox": [0, 0, 2, 1], "context": "office"}]}
        (_, records), _ = self.merged(
            centre, district, centre_configured=entry, other_configured={"default": "timber"}
        )
        self.assertEqual(records[0]["groups"]["facade"]["rank"], 2)
        self.assertEqual(records[0]["groups"]["facade"]["scene"], "district")

    def test_mapped_wall_finish_wins_the_facade(self):
        centre = featured("building-grpk-a", square(1.0, 0.5), props(context="timber", family="panel"))
        district = featured("building-osm-way-1", square(1.0, 0.5), props(finish={"wall_material": "brick"}))
        (changes, records), _ = self.merged(centre, district)
        self.assertEqual(records[0]["groups"]["facade"]["scene"], "district")
        self.assertEqual(changes["centre"]["building-grpk-a"][0]["finish"], {"wall_material": "brick"})

    def test_outline_that_would_uncover_ground_is_not_used(self):
        centre = featured("building-grpk-a", square(1.0, 0.5, 0.0003), props())
        district = featured(
            "building-osm-way-1", square(1.0, 0.5, 0.00025), props()
        )  # IoU 0.69, 31 % of the owner left out
        (_, records), _ = self.merged(centre, district)
        self.assertEqual(records[0]["groups"]["outline"]["scene"], "centre")

    def test_outline_that_would_leave_the_leaf_is_not_used(self):
        centre = featured("building-grpk-a", square(1.0, 0.5), props())
        district = featured("building-osm-way-1", square(1.00002, 0.5), props())
        sums = [
            summary("centre", dict(buildings=dict(features=[centre])), WEST, True),
            summary("district", dict(buildings=dict(features=[district])), SMALL),
        ]
        removed, rows = resolve(sums)
        cell = lambda lon, lat: (int(lon > 1.00011), 0)  # the two centroids fall in different leaves
        _, records = merge(sums, rows, cell)
        self.assertEqual(records[0]["groups"]["outline"]["scene"], "centre")

    def test_one_outline_over_several_pieces_is_not_merged(self):
        centre = featured("building-grpk-a", square(1.0, 0.5, 0.0001), props(status="Estimated"))
        district = featured(
            "building-osm-way-1", square(1.0, 0.5, 0.0003), props(roof_shape="hipped", roof_source="osm")
        )
        (changes, records), removed = self.merged(centre, district)
        self.assertEqual(records, [])
        self.assertEqual(changes, {})

    def test_identical_copies_change_nothing(self):
        f = featured("b-1", square(1.05, 0.5), props())
        (changes, records), _ = self.merged(f, dict(f))
        self.assertEqual(changes, {})
        self.assertEqual(len(records), 1)

    def test_restoring_keeps_only_the_uncovered_part(self):
        piece = featured("building-grpk-a", square(1.0, 0.5, 0.0002), props(status="Estimated"))
        hotel = featured("building-osm-way-1", mapping(box(1.0, 0.5, 1.0006, 0.5002)), props())
        sums = [
            summary("centre", dict(buildings=dict(features=[piece])), WEST, True),
            summary("district", dict(buildings=dict(features=[hotel])), SMALL),
        ]
        removed, rows = resolve(sums)
        self.assertIn("building-osm-way-1", removed["district"])
        restored, records = restore(
            sums, removed, [dict(id="building-osm-way-1", reason="test")], kept_outlines(sums, removed, {})
        )
        feature = restored["district"]["building-osm-way-1"]
        self.assertAlmostEqual(records[0]["restored_m2"] / records[0]["outline_m2"], 2 / 3, delta=0.05)
        stored = apply(
            dict(buildings=dict(features=[hotel])), removed["district"], restored=restored["district"]
        )
        after = [
            summary("centre", dict(buildings=dict(features=[piece])), WEST),
            summary("district", stored, SMALL),
        ]
        self.assertEqual(seam_counts(after)["overlapping_pairs"], 0)
        self.assertTrue(feature["properties"]["footprint_method"].startswith("Derived"))

    def test_restoring_a_kept_building_is_an_error(self):
        f = featured("b-1", square(0.1, 0.1), props())
        sums = [summary("centre", dict(buildings=dict(features=[f])), WEST)]
        removed, _ = resolve(sums)
        with self.assertRaises(ValueError):
            restore(sums, removed, [dict(id="b-1")], kept_outlines(sums, removed, {}))


FIT = dict(
    always_fit=["school"],
    use_families={"residential": ["brick", "plaster", "timber", "panel"]},
    use_excluded_contexts={"residential": ["office", "market"]},
    size_fit=dict(contexts=["office", "estate", "market"], min_height_m=10),
)


def used(p, use, evidence="Derived from registered purpose and unique footprint containment"):
    p["activity"] = dict(use=use, useEvidence=evidence)
    return p


class FacadeFitTest(unittest.TestCase):
    def choose(self, zone_props, scene_props, zone_entry=None):
        zone = featured("building-osm-way-3", square(1.0, 0.5), zone_props)
        plain = featured("building-osm-way-3", square(1.0, 0.5), scene_props)
        a = dict(buildings=dict(features=[zone]))
        b = dict(buildings=dict(features=[plain]))
        sums = [
            summary(
                "zoned",
                a,
                SMALL,
                zone_entry or {"default": "mixed", "zones": [{"bbox": [0, 0, 2, 1], "context": "office"}]},
            ),
            summary("plain", b, WEST, None),
        ]
        removed, rows = resolve(sums)
        return merge(sums, rows, lambda lon, lat: (0, 0), FIT)[1][0]["groups"]["facade"]

    def test_a_known_residential_use_beats_an_office_zone(self):
        g = self.choose(
            used(props(height=15, context="office", family="office"), "residential"),
            used(props(height=15, context="mixed", family="brick"), "residential"),
        )
        self.assertEqual((g["scene"], g["fits"], g["use"]), ("plain", True, "residential"))

    def test_an_office_zone_wins_for_a_tall_building_of_unknown_use(self):
        g = self.choose(
            props(height=25, context="office", family="office"),
            props(height=25, context="mixed", family="brick"),
        )
        self.assertEqual((g["scene"], g["fits"], g["use"]), ("zoned", True, None))

    def test_an_office_zone_does_not_flatten_a_small_house_of_unknown_use(self):
        g = self.choose(
            props(height=6.4, context="office", family="brick"),
            props(height=6.4, context="mixed", family="brick"),
        )
        self.assertEqual(g["scene"], "plain")

    def test_when_no_copy_fits_the_more_specific_scene_is_kept(self):
        g = self.choose(
            used(props(height=15, context="office", family="office"), "residential"),
            used(props(height=15, context="mixed", family="hall"), "residential"),
        )
        self.assertEqual((g["scene"], g["fits"]), ("zoned", False))

    def test_a_small_house_of_known_use_does_not_take_a_flat_zone_context(self):
        g = self.choose(
            used(props(height=6, context="estate", family="brick"), "residential"),
            used(props(height=6, context="mixed", family="brick"), "residential"),
            {"default": "estate"},
        )
        self.assertEqual(g["scene"], "plain")  # a 6 m house does not fit the estate context

    def test_a_zone_compatible_with_the_use_still_ranks_above_a_fallback(self):
        g = self.choose(
            used(props(height=12, context="historic", family="plaster"), "residential"),
            used(props(height=12, context="mixed", family="brick"), "residential"),
            {"default": "historic"},
        )
        self.assertEqual((g["scene"], g["fits"]), ("zoned", True))

    def test_a_registered_use_beats_a_mapped_type(self):
        from harness.detail_owners import building_use

        by = {
            "a": {
                "properties": {
                    "x": {"activity": {"use": "office", "useEvidence": "Derived from mapped building type"}}
                }
            },
            "b": {
                "properties": {
                    "x": {
                        "activity": {"use": "residential", "useEvidence": "Derived from registered purpose"}
                    }
                }
            },
        }
        self.assertEqual(building_use([("a", "x"), ("b", "x")], by), "residential")


class GateTest(unittest.TestCase):
    def test_gate_fails_on_a_seam_and_passes_with_an_allowed_pair(self):
        from harness.street_atlas import detail_seams_gate

        grpk = ("building-grpk-a", square(1.0, 0.5))
        osm = ("building-osm-way-1", square(1.0, 0.5))
        summaries = [summary("west", scene(grpk), WEST), summary("east", scene(osm), EAST)]
        with self.assertRaises(ValueError):
            detail_seams_gate({}, summaries, [])
        allowed = dict(
            detail_seams=dict(allowed=[dict(a="building-grpk-a", b="building-osm-way-1", reason="test")])
        )
        stats = detail_seams_gate(allowed, summaries, [])
        self.assertEqual(
            (stats["ids_in_several_scenes"], stats["overlapping_pairs"], stats["allowed"]), (0, 0, 1)
        )

    def test_gate_counts_a_repeated_id(self):
        from harness.street_atlas import detail_seams_gate

        both = ("b-1", square(1.05, 0.5))
        with self.assertRaises(ValueError):
            detail_seams_gate(
                {}, [summary("west", scene(both), WEST), summary("east", scene(both), EAST)], []
            )


if __name__ == "__main__":
    unittest.main()
