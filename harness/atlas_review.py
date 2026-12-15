# SPDX-License-Identifier: GPL-3.0-or-later
"""District access probes on actual shared OSM nodes, plus independent control counts."""

from collections import Counter, defaultdict

from shapely import STRtree
from shapely.geometry import Point

from .street_graph import MODES


def district_review(atlas, regions):
    tree = STRtree([poly for _, poly in regions])
    counts = [Counter() for _ in regions]
    for features in atlas.tiles.values():
        for f in features:
            p = f["properties"]
            if p["kind"] not in {"sign", "signal", "regulated"}:
                continue
            for i in tree.query(Point(f["geometry"]["coordinates"]), predicate="intersects"):
                counts[i][(p["kind"], p["evidence"])] += 1
    # Use two intersecting ways and known shared node IDs in each district.
    incoming, outgoing = defaultdict(list), defaultdict(list)
    for way, forward, backward, refs in atlas.edges:
        for a, b in zip(refs, refs[1:]):
            for u, v, mask in ((a, b, forward), (b, a, backward)):
                if mask & 1 and u != v and atlas.barriers.get(v, 7) & 1:
                    incoming[v].append((way, u))
                    outgoing[u].append((way, v))
    candidates = []
    for node, ins in incoming.items():
        pair = next(
            ((a, w1, node, b, w2) for w1, a in ins for w2, b in outgoing[node] if w1 != w2 and a != b), None
        )
        if pair:
            candidates.append(pair)
    points = [Point(atlas.vertices[r[2]]) for r in candidates]
    junctions = STRtree(points)
    records = []
    for i, (p, poly) in enumerate(regions):
        center = poly.representative_point()
        for k in sorted(
            junctions.query(poly, predicate="covers"),
            key=lambda k: (points[k].distance(center), candidates[k]),
        ):
            a, w1, node, b, w2 = candidates[k]
            if poly.covers(Point(atlas.vertices[a])) and poly.covers(Point(atlas.vertices[b])):
                break
        else:
            raise ValueError(f"No interior pedestrian junction in {p.get('name') or p['SENIUNIJA']}")
        records.append(
            dict(
                district=(p.get("name") or p["SENIUNIJA"]),
                junction=node,
                walk=[atlas.vertices[a], atlas.vertices[b], MODES["foot"], w1, w2],
                controls=[dict(kind=k, status=s, count=n) for (k, s), n in sorted(counts[i].items())],
            )
        )
    return records
