# SPDX-License-Identifier: GPL-3.0-or-later
"""Binary adjacency layout of the street routing graph.

The JSON graph (vertices, ways, turns, barriers) is converted at build time into typed-array sections that the
routing worker views without copying. The layout reproduces the
order in which the JSON reader builds its adjacency lists and snapping grid, so both readers return identical
routes (tests/test_routing_binary.py).

File: b"VTRG", uint32 version, uint32 header length, UTF-8 JSON header, zero padding to 8 bytes, then the
sections (little-endian, each starting on an 8-byte boundary). The header lists every section as
[byte offset, element count, type] and carries the turn rules unchanged.

Sections
  node_id f64[N]      original OSM node ids
  node_xy i32[2N]     lon, lat × 1e7 when every coordinate has at most 7 decimals (x / 1e7 gives back the
                      same double as the JSON text), else f64[2N] (header coordinate_scale null)
  barrier u8[N]       allowed modes (7 = all)
  seg_a, seg_b u32[S] segment end nodes (zero-length, self and closed segments dropped, as the JSON reader does)
  seg_way u32[S]      index into way_id f64[W]        seg_forward, seg_backward u8[S]  mode masks
  edge_offset u32[N+1], edge_ref u32[E]   directed adjacency (CSR); ref = 2 × segment + (1 if b -> a)
  cell_x, cell_y i32[C], cell_offset u32[C+1], cell_segment u32[K]   0.002° × 0.001° snapping grid, sorted
"""

import hashlib
import json
import math
import sys
from array import array
from pathlib import Path

MAGIC = b"VTRG"
VERSION = 1
CELL = (0.002, 0.001)


def encode(graph):
    if sys.byteorder != "little":
        raise RuntimeError("routing_binary writes little-endian arrays")
    ids = [v[0] for v in graph["vertices"]]
    index = {node: i for i, node in enumerate(ids)}
    xy = array("d")
    for _, (lon, lat) in graph["vertices"]:
        xy.extend((lon, lat))
    barrier = array("B", [7]) * len(ids)
    for node, mask in graph["barriers"]:
        if node in index:
            barrier[index[node]] = mask
    seg_a, seg_b, seg_way, seg_forward, seg_backward = (
        array("I"),
        array("I"),
        array("I"),
        array("B"),
        array("B"),
    )
    way_ids, way_index = array("d"), {}
    for way, forward, backward, refs in graph["ways"]:
        for i in range(1, len(refs)):
            a, b = refs[i - 1], refs[i]
            if a == b or not (forward | backward):
                continue
            ia, ib = index[a], index[b]
            if xy[2 * ia] == xy[2 * ib] and xy[2 * ia + 1] == xy[2 * ib + 1]:
                continue  # zero length: the JSON reader skips it
            seg_a.append(ia)
            seg_b.append(ib)
            if way not in way_index:
                way_index[way] = len(way_ids)
                way_ids.append(way)
            seg_way.append(way_index[way])
            seg_forward.append(forward)
            seg_backward.append(backward)
    # Directed edges grouped by source node, keeping the global (way, segment, a->b before b->a) order.
    outgoing = [[] for _ in ids]
    for s in range(len(seg_a)):
        if seg_forward[s]:
            outgoing[seg_a[s]].append(2 * s)
        if seg_backward[s]:
            outgoing[seg_b[s]].append(2 * s + 1)
    edge_offset, edge_ref = array("I", [0]), array("I")
    for edges in outgoing:
        edge_ref.extend(edges)
        edge_offset.append(len(edge_ref))
    # Snapping grid: every cell a segment's bounding cells touch, segments in insertion order.
    cells = {}
    for s in range(len(seg_a)):
        ax, ay, bx, by = xy[2 * seg_a[s]], xy[2 * seg_a[s] + 1], xy[2 * seg_b[s]], xy[2 * seg_b[s] + 1]
        x0, y0 = math.floor(ax / CELL[0]), math.floor(ay / CELL[1])
        x1, y1 = math.floor(bx / CELL[0]), math.floor(by / CELL[1])
        for x in range(min(x0, x1), max(x0, x1) + 1):
            for y in range(min(y0, y1), max(y0, y1) + 1):
                cells.setdefault((x, y), []).append(s)
    cell_x, cell_y, cell_offset, cell_segment = array("i"), array("i"), array("I", [0]), array("I")
    for x, y in sorted(cells):
        cell_x.append(x)
        cell_y.append(y)
        cell_segment.extend(cells[(x, y)])
        cell_offset.append(len(cell_segment))
    fixed = array("i")
    try:
        for value in xy:
            scaled = round(value * 1e7)
            if scaled / 1e7 != value:
                raise ValueError
            fixed.append(scaled)
    except (ValueError, OverflowError):
        fixed = None
    sections = dict(
        node_id=(array("d", ids), "f64"),
        node_xy=(fixed, "i32") if fixed is not None else (xy, "f64"),
        barrier=(barrier, "u8"),
        seg_a=(seg_a, "u32"),
        seg_b=(seg_b, "u32"),
        seg_way=(seg_way, "u32"),
        way_id=(way_ids, "f64"),
        seg_forward=(seg_forward, "u8"),
        seg_backward=(seg_backward, "u8"),
        edge_offset=(edge_offset, "u32"),
        edge_ref=(edge_ref, "u32"),
        cell_x=(cell_x, "i32"),
        cell_y=(cell_y, "i32"),
        cell_offset=(cell_offset, "u32"),
        cell_segment=(cell_segment, "u32"),
    )
    for values, _ in sections.values():
        if values.typecode in "Ii" and values.itemsize != 4:
            raise RuntimeError("array item size")
    layout, offset = {}, 0
    for name, (values, kind) in sections.items():
        layout[name] = [offset, len(values), kind]
        offset += (len(values) * values.itemsize + 7) // 8 * 8
    header = dict(
        version=VERSION,
        cell=list(CELL),
        coordinate_scale=1e7 if fixed is not None else None,
        nodes=len(ids),
        segments=len(seg_a),
        edges=len(edge_ref),
        ways=len(way_ids),
        cells=len(cell_x),
        sections=layout,
        turns=graph["turns"],
    )
    head = json.dumps(header, sort_keys=True, separators=(",", ":")).encode()
    prefix = MAGIC + array("I", [VERSION, len(head)]).tobytes() + head
    prefix += b"\0" * (-len(prefix) % 8)
    body = bytearray()
    for values, _ in sections.values():
        data = values.tobytes()
        body += data + b"\0" * (-len(data) % 8)
    # Section offsets are relative to the end of the padded header.
    return bytes(prefix + body)


def store(directory, prefix, graph):
    """Write <prefix>-<16 hex>.bin next to the JSON graph; returns {file, sha256, bytes, version}."""
    data = encode(graph)
    checksum = hashlib.sha256(data).hexdigest()
    name = f"{prefix}-{checksum[:16]}.bin"
    path = Path(directory) / name
    if not path.exists() or hashlib.sha256(path.read_bytes()).hexdigest() != checksum:
        path.write_bytes(data)
    return dict(file=name, sha256=checksum, bytes=len(data), version=VERSION)


def attach(directory, manifest="scene.json"):
    """Add graph_binary to an existing atlas manifest from its JSON graph (for bundles built before 5.3)."""
    directory = Path(directory)
    scene = json.loads((directory / manifest).read_text())
    graph = json.loads((directory / scene["graph"]["file"]).read_text())
    scene["graph_binary"] = store(directory, "graph", graph)
    from .context import write_json

    write_json(directory / manifest, scene)
    return scene["graph_binary"]
