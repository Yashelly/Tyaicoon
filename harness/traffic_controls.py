# SPDX-License-Identifier: GPL-3.0-or-later
"""Public traffic controls with separate feature, position and direction evidence."""

import json
import subprocess
from collections import Counter
from urllib.parse import urlencode

from shapely.geometry import Point


def point_feature(key, xy, kind, **properties):
    return {
        "type": "Feature",
        "id": key,
        "geometry": {"type": "Point", "coordinates": list(xy)},
        "properties": {"kind": kind, **{k: v for k, v in properties.items() if v is not None}},
    }


def osm_controls(ref, xy, tags):
    base = dict(
        osmId=ref,
        source=f"https://www.openstreetmap.org/node/{ref}",
        evidence="Observed",
        position="Mapped node",
        appearance="Synthetic",
    )
    if (
        tags.get("highway") == "traffic_signals"
        or tags.get("crossing") == "traffic_signals"
        or tags.get("crossing:signals") == "yes"
    ):
        yield point_feature(
            f"osm-node-{ref}-regulation",
            xy,
            "regulated",
            **base,
            purpose="Signal-controlled crossing or junction",
            direction=tags.get("traffic_signals:direction") or tags.get("direction"),
        )
    for key in ("traffic_sign", "traffic_sign:forward", "traffic_sign:backward"):
        if key not in tags:
            continue
        for index, code in enumerate(tags[key].split(";")):
            yield point_feature(
                f"osm-node-{ref}-{key}-{index}",
                xy,
                "sign",
                **base,
                code=code.strip(),
                direction=tags.get("direction") or key.partition(":")[2] or "Unknown",
            )
    if tags.get("highway") in {"give_way", "stop"} and not any(k.startswith("traffic_sign") for k in tags):
        yield point_feature(
            f"osm-node-{ref}-sign",
            xy,
            "sign",
            **(base | {"position": "Estimated at mapped control node", "evidence": "Derived"}),
            code=tags["highway"],
            direction=tags.get("direction", "Unknown"),
        )


class InventoryUnavailable(Exception):
    pass


def municipal_signals(context, boundary, config=None):
    try:
        return _read_signals(context, boundary, config)
    except (FileNotFoundError, subprocess.CalledProcessError, InventoryUnavailable):
        return [], {"availability": "unavailable", "included": 0, "records": None}


def _read_signals(context, boundary, config):
    config = config or context.config
    base = config["traffic_signals"]
    prefix = f"{config['id']}-traffic/signals"
    query = urlencode(
        dict(
            where="1=1",
            outFields="GlobalID,OBJECTID,Inventorizacinis_nr,paskirtis,statusas,"
            "patvirtinimas,atmesta,demontavimo_data,pasukimo_kampas,Atramos_GUID,irengimo_data",
            outSR=4326,
            orderByFields="OBJECTID",
            f="json",
        )
    )
    reports = Counter()
    seen = set()
    features = []
    offset = 0
    purposes = {1: "Vehicle", 2: "Pedestrian", 3: "Cycle", 4: "Pedestrian and cycle"}
    while True:
        params = f"{query}&resultOffset={offset}&resultRecordCount=3000"
        path = context.fetch(f"{prefix}-{offset}.json", f"{base}/query?{params}")
        page = json.loads(path.read_text())
        if "error" in page:
            raise InventoryUnavailable(page["error"])
        if "features" not in page:
            raise ValueError(f"Signal inventory query failed: {page.get('error')}")
        for obj in page["features"]:
            a = obj["attributes"]
            ref = a["GlobalID"] or str(a["OBJECTID"])
            if ref in seen:
                raise ValueError(f"Repeated signal inventory ID {ref}")
            seen.add(ref)
            reports[f"status_{a['statusas']}"] += 1
            if a["statusas"] not in (1, 4) or a["atmesta"] == 1 or a["demontavimo_data"]:
                continue
            if a["statusas"] == 1 and a["patvirtinimas"] != 1:
                continue
            geo = obj.get("geometry")
            if not geo or not boundary.covers(Point(geo["x"], geo["y"])):
                continue
            features.append(
                point_feature(
                    f"municipal-signal-{ref}",
                    (geo["x"], geo["y"]),
                    "signal",
                    source=base,
                    evidence="Observed",
                    position="Surveyed signal head",
                    appearance="Synthetic",
                    purpose=purposes.get(a["paskirtis"], "Unspecified"),
                    bearing=a["pasukimo_kampas"],
                    directionBasis="Observed inventory rotation"
                    if a["pasukimo_kampas"] is not None
                    else "Unknown",
                    inventory=a["Inventorizacinis_nr"],
                    support=a["Atramos_GUID"],
                    installed=a["irengimo_data"],
                )
            )
        if not page.get("exceededTransferLimit"):
            break
        if not page["features"]:
            raise ValueError("Incomplete signal inventory page")
        offset += len(page["features"])
    return features, dict(reports, records=len(seen), included=len(features))
