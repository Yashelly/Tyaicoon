# SPDX-License-Identifier: GPL-3.0-or-later
"""Use the city traffic adapters on a regular bounded scene build."""

import json
from collections import Counter

from shapely.geometry import Point, box

from .control_placement import place_controls, stack_signs
from .geography_osm import PATHS, ROADS, _tags, area_document
from .street_signs import matched_faces, register_signs, way_signs
from .street_space import StreetIndex
from .traffic_controls import municipal_signals


def add_area_controls(context, features, metrics):
    spec = json.loads(context.reference(context.config["traffic_controls_file"]).read_text())
    bounds = box(*context.bbox)
    nearby, stats = municipal_signals(context, bounds.buffer(0.0007), spec)
    nodes, raw, _ = area_document(context)
    ways = []
    for key, way in raw.items():
        tags = _tags(way)
        if tags.get("highway") not in ROADS | PATHS or tags.get("area") == "yes":
            continue
        refs = [node.get("ref") for node in way.findall("nd")]
        if len(refs) >= 2:
            ways.append((int(key), tags, [nodes[ref] for ref in refs], list(map(int, refs))))
    controls = [f for f in features if f["properties"]["kind"] in {"sign", "regulated"}]
    if register := spec.get("sign_register"):
        controls.extend(register_signs(context, bounds, register))
        metrics["sources"].append(
            dict(name="Road sign register", url=register["url"], license=register["terms"])
        )
    controls.extend(way_signs(ways, controls, bounds))
    project = StreetIndex(context.bbox).project
    estimates = place_controls(ways, controls, nearby, project, bounds)
    controls.extend(f for f in nearby if bounds.covers(Point(f["geometry"]["coordinates"])))
    stats["included"] = sum(f["properties"]["kind"] == "signal" for f in controls)
    controls.extend(estimates)
    suppressed = matched_faces(controls, project)
    controls = [f for f in controls if f["id"] not in suppressed]
    stack_signs(controls)
    features[:] = [f for f in features if f["properties"]["kind"] not in {"sign", "regulated"}] + controls
    metrics["vectorCounts"] = dict(Counter(f["properties"]["kind"] for f in features))
    metrics["signalInventory"] = stats
    metrics["sources"].append(
        dict(name="Municipal traffic signals", url=spec["traffic_signals"], license=spec["signal_terms"])
    )
