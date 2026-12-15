# SPDX-License-Identifier: GPL-3.0-or-later
"""Generic construction-site stages on a mapped footprint.

Reusable geometry only, every value from `params`; nothing is specific to one site or city:

    {"stage": "foundation" | "frame" | "enclosed", "levels": 4, "floor_m": 3.1,
     "fence": ["f0", "f1", ...],                       # anchor ring of the site hoarding (optional)
     "crane": {"at": "c", "height_m": 48, "jib_m": 40, "yaw_deg": 80},   # only with dated evidence (optional)
     "scaffold_sides": 2}                              # enclosed: how many of the longest sides carry scaffolding

A model replaces the fabric, so an unfinished floor never gets lit windows at night. The model declares its body for
the far city. Local frame as in harness/architecture.py: metres, x east, z south, y up.
"""

from math import atan2, cos, radians, sin

from shapely.geometry import LineString, Polygon
from shapely.geometry.polygon import orient

from .landmark_next import _Side, _Surfaces

CONCRETE, SLAB_EDGE, REBAR = "#a9a8a2", "#8f8e88", "#5a4e44"
FORMWORK, FENCE, FENCE_POST = "#c99a3a", "#9aa6ad", "#5e6366"
RENDER, OPENING, NET, SCAFFOLD = "#c8c2b4", "#2f3236", "#7f9b84", "#8d8a83"
CRANE, CAB, WEIGHT = "#d9b23a", "#e8e4d6", "#7c7d78"
SINK_M = 1.0


def _sides(polygon):
    ring = list(orient(polygon, sign=1).exterior.coords)
    return [_Side(a, b) for a, b in zip(ring, ring[1:]) if a != b]


def _post(surface, x, z, low, high, width, colour):
    """A square post as four faces of the shared surface (no separate part)."""
    h = width / 2
    ring = [(x - h, z - h), (x + h, z - h), (x + h, z + h), (x - h, z + h), (x - h, z - h)]
    for side in _sides(Polygon(ring)):
        surface.wall(side, 0, 1, low, high, colour)


def _slab(surface, polygon, low, high):
    surface.prism(list(orient(polygon, sign=1).exterior.coords), low, high, SLAB_EDGE, CONCRETE)


def _foundation(surface, model, polygon):
    _slab(surface, polygon, -SINK_M, 0.25)
    inner = polygon.buffer(-0.25, join_style="mitre")
    lines = [list(polygon.exterior.coords)]
    box = list(polygon.minimum_rotated_rectangle.exterior.coords)
    a, b, c, d = box[:4]
    long_ab = LineString([a, b]).length >= LineString([b, c]).length
    p, q, r, s = (a, b, c, d) if long_ab else (b, c, d, a)
    for t in (1 / 3, 2 / 3):  # two interior strip footings along the long axis
        start = (p[0] + (s[0] - p[0]) * t, p[1] + (s[1] - p[1]) * t)
        end = (q[0] + (r[0] - q[0]) * t, q[1] + (r[1] - q[1]) * t)
        piece = LineString([start, end]).intersection(inner)
        if not piece.is_empty and piece.geom_type == "LineString":
            lines.append(list(piece.coords))
    for line in lines:
        for u, v in zip(line, line[1:]):
            side = _Side(u, v)
            if side.length < 0.5:
                continue
            for offset in (-0.2, 0.2):
                surface.wall(side, 0, 1, 0.25, 1.1, CONCRETE, offset)
            corners = [side.at(0, -0.2), side.at(1, -0.2), side.at(1, 0.2), side.at(0, 0.2)]
            surface.face(CONCRETE, [(cx, 1.1, cz) for cx, cz in corners])
            for i in range(int(side.length // 2.5) + 1):
                x, z = side.at(min(1, i * 2.5 / side.length))
                _post(surface, x, z, 1.1, 1.9, 0.06, REBAR)


def _frame(surface, model, polygon, levels, floor):
    _slab(surface, polygon, -SINK_M, 0.3)
    inner = polygon.buffer(-0.6, join_style="mitre")
    minx, minz, maxx, maxz = inner.bounds
    columns = []
    x = minx
    while x <= maxx + 0.01:
        z = minz
        while z <= maxz + 0.01:
            if inner.buffer(0.01).contains(
                Polygon([(x - 0.2, z - 0.2), (x + 0.2, z - 0.2), (x + 0.2, z + 0.2), (x - 0.2, z + 0.2)])
            ):
                columns.append((x, z))
            z += 6.0
        x += 6.0
    for level in range(1, levels + 1):
        y = level * floor
        top = level == levels
        for cx, cz in columns:
            _post(surface, cx, cz, y - floor, y, 0.45, CONCRETE)
        if not top:
            _slab(surface, polygon, y - 0.25, y)
        else:
            # The top storey is being cast: columns up, its slab only half formed, formwork on the rest.
            half = polygon.intersection(
                Polygon(
                    [
                        (minx - 5, minz - 5),
                        ((minx + maxx) / 2, minz - 5),
                        ((minx + maxx) / 2, maxz + 5),
                        (minx - 5, maxz + 5),
                    ]
                )
            )
            if not half.is_empty and half.geom_type == "Polygon":
                _slab(surface, half, y - 0.25, y)
                rest = polygon.difference(half)
                for piece in rest.geoms if rest.geom_type == "MultiPolygon" else [rest]:
                    if piece.geom_type == "Polygon" and piece.area > 4:
                        surface.roof(list(orient(piece, sign=1).exterior.coords), y - 0.45, FORMWORK)
    core = inner.centroid
    _post(surface, core.x, core.y, 0, levels * floor + 2, 4.2, CONCRETE)


def _enclosed(surface, model, polygon, levels, floor, scaffold_sides):
    height = levels * floor
    sides = _sides(polygon)
    for side in sides:
        surface.wall(side, 0, 1, -SINK_M, height + 0.6, RENDER)
        bays = max(1, round(side.length / 3.2))
        for level in range(levels):
            for i in range(bays):
                c = (i + 0.5) / bays
                half = min(0.35 / bays, 0.7 / side.length)
                surface.wall(
                    side, c - half, c + half, level * floor + 0.9, level * floor + 2.4, OPENING, 0.04
                )
    surface.roof(list(orient(polygon, sign=1).exterior.coords), height + 0.6, "#6d6f70")
    for side in sorted(sides, key=lambda s: -s.length)[:scaffold_sides]:
        if side.length < 6:
            continue
        surface.wall(side, -0.02, 1.02, 0, height + 1.2, NET, 1.1)  # debris net on the scaffold face
        posts = max(2, round(side.length / 2.5))
        for i in range(posts + 1):
            x, z = side.at(i / posts, 1.15)
            _post(surface, x, z, 0, height + 1.2, 0.08, SCAFFOLD)


def _fence(surface, model, ring):
    for a, b in zip(ring, ring[1:] + ring[:1]):
        side = _Side(a, b)
        if side.length < 0.5:
            continue
        surface.wall(side, 0, 1, 0, 2.0, FENCE)
        for i in range(int(side.length // 3.5) + 1):
            x, z = side.at(min(1, i * 3.5 / side.length))
            _post(surface, x, z, 0, 2.1, 0.1, FENCE_POST)


def _crane(model, at, crane):
    x, z = at
    h, jib, yaw = crane["height_m"], crane["jib_m"], radians(crane.get("yaw_deg", 0))
    dx, dz = sin(yaw), -cos(yaw)
    model.box([x, h / 2, z], [1.6, h, 1.6], CRANE)
    turn = -atan2(dz, dx)  # box yaw as _Side.yaw: the box's local x along the jib
    model.box([x + dx * jib / 2, h + 0.6, z + dz * jib / 2], [jib, 1.2, 1.0], CRANE, yaw=turn)
    back = jib * 0.3
    model.box([x - dx * back / 2, h + 0.5, z - dz * back / 2], [back, 1.0, 1.2], CRANE, yaw=turn)
    model.box([x - dx * back, h - 0.4, z - dz * back], [2.2, 2.0, 2.2], WEIGHT)
    model.box([x + dx * 1.8, h - 1.2, z + dz * 1.8], [2.0, 2.0, 2.0], CAB)
    model.beam([x, h + 0.6, z], [x, h + 7, z], 0.25, CRANE, sides=4)


def construction_site(model, frame):
    params, anchors = frame["params"], frame.get("anchors", {})
    stage = params["stage"]
    if stage not in {"foundation", "frame", "enclosed"}:
        raise ValueError(f"{frame['id']}: unknown construction stage {stage}")
    polygon = Polygon(frame["ring"])
    polygon = polygon if polygon.is_valid else polygon.buffer(0)
    surface = _Surfaces()
    levels, floor = params.get("levels", 1), params.get("floor_m", 3.1)
    if stage == "foundation":
        _foundation(surface, model, polygon)
        height = 1.9
    elif stage == "frame":
        _frame(surface, model, polygon, levels, floor)
        height = levels * floor + 2
    else:
        _enclosed(surface, model, polygon, levels, floor, params.get("scaffold_sides", 2))
        height = levels * floor + 1.2
    if params.get("fence"):
        _fence(surface, model, [tuple(anchors[n]) for n in params["fence"]])
    surface.finish(model)
    if crane := params.get("crane"):
        _crane(model, anchors[crane["at"]], crane)
    model.massing["body"] = dict(height_m=round(height, 2), roof="flat", rise_m=0)


RECIPES = {"construction_site": construction_site}
