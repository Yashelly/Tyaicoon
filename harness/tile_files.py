# SPDX-License-Identifier: GPL-3.0-or-later
"""Read the render and properties files of tiles, whichever area options wrote them. Every reader of tile files goes
through here; game/src/tile-file.js is the same for the browser and the Node scripts."""

import json
from pathlib import Path

from .tile_trim import expand


def loads(data):
    """The record in a tile file's bytes."""
    return expand(json.loads(data))


def load(path):
    return loads(Path(path).read_bytes())
