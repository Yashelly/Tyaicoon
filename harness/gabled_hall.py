# SPDX-License-Identifier: GPL-3.0-or-later
"""Footprint-aligned rectangular hall with a longitudinal gable roof."""

from math import hypot, isfinite

from shapely.geometry import Polygon


def _envelope(frame):
    ring = frame["ring"]
    a, b = max(zip(ring, ring[1:]), key=lambda edge: hypot(edge[1][0] - edge[0][0], edge[1][1] - edge[0][1]))
    dx, dz = b[0] - a[0], b[1] - a[1]
    length = hypot(dx, dz)
    dx, dz = dx / length, dz / length
    if dx < 0:
        dx, dz = -dx, -dz
    along = [x * dx + z * dz for x, z in ring]
    across = [-x * dz + z * dx for x, z in ring]

    def point(u, v, y):
        s = min(along) + (max(along) - min(along)) * u
        t = min(across) + (max(across) - min(across)) * v
        return [s * dx - t * dz, y, s * dz + t * dx]

    return point


def gabled_hall(model, frame, eave, peak, wall, roof):
    p = _envelope(frame)
    for v in (0, 1):
        model.mesh(
            [p(0, v, -0.65), p(1, v, -0.65), p(1, v, eave), p(0, v, eave)], [[0, 1, 2], [0, 2, 3]], wall
        )
        model.mesh(
            [p(0, v, eave), p(1, v, eave), p(1, 0.5, peak), p(0, 0.5, peak)], [[0, 1, 2], [0, 2, 3]], roof
        )
    for u in (0, 1):
        model.mesh(
            [p(u, 0, -0.65), p(u, 1, -0.65), p(u, 1, eave), p(u, 0.5, peak), p(u, 0, eave)],
            [[0, 1, 2], [0, 2, 4], [4, 2, 3]],
            wall,
        )
    return p


def hall_recipe(model, frame):
    """Use only the straight, closed footprint of a rectangular hall."""
    params = frame.get("params", {})
    if not {"eave_m", "peak_m", "wall", "roof"}.issubset(params):
        raise ValueError("A gabled hall needs eave_m, peak_m, wall and roof")
    eave, peak = params["eave_m"], params["peak_m"]
    if not (isfinite(eave) and isfinite(peak) and 0 < eave < peak):
        raise ValueError("A hall needs positive eaves below its ridge")
    polygon = Polygon(frame["ring"])
    if (
        frame.get("courtyards")
        or not polygon.is_valid
        or polygon.area < 0.98 * polygon.minimum_rotated_rectangle.area
    ):
        raise ValueError("A gabled hall needs a rectangular footprint without courtyards")
    rectangle = list(polygon.minimum_rotated_rectangle.exterior.coords)
    gabled_hall(model, {"ring": rectangle}, eave, peak, params["wall"], params["roof"])
    model.massing["body"] = dict(roof="gable", height_m=eave, rise_m=peak - eave)
