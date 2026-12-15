# SPDX-License-Identifier: GPL-3.0-or-later
"""Read individual atlas scenes from regular or disk-saving gzip storage."""

import gzip
import hashlib
import json
from pathlib import Path


def read_detail(folder, entry):
    """The detail hash always identifies the original JSON bytes, regardless of storage."""
    path = (Path(folder) / entry["scene"]).resolve()
    if not path.is_relative_to(Path(folder).resolve()):
        raise ValueError("District must be inside the atlas directory")
    raw = path.read_bytes()
    if path.suffix == ".gz":
        raw = gzip.decompress(raw)
        if hashlib.sha256(raw).hexdigest() != entry["sha256"]:
            raise ValueError(f"Bad compressed detail checksum for {path.name}")
    return json.loads(raw)
