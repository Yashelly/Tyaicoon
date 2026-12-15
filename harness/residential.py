# SPDX-License-Identifier: GPL-3.0-or-later
"""Generate architectural details for mapped residential ensembles."""

import math

from shapely import constrained_delaunay_triangles
from shapely.geometry import LineString, Point
from shapely.ops import split


def panel_front(wall, height, floors):
    """Repeat apartment windows between cast-panel seams and projecting balconies."""
    floor = height / floors
    bays = max(1, round(wall.length / 3.2))
    width = wall.length / bays
    for level in range(floors):
        y = floor * (level + 0.53)
        wall.box(wall.length / 2, (level + 1) * floor - 0.1, wall.length, 0.08, 0.12, "#938F82")
        for index in range(bays):
            at = width * (index + 0.5)
            wall.box(at, y, width * 0.61, floor * 0.49, 0.16, "#56676C", 0.12)
            wall.box(at, y, 0.1, floor * 0.49, 0.11, "#DBD7C6", 0.25)
            if level and index % 4 == 2:
                wall.box(at, y - floor * 0.26, width * 0.88, 0.19, 1.0, "#CAC5B6", 0.5)
                wall.box(at, y - floor * 0.13, width * 0.88, 0.85, 0.14, "#AA9F8C", 0.97)
    for index in range(1, bays):
        wall.box(width * index, height / 2, 0.075, height, 0.12, "#969184")


def timber_front(wall, eaves, floors, color):
    """Board courses and framed sash windows on the selected street elevations."""
    bays = max(1, round(wall.length / 2.95))
    width = wall.length / bays
    courses = max(3, round(eaves / 0.27))
    for index in range(courses):
        wall.box(wall.length / 2, (index + 0.5) * eaves / courses, wall.length, 0.038, 0.07, "#776B54")
    for level in range(floors):
        y = (level + 0.53) * eaves / floors
        for index in range(bays):
            at = (index + 0.5) * width
            w = min(1.05, width * 0.68)
            h = min(1.48, eaves / floors * 0.52)
            wall.box(at, y, w + 0.22, h + 0.22, 0.16, "#DBD5B6", 0.13)
            wall.box(at, y, w, h, 0.1, "#3C555B", 0.23)
            wall.box(at, y, 0.07, h, 0.06, "#DCD7C6", 0.31)
            wall.box(at, y + h * 0.15, w, 0.07, 0.06, "#DCD7C6", 0.31)
            for sign in (-1, 1):
                wall.box(at + sign * (w * 0.68 + 0.07), y, w * 0.27, h + 0.08, 0.12, color, 0.12)
    wall.box(wall.length / 2, eaves - 0.11, wall.length, 0.18, 0.31, "#C1BA9C")


def courtyard_front(wall, eaves, floors):
    """A continuous plaster wall with a projecting eave and punched openings."""
    bays = max(1, round(wall.length / 3.15))
    bay = wall.length / bays
    floor = eaves / floors
    wall.box(wall.length / 2, eaves - 0.22, wall.length, 0.28, 0.5, "#E2D6BA")
    wall.box(wall.length / 2, 0.25, wall.length, 0.5, 0.15, "#A59A8A")
    for level in range(floors):
        for index in range(bays):
            at = (index + 0.5) * bay
            y = (level + 0.51) * floor
            w = min(1.48, bay * 0.59)
            h = floor * 0.51
            wall.box(at, y, w + 0.21, h + 0.22, 0.14, "#DAC9A9", 0.09)
            wall.box(at, y, w, h, 0.12, "#4F5958", 0.18)
            wall.box(at, y, 0.095, h, 0.08, "#C7B79A", 0.26)
            wall.box(at, y + 0.13 * h, w, 0.09, 0.08, "#C7B79A", 0.26)


def residential_roof(model, footprint, eaves, rise, color, gable):
    """Clip each pitched roof plane to the original footprint, including court holes."""
    if gable:
        rect = list(footprint.minimum_rotated_rectangle.exterior.coords)
        start, end = max(zip(rect, rect[1:]), key=lambda edge: math.dist(*edge))
        length = math.dist(start, end)
        dx, dz = (end[0] - start[0]) / length, (end[1] - start[1]) / length
        cx, cz = footprint.minimum_rotated_rectangle.centroid.coords[0]
        ridge = LineString([(cx - dx * length, cz - dz * length), (cx + dx * length, cz + dz * length)])
        half_span = max(ridge.distance(Point(p)) for p in rect)
        planes = split(footprint, ridge).geoms

        def profile(x, z):
            return 1 - min(1, ridge.distance(Point(x, z)) / half_span)
    else:
        inset = min(2.9, footprint.minimum_clearance + 2.2)
        ridge = footprint.buffer(-inset, join_style="mitre")
        planes = [footprint.difference(ridge), ridge]

        def profile(x, z):
            return min(1, footprint.boundary.distance(Point(x, z)) / inset)

    vertices, faces = [], []

    def triangle(points):
        first = len(vertices)
        vertices.extend(points)
        faces.append([first, first + 1, first + 2])

    for plane in planes:
        for tri in constrained_delaunay_triangles(plane).geoms:
            xyz = [[x, eaves + rise * profile(x, z), z] for x, z in list(tri.exterior.coords)[:3]]
            if not gable and max(vertex[1] for vertex in xyz) < eaves + 0.001:
                # Narrow wings can disappear in a negative buffer. Lift an interior
                # point so their roof has a slope above the underlying shell.
                x, z = tri.centroid.coords[0]
                center = [x, eaves + rise * profile(x, z), z]
                for i in range(3):
                    triangle([xyz[i], xyz[(i + 1) % 3], center])
            else:
                triangle(xyz)
        if gable:
            # Splitting at the ridge also creates the intermediate vertex in each gable.
            coords = list(plane.exterior.coords)
            for a, b in zip(coords, coords[1:]):
                if ridge.distance(Point(a)) < 1e-6 and ridge.distance(Point(b)) < 1e-6:
                    continue
                ends = [[x, eaves + rise * profile(x, z), z] for x, z in (a, b)]
                triangle([[a[0], eaves, a[1]], *ends])
                triangle([[a[0], eaves, a[1]], ends[1], [b[0], eaves, b[1]]])
    model.mesh(vertices, faces, color)
