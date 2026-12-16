# SPDX-License-Identifier: GPL-3.0-or-later
"""Small-area metric projection and footprint repair."""

import math

from .footprint_geometry import _as_polygon, _polygon_parts, projection


def _estimated_height(area):
    if area < 28:
        return 3.2, "Garage or small-footprint massing rule"
    if area < 115:
        return 6.4, "Small-footprint massing rule"
    if area < 430:
        return 9.6, "Medium-footprint massing rule"
    return 12.8, "Large-footprint massing rule"
