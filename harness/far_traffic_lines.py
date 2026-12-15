# SPDX-License-Identifier: GPL-3.0-or-later
"""The far-traffic centreline file and its place in a scene bundle (docs/MUNICIPAL.md, F3).

The game's far view (game/src/far-traffic.js) draws the links worth seeing from afar: every link of tertiary class or
higher, and any lower link whose congestion class reaches 2 or 3 at some hour. This module cuts their centrelines into
short straight pieces, each drawn as one instance carrying a fixed number of dash slots, and writes them as a compact
versioned file beside the table:

    python -m harness.far_traffic_lines <table.bin> <scene dir>

writes `far-traffic-<16 hex>.bin` (the table, unchanged) and `far-traffic-lines-<16 hex>.bin` into the scene
directory and adds `farTraffic` to its `scene.json`. The deploy package (deploy/pack_scene.py) does not carry these
files.

Layout, version 1, little-endian:

    0   char[4]  "VTFL"
    4   u16      version (1)        6  u16  slots per piece (SLOTS)
    8   u32      links N            12 u32  pieces P
    16  u32      header bytes n     20      n bytes of JSON, space-padded to 4 bytes
        u32 × N  the link's index in the table
        f32 × N  link length, metres (along the stored, simplified centreline)
        P × 16 bytes: i16 x0, z0, x1, z1 (metres from the scene origin, z south), u16 link (0..N-1),
                      u16 reserved, f32 offset of the piece's start along its link, metres
"""

import hashlib
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np

from . import far_traffic as ft

MAGIC = b"VTFL"
VERSION = 1
SLOTS = 16  # dash slots per piece: one instance draws at most this many vehicles
MIN_SPACING_M = 12.0  # the closest the far view draws two dashes; closer traffic becomes a density tint
PIECE_M = SLOTS * MIN_SPACING_M


def drawable(decoded):
    """Links drawn from afar: tertiary or higher, or congestion class 2–3 at some hour."""
    return np.nonzero(
        (decoded["kind"] <= ft.CLASS_ORDER.index("tertiary")) | (decoded["congestion"].max(axis=0) >= 2)
    )[0]


def encode_lines(decoded, table_sha256):
    links = drawable(decoded)
    lengths, pieces = [], []
    for n, i in enumerate(links):
        p = decoded["points"][decoded["segment"][i]].astype(float)
        p = p[::-1] if decoded["reverse"][i] else p
        along = 0.0
        for (x0, z0), (x1, z1) in zip(p[:-1], p[1:]):
            seg = math.hypot(x1 - x0, z1 - z0)
            if seg < 0.5:
                continue
            parts = max(1, math.ceil(seg / PIECE_M))
            for k in range(parts):
                a, b = k / parts, (k + 1) / parts
                pieces.append(
                    (
                        round(x0 + (x1 - x0) * a),
                        round(z0 + (z1 - z0) * a),
                        round(x0 + (x1 - x0) * b),
                        round(z0 + (z1 - z0) * b),
                        n,
                        along + seg * a,
                    )
                )
            along += seg
        lengths.append(along)
    if len(links) >= 65536:
        raise ValueError("Too many drawable links for a u16 index")
    header = dict(
        version=VERSION,
        table_sha256=table_sha256,
        slots=SLOTS,
        min_spacing_m=MIN_SPACING_M,
        piece_m=PIECE_M,
        selection="tertiary or higher, or congestion class 2-3 at some hour",
        frame="metres from the scene origin, x east, z south",
        status="derived from the table",
    )
    blob = json.dumps(header, sort_keys=True, separators=(",", ":")).encode()
    blob += b" " * (-len(blob) % 4)
    record = np.zeros(
        len(pieces),
        dtype=[
            ("x0", "<i2"),
            ("z0", "<i2"),
            ("x1", "<i2"),
            ("z1", "<i2"),
            ("link", "<u2"),
            ("pad", "<u2"),
            ("offset", "<f4"),
        ],
    )
    if pieces:
        arr = np.array(pieces, dtype=float)
        for k, name in enumerate(("x0", "z0", "x1", "z1")):
            record[name] = arr[:, k]
        record["link"] = arr[:, 4]
        record["offset"] = arr[:, 5]
    return b"".join(
        [
            MAGIC,
            struct.pack("<HHIII", VERSION, SLOTS, len(links), len(pieces), len(blob)),
            blob,
            links.astype("<u4").tobytes(),
            np.array(lengths, "<f4").tobytes(),
            record.tobytes(),
        ]
    )


def decode_lines(data):
    if data[:4] != MAGIC:
        raise ValueError("Not a far-traffic centreline file")
    version, slots, n, p, hl = struct.unpack_from("<HHIII", data, 4)
    if version != VERSION:
        raise ValueError(f"Unsupported centreline version {version}")
    o = 20
    header = json.loads(data[o : o + hl])
    o += hl
    links = np.frombuffer(data, "<u4", n, o)
    o += 4 * n
    lengths = np.frombuffer(data, "<f4", n, o)
    o += 4 * n
    record = np.frombuffer(
        data,
        dtype=[
            ("x0", "<i2"),
            ("z0", "<i2"),
            ("x1", "<i2"),
            ("z1", "<i2"),
            ("link", "<u2"),
            ("pad", "<u2"),
            ("offset", "<f4"),
        ],
        count=p,
        offset=o,
    )
    return dict(header=header, slots=slots, links=links, lengths=lengths, pieces=record)


def attach(table_path, scene_dir):
    """Write the runtime pair into a scene bundle, content-addressed, and reference it from scene.json."""
    scene_dir = Path(scene_dir)
    table = Path(table_path).read_bytes()
    decoded = ft.decode(table)
    table_sha = hashlib.sha256(table).hexdigest()
    lines = encode_lines(decoded, table_sha)
    lines_sha = hashlib.sha256(lines).hexdigest()
    manifest_path = scene_dir / "scene.json"
    scene = json.loads(manifest_path.read_text())
    for old in (scene.get("farTraffic") or {}).values():
        if isinstance(old, dict) and old.get("file"):
            (scene_dir / old["file"]).unlink(missing_ok=True)
    refs = {}
    for key, prefix, data, sha in (
        ("table", "far-traffic", table, table_sha),
        ("lines", "far-traffic-lines", lines, lines_sha),
    ):
        name = f"{prefix}-{sha[:16]}.bin"
        (scene_dir / name).write_bytes(data)
        refs[key] = dict(file=name, sha256=sha, bytes=len(data))
    scene["farTraffic"] = dict(version=1, status="estimated", **refs)
    manifest_path.write_text(
        json.dumps(scene, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":")) + "\n"
    )
    return scene["farTraffic"]


def main(argv=None):
    args = argv or sys.argv[1:]
    if len(args) != 2:
        raise SystemExit("usage: python -m harness.far_traffic_lines <table.bin> <scene dir>")
    ref = attach(args[0], args[1])
    import gzip

    sizes = {
        k: (v["bytes"], len(gzip.compress((Path(args[1]) / v["file"]).read_bytes(), 9)))
        for k, v in ref.items()
        if isinstance(v, dict)
    }
    print(json.dumps(dict(ref, sizes=sizes)))


if __name__ == "__main__":
    main()
