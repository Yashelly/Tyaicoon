# SPDX-License-Identifier: GPL-3.0-or-later
"""Generic retail building: a measured body, raised volumes, and facade fronts with glazing, canopies and signs.

Every value comes from `params`, compiled from the city's retail profile (harness/retail.py), so the recipe holds no
store, chain or city: colours and sign arrangements live in the profile's chain formats, dimensions and placements
in its per-site entries. Local frame as in harness/architecture.py: metres, x east, z south, y up.

    {"body": {"height_m": 7.4, "color": "#8d9194", "roof_color": "#c9cdcf", "parapet": {"height_m": .4, "color": ...},
              "top": {"plane": {"origin": "a", "z0_m": 7.5, "rise_per_m": -.05, "bearing_deg": 153}, "min_m": 5.8}},
     "volumes": [{"ring": ["a", "b", ...], "base_m": 0, "top": {"height_m": 19.5}, "color": ..., "roof_color": ...}],
     "fronts": [{"edge": ["a", "b"], "items": [...]}],
     (body "panels": {"color", "bearing_deg", "row_m", "gap_m", "inset_m"}: rows of roof panels such as solar arrays)
     "pylons": [{"at": "p", "yaw_deg": 63, "height_m": 7.2, "width_m": 1.6, "depth_m": .45, "color": ..., "items": [...]}]}

A front runs along the wall from anchor `edge[0]` to `edge[1]`; its items place by `s` (metres from the first anchor,
a centre or a [start, end] range) and `y` (metres above the base, a centre or a range), out from the wall on the side
away from the building. Items:

- band:    a flat strip on the wall (louvres, fascia, ribbon window); `color`, optional `offset`.
- glazing: glass bays between `s` and `y`; `bay_m`, optional `rows`, `frame` (mullion colour).
- door:    a door leaf flush with the glazing; `color`.
- canopy:  a slab out from the wall at height `y`; `depth`, `thickness`, `color`.
- plate:   a sign board; `w`, `h`, `color`, optional `depth`, `border` {width, color}.
- letters: lettering in coloured runs, centred on `s`; `height`, `runs` [[text, colour], ...], optional `plate`
           {pad, color, depth} drawn behind the runs.
- roundel: a square board carrying a disc, an optional ring and a word (a chain mark built from shapes, no artwork);
           `size`, `square`, `disc`, optional `ring`, `text`, `text_color`.
- sign_box: a cube standing on the roof or the wall, each outward face carrying lettering; `size`, `color`, `runs`.

A pylon stands at an anchor, faces `yaw_deg` (degrees clockwise from north) and carries items placed by `y` on both
faces (`roundel`, `plate`, `letters`). The model declares a flat far-city body at the body height and each volume.
"""

from math import atan2, cos, hypot, pi, radians, sin

from shapely import constrained_delaunay_triangles
from shapely.geometry import Polygon
from shapely.geometry.polygon import orient

from .business_signs import letters_width
from .landmark_next import _Surfaces

SINK_M = 1.5
_GLASS = ["#2c3b44", "#33454f", "#3c505b", "#466069", "#557079"]


def _height_fn(top, anchors, default):
    if not top:
        return lambda x, z: default
    if "plane" not in top:
        return lambda x, z: top["height_m"]
    plane = top["plane"]
    ox, oz = anchors[plane["origin"]]
    dx, dz = sin(radians(plane["bearing_deg"])), -cos(radians(plane["bearing_deg"]))
    low, high = top.get("min_m", -1e9), top.get("max_m", 1e9)
    return lambda x, z: min(
        high, max(low, plane["z0_m"] + plane["rise_per_m"] * ((x - ox) * dx + (z - oz) * dz))
    )


class _Wall:
    """A wall line from a to b with the outward normal (away from `inside`)."""

    def __init__(self, a, b, inside):
        self.a, self.b = a, b
        self.dx, self.dz = b[0] - a[0], b[1] - a[1]
        self.length = hypot(self.dx, self.dz)
        self.ux, self.uz = self.dx / self.length, self.dz / self.length
        nx, nz = self.uz, -self.ux
        mx, mz = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
        if (inside[0] - mx) * nx + (inside[1] - mz) * nz > 0:
            nx, nz = -nx, -nz
        self.nx, self.nz = nx, nz
        # fascia-letters face local +z: (sin yaw, cos yaw) is the outward normal; local +x reads left to right.
        self.yaw = atan2(nx, nz)

    def at(self, s, out=0.0):
        return (self.a[0] + self.ux * s + self.nx * out, self.a[1] + self.uz * s + self.nz * out)


def _rings(polygon):
    polygon = orient(polygon, sign=1)
    yield list(polygon.exterior.coords)
    for hole in polygon.interiors:
        yield list(hole.coords)


def _prism(surface, polygon, base, height, colour, roof):
    for ring in _rings(polygon):
        for a, b in zip(ring, ring[1:]):
            if a != b:
                surface.face(
                    colour,
                    [
                        (a[0], base, a[1]),
                        (b[0], base, b[1]),
                        (b[0], height(*b), b[1]),
                        (a[0], height(*a), a[1]),
                    ],
                )
    for triangle in constrained_delaunay_triangles(polygon).geoms:
        points = list(orient(triangle, sign=-1).exterior.coords)[:3]
        surface.face(roof, [(x, height(x, z) + 0.02, z) for x, z in points])


def _parapet(surface, polygon, height, rise, colour):
    for ring in _rings(polygon):
        for a, b in zip(ring, ring[1:]):
            if a != b:
                surface.face(
                    colour,
                    [
                        (a[0], height(*a), a[1]),
                        (b[0], height(*b), b[1]),
                        (b[0], height(*b) + rise, b[1]),
                        (a[0], height(*a) + rise, a[1]),
                    ],
                )
        inner = polygon.buffer(-0.3, join_style="mitre")
        if inner.is_empty:
            continue
        for piece in inner.geoms if inner.geom_type == "MultiPolygon" else [inner]:
            for r in _rings(piece):
                for a, b in zip(r, r[1:]):
                    if a != b:
                        surface.face(
                            colour,
                            [
                                (b[0], height(*b), b[1]),
                                (a[0], height(*a), a[1]),
                                (a[0], height(*a) + rise, a[1]),
                                (b[0], height(*b) + rise, b[1]),
                            ],
                        )


def _panels(surface, polygon, height, panels):
    """Rows of roof panels (solar arrays) along `bearing_deg`, `row_m` wide with `gap_m` walkways, inside `inset_m`."""
    from shapely.affinity import rotate
    from shapely.geometry import box as _box

    inner = polygon.buffer(-panels.get("inset_m", 2.0), join_style="mitre")
    if inner.is_empty:
        return
    angle = 90 - panels["bearing_deg"]  # the rows' direction, as an angle from local +x towards -z (north)
    flat = rotate(inner, angle, origin=(0, 0))
    w, s_, e, n = flat.bounds
    step = panels["row_m"] + panels["gap_m"]
    z = s_ + panels["gap_m"] / 2
    while z + panels["row_m"] <= n:
        band = flat.intersection(_box(w, z, e, z + panels["row_m"]))
        for piece in band.geoms if hasattr(band, "geoms") else [band]:
            if piece.geom_type != "Polygon" or piece.area < 2:
                continue
            piece = rotate(piece, -angle, origin=(0, 0))
            for triangle in constrained_delaunay_triangles(piece).geoms:
                points = list(orient(triangle, sign=-1).exterior.coords)[:3]
                surface.face(panels["color"], [(x, height(x, zz) + 0.18, zz) for x, zz in points])
        z += step


def _span(value, half=0.0):
    return (value[0], value[1]) if isinstance(value, (list, tuple)) else (value - half, value + half)


def _quad(surface, wall, s0, s1, y0, y1, colour, out):
    a, b = wall.at(s0, out), wall.at(s1, out)
    surface.face(colour, [(a[0], y0, a[1]), (b[0], y0, b[1]), (b[0], y1, b[1]), (a[0], y1, a[1])])


def _disc(surface, wall, s, y, radius, colour, out, sides=20):
    c = wall.at(s, out)
    rim = []
    for i in range(sides):
        t = 2 * pi * i / sides
        rim.append((c[0] + wall.ux * radius * cos(t), y + radius * sin(t), c[1] + wall.uz * radius * cos(t)))
    centre = (c[0], y, c[1])
    for i in range(sides):
        surface.face(colour, [centre, rim[i], rim[(i + 1) % sides]])


def _annulus(surface, wall, s, y, inner, outer, colour, out, sides=20):
    c = wall.at(s, out)
    for i in range(sides):
        t0, t1 = 2 * pi * i / sides, 2 * pi * (i + 1) / sides
        pts = [(r, t) for r, t in ((inner, t0), (outer, t0), (outer, t1), (inner, t1))]
        surface.face(
            colour,
            [(c[0] + wall.ux * r * cos(t), y + r * sin(t), c[1] + wall.uz * r * cos(t)) for r, t in pts],
        )


def _runs(model, wall, s, y, height, runs, out):
    # Runs read along the lettering's local +x, (nz, -nx) for an outward normal n, whatever the wall's direction.
    total = sum(letters_width(text, height) for text, _ in runs)
    cx, cz = wall.at(s, out)
    rx, rz = wall.nz, -wall.nx
    start = -total / 2
    for text, colour in runs:
        width = letters_width(text, height)
        x, z = cx + rx * (start + width / 2), cz + rz * (start + width / 2)
        model.parts.append(
            dict(
                kind="fascia-letters",
                text=text,
                height=round(height, 3),
                color=colour,
                center=[round(x, 4), round(y, 4), round(z, 4)],
                yaw=round(wall.yaw, 5),
            )
        )
        start += width
    return total


def _item(model, surface, wall, item, base):
    kind = item["kind"]
    out = item.get("offset", 0.04)
    if kind == "band":
        s0, s1 = _span(item["s"])
        y0, y1 = _span(item["y"])
        _quad(surface, wall, s0, s1, base + y0, base + y1, item["color"], out)
    elif kind == "glazing":
        s0, s1 = _span(item["s"])
        y0, y1 = _span(item["y"])
        rows = item.get("rows", 1)
        bays = max(1, round((s1 - s0) / item.get("bay_m", 3.0)))
        step, storey = (s1 - s0) / bays, (y1 - y0) / rows
        if item.get("frame"):
            _quad(surface, wall, s0, s1, base + y0, base + y1, item["frame"], out * 0.5)
        for r in range(rows):
            for c in range(bays):
                shade = _GLASS[min(len(_GLASS) - 1, int(len(_GLASS) * (r + 0.5) / rows * 0.8 + c % 2 * 0.6))]
                _quad(
                    surface,
                    wall,
                    s0 + c * step + 0.08,
                    s0 + (c + 1) * step - 0.08,
                    base + y0 + r * storey + 0.06,
                    base + y0 + (r + 1) * storey - 0.06,
                    item.get("color", shade),
                    out,
                )
    elif kind == "door":
        s0, s1 = _span(item["s"])
        y0, y1 = _span(item["y"])
        _quad(surface, wall, s0, s1, base + y0, base + y1, item["color"], out + 0.02)
    elif kind == "canopy":
        s0, s1 = _span(item["s"])
        y, depth, thick = base + item["y"], item["depth"], item.get("thickness", 0.35)
        a0, b0 = wall.at(s0, 0.02), wall.at(s1, 0.02)
        a1, b1 = wall.at(s0, depth), wall.at(s1, depth)
        colour = item["color"]
        surface.face(
            colour,
            [
                (a0[0], y + thick, a0[1]),
                (a1[0], y + thick, a1[1]),
                (b1[0], y + thick, b1[1]),
                (b0[0], y + thick, b0[1]),
            ],
        )
        surface.face(colour, [(a0[0], y, a0[1]), (b0[0], y, b0[1]), (b1[0], y, b1[1]), (a1[0], y, a1[1])])
        surface.face(
            colour,
            [(a1[0], y, a1[1]), (b1[0], y, b1[1]), (b1[0], y + thick, b1[1]), (a1[0], y + thick, a1[1])],
        )
        for p, q in ((a0, a1), (b1, b0)):
            surface.face(
                colour, [(p[0], y, p[1]), (q[0], y, q[1]), (q[0], y + thick, q[1]), (p[0], y + thick, p[1])]
            )
    elif kind == "plate":
        s, y = item["s"], base + item["y"]
        w, h, depth = item["w"], item["h"], item.get("depth", 0.12)
        if border := item.get("border"):
            x, z = wall.at(s, depth / 2 + 0.01)
            model.box(
                [round(x, 4), round(y, 4), round(z, 4)],
                [w + 2 * border["width"], h + 2 * border["width"], depth],
                border["color"],
                yaw=-atan2(wall.uz, wall.ux),
            )
            depth += 0.02
        x, z = wall.at(s, depth / 2 + 0.02)
        model.box(
            [round(x, 4), round(y, 4), round(z, 4)],
            [w, h, depth],
            item["color"],
            yaw=-atan2(wall.uz, wall.ux),
        )
    elif kind == "letters":
        s, y, height = item["s"], base + item["y"], item["height"]
        lift = 0.0
        if plate := item.get("plate"):
            total = sum(letters_width(text, height) for text, _ in item["runs"])
            depth = plate.get("depth", 0.12)
            x, z = wall.at(s, depth / 2 + 0.02)
            model.box(
                [round(x, 4), round(y, 4), round(z, 4)],
                [total + 2 * plate["pad"], height + 2 * plate["pad"], depth],
                plate["color"],
                yaw=-atan2(wall.uz, wall.ux),
            )
            lift = depth + 0.03
        _runs(model, wall, s, y, height, item["runs"], out + lift)
    elif kind == "roundel":
        s, y, size = item["s"], base + item["y"], item["size"]
        x, z = wall.at(s, 0.1)
        model.box(
            [round(x, 4), round(y, 4), round(z, 4)],
            [size, size, 0.16],
            item["square"],
            yaw=-atan2(wall.uz, wall.ux),
        )
        if item.get("ring"):
            _annulus(surface, wall, s, y, size * 0.36, size * 0.42, item["ring"], 0.19)
        _disc(surface, wall, s, y, size * 0.36, item["disc"], 0.2)
        if item.get("text"):
            _runs(model, wall, s, y, size * 0.2, [[item["text"], item["text_color"]]], 0.23)
    elif kind == "sign_box":
        s, y, size = item["s"], base + item["y"], item["size"]
        out_m = item.get("out", size / 2)
        cx, cz = wall.at(s, out_m)
        model.box(
            [round(cx, 4), round(y, 4), round(cz, 4)],
            [size, size, size],
            item["color"],
            yaw=-atan2(wall.uz, wall.ux),
        )
        faces = [(wall.nx, wall.nz), (wall.ux, wall.uz), (-wall.ux, -wall.uz)]
        if not item.get("against_wall", True):
            faces.append((-wall.nx, -wall.nz))
        for mx, mz in faces:
            fx, fz = cx + mx * size / 2, cz + mz * size / 2
            face = _Wall(
                (fx - mz * size / 2, fz + mx * size / 2), (fx + mz * size / 2, fz - mx * size / 2), (cx, cz)
            )
            _runs(model, face, size / 2, y, size * 0.62, item["runs"], 0.03)
    else:
        raise ValueError(f"retail_store: unknown front item {kind!r}")


def retail_store(model, frame):
    params, anchors = frame["params"], frame.get("anchors", {})
    surface = _Surfaces()
    polygon = Polygon(frame["ring"], frame.get("courtyards") or [])
    polygon = polygon if polygon.is_valid else polygon.buffer(0)
    body = params["body"]
    height = _height_fn(body.get("top"), anchors, body["height_m"])
    _prism(surface, polygon, -SINK_M, height, body["color"], body.get("roof_color", "#9a9fa2"))
    if parapet := body.get("parapet"):
        _parapet(surface, polygon, height, parapet["height_m"], parapet["color"])
    if panels := body.get("panels"):
        _panels(surface, polygon, height, panels)
    declared = [
        dict(ring=list(frame["ring"]), height_m=round(max(height(x, z) for x, z in frame["ring"]), 2))
    ]
    centre = polygon.representative_point().coords[0]
    for index, volume in enumerate(params.get("volumes", [])):
        ring = [tuple(anchors[name]) for name in volume["ring"]]
        piece = Polygon(ring)
        if not piece.is_valid or piece.area < 1:
            raise ValueError(f"{frame['id']}: retail_store volume {index} has an invalid ring")
        top = _height_fn(volume["top"], anchors, body["height_m"])
        _prism(
            surface,
            piece,
            volume.get("base_m", -SINK_M),
            top,
            volume["color"],
            volume.get("roof_color", "#9a9fa2"),
        )
        if parapet := volume.get("parapet"):
            _parapet(surface, piece, top, parapet["height_m"], parapet["color"])
        declared.append(dict(ring=ring, height_m=round(max(top(x, z) for x, z in ring), 2)))
    for front in params.get("fronts", []):
        a, b = (tuple(anchors[name]) for name in front["edge"])
        wall = _Wall(a, b, front.get("inside") and anchors[front["inside"]] or centre)
        base = front.get("base_m", 0)
        for item in front["items"]:
            _item(model, surface, wall, item, base)
    for pylon in params.get("pylons", []):
        x, z = anchors[pylon["at"]]
        h, w, d = pylon["height_m"], pylon["width_m"], pylon.get("depth_m", 0.45)
        bearing = radians(pylon["yaw_deg"])
        model.box([round(x, 4), round(h / 2, 4), round(z, 4)], [w, h, d], pylon["color"], yaw=-bearing)
        # Two faces: normal along the bearing and against it; a face is a short wall through the pylon's face plane.
        ux, uz = cos(bearing), sin(bearing)
        for sign in (1, -1):
            nx, nz = sin(bearing) * sign, -cos(bearing) * sign
            fx, fz = x + nx * d / 2, z + nz * d / 2
            face = _Wall((fx - ux * w / 2, fz - uz * w / 2), (fx + ux * w / 2, fz + uz * w / 2), (x, z))
            for item in pylon["items"]:
                _item(model, surface, face, dict(item, s=w / 2), 0)
    surface.finish(model)
    model.massing["body"] = dict(height_m=declared[0]["height_m"], roof="flat", rise_m=0)


RECIPES = {"retail_store": retail_store}
