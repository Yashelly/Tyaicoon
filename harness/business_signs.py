# SPDX-License-Identifier: GPL-3.0-or-later
"""Measure sign lettering for model construction and tile batches."""

import unicodedata

GLYPH_W = {"M": 5, "W": 5, "N": 4, " ": 1}


def letters_width(text, height):
    return sum(GLYPH_W.get(c, 3) + 1 for c in text) * height / 5


def vertices_of(part):
    """Count the non-indexed triangles in the lettering mesh."""
    if part["kind"] == "box":
        return 36
    if part["kind"] == "fascia-letters":
        # One quad per continuous stroke in a row of station-lettering.js, plus the caron.
        rows = dict(
            zip(
                "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
                (8, 7, 5, 8, 5, 5, 7, 9, 5, 6, 9, 5, 13, 10, 8, 6, 7, 8, 5, 5, 9, 9, 13, 9, 7, 5),
            )
        )
        return sum(
            rows.get(unicodedata.normalize("NFD", c)[0], 0) * 6 + (3 if c == "Š" else 0) for c in part["text"]
        )
    return 0
