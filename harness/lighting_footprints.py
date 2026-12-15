# SPDX-License-Identifier: GPL-3.0-or-later
"""Reconcile lamp positions with the above-ground footprints used by the scene."""

from shapely import STRtree, transform, union_all
from shapely.geometry import shape

from .buildings import projection


def resolve_building_mounts(lamps, buildings):
    if not buildings or not lamps:
        return
    if not buildings:
        return
    TO_METRIC, _ = projection(shape(buildings[0]["geometry"]).bounds)
    footprints = [transform(shape(f["geometry"]), TO_METRIC, interleaved=False) for f in buildings]
    index = STRtree(footprints)
    for lamp in lamps:
        props = lamp["properties"]
        if props.get("bridgeOutline") or props["style"] == "unresolved-mount":
            continue
        point = transform(shape(lamp["geometry"]), TO_METRIC, interleaved=False)
        # Allow for an estimated twin arm projecting 1.12 m from its shaft in the viewer.
        clearance = (
            1.2
            if props["style"] == "twin-lantern"
            and not props.get("constructionId")
            and not props.get("osmLamp")
            else 0
        )
        hits = index.query(point, predicate="dwithin", distance=clearance)
        if not len(hits):
            continue
        owner = min(hits, key=lambda i: (footprints[i].distance(point), buildings[i]["id"]))
        if props["style"] == "wall" and footprints[owner].boundary.distance(point) <= 0.6:
            continue
        props.update(
            style="unresolved-mount",
            heads=[],
            height=None,
            heightEvidence="Unknown",
            buildingConflict=buildings[owner]["id"],
            appearanceEvidence="Mounting unverified at an above-ground building footprint",
        )


def resolve_near_bridge_mounts(lamps, geography, water, margins):
    """Review unsupported pole estimates on the water just outside a mapped deck."""
    from .street_lighting import bridge_mount

    rivers = union_all(
        [
            shape(feature["geometry"])
            for feature in water
            if feature["properties"]["role"] == "surface" and feature["properties"]["waterType"] == "river"
        ]
    )
    decks = {feature["id"]: feature for feature in geography if feature["id"] in margins}
    for target, deck in decks.items():
        ways = {
            feature["properties"]["osmId"]
            for feature in geography
            if feature["properties"].get("deck_outline_id") == target
        }
        TO_METRIC, _ = projection(shape(deck["geometry"]).bounds)
        review_area = transform(shape(deck["geometry"]), TO_METRIC, interleaved=False).buffer(margins[target])
        for lamp in lamps:
            properties = lamp["properties"]
            if (
                properties.get("way") not in ways
                or not properties.get("heads")
                or properties.get("bridgeOutline")
                or properties.get("osmLamp")
                or properties.get("constructionId")
            ):
                continue
            point = shape(lamp["geometry"])
            if rivers.covers(point) and review_area.covers(transform(point, TO_METRIC, interleaved=False)):
                properties["bridgeOutline"] = deck["properties"]["osmId"]
                bridge_mount(properties, None, None)
