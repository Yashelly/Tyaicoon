# SPDX-License-Identifier: GPL-3.0-or-later
"""An offline, oblique SVG diagram of a scene's footprints and roof families.

This inspection drawing uses a fixed projection and a depth sort. The JSON
contains the full architecture, terrain and routing information.
"""

import math
from hashlib import sha256
from html import escape

from shapely.geometry import LineString, shape
from shapely.geometry.polygon import orient

from .scene_tiles import Frame


def draw(scene):
    west, south, east, north = scene["bbox"]
    frame = Frame(((west + east) / 2, (south + north) / 2))
    w, h = frame.project(east, south)
    extent = max(2 * w + 0.97 * h, 2 * h + 0.72 * w)
    height = max((b["properties"]["height_m"] for b in scene["buildings"]["features"]), default=0)
    scale = min(1120 / extent, 555 / (1.14 * h + 0.52 * w + height * 0.8))
    layers = []
    objects = []

    def project(p):
        x, y = p[:2]
        z = p[2] if len(p) > 2 else 0
        return (604 + scale * (0.94 * x - 0.43 * y), 302 + scale * (0.24 * x + 0.56 * y - z * 0.86))

    def point(p):
        x, y = project(p)
        return f"{x:.2f},{y:.2f}"

    def polygon(points, color, extra=""):
        vertices = " ".join(map(point, points))
        return f'<polygon points="{vertices}" fill="{color}" {extra}/>'

    def stroke(points, color, width, extra=""):
        vertices = " ".join(map(point, points))
        return (
            f'<polyline points="{vertices}" fill="none" stroke="{color}" stroke-width="{width:.2f}" {extra}/>'
        )

    def ellipse(x, y, z, rx, ry, color):
        a, b = project((x, y, z))
        return (
            f'<ellipse cx="{a:.2f}" cy="{b:.2f}" rx="{rx * scale:.2f}" ry="{ry * scale:.2f}" fill="{color}"/>'
        )

    def pieces(geom):
        if hasattr(geom, "geoms"):
            for part in geom.geoms:
                yield from pieces(part)
        else:
            yield geom

    def ring(poly):
        return [frame.project(x, y) for x, y in orient(poly, sign=-1).exterior.coords[:-1]]

    def surface(poly, color):
        paths = []
        for loop in [poly.exterior, *poly.interiors]:
            paths.append("M" + " ".join(point(frame.project(*p)) for p in loop.coords) + "Z")
        return '<path fill-rule="evenodd" d="' + "".join(paths) + '" fill="' + color + '"/>'

    ground = [(-w, -h), (w, -h), (w, h), (-w, h)]
    layers += [
        polygon([(x, y, -6) for x, y in ground], "#b7c8b7"),
        polygon([(x, y, -3) for x, y in ground], "#d6cdb1"),
        polygon(ground, "#ebdfc5"),
    ]
    cover = {
        "lawn": "#b3cf90",
        "meadow": "#bcd598",
        "paving": "#f8ebd4",
        "woodland": "#a2bf83",
        "gravel": "#e7d2af",
        "water": "#69babe",
    }
    for feature in scene.get("land_cover", {}).get("features", []):
        for part in pieces(shape(feature["geometry"])):
            if part.geom_type == "Polygon":
                layers.append(surface(part, cover.get(feature["properties"]["cover"], "#cfdbab")))

    roads = []
    for feature in scene["geography"]["features"]:
        props = feature["properties"]
        kind = props["kind"]
        if kind == "water" and props.get("underground"):
            continue
        for part in pieces(shape(feature["geometry"])):
            if kind == "water" and part.geom_type == "Polygon":
                layers.append(surface(part, cover["water"]))
                # Broken glints clipped to the water polygon.
                if scale > 0.25:
                    for i in range(-14, 15):
                        z = i * h / 14
                        for j in range(10):
                            a = (j * 0.21 - 1 + 0.11 * (i % 2)) * w
                            line = LineString([frame.unproject(a, z), frame.unproject(a + w * 0.09, z)])
                            if part.contains(line):
                                layers.append(stroke([(a, z), (a + w * 0.09, z)], "#95d2ce", 1.3))
            if part.geom_type == "LineString" and kind in {"road", "path", "water", "rail"}:
                path = [frame.project(*p) for p in part.coords]
                if kind != "road":
                    layers.append(
                        stroke(
                            path,
                            {"path": "#fff7dd", "water": "#69babe", "rail": "#605c55"}[kind],
                            max(1, scale * float(props.get("width_m") or 2)),
                        )
                    )
                else:
                    roads.append((path, scale * float(props.get("width") or 6)))
    for path, width in roads:
        layers.append(stroke(path, "#fff4de", width + 2.7 * scale))
    for path, width in roads:
        layers.append(stroke(path, "#7c8987", width * 0.85))
    for path, width in roads:
        layers.append(stroke(path, "#ecd5a1", max(0.5, scale * 0.37), 'stroke-dasharray="6 6"'))

    roofs = [("#c65637", "#e6794f"), ("#a64131", "#c7593d"), ("#436163", "#628084"), ("#aa6248", "#cc8461")]
    walls = [("#e3af79", "#ffdb9d"), ("#dfb18a", "#ffebc1"), ("#c78d67", "#f5c99d")]
    for b in scene["buildings"]["features"]:
        props = b["properties"]
        seed = int(sha256(b["id"].encode()).hexdigest()[:6], 16)
        roof = props.get("roof_shape") or props.get("fabric", {}).get("roof", "flat")
        dark, light = roofs[seed % len(roofs)]
        shady, sunny = walls[(seed // 7) % len(walls)]
        if roof == "pyramidal":
            dark, light = "#226364", "#309287"
        for poly in pieces(shape(b["geometry"])):
            base = ring(poly)
            height = props["height_m"]
            ridge = min(4.5, height * 0.28) if roof in {"hipped", "gabled"} and len(base) == 4 else 0
            if roof == "pyramidal":
                ridge = height * 0.31
            eave = height - ridge
            cx = sum(p[0] for p in base) / len(base)
            cy = sum(p[1] for p in base) / len(base)
            layers.append(
                polygon([(x + height * 0.33, y + height * 0.13) for x, y in base], "#304638", 'opacity=".17"')
            )
            parts = []
            for a, c in zip(base, base[1:] + base[:1]):
                dx, dy = c[0] - a[0], c[1] - a[1]
                if dx * 0.94 - dy * 0.43 >= 0:
                    continue
                parts.append(polygon([a, c, (*c, eave), (*a, eave)], sunny if dx < dy else shady))
                length = math.hypot(dx, dy)
                cols = max(1, min(14, int(length / 3.6)))
                floors = max(1, min(20, int(eave / 3.3)))
                if scale * length > 8:
                    for i in range(cols):
                        t = (i + 0.5) / cols
                        for level in range(floors):
                            z = (level + 0.57) * eave / floors
                            parts.append(
                                stroke(
                                    [
                                        (a[0] + dx * t, a[1] + dy * t, z - 0.8),
                                        (a[0] + dx * t, a[1] + dy * t, z + 0.8),
                                    ],
                                    "#43575a",
                                    max(0.7, scale * 0.98),
                                )
                            )
            rim = [(*p, eave) for p in base]
            parts.append(polygon(rim, dark))
            if ridge and len(base) == 4 and roof != "pyramidal":
                if math.dist(base[0], base[1]) > math.dist(base[1], base[2]):
                    rim = rim[1:] + rim[:1]
                a, b1, c, d = rim

                def top(p, q):
                    factor = 0.63 if roof == "hipped" else 1
                    return (
                        cx + ((p[0] + q[0]) / 2 - cx) * factor,
                        cy + ((p[1] + q[1]) / 2 - cy) * factor,
                        height,
                    )

                u, v = top(a, b1), top(c, d)
                facets = [
                    ([a, b1, u], sunny if roof == "gabled" else dark),
                    ([b1, c, v, u], light),
                    ([c, d, v], shady if roof == "gabled" else light),
                    ([d, a, u, v], dark),
                ]
                for face, color in sorted(facets, key=lambda row: sum(project(p)[1] for p in row[0][:2])):
                    parts.append(polygon(face, color))
                parts.append(stroke([u, v], "#fff4da", 0.9))
            elif ridge:
                for i, (a, c) in enumerate(zip(rim, rim[1:] + rim[:1])):
                    if project(a)[0] > project(c)[0]:
                        parts.append(polygon([a, c, (cx, cy, height)], dark if i % 2 else light))
            else:
                parts.append(polygon(rim, "#778783", 'stroke="#f7e6cb" stroke-width="1.7"'))
                parts.append(ellipse(cx, cy, height, 1.3, 0.86, "#d1d8ca"))
            objects.append((project((cx, cy))[1], "".join(parts)))
    for f in scene.get("vegetation", {}).get("features", []):
        x, y = frame.project(*f["geometry"]["coordinates"])
        z = f["properties"]["height_m"]
        r = f["properties"]["crown_diameter_m"] * 0.56
        layers.append(ellipse(x + r * 0.6, y, 0, r * 1.14, r * 0.59, "#93a678"))
        green = ("#347653", "#4a8954", "#569554")[int(z) % 3]
        tree = stroke([(x, y), (x, y, z * 0.66)], "#68543c", max(1, scale * 0.85))
        tree += ellipse(x, y, z * 0.65, r, r * 1.16, green)
        tree += ellipse(x - r * 0.23, y, z * 0.77, r * 0.77, r * 0.85, "#83b357")
        objects.append((project((x, y))[1], tree))
    layers.extend(obj for _, obj in sorted(objects))
    title = escape(scene["title"])
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="620" viewBox="0 0 1200 620">'
        f"<title>{title} · Oblique district diagram</title>"
        '<rect width="1200" height="620" fill="#eff3ed"/>'
        + "".join(layers)
        + '<g font-family="system-ui,sans-serif" fill="#214846">'
        + f'<text x="34" y="46" font-weight="700" font-size="24">{title}</text>'
        + '<text x="35" y="73" font-size="14" letter-spacing="2">TYAICOON  /  DISTRICT STUDY</text>'
        + f'<text text-anchor="end" x="1165" y="586" font-size="15">{len(scene["buildings"]["features"])} buildings  ·  '
        + f"{len(scene.get('vegetation', {}).get('features', []))} trees</text></g></svg>\n"
    )
