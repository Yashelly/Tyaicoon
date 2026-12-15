# SPDX-License-Identifier: GPL-3.0-or-later
"""Compile an optional, local house-number lookup from the city facts register."""

import argparse
import hashlib
import json
from pathlib import Path

from .city_facts import read_register_addresses
from .context import DEFAULT_CACHE


def compile_rows(points, config, bbox):
    """Group by street and locality. Coordinates use WGS84 millionths of a degree."""
    w, s, e, n = bbox
    streets = {}
    seen = set()
    for point in points:
        label, name = point["label"], point["street"]
        x, y = point["lon"], point["lat"]
        if not label or not (w <= x <= e and s <= y <= n):
            continue
        locality = config["localities"][point["locality"]]
        number = label.removeprefix(name + " ")
        if (label, locality) in seen or not number or any(c in number for c in ",;"):
            raise ValueError(f"Ambiguous address: {label}, {locality}")
        seen.add((label, locality))
        streets.setdefault((name, locality), []).append(f"{number},{round(x * 1e6)},{round(y * 1e6)}")
    rows = [[name, town, ";".join(sorted(values))] for (name, town), values in sorted(streets.items())]
    return {"version": 1, "count": len(seen), "streets": rows}


def build(profile, tiles, output, cache=DEFAULT_CACHE):
    entry = json.loads(profile.read_text())
    config = json.loads((profile.parent / entry["facts"]).read_text())
    scene = json.loads((tiles / "scene.json").read_text())
    sources = json.loads((tiles / scene["facts"]["file"]).with_name("sources.json").read_text())
    adapter = config["adapters"]["addresses"]
    if adapter["kind"] != "lt-address-register" or tiles.name != config["scene"]:
        raise ValueError("Expected the configured municipal address register and scene")
    paths, receipts = [], []
    for field in ("points", "streets", "numbers"):
        path = cache / adapter["keys"][field]
        source = sources["rc-addresses" + ("" if field == "points" else "-" + field)]
        with path.open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != source["sha256"]:
                raise ValueError(f"Source differs from scene facts: {field}")
        paths.append(path)
        receipts.append({k: source[k] for k in ("key", "url", "retrieved", "sha256", "licence")})
    points, _ = read_register_addresses(*paths)
    result = compile_rows(points, config, scene["bbox"])
    result.update(
        credit=entry["address_credit"], sources=receipts, origin=scene["origin"], scene=entry["scene"]
    )
    if not result["count"]:
        raise ValueError("Empty address search index")
    output.parent.mkdir(exist_ok=True, parents=True)
    with output.open("w", encoding="utf-8") as file:
        # Keep a line per street for review. No raw register records ship.
        meta = {k: v for k, v in result.items() if k != "streets"}
        dump = lambda row: json.dumps(row, ensure_ascii=False, separators=(",", ":"))
        file.write(dump(meta)[:-1] + ',"streets":[\n')
        file.write(",\n".join(map(dump, result["streets"])))
        file.write("]}\n")
    print(f"{result['count']} addresses across {len(result['streets'])} street/locality pairs")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("profile", "tiles", "output"):
        parser.add_argument(key, type=Path)
    args = parser.parse_args()
    build(args.profile, args.tiles, args.output)
