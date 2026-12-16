# SPDX-License-Identifier: GPL-3.0-or-later
"""Attribution for optional locally packaged terrain colour overlays."""

import json

from .context import ROOT


def sources_for_bounds(bounds):
    result = []
    catalog = ROOT / "configs/terrain/overlays.json"
    if not catalog.is_file():
        return result
    for value in json.loads(catalog.read_text()):
        w, s, e, n = value["bbox"]
        if e < bounds[0] or w > bounds[2] or n < bounds[1] or s > bounds[3]:
            continue
        result.append(
            dict(
                name=value["sourceName"],
                url=value["licenceEvidence"],
                license=value["licence"],
                license_url=value["licenceUrl"],
                map_credit=value["mapCredit"],
                attribution=value["attribution"],
            )
        )
    return result
