# SPDX-License-Identifier: GPL-3.0-or-later
"""Straight, stepped wings with ribbon windows in a footprint-local metric frame."""

from math import atan2, hypot


def ribbon_block(model, frame):
    params = frame["params"]
    wall, roof, glass = (params[key] for key in ("wall", "roof", "glass"))
    for wing in params["wings"]:
        x, z = frame["anchors"][wing["start"]]
        ex, ez = frame["anchors"][wing["end"]]
        length, width = hypot(ex - x, ez - z), wing["width_m"]
        if length < 1 or width < 1:
            raise ValueError("Degenerate ribbon wing")
        dx, dz = (ex - x) / length, (ez - z) / length
        yaw = -atan2(dz, dx)

        def box(at, offset, base, span, depth, height, color):
            model.box(
                [x + dx * at - dz * offset, base + height / 2, z + dz * at + dx * offset],
                [span, height, depth],
                color,
                yaw,
            )

        start = 0
        for part in wing["sections"]:
            end = part["until"] * length
            span, mid = end - start, (start + end) / 2
            height, rows = part["height_m"], part["rows"]
            stair = part.get("stair_m", 0)
            if (
                not 0 <= start < end <= length
                or span < stair + 1
                or stair < 0
                or not isinstance(rows, int)
                or rows < 1
                or height / rows < 2
                or part["bay_m"] <= 0
            ):
                raise ValueError("Invalid ribbon section")
            box(mid, 0, -1.5, span, width, height + 1.5, wall)
            box(mid, 0, height - 0.12, span - 0.42, width - 0.48, 0.17, roof)
            bays = max(1, round(span / part["bay_m"]))
            step = height / rows
            for side in (-1, 1):
                for i in range(rows):
                    box(mid, side * width / 2, step * (i + 0.22), span - 0.68, 0.14, 0.57 * step, glass)
                for i in range(1, bays):
                    box(start + span * i / bays, side * width / 2, 0, 0.39, 0.21, height - 0.22, wall)
            if stair:
                at = end - stair / 2
                box(at, width / 2, -1.5, stair, 2.4, height + 2.35, wall)
                for i in range(rows):
                    box(at, width / 2 + 1.21, step * (i + 0.31), stair * 0.29, 0.12, 0.29 * step, glass)
            if "end_wall" in part:
                box(start, 0, 0, 0.2, width, height, part["end_wall"])
            for fraction in part.get("plant", []):
                if not 0 < fraction < 1:
                    raise ValueError("Roof plant must be inside the section")
                box(
                    start + span * fraction,
                    0,
                    height,
                    min(4, span * min(fraction, 1 - fraction)),
                    min(3, width * 0.6),
                    1.28,
                    wall,
                )
            start = end
        if start != length:
            raise ValueError("Ribbon sections must cover the whole wing")
