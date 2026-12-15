# SPDX-License-Identifier: GPL-3.0-or-later
import json
import struct
import unittest
from array import array

from harness.routing_binary import encode


def grid_graph(size=6):
    """A small street grid with one-way ways, mode masks, a barrier, a zero-length and a self segment."""
    vertices, ways = [], []
    node = lambda i, j: 1000 + i * size + j
    for i in range(size):
        for j in range(size):
            vertices.append([node(i, j), [5.27 + 0.0011 * j + 0.00003 * i, 53.68 + 0.0009 * i]])
    vertices.append([9999, vertices[0][1]])  # same position as node 1000: a zero-length segment
    way = 50
    for i in range(size):
        ways.append([way, 7 if i % 2 else 1, 7 if i % 3 else 0, [node(i, j) for j in range(size)]])
        way += 1
    for j in range(size):
        ways.append([way, 7, 3 if j % 2 else 7, [node(i, j) for i in range(size)]])
        way += 1
    ways.append([way, 7, 7, [1000, 9999, 9999, node(0, 1)]])
    turns = [
        dict(id=1, modes=1, rule="no_left_turn", via=node(2, 2), ways=[52, 58]),
        dict(id=2, modes=7, rule="only_straight_on", via=node(3, 3), ways=[53, 53]),
    ]
    return dict(vertices=vertices, ways=ways, turns=turns, barriers=[[node(4, 4), 2]])


def sections(data):
    version, length = struct.unpack("<II", data[4:12])
    header = json.loads(data[12 : 12 + length])
    base = (12 + length + 7) // 8 * 8
    codes = dict(f64="d", u32="I", i32="i", u8="B")
    out = {}
    for name, (offset, count, kind) in header["sections"].items():
        values = array(codes[kind])
        values.frombytes(data[base + offset : base + offset + count * values.itemsize])
        out[name] = values
    return header, out


class RoutingBinaryTests(unittest.TestCase):
    def test_layout_matches_the_json_reader_order(self):
        graph = grid_graph()
        data = encode(graph)
        self.assertEqual(data[:4], b"VTRG")
        header, s = sections(data)
        self.assertEqual(header["turns"], graph["turns"])
        self.assertEqual(list(s["node_id"])[:3], [1000, 1001, 1002])
        # Zero-length (1000 -> 9999) and self (9999 -> 9999) segments are dropped, as street-routing.js does.
        ids = list(s["node_id"])
        pairs = [(ids[a], ids[b]) for a, b in zip(s["seg_a"], s["seg_b"])]
        self.assertNotIn((1000, 9999), pairs)
        self.assertNotIn((9999, 9999), pairs)
        self.assertIn((9999, 1001), pairs)
        # CSR: edges of a node in global segment order, a -> b before b -> a; only allowed directions.
        offsets, refs = s["edge_offset"], s["edge_ref"]
        self.assertEqual(offsets[-1], len(refs))
        for n in range(len(ids)):
            edges = list(refs[offsets[n] : offsets[n + 1]])
            self.assertEqual(edges, sorted(edges))
            for ref in edges:
                seg, back = ref >> 1, ref & 1
                self.assertEqual((s["seg_b"] if back else s["seg_a"])[seg], n)
                self.assertTrue((s["seg_backward"] if back else s["seg_forward"])[seg])
        # Barrier and default mask.
        self.assertEqual(s["barrier"][ids.index(1000 + 4 * 6 + 4)], 2)
        self.assertEqual(s["barrier"][0], 7)
        # Cells sorted by (x, y), segments ascending inside a cell.
        cells = list(zip(s["cell_x"], s["cell_y"]))
        self.assertEqual(cells, sorted(cells))
        for c in range(len(cells)):
            members = list(s["cell_segment"][s["cell_offset"][c] : s["cell_offset"][c + 1]])
            self.assertEqual(members, sorted(members))
