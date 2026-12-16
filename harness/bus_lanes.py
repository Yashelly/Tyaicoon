# SPDX-License-Identifier: GPL-3.0-or-later
"""List every way of a scene's lane network that carries bus or PSV lane tags, and how the network built it.

A way is one of:
- mapped: a lane array (bus:lanes, psv:lanes) or a busway, built as transit lanes;
- counted: only a count (lanes:bus, lanes:psv), built as the kerb lanes of that direction (derived);
- contraflow: the bus lane runs against a one-way street and is left out of the car lanes;
- markings only: turn arrows for buses, no lane reserved;
- not recognised: a bus or PSV lane tag the network ignores. The check fails on any of these, so a new tagging style
  shows up instead of being built as a general lane (docs/evidence/ux-mobile/REPORT.md section 39).

usage: python -m harness.bus_lanes <scene dir> [--osm <extract.osm.pbf>] [--out <json>]
"""

from . import city_defaults as defaults
import argparse
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

import osmium

BUS = re.compile(r"(^|:)(bus|psv)(:|$)|^busway")


def bus_tags(tags):
    return {
        k: v
        for k, v in tags.items()
        if BUS.search(k)
        and not (k in ("bus", "psv") and v != "designated")
        and k not in ("bus_bay", "bus:bay")
    }


def classify(tags, lanes):
    if any(l.get("transit") for l in lanes):
        return "counted" if any(l.get("transitEvidence") for l in lanes if l.get("transit")) else "mapped"
    directions = {l["direction"] for l in lanes}
    if directions == {"forward"} and any(re.search(r"backward|^oneway:(bus|psv)$", k) for k in tags):
        return "contraflow"
    if set(tags) <= {"turn:bus:lanes", "turn:psv:lanes", "turn:bus:lanes:forward", "turn:bus:lanes:backward"}:
        return "markings only"
    return "not recognised"


def report(scene_dir, osm):
    scene = json.loads((scene_dir / "scene.json").read_text())
    network = json.loads((scene_dir / scene["trafficNetwork"]["file"]).read_text())
    by_way = defaultdict(list)
    for lane in network["lanes"]:
        by_way[lane["way"]].append(lane)
    rows = []
    processor = osmium.FileProcessor(str(osm), osmium.osm.WAY).with_filter(
        osmium.filter.IdFilter(set(by_way))
    )
    for way in processor:
        tags = bus_tags(dict(way.tags))
        if not tags:
            continue
        lanes = by_way[way.id]
        rows.append(
            {
                "way": way.id,
                "name": way.tags.get("name"),
                "highway": way.tags.get("highway"),
                "busTags": tags,
                "built": classify(tags, lanes),
                "transitLaneM": round(sum(l["lengthM"] for l in lanes if l.get("transit")), 1),
            }
        )
    rows.sort(key=lambda r: (r["built"], r["name"] or "", r["way"]))
    return {
        "network": scene["trafficNetwork"]["file"],
        "ways": len(by_way),
        "busTagged": len(rows),
        "byKind": {k: sum(1 for r in rows if r["built"] == k) for k in sorted({r["built"] for r in rows})},
        "transitLaneKm": round(sum(r["transitLaneM"] for r in rows) / 1000, 2),
        "rows": rows,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("scene", type=Path)
    parser.add_argument("--osm", type=Path, default=defaults.BUS_OSM, required=defaults.BUS_OSM is None)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args(argv)
    result = report(args.scene, args.osm)
    if args.out:
        args.out.write_text(json.dumps(result, indent=1, ensure_ascii=False))
    print(json.dumps({k: v for k, v in result.items() if k != "rows"}, ensure_ascii=False))
    missed = [r for r in result["rows"] if r["built"] == "not recognised"]
    for r in missed:
        print(f"not recognised: way {r['way']} {r['name']} {r['busTags']}", file=sys.stderr)
    return 1 if missed else 0


if __name__ == "__main__":
    sys.exit(main())
