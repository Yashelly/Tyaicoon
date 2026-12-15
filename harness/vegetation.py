# SPDX-License-Identifier: GPL-3.0-or-later
"""Map individual trees and record the evidence for their dimensions."""

import math
from hashlib import sha256

from .geography_osm import OSM_SOURCE

FORMS = {
    "tilia": "lime",
    "betula": "birch",
    "populus": "columnar",
    "thuja": "columnar",
    **dict.fromkeys(("pinus", "picea", "taxus", "abies", "larix", "chamaecyparis", "pseudotsuga"), "conifer"),
}


def _metres(value):
    """Accept bare metric OSM lengths and the explicit metre suffix; ignore unsupported units."""
    try:
        metres = float(str(value).strip().removesuffix("m").strip())
        return metres if math.isfinite(metres) and metres > 0 else None
    except (TypeError, ValueError):
        return None


def _variation(identifier):
    return int.from_bytes(sha256(identifier.encode()).digest()[:4], "big") / 2**32


def _finish(
    identifier, coordinates, properties, position, species, height, trunk, crown, estimated_height=None
):
    form = properties["form"]
    scale = _variation(identifier)
    model_height = height or estimated_height or (6.2 + 5.2 * scale)
    if form == "stump":
        height = None
        model_height = 0.28
    spread = {"lime": 0.57, "columnar": 0.33, "conifer": 0.44, "birch": 0.46}.get(form, 0.62)
    model_trunk = trunk or max(0.055, model_height * (0.021 + 0.008 * scale))
    model_crown = crown or max(0.16, model_height * spread * (0.87 + 0.26 * scale))
    if form in {"dead", "stump"}:
        crown = None
        model_crown = model_trunk if form == "stump" else model_height * 0.35
    fallback = "Synthetic" if position == "Synthetic" else "Estimated"
    properties.update(
        kind="tree",
        height_m=round(model_height, 2),
        crown_diameter_m=round(model_crown, 2),
        trunk_diameter_m=round(model_trunk, 3),
        evidence=dict(
            position=position,
            species=species,
            height="Observed" if height else fallback,
            trunk="Observed" if trunk else fallback,
            crown="Observed" if crown else fallback,
        ),
    )
    return {
        "type": "Feature",
        "id": identifier,
        "geometry": {"type": "Point", "coordinates": coordinates},
        "properties": properties,
    }


def _osm_observation(feature):
    p = feature["properties"]
    genus = p.get("genus") or (p.get("species") or "").split(" ")[0] or None
    form = FORMS.get(
        (genus or "").lower(), "conifer" if p.get("leaf_type") == "needleleaved" else "broadleaf"
    )
    circumference = _metres(p.get("circumference"))
    return dict(
        form=form,
        genus=genus,
        species=p.get("species"),
        leafType=p.get("leaf_type"),
        osmId=p["osmId"],
        osmTimestamp=p.get("sourceTimestamp"),
        sourceUrl=OSM_SOURCE["url"],
    ), (
        _metres(p.get("height")),
        circumference / math.pi if circumference else None,
        _metres(p.get("diameter_crown")),
    )


def trees(features):
    for feature in features:
        if feature["properties"]["kind"] == "tree":
            props, sizes = _osm_observation(feature)
            yield _finish(
                feature["id"],
                feature["geometry"]["coordinates"],
                props,
                "Observed",
                "Observed" if props.get("species") else "Estimated",
                *sizes,
            )
