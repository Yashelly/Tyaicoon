# SPDX-License-Identifier: GPL-3.0-or-later
"""Residential and work floor area on a coarse grid, from the city massing level (docs/MUNICIPAL.md, m1 layer).

The far-traffic table (harness/far_traffic.py) places the home and the work end of its trips with this grid. It is a
small recorded input: `python -m harness.activity_grid <massing dir> <out json> [cell_m=500]` reads the massing index
and its m1 chunks (every building of the municipality, with its outline, eave height and use class) and writes
floor area per cell: footprint (outer ring) × storeys, storeys = max(1, round(eave / 3.2 m)), the massing's own
storey height. Residential is use class 1; work is office, retail, industrial and civic (2–5); unknown and other
(0, 6) are counted apart and not used.
"""

import hashlib
import json
import sys
from math import floor
from pathlib import Path

from .city_massing_encode import FORMAT_VERSION, LAYERS, USE_CLASS, decode
from .context import write_json

STOREY_M = 3.2
USE = {code: name for name, code in USE_CLASS.items()}
WORK = (2, 3, 4, 5)


def read_m1(data, column, row, chunk_size=2000):
    """Per building of one m1 chunk: outer vertex mean x, z (metres, city frame), footprint m², eave m, use class."""
    chunk = decode(data)
    if (chunk["version"], chunk["layer"], chunk["column"], chunk["row"]) != (
        FORMAT_VERSION,
        LAYERS["m1"],
        column,
        row,
    ):
        raise ValueError("Mismatched M1 chunk header")
    vertices = chunk["vertices"]
    vi = ri = 0
    for obj in chunk["objects"]:
        if not obj["rings"] or not 3 <= chunk["rings"][ri] <= obj["vertices"]:
            raise ValueError("Missing or invalid outer ring in M1")
        end = vi + 3 * chunk["rings"][ri]
        ring = list(zip(vertices[vi:end:3], vertices[vi + 1 : end : 3]))
        twice_area = sum(x * z1 - x1 * z for (x, z), (x1, z1) in zip(ring, ring[1:] + ring[:1]))
        x, z = (sum(axis) / (10 * len(ring)) for axis in zip(*ring))
        yield (
            (column + 0.5) * chunk_size + x,
            (row + 0.5) * chunk_size + z,
            abs(twice_area) / 200,
            obj["eave_m"],
            obj["use"],
        )
        vi += 3 * obj["vertices"]
        ri += obj["rings"]


def _verified(directory, entry):
    name = entry["file"]
    if Path(name).name != name or not (directory / name).resolve().is_relative_to(directory.resolve()):
        raise ValueError("Expected a file inside the massing directory")
    data = (directory / name).read_bytes()
    if hashlib.sha256(data).hexdigest() != entry["sha256"]:
        raise ValueError(f"Content hash mismatch for {name}")
    return data


def grid(directory, cell=500):
    """Floor area by use class per grid cell, with provenance."""
    if not isinstance(cell, int) or cell <= 0:
        raise ValueError("Cell width must be a positive number of metres")
    directory = Path(directory)
    pointer = json.loads((directory / "massing.json").read_text())
    index = json.loads(_verified(directory, pointer))
    if index.get("kind") != "city-massing" or index.get("version") != FORMAT_VERSION:
        raise ValueError("Expected a city massing index")
    cells = {}
    totals = {name: 0.0 for name in USE.values()}
    buildings = 0
    for chunk in index["chunks"]:
        entry = chunk.get("m1")
        if not entry:
            continue
        data = _verified(directory, entry)
        for x, z, area, eave, use in read_m1(data, chunk["column"], chunk["row"], index["chunk_size_m"]):
            floors = max(1, round(eave / STOREY_M))
            key = (floor(x / cell), floor(z / cell))
            row = cells.setdefault(key, [0.0, 0.0])
            floor_area = area * floors
            totals[USE.get(use, "other")] += floor_area
            buildings += 1
            if use == 1:
                row[0] += floor_area
            elif use in WORK:
                row[1] += floor_area
    rows = [[c, r, round(h), round(w)] for (c, r), (h, w) in sorted(cells.items()) if h >= 1 or w >= 1]
    if not rows:
        raise ValueError("No classified residential or work floor area in the M1 layer")
    return dict(
        version=1,
        kind="activity-grid",
        cell_m=cell,
        origin=index["origin"],
        frame="cell (column, row) covers x in [cell·column, cell·(column+1)), z likewise; metres from origin, x east, "
        "z south",
        columns=["column", "row", "residential_m2", "work_m2"],
        cells=rows,
        totals_m2={k: round(v) for k, v in totals.items()},
        buildings=buildings,
        status="derived",
        method=f"Floor area = outer-ring footprint × max(1, round(eave / {STOREY_M} m)) per massing m1 building, "
        "summed per cell. Residential: use class 1. Work: office, retail, industrial and civic (2–5). Unknown "
        "(0) and other (6) are not used. Floor area stands in for residents and jobs; no population or "
        "employment count is used.",
        source=dict(
            massing_index=pointer["file"],
            massing_index_sha256=pointer["sha256"],
            ground=(index.get("ground") or {}).get("sha256"),
            attributes=index.get("attributes"),
        ),
    )


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if len(args) not in (2, 3):
        raise SystemExit("usage: python -m harness.activity_grid <massing dir> <out json> [cell_m=500]")
    result = grid(args[0], int(args[2]) if len(args) > 2 else 500)
    write_json(Path(args[1]), result)
    print(
        f"{args[1]}: {len(result['cells'])} cells from {result['buildings']} buildings; {result['totals_m2']}"
    )


if __name__ == "__main__":
    main()
