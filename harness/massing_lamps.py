# SPDX-License-Identifier: GPL-3.0-or-later
"""A distant glow per mapped lamp, derived only from owning tiles in a city bundle."""

import hashlib
import json
import struct
from pathlib import Path

from .city_massing_encode import Ground
from .scene_tiles import Frame


def with_lamps(bundle, files, index):
    if not bundle:
        return files, index
    root = Path(bundle)
    scene = json.loads((root / "scene.json").read_bytes())
    if not scene.get("tiles") or not scene.get("base"):
        return files, index
    size = scene["tile_size_m"]
    if size != index.get("leaf_size_m", 500):
        raise ValueError("Mismatched lamp and massing leaf sizes")
    if index.get("origin") != scene["origin"] or index["ground"]["sha256"] != scene["base"]["sha256"]:
        raise ValueError("Mismatched lamp and massing ground")
    if hashlib.sha256((root / scene["base"]["file"]).read_bytes()).hexdigest() != scene["base"]["sha256"]:
        raise ValueError("Stale lamp terrain")
    frame = Frame(scene["origin"], size)
    ground = Ground(root)
    data = bytearray()
    for entry in scene["tiles"]:
        if entry.get("counts", {}).get("street_lighting") == 0:
            continue
        col, row = entry["column"], entry["row"]
        if not (-128 <= col <= 127 and -128 <= row <= 127):
            return files, index  # Optional layer, outside the v1 owner range.
        raw = (root / entry["file"]).read_bytes()
        if not entry["file"].endswith("-" + hashlib.sha256(raw).hexdigest()[:16] + ".json"):
            raise ValueError("Stale lamp tile " + entry["file"])
        tile = json.loads(raw)
        for lamp in tile.get("street_lighting", []):
            properties = lamp["properties"]
            x, z = frame.project(*lamp["geometry"]["coordinates"][:2])
            # One marker per owner, regardless of head count. The base terrain
            # approximates support height at bridges. No poles or new fixtures.
            height = properties.get("height") or 0
            if height <= 0 or not properties.get("heads"):
                continue
            data.extend(
                struct.pack(
                    "<hhhh",
                    round(10 * (x - col * size)),
                    round(ground.dm(x, z) + 10 * height),
                    round(10 * (z - row * size)),
                    col * 256 + row + 128,
                )
            )
    if not data:
        return files, index
    sha = hashlib.sha256(data).hexdigest()
    filename = f"massing-lamps-{sha[:16]}.bin"
    ref = dict(version=1, file=filename, sha256=sha, bytes=len(data), count=len(data) // 8)
    return {**files, filename: bytes(data)}, dict(index, lamps=ref)


def refresh(tiles, massing, output):
    """Refresh only this optional layer, from the matching staged scene and massing."""
    import shutil

    from .context import write_json
    from .street_atlas import store

    for source in (tiles, massing):
        if output.resolve().is_relative_to(source.resolve()):
            raise ValueError("Use a new output directory outside both inputs")
    pointer = json.loads((massing / "massing.json").read_bytes())
    name = "massing-" + pointer["sha256"][:16] + ".json"
    raw = (massing / name).read_bytes()
    if name != pointer["file"] or hashlib.sha256(raw).hexdigest() != pointer["sha256"]:
        raise ValueError("Stale massing index")
    index = json.loads(raw)
    index.pop("lamps", None)
    files, index = with_lamps(tiles, {}, index)
    if not files:
        raise ValueError("No matching lamp data")
    index["ground"]["bundle"] = "generated/" + tiles.name
    shutil.copytree(
        massing,
        output,
        ignore=shutil.ignore_patterns(
            "massing.json", name, "massing-lamps-*.bin", "report.json", "stages.json"
        ),
    )
    for filename, data in files.items():
        (output / filename).write_bytes(data)
    updated = store(output, "massing", index)
    write_json(output / "massing.json", dict(version=index["version"], **updated))
    return index["lamps"]


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=refresh.__doc__)
    for key in ("tiles", "massing", "output"):
        parser.add_argument(key, type=Path)
    print(json.dumps(refresh(**vars(parser.parse_args()))))
