# SPDX-License-Identifier: GPL-3.0-or-later
"""Compile directional mode access and OSM turn restrictions into the offline graph."""

MODES = {"foot": 1, "bicycle": 2, "motorcar": 4}
DENIED = {"no", "private", "customers", "permit", "agricultural", "forestry", "delivery", "destination"}
ALLOWED = {"yes", "designated", "permissive", "official", "public"}


def mode_access(tags, mode, default, direction=None):
    keys = ["access"]
    if mode != "foot":
        keys.append("vehicle")
    if mode == "motorcar":
        keys.append("motor_vehicle")
    keys.append(mode)
    for key in keys:
        for field in [key, f"{key}:{direction}"] if direction else [key]:
            value = tags.get(field)
            if value in DENIED or value in {"use_sidepath", "dismount"}:
                default = False
            if value in ALLOWED:
                default = True
    return default


def direction_masks(tags):
    highway = tags["highway"]
    fast = highway.split("_")[0] in {"motorway", "trunk"}
    defaults = {
        "foot": not fast and highway not in {"cycleway", "bridleway", "busway", "bus_guideway"},
        "bicycle": not fast and highway not in {"steps", "footway", "pedestrian", "busway", "bus_guideway"},
        "motorcar": highway
        not in {
            "footway",
            "steps",
            "pedestrian",
            "path",
            "bridleway",
            "cycleway",
            "busway",
            "bus_guideway",
            "corridor",
            "platform",
        },
    }
    masks = []
    for direction in ("forward", "backward"):
        mask = 0
        for mode, bit in MODES.items():
            allowed = mode_access(tags, mode, defaults[mode], direction)
            default = (
                "yes" if tags.get("junction") == "roundabout" or highway.split("_")[0] == "motorway" else "no"
            )
            oneway = tags.get("oneway", default) if mode != "foot" else "no"
            oneway = tags.get(f"oneway:{mode}", oneway)
            if mode == "bicycle" and any(
                v.startswith("opposite") for k, v in tags.items() if k.startswith("cycleway")
            ):
                oneway = "no"
            if (
                oneway == "-1"
                and direction == "forward"
                or oneway in {"yes", "1", "true"}
                and direction == "backward"
            ):
                allowed = False
            # A confirmed directional no-entry sign on the way applies to that approach.
            sign = tags.get(f"traffic_sign:{direction}", "").lower().split(";")
            if mode != "foot" and any(v.strip() in {"no_entry", "lt:301"} for v in sign):
                allowed = False
            keys = (
                ["access", mode]
                + (["vehicle"] if mode != "foot" else [])
                + (["motor_vehicle"] if mode == "motorcar" else [])
            )
            for k in keys:
                if any(
                    tags.get(field, "").partition("@")[0].strip() in DENIED
                    for field in (f"{k}:conditional", f"{k}:{direction}:conditional")
                ):
                    allowed = False
            if allowed:
                mask |= bit
        masks.append(mask)
    return masks


def node_mask(tags):
    barrier = tags.get("barrier")
    hard = barrier in {
        "wall",
        "fence",
        "retaining_wall",
        "block",
        "bollard",
        "bus_trap",
        "cycle_barrier",
        "stile",
    }
    return sum(
        bit
        for mode, bit in MODES.items()
        if mode_access(
            tags,
            mode,
            not hard or (mode != "motorcar" and barrier not in {"wall", "fence", "retaining_wall"}),
        )
    )


def turn_rules(relation):
    tags = dict(relation.tags)
    if tags.get("type") != "restriction":
        return []
    members = list(relation.members)
    origins = [m.ref for m in members if m.role == "from" and m.type == "w"]
    ends = [m.ref for m in members if m.role == "to" and m.type == "w"]
    via = [m.ref for m in members if m.role == "via" and m.type == "w"]
    nodes = [m.ref for m in members if m.role == "via" and m.type == "n"]
    if not via and len(nodes) != 1:
        return []
    rules = []
    for mode, bit in MODES.items():
        exceptions = tags.get("except", "").split(";")
        if mode in exceptions or mode == "motorcar" and "motor_vehicle" in exceptions:
            continue
        value = tags.get(f"restriction:{mode}")
        if mode == "motorcar":
            value = value or tags.get("restriction:motor_vehicle")
        if not value and mode != "foot":
            value = tags.get("restriction")
        if value and value.startswith(("only_", "no_")):
            for origin in origins:
                for end in ends:
                    rules.append(
                        dict(
                            id=relation.id,
                            modes=bit,
                            via=nodes[0] if nodes else None,
                            ways=[origin, *via, end],
                            rule=value,
                        )
                    )
    return rules
