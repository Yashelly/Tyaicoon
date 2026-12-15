# SPDX-License-Identifier: GPL-3.0-or-later
"""Procedural clock faces for rooftop details."""

from math import cos, sin, tau

TRIM = "#f6f1e4"
GOLD = "#d3a94a"


def _facade_plane(angle, apothem, origin=(0, 0)):
    c, s = cos(angle), sin(angle)
    return lambda x, y: [origin[0] + apothem * c - x * s, y, origin[1] + apothem * s + x * c]


def _clock(model, normal, apothem, height, radius, origin=(0, 0)):
    def disc(distance, color, rad):
        plane = _facade_plane(normal, distance, origin)
        vertices = [plane(0, height)]
        vertices += [plane(rad * cos(i * tau / 24), height + rad * sin(i * tau / 24)) for i in range(24)]
        model.mesh(vertices, [(0, 1 + i, 1 + (i + 1) % 24) for i in range(24)], color)

    disc(apothem + 0.035, TRIM, radius + 0.12)
    disc(apothem + 0.050, GOLD, radius)
    disc(apothem + 0.066, "#262b2c", 0.91 * radius)
    plane = _facade_plane(normal, apothem + 0.086, origin)
    marks = []
    for i in range(12):
        a = i * tau / 12
        marks.append(
            (
                plane(0.74 * radius * cos(a), height + 0.74 * radius * sin(a)),
                plane(0.86 * radius * cos(a), height + 0.86 * radius * sin(a)),
            )
        )
    for start, end in marks:
        model.beam(start, end, radius * 0.031, GOLD, sides=4)
    model.beam(plane(0, height), plane(0.43 * radius, height + 0.28 * radius), radius * 0.039, GOLD, sides=4)
    model.beam(plane(0, height), plane(-0.15 * radius, height + 0.62 * radius), radius * 0.027, GOLD, sides=4)
