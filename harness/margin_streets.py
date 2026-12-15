# SPDX-License-Identifier: GPL-3.0-or-later
"""Streets in the ground margin around the detailed districts.

The game draws a detailed leaf's ground a little beyond each district's lattice, bending it down to the base
surface (coverageBlend reaches 4 mask texels, 80 m, beyond a lattice), and hides the base
layer under it. A district's own streets stop at its bbox, so without this step any road, path or marking lying in
that margin would vanish: the base paints it, but the base is hidden there. This module takes every OSM highway
that lies in the margin and outside every district, from the city's OpenStreetMap extract, as ordinary render-only
street features (geography_osm's road and path features: street_properties of the way's own tags), clipped to the
margin. They carry no lanes of the traffic network and stop at the district boundary unless a reviewed
road or path crosses a district corner without a node and is absent from that district's own extract.
"""

from shapely import union_all
from shapely.geometry import LineString, box, mapping
from shapely.ops import transform

from .geography_osm import PATHS, ROADS
from .street_space import street_properties

MARGIN_M = 80.0  # blendWidth = 4 * MASK_STEP
MIN_PIECE_M = 1.0


def margin_region(rects, margin=MARGIN_M, size=None, cells=None):
    """The band within `margin` metres outside the union of the metric rectangles. With `size` and `cells` (the leaf
    size and the leaves the districts' own content fills), only inside those leaf squares: a square without district
    content has no leaf, and the game shows the base there anyway; a margin street must not create a leaf."""
    union = union_all([box(*rect) for rect in rects])
    region = union.buffer(margin, join_style="mitre").difference(union)
    if size and cells is not None:
        region = region.intersection(
            union_all([box(c * size, r * size, (c + 1) * size, (r + 1) * size) for c, r in cells])
        )
    return region


def margin_streets(
    osm_path,
    frame,
    rects,
    margin=MARGIN_M,
    size=None,
    cells=None,
    structures=None,
    crossings=None,
    short_links=(),
):
    """Render-only street features for the OSM highways in the margin of the detail rectangles (metric)."""
    import osmium
    from shapely.prepared import prep

    region = margin_region(rects, margin, size, cells)
    if region.is_empty:
        return [], dict(features=0, km=0.0)
    w, n = frame.unproject(region.bounds[0], region.bounds[1])
    e, s = frame.unproject(region.bounds[2], region.bounds[3])
    geo_bounds = box(min(w, e), min(s, n), max(w, e), max(s, n))
    # A bbox download can miss a crossing way when both endpoints are outside.
    # Extend only that way through the specific reviewed window.
    extensions = {
        key: union_all([region, *[box(*r) for r in bounds]]) for key, bounds in (crossings or {}).items()
    }
    inside = prep(region)
    project = lambda x, y, z=None: frame.project(x, y)  # noqa: E731
    unproject = lambda x, z, y=None: frame.unproject(x, z)  # noqa: E731
    processor = (
        osmium.FileProcessor(str(osm_path))
        .with_locations("flex_mem")
        .with_filter(osmium.filter.KeyFilter("highway"))
    )
    out, length = [], 0.0
    for obj in processor:
        if not obj.is_way():
            continue
        tags = dict(obj.tags)
        highway = tags.get("highway")
        if highway not in ROADS and highway not in PATHS:
            continue
        if tags.get("area") == "yes":
            continue
        tunnel = tags.get("tunnel") not in {None, "no"}
        bridge = tags.get("bridge") not in {None, "no"}
        if tunnel or bridge:
            # Only reviewed centre lines may continue as structures. Keep the
            # original layer and portal/deck semantics, never paint over a crossing.
            expected = (structures or {}).get(str(obj.id))
            if bridge == tunnel or expected != ("bridge" if bridge else "tunnel") or highway not in ROADS:
                continue
        coords = [(v.lon, v.lat) for v in obj.nodes if v.location.valid()]
        if len(coords) < 2:
            continue
        line = LineString(coords)
        if not line.intersects(geo_bounds):
            continue
        metric = transform(project, line)
        extra = extensions.get(obj.id) if not bridge and not tunnel else None
        if extra is None and not inside.intersects(metric):
            continue
        clipped = metric.intersection(extra if extra is not None else region)
        if size and cells is not None:  # one piece per leaf square: each is owned by the leaf it lies in
            clipped = union_all(
                [
                    clipped.intersection(box(c * size, r * size, (c + 1) * size, (r + 1) * size))
                    for c, r in cells
                    if box(c * size, r * size, (c + 1) * size, (r + 1) * size).intersects(clipped)
                ]
            )
        # A reviewed through road may have a sub-metre gap between two detail rectangles.
        # Keep its actual clipped line only, without extending either end or changing road width.
        minimum = (
            0.5 if obj.id in short_links and highway in ROADS and not bridge and not tunnel else MIN_PIECE_M
        )
        pieces = [
            p
            for p in getattr(clipped, "geoms", [clipped])
            if p.geom_type == "LineString" and p.length >= minimum
        ]
        kind = "bridge" if bridge else "path" if highway in PATHS else "road"
        for index, piece in enumerate(pieces):
            geometry = transform(unproject, piece)
            out.append(
                dict(
                    type="Feature",
                    id=f"osm-way-{obj.id}-margin-{index}",
                    geometry=mapping(LineString([(round(x, 7), round(y, 7)) for x, y in geometry.coords])),
                    properties=dict(
                        kind=kind,
                        name=tags.get("name:en") or tags.get("name"),
                        highway=highway,
                        layer=tags.get("layer"),
                        **street_properties(tags),
                        tunnel=tunnel,
                        bridge=bridge,
                        structure="centerline",
                        margin=True,
                        source=f"https://www.openstreetmap.org/way/{obj.id}",
                    ),
                )
            )
            length += piece.length
    out.sort(key=lambda f: f["id"])
    return out, dict(features=len(out), km=round(length / 1000, 2), margin_m=margin)
