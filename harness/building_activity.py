# SPDX-License-Identifier: GPL-3.0-or-later
"""Map common tags to a building use."""

USES = {
    "residential": "apartments residential house detached semidetached_house terrace dormitory bungalow",
    "office": "office offices",
    "retail": "retail supermarket kiosk mall",
    "industrial": "industrial warehouse factory",
    "public": "school hospital clinic university college kindergarten civic public government church chapel cathedral",
    "hotel": "hotel hostel guest_house",
    "service": "garage garages shed roof carport service transformer_tower",
    "mixed": "mixed mixed_use",
}
USE_FOR = {tag: category for category, tags in USES.items() for tag in tags.split()}


def building_tags(tags):
    return {
        key: value
        for key, value in tags.items()
        if key
        in {
            "name",
            "name:en",
            "level",
            "building",
            "building:use",
            "disused",
            "abandoned",
            "construction",
            "opening_hours",
            "addr:street",
            "addr:place",
            "addr:housenumber",
            "office",
            "amenity",
            "shop",
            "tourism",
        }
        or key in {"abandoned:building", "disused:building", "demolished:building"}
    }


def standing_building(tags):
    if tags.get("building") == "no" or any(
        tags.get(k) not in (None, "no") for k in ("demolished:building", "razed:building")
    ):
        return None
    return next(
        (
            tags[k]
            for k in ("building", "abandoned:building", "disused:building")
            if tags.get(k) not in (None, "no")
        ),
        None,
    )


def mapped_use(raw):
    categories = {USE_FOR.get(part.strip(), "unknown") for part in (raw or "").split(";")}
    if "unknown" in categories:
        return "unknown"
    return categories.pop() if len(categories) == 1 else "mixed"
