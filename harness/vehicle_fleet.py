# SPDX-License-Identifier: GPL-3.0-or-later
"""Compile the configured vehicle catalogue and dated display examples."""


def resolve_liveries(profile):
    """Expand city-owned paint schemes for offline consumers of the catalogue."""
    for model in profile["models"]:
        if "livery" in model:
            scheme = profile["liveries"][model["livery"]]
            model["paint"] = scheme["body"]
            model["finish"] = scheme
