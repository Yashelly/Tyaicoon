# SPDX-License-Identifier: GPL-3.0-or-later
"""Public traffic controls with separate feature, position and direction evidence."""


def point_feature(key, xy, kind, **properties):
    return {
        "type": "Feature",
        "id": key,
        "geometry": {"type": "Point", "coordinates": list(xy)},
        "properties": {"kind": kind, **{k: v for k, v in properties.items() if v is not None}},
    }


def osm_controls(ref, xy, tags):
    base = dict(
        osmId=ref,
        source=f"https://www.openstreetmap.org/node/{ref}",
        evidence="Observed",
        position="Mapped node",
        appearance="Synthetic",
    )
    if (
        tags.get("highway") == "traffic_signals"
        or tags.get("crossing") == "traffic_signals"
        or tags.get("crossing:signals") == "yes"
    ):
        yield point_feature(
            f"osm-node-{ref}-regulation",
            xy,
            "regulated",
            **base,
            purpose="Signal-controlled crossing or junction",
            direction=tags.get("traffic_signals:direction") or tags.get("direction"),
        )
    for key in ("traffic_sign", "traffic_sign:forward", "traffic_sign:backward"):
        if key not in tags:
            continue
        for index, code in enumerate(tags[key].split(";")):
            yield point_feature(
                f"osm-node-{ref}-{key}-{index}",
                xy,
                "sign",
                **base,
                code=code.strip(),
                direction=tags.get("direction") or key.partition(":")[2] or "Unknown",
            )
    if tags.get("highway") in {"give_way", "stop"} and not any(k.startswith("traffic_sign") for k in tags):
        yield point_feature(
            f"osm-node-{ref}-sign",
            xy,
            "sign",
            **(base | {"position": "Estimated at mapped control node", "evidence": "Derived"}),
            code=tags["highway"],
            direction=tags.get("direction", "Unknown"),
        )
