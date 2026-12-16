# SPDX-License-Identifier: GPL-3.0-or-later
"""Default catalog location and metric frame for small, reviewed structures."""

from pathlib import Path

from .buildings import projection
from .city_defaults import CITY


def catalog(name):
    prefix = f"{CITY}-" if CITY else ""
    return Path(__file__).absolute().parents[1] / "configs" / f"{prefix}visible-{name}.json"


def metric(origin):
    return projection([*origin, *origin])[0]
