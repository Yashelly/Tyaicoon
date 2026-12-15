# SPDX-License-Identifier: GPL-3.0-or-later
"""Mesh construction primitives for reusable recipes."""

from collections import defaultdict
from math import atan2, hypot

from shapely import constrained_delaunay_triangles, set_precision
from shapely.errors import GEOSException
from shapely.geometry import Polygon
from shapely.geometry.polygon import orient

_STONE = "#c9c7bc"
_DARK = "#383d3d"
_GLASS = ("#4e6774", "#617b89", "#718995", "#8ba0a7")


class _Surfaces:
    """Collect flat surfaces by material before adding them to the model."""

    def __init__(self):
        self.batches = defaultdict(lambda: ([], []))

    def face(self, color, points):
        vertices, triangles = self.batches[color]
        first = len(vertices)
        vertices.extend(points)
        triangles.extend((first, first + i, first + i + 1) for i in range(1, len(points) - 1))

    def roof(self, ring, level, color):
        polygon = Polygon(ring)
        try:
            triangles = constrained_delaunay_triangles(polygon)
        except GEOSException:
            # A near-collinear vertex can stop GEOS's ear clipping ("Unable to find a convex corner"), e.g. when a reused
            # recipe meets a slightly different local metre scale. Snap to 1 mm and drop repeated points, then retry;
            # an outline that triangulates already never reaches this path, so existing models are unchanged.
            snapped = set_precision(polygon, 0.001)
            triangles = constrained_delaunay_triangles(
                orient(snapped, sign=1) if not snapped.is_empty else polygon
            )
        for triangle in triangles.geoms:
            points = list(orient(triangle, sign=-1).exterior.coords)[:-1]
            self.face(color, [(x, level, z) for x, z in points])

    def prism(self, ring, low, high, walls, roof):
        for side in _sides(ring):
            self.wall(side, 0, 1, low, high, walls)
        self.roof(ring, high, roof)

    def wall(self, side, start, end, low, high, color, offset=0):
        a = side.at(start, offset)
        b = side.at(end, offset)
        self.face(color, [(a[0], low, a[1]), (b[0], low, b[1]), (b[0], high, b[1]), (a[0], high, a[1])])

    def finish(self, model):
        for color, (vertices, triangles) in self.batches.items():
            model.mesh(vertices, triangles, color)


class _Side:
    def __init__(self, a, b):
        self.a, self.b = a, b
        self.dx, self.dz = b[0] - a[0], b[1] - a[1]
        self.length = hypot(self.dx, self.dz)
        self.nx, self.nz = self.dz / self.length, -self.dx / self.length
        self.yaw = -atan2(self.dz, self.dx)

    def at(self, fraction, offset=0):
        return (
            self.a[0] + self.dx * fraction + self.nx * offset,
            self.a[1] + self.dz * fraction + self.nz * offset,
        )

    def box(self, model, fraction, offset, level, size, color):
        x, z = self.at(fraction, offset)
        model.box([x, level, z], size, color, yaw=self.yaw)


def _sides(ring):
    points = list(orient(Polygon(ring), sign=1).exterior.coords)
    return [_Side(a, b) for a, b in zip(points, points[1:]) if a != b]
