# SPDX-License-Identifier: GPL-3.0-or-later
"""Default catalog location and metric frame for small, reviewed structures."""

from pathlib import Path

from .buildings import projection


def catalog(name):
    return Path(__file__).absolute().parents[1] / "configs" / f"visible-{name}.json"


def metric(origin):
    return projection([*origin, *origin])[0]
