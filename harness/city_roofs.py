# SPDX-License-Identifier: GPL-3.0-or-later
"""Proxy roofs for the massing level: the same frame, rise and profiles as the detail roofs (game/src/fabric-roofs.js),
reduced to a few planar pieces per building and triangulated in the harness (docs/MUNICIPAL.md).

A roof is described by a level function in [0, 1] over the footprint (0 at the eave, 1 at the ridge) and a set of
pieces on which it is linear, so the triangulated proxy is exact on those pieces:

- cross-section roofs (gabled, shed, gambrel, saltbox, double saltbox, butterfly, round): strips across the frame;
- envelope roofs (hipped on a near-rectangle, pyramidal, half-hipped, mansard): regions of the lowest plane;
- irregular hips (holes, or less than 74 % of the frame): distance to the nearest eave over the hip run, as the
  detail roof, built from the footprint and its inward offset by the hip run;
- domes, onions and cones: the pyramidal pieces with the radial level at each vertex (an approximation).
"""

import math

from shapely import constrained_delaunay_triangles, get_parts, maximum_inscribed_circle
from shapely.geometry import Point, Polygon
from shapely.geometry.polygon import orient

CROSS_SECTIONS = {
    "gabled": [(-1, 0), (0, 1), (1, 0)],
    "shed": [(-1, 0), (1, 1)],
    "gambrel": [(-1, 0), (-0.66, 0.72), (0, 1), (0.66, 0.72), (1, 0)],
    "saltbox": [(-1, 0), (-0.32, 1), (1, 0)],
    "double saltbox": [(-1, 0), (-0.55, 1), (0, 0.28), (0.45, 1), (1, 0)],
    "butterfly": [(-1, 1), (0, 0), (1, 1)],
    "round": [(i / 6 - 1, math.sqrt(max(0.0, 1 - (i / 6 - 1) ** 2))) for i in range(13)],
}
ENVELOPES = {"hipped", "pyramidal", "half-hipped", "mansard"}
RADIAL = {"dome", "onion", "conical"}
# Roof class codes of the format.
ROOF_CLASS = {
    "flat": 0,
    "gabled": 1,
    "gambrel": 1,
    "saltbox": 1,
    "double saltbox": 1,
    "round": 1,
    "hipped": 2,
    "half-hipped": 2,
    "mansard": 2,
    "shed": 3,
    "butterfly": 3,
    "pyramidal": 4,
    "conical": 4,
    "dome": 5,
    "onion": 5,
}
FAR = 1e5


class Frame:
    """roofFrame: axis along the longest outer edge, bounds of the outer ring in that frame."""

    def __init__(self, polygon):
        ring = list(polygon.exterior.coords)[:-1]
        best, axis = -1, (1.0, 0.0)
        for a, b in zip(ring, ring[1:] + ring[:1]):
            dx, dz = b[0] - a[0], b[1] - a[1]
            if dx * dx + dz * dz > best:
                best, axis = dx * dx + dz * dz, (dx, dz)
        norm = math.hypot(*axis) or 1.0
        self.ax, self.az = axis[0] / norm, axis[1] / norm
        self.cx_, self.cz_ = -self.az, self.ax
        alongs = [x * self.ax + z * self.az for x, z in ring]
        acrosses = [x * self.cx_ + z * self.cz_ for x, z in ring]
        self.c_along = (min(alongs) + max(alongs)) / 2
        self.c_across = (min(acrosses) + max(acrosses)) / 2
        self.length = max(alongs) - min(alongs)
        self.width = max(acrosses) - min(acrosses)

    def along(self, x, z):
        return (x * self.ax + z * self.az - self.c_along) / max(0.01, self.length / 2)

    def across(self, x, z):
        return (x * self.cx_ + z * self.cz_ - self.c_across) / max(0.01, self.width / 2)

    def band(self, lo, hi, axis="across"):
        """The region lo <= across (or along) <= hi as a large polygon."""
        if axis == "across":
            ux, uz, c, half = self.cx_, self.cz_, self.c_across, max(0.01, self.width / 2)
            vx, vz = self.ax, self.az
        else:
            ux, uz, c, half = self.ax, self.az, self.c_along, max(0.01, self.length / 2)
            vx, vz = self.cx_, self.cz_
        a, b = c + max(lo, -FAR) * half, c + min(hi, FAR) * half
        return Polygon(
            [
                (ux * a + vx * -FAR, uz * a + vz * -FAR),
                (ux * b + vx * -FAR, uz * b + vz * -FAR),
                (ux * b + vx * FAR, uz * b + vz * FAR),
                (ux * a + vx * FAR, uz * a + vz * FAR),
            ]
        )


def rise_for(name, height, frame):
    if name == "flat":
        return 0.0
    return min(height * 0.36, min(frame.width, frame.length) * 0.37, 7.5)


def _envelope_planes(name, frame):
    """Planes as functions (along, across) -> level, for roofProfile's envelope roofs."""
    end = 1 if name == "pyramidal" else max(1, frame.length / max(0.01, frame.width))
    lift = 0.45 if name == "half-hipped" else 0
    planes = [
        lambda a, c: 1 + c,
        lambda a, c: 1 - c,
        lambda a, c, e=end, l=lift: l + e * (1 + a),
        lambda a, c, e=end, l=lift: l + e * (1 - a),
    ]
    if name == "mansard":
        planes = [lambda a, c, f=f: 2 * f(a, c) for f in planes] + [
            lambda a, c, f=f: 0.64 + 0.36 * f(a, c) for f in planes
        ]
    return planes


def _halfplane(frame, f, g):
    """Region where f <= g for planes linear in (along, across), as a large polygon (or None if empty/everything)."""
    # d(a, c) = g - f = k0 + ka * a + kc * c, linear: recover coefficients by sampling.
    k0 = g(0, 0) - f(0, 0)
    ka = g(1, 0) - f(1, 0) - k0
    kc = g(0, 1) - f(0, 1) - k0
    # In metric coordinates: a = (p·axis - ca)/ha, c = (p·across - cc)/hc.
    ha, hc = max(0.01, frame.length / 2), max(0.01, frame.width / 2)
    nx = ka / ha * frame.ax + kc / hc * frame.cx_
    nz = ka / ha * frame.az + kc / hc * frame.cz_
    offset = k0 - ka * frame.c_along / ha - kc * frame.c_across / hc
    norm = math.hypot(nx, nz)
    if norm < 1e-12:
        return "all" if offset >= 0 else None
    # nx x + nz z + offset >= 0: point on the line, then a big square on the positive side.
    px, pz = -offset * nx / norm**2, -offset * nz / norm**2
    ux, uz = nx / norm, nz / norm
    vx, vz = -uz, ux
    return Polygon(
        [
            (px + vx * FAR, pz + vz * FAR),
            (px - vx * FAR, pz - vz * FAR),
            (px - vx * FAR + ux * FAR, pz - vz * FAR + uz * FAR),
            (px + vx * FAR + ux * FAR, pz + vz * FAR + uz * FAR),
        ]
    )


def _pieces(polygon, name, frame):
    """Polygons on which the level is linear, and the level function (x, z) -> [0, 1]."""
    if name in CROSS_SECTIONS:
        section = CROSS_SECTIONS[name]

        def level(x, z):
            c = max(-1.0, min(1.0, frame.across(x, z)))
            for (x0, v0), (x1, v1) in zip(section, section[1:]):
                if c <= x1 or (x1, v1) == section[-1]:
                    return v0 + (v1 - v0) * (c - x0) / ((x1 - x0) or 1)
            return section[-1][1]

        cuts = [x for x, _ in section[1:-1]]
        bounds = [-FAR] + cuts + [FAR]
        pieces = [polygon.intersection(frame.band(lo, hi)) for lo, hi in zip(bounds, bounds[1:])]
        return pieces, level
    if name in ENVELOPES or name in RADIAL:
        planes = _envelope_planes("pyramidal" if name in RADIAL else name, frame)
        if name in RADIAL:

            def level(x, z):
                r = min(1.0, math.hypot(frame.along(x, z), frame.across(x, z)))
                return (
                    1 - r
                    if name == "conical"
                    else (1 - r) ** 1.5
                    if name == "onion"
                    else math.sqrt(1 - r * r)
                )
        else:

            def level(x, z):
                a, c = frame.along(x, z), frame.across(x, z)
                return max(0.0, min(1.0, min(p(a, c) for p in planes)))

        pieces = []
        for plane in planes:
            region = polygon
            for other in planes:
                if other is plane:
                    continue
                half = _halfplane(frame, plane, other)
                if half is None:
                    region = None
                    break
                if half != "all":
                    region = region.intersection(half)
                if region.is_empty:
                    break
            if region is not None and not region.is_empty:
                pieces.append(region)
        return pieces, level
    return [polygon], lambda x, z: 0.0


def irregular_hip(polygon, frame):
    area = polygon.area
    return bool(polygon.interiors) or area < 0.74 * frame.length * frame.width


def roof_mesh(polygon, original, name, height):
    """Proxy roof of one building.

    polygon: the simplified footprint (metric, shapely). original: the source footprint (frame and rise, as D).
    Returns (rings, vertices, triangles, eave): rings is a list of rings (outer first) of (x, z) with the points
    where roof pieces meet the boundary inserted; vertices are (x, z, top) with ring vertices first, then interior
    points; triangles index vertices.
    """
    polygon = orient(polygon, sign=1.0)
    frame = Frame(original)
    rise = rise_for(name, height, frame)
    eave = height - rise
    if rise <= 0:
        pieces, level = [polygon], (lambda x, z: 0.0)
    elif name == "hipped" and irregular_hip(original, frame):
        hip_run = max(1.5, min(7, frame.width * 0.45, frame.length * 0.45))
        boundary = polygon.boundary
        # The roof rises with the distance to the nearest eave up to the hip run; where a wing is narrower than
        # two hip runs it peaks along its medial line. Nested inward offsets give the triangulation points.
        radius = maximum_inscribed_circle(polygon, 0.05).length
        level = lambda x, z: min(1.0, boundary.distance(Point(x, z)) / hip_run)
        steps = sorted({round(min(hip_run, radius * f), 3) for f in (0.35, 0.7, 0.92)} - {0})
        pieces, outer = [], polygon
        for distance in steps:
            inner = polygon.buffer(-distance, join_style="mitre")
            if inner.is_empty:
                break
            pieces.append(outer.difference(inner))
            outer = inner
        pieces.append(outer)
    else:
        pieces, level = _pieces(polygon, name, frame)
    triangles = []
    for piece in pieces:
        for part in get_parts(piece):
            if part.geom_type != "Polygon" or part.area < 1e-4:
                continue
            for triangle in get_parts(constrained_delaunay_triangles(part)):
                coords = list(triangle.exterior.coords)[:3]
                if len(coords) == 3:
                    triangles.append(coords)
    key = lambda x, z: (round(x * 10), round(z * 10))
    points = {}
    for tri in triangles:
        for x, z in tri:
            points.setdefault(key(x, z), (x, z))
    rings = [list(polygon.exterior.coords)[:-1]] + [list(r.coords)[:-1] for r in polygon.interiors]
    ring_keys = {key(x, z) for ring in rings for x, z in ring}
    lines = [polygon.exterior] + list(polygon.interiors)
    extra = [[] for _ in rings]
    for k, (x, z) in points.items():
        if k in ring_keys:
            continue
        p = Point(x, z)
        for index, line in enumerate(lines):
            if line.distance(p) < 0.05:
                extra[index].append((line.project(p), (x, z)))
                ring_keys.add(k)
                break
    out_rings = []
    for index, ring in enumerate(rings):
        line = lines[index]
        merged = [(line.project(Point(x, z)), (x, z)) for x, z in ring] + extra[index]
        # The start vertex projects to 0; keep the ring order by the position along the ring.
        merged.sort(key=lambda item: item[0])
        out_rings.append([p for _, p in merged])
    order, vertices = {}, []
    for ring in out_rings:
        for x, z in ring:
            if key(x, z) not in order:
                order[key(x, z)] = len(vertices)
                vertices.append((x, z, eave + rise * level(x, z)))
    for k, (x, z) in points.items():
        if k not in order:
            order[k] = len(vertices)
            vertices.append((x, z, eave + rise * level(x, z)))
    faces = []
    for tri in triangles:
        a, b, c = (order[key(x, z)] for x, z in tri)
        if len({a, b, c}) == 3:
            faces.append((a, b, c))
    return out_rings, vertices, faces, eave
