# SPDX-License-Identifier: GPL-3.0-or-later
"""Street hotels. Local x east, z south, y up, distances in metres.

The footprint is the cadastral host. An optional set of intersected upper wings
allows shops, service roofs and guest rooms to occupy different volumes.
"""

from math import cos, hypot, pi, sin

from shapely.geometry import Polygon
from shapely.geometry.polygon import orient

from .landmark_heritage import _roof
from .landmark_next import _sides, _Surfaces

METAL = "#495762"
STONE = "#efe4d2"
FRAME = "#303c48"
GLASS = ("#446073", "#688397", "#415764", "#79909c")

# Unit strokes for the rooftop names. Draw as a single colour batch, no font,
# texture or separate meshes for the individual letters.
OVAL = [
    (0, 0.25),
    (0, 0.75),
    (0.12, 0.93),
    (0.34, 1),
    (0.66, 1),
    (0.88, 0.93),
    (1, 0.75),
    (1, 0.25),
    (0.88, 0.07),
    (0.66, 0),
    (0.34, 0),
    (0.12, 0.07),
    (0, 0.25),
]
STROKES = {
    "N": [[(0, 0), (0, 1), (1, 0), (1, 1)]],
    "O": [OVAL],
    "V": [[(0, 1), (0.5, 0), (1, 1)]],
    "T": [[(0, 1), (1, 1)], [(0.5, 1), (0.5, 0)]],
    "E": [[(1, 1), (0, 1), (0, 0), (1, 0)], [(0, 0.52), (0.85, 0.52)]],
    "L": [[(0, 1), (0, 0), (1, 0)]],
    "C": [OVAL[8:] + OVAL[1:7]],
    "G": [OVAL[8:] + OVAL[1:7], [(1, 0.25), (1, 0.47), (0.55, 0.47)]],
    "R": [[(0, 0), (0, 1), (0.75, 1), (1, 0.85), (1, 0.62), (0.75, 0.49), (0, 0.49)], [(0.5, 0.49), (1, 0)]],
    "S": [
        [
            (1, 0.86),
            (0.82, 1),
            (0.22, 1),
            (0, 0.81),
            (0, 0.64),
            (0.18, 0.54),
            (0.84, 0.46),
            (1, 0.34),
            (1, 0.16),
            (0.8, 0),
            (0.18, 0),
            (0, 0.14),
        ]
    ],
}


def _letters(s, side, word, bottom, height, ink, offset):
    height = min(height, 0.83 * side.length / len(word))
    for j, character in enumerate(word):
        for path in STROKES[character]:
            for (x, y), (u, v) in zip(path, path[1:]):
                dx, dy = 0.76 * (u - x), v - y
                scale = 0.078 / hypot(dx, dy)

                def point(a, b):
                    # Going along the positive ring moves left as seen from outside.
                    t = 0.5 - (j - (len(word) - 1) / 2 + 0.76 * (a - 0.5)) * height / side.length
                    px, pz = side.at(t, offset)
                    return px, bottom + b * height, pz

                ax, ay = dx * scale / 0.76, dy * scale
                s.face(
                    ink,
                    [
                        point(x - ax * 0.55 - ay, y - ay * 0.55 + ax),
                        point(u + ax * 0.55 - ay, v + ay * 0.55 + ax),
                        point(u + ax * 0.55 + ay, v + ay * 0.55 - ax),
                        point(x - ax * 0.55 + ay, y - ay * 0.55 - ax),
                    ],
                )


def _windows(s, side, low, top, rows, columns, paired=False, skip=()):
    step = (top - low) / rows
    for i in range(columns):
        if i in skip:
            continue
        mid = (i + 0.5) / columns
        w = (0.34 if paired else 0.245) / columns
        for j in range(rows):
            y = low + step * (j + 0.16)
            end = low + step * (j + 0.81)
            s.wall(side, mid - w, mid + w, y - 0.1, end + 0.1, FRAME, 0.047)
            s.wall(side, mid - w * 0.90, mid + w * 0.90, y + 0.09, end - 0.04, GLASS[(i * 3 + j) % 4], 0.067)
            if paired:
                s.wall(side, mid - w * 0.1, mid + w * 0.1, y, end, FRAME, 0.09)
            else:
                s.wall(side, mid - w, mid + w, end - 0.46, end - 0.37, FRAME, 0.09)


def _lobby(s, side, top, entrance, model):
    s.wall(side, 0.025, 0.975, 0.24, top - 0.12, GLASS[0], 0.09)
    count = max(3, round(side.length / 2.6))
    for i in range(1, count):
        t = i / count
        s.wall(side, t - 0.13 / side.length, t + 0.13 / side.length, 0, top, STONE, 0.14)
    s.wall(side, 0.02, 0.98, top - 0.3, top, FRAME, 0.18)
    if entrance:
        s.wall(side, 0.42, 0.58, 0, 3.2, FRAME, 0.18)
        s.wall(side, 0.44, 0.56, 0, 2.9, GLASS[2], 0.2)
        side.box(model, 0.5, 1.05, 3.4, (min(side.length * 0.26, 8), 0.22, 2.2), METAL)


def _skylights(s, side, low, high, depth, bays):
    def point(t, k):
        x, z = side.at(t, -depth * k)
        return x, low + (high - low) * k, z

    for i in range(bays):
        t, w = (i + 0.5) / bays, 0.23 / bays
        s.face(
            FRAME,
            [
                (x, y + 0.05, z)
                for x, y, z in [
                    point(t - w, 0.15),
                    point(t + w, 0.15),
                    point(t + w, 0.56),
                    point(t - w, 0.56),
                ]
            ],
        )


def _crown(s, model, side, style, height, word):
    if style == "stair":
        side.box(model, 0.5, 0.18, height - 0.8, (5.6, 4, 0.65), STONE)
        side.box(model, 0.5, 0.2, height + 1.5, (3.4, 0.8, 0.68), STONE)
        for r, colour, offset in [(1.31, STONE, 0.57), (1.2, METAL, 0.59)]:
            rim = []
            for j in range(24):
                angle = 2 * pi * j / 24
                x, z = side.at(0.5 + r * cos(angle) / side.length, offset)
                rim.append((x, height + r * sin(angle), z))
            s.face(colour, rim)
        _letters(s, side, "N", height - 0.8, 1.55, STONE, 0.62)
    elif style == "corner":
        x, z = side.at(0.5, -1.7)
        model.cylinder((x, height - 0.55, z), 0.4, 3.65, 5.3, METAL, 8, 0.35)
        model.cylinder((x, height + 2.55, z), 0.34, 0.4, 1, "#a4956f", 8)
        model.sphere((x, height + 3.1, z), (0.78, 0.68, 0.78), METAL, 8)
        for level in [4.1, 7.5, 10.9]:
            side.box(model, 0.5, 0.48, level, (2.25, 0.18, 1.08), STONE)
            side.box(model, 0.5, 1.02, level + 0.94, (2.25, 0.075, 0.08), FRAME)
            for i in range(-3, 4):
                side.box(model, 0.5 + i * 0.35 / side.length, 1.02, level + 0.52, (0.05, 0.84, 0.05), FRAME)
    elif word:
        y = height + 0.28 if style == "capped" else height - 0.27
        mount = -0.35 if style == "capped" else -2.35
        width = min(side.length * 0.75, len(word) * (2.5 if style == "capped" else 1.7))
        side.box(model, 0.5, mount, y - 0.18, (width, 0.22, 0.34), METAL)
        for i in range(-2, 3):
            side.box(model, 0.5 + i * width * 0.2 / side.length, mount, y - 0.43, (0.1, 0.65, 0.1), METAL)
        _letters(
            s,
            side,
            word,
            y,
            2.45 if style == "capped" else 1.65,
            "#588dcc" if style == "capped" else "#f4494e",
            mount + 0.03,
        )


def _wing(model, s, polygon, p, base, top, front=False):
    style = p["style"]
    stone, roof = p["wall"], p["roof"]
    sides = _sides(list(polygon.exterior.coords))
    long = [side for side in sides if side.length >= 6]
    if not long:
        raise ValueError("Hotel wing needs a facade at least six metres wide")
    main = max(long, key=lambda side: side.nx * p["outward"][0] + side.nz * p["outward"][1])
    for side in sides:
        focus = front and side is main
        corner = style == "mansard" and side.nx < -0.45 and side.nz < -0.45 and 4 < side.length < 8
        attic = 6.4 if style == "capped" else 3.2
        eave = top - attic
        s.wall(side, 0, 1, base, top if style == "capped" else eave, stone if style != "mansard" else METAL)
        if side.length < 3:
            if style == "capped":
                s.wall(side, 0, 1, eave, top, "#84949f", 0.025)
            continue
        n = max(1, round(side.length / 3.65))
        if style == "capped":
            n = 10 if focus else n
            s.wall(side, 0, 1, eave, top, "#84949f", 0.025)
            for i in range(n * 3):
                t = (i + 0.5) / (3 * n)
                s.wall(side, t - 0.035 / side.length, t + 0.035 / side.length, eave, top, METAL, 0.042)
            _windows(s, side, eave, top, 2, n)
            _windows(s, side, max(4.6, base), eave, 6 if front else 3, n, skip=(4, 5) if focus else ())
            side.box(model, 0.5, 0.36, eave, (side.length, 0.19, 1.06), METAL)
            if front and side.nx < -0.85 and side.length > 12:
                # A metal return over the side canopy and a blue entrance blade.
                s.wall(side, 0.02, 0.23, 13.2, eave, "#758997", 0.15)
                for j in range(4):
                    s.wall(side, 0.055, 0.20, 14 + j * 3.6, 16.3 + j * 3.6, GLASS[1], 0.18)
                side.box(model, 0.13, 1.4, 13.25, (side.length * 0.25, 0.26, 2.9), METAL)
                for i in range(9):
                    side.box(model, 0.015 + i * 0.029, 2.79, 13.82, (0.06, 1.03, 0.06), FRAME)
                side.box(model, 0.13, 2.79, 14.33, (side.length * 0.25, 0.075, 0.075), FRAME)
                side.box(model, 0.106, 0.23, 6.45, (3.4, 2.35, 0.35), "#235386")
                side.box(model, 0.106, 0.23, 4.87, (3.4, 0.62, 0.35), "#235386")
            if focus:
                s.wall(side, 0.418, 0.582, 0, top, "#62798b", 0.115)
                for j in range(7):
                    y = 4.8 + j * 3.65
                    s.wall(side, 0.427, 0.573, y, y + 2.15, GLASS[j % 4], 0.15)
                s.wall(side, 0.407, 0.593, 0, 13, FRAME, 0.32)
                for i in range(6):
                    for j in range(4):
                        t = 0.41 + i * 0.03
                        s.wall(side, t, t + 0.026, j * 3.2 + 0.22, (j + 1) * 3.2, GLASS[(i + j) % 4], 0.39)
                for i in (2, 8):
                    t = i / 10
                    s.wall(side, t - 0.005, t + 0.005, 5, eave, FRAME, 0.1)
        elif style == "stair":
            n = 9 if focus else n
            _windows(s, side, 4.4, eave, 3, n, paired=True, skip=(4,) if focus else ())
            side.box(model, 0.5, 0.2, eave, (side.length, 0.35, 0.64), STONE)
            _skylights(s, side, eave + 0.18, top + 0.08, 0.9, n)
            if focus:
                s.wall(side, 0.42, 0.58, 0, top - 1, STONE, 0.23)
                s.wall(side, 0.45, 0.55, 4, top - 1, GLASS[1], 0.32)
                for i in range(1, 5):
                    t = 0.45 + i * 0.02
                    s.wall(side, t - 0.001, t + 0.001, 4, top - 1, FRAME, 0.35)
                for j in range(11):
                    s.wall(side, 0.45, 0.55, 4 + j * 1.14, 4.09 + j * 1.14, FRAME, 0.36)
        else:
            s.wall(side, 0, 1, base, eave - 3, stone, 0.022)
            s.wall(side, 0, 1, eave - 3, eave, GLASS[2], 0.03)
            for y in (3.9, 7.3, 10.7, eave - 3):
                side.box(model, 0.5, 0.13, y, (side.length, 0.24, 0.45), STONE)
            _windows(s, side, 4, eave - 3, 3, 3 if corner else n)
            _skylights(s, side, eave, top + 0.07, 2.7, n)
            if corner:
                _crown(s, model, side, "corner", top, None)
            elif side.length > 12 and (side.nx < -0.8 or side.nz < -0.8):
                for j in range(3):
                    side.box(model, 0.5, 0.55, 4.14 + j * 3.4, (3.4, 0.18, 1.12), STONE)
                    s.wall(side, 0.44, 0.56, 4.2 + j * 3.4, 5 + j * 3.4, METAL, 1.1)
        if base <= 0 and side.length > 4:
            _lobby(s, side, 4 if style == "mansard" else 4.5, focus, model)
        if focus:
            _crown(s, model, side, style, top, p.get("word"))
    if style == "capped":
        s.roof(list(polygon.exterior.coords), top, roof)
    else:
        _roof(
            s,
            polygon,
            eave,
            {"color": roof, "pitch_deg": 74.25 if style == "stair" else 49.8, "max_rise_m": attic},
        )


def street_hotel(model, frame):
    p = frame["params"]
    if p["style"] not in {"capped", "stair", "mansard"}:
        raise ValueError("Unknown hotel frontage")
    host = orient(Polygon(frame["ring"]), sign=1)
    if not host.is_valid or host.interiors or frame.get("courtyards"):
        raise ValueError("Expected one simple hotel footprint")
    s = _Surfaces()
    parts = []
    podium = p.get("podium_m")
    if podium:
        s.prism(
            list(host.buffer(-0.08, join_style="mitre").exterior.coords), -1.3, podium, p["wall"], p["roof"]
        )
        for side in _sides(host.exterior.coords):
            if side.length >= 6 and side.at(0.5)[1] > -16:
                _lobby(s, side, 4.5, False, model)
                _windows(s, side, 4.5, podium, 2, max(2, round(side.length / 3.8)))
        parts.append(dict(ring=list(host.exterior.coords), height_m=podium))
    for wing in p["wings"]:
        top = wing["height_m"]
        poly = host if "clip" not in wing else host.intersection(Polygon(wing["clip"]))
        if poly.geom_type != "Polygon" or poly.area < 10:
            raise ValueError("Hotel wing misses its host")
        _wing(
            model, s, poly, p, (-1.5 if wing.get("front") or not podium else podium), top, wing.get("front")
        )
        parts.append(dict(ring=list(poly.exterior.coords), height_m=top))
    for box in p.get("plant", []):
        x, y, z, w, h, d = box
        model.box((x, y, z), (w, h, d), "#768189")
        model.box((x, y + h / 2, z), (w + 0.25, 0.14, d + 0.25), "#98a2a3")
        # Narrow ventilation louvres read as mechanical equipment at an oblique angle.
        for j in range(3):
            model.box((x, y - h * 0.28 + j * h * 0.23, z), (w + 0.06, 0.14, d + 0.06), "#495762")
        for i in (-1, 1):
            model.cylinder((x + i * w * 0.22, y + h / 2 + 0.18, z), 1.04, 1.04, 0.24, FRAME, 12)
    s.finish(model)
    for part in model.parts:
        if part["color"] == GLASS[3]:
            part["illumination"] = "window"
    model.massing["parts"] = parts
