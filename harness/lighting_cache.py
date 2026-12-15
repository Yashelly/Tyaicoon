# SPDX-License-Identifier: GPL-3.0-or-later
"""Content-addressed derived spatial index, shared across city and area builds."""

import fcntl
import hashlib
import json
import sqlite3
from contextlib import closing
from functools import cache
from pathlib import Path
from tempfile import TemporaryDirectory

from .context import digest, write_json


@cache
def _scratch():
    # Keep the temporary directory alive across district builds in the same process.
    return TemporaryDirectory(prefix="city-lighting-")


def spatial_catalog(context, spec, bbox, construct):
    # Raw receipts are always verified by BuildContext before this lookup.
    key = hashlib.sha256(
        json.dumps(
            [spec, bbox, sorted((k, v["sha256"]) for k, v in context.records.items())], sort_keys=True
        ).encode()
    )
    for module in (
        "street_lighting",
        "street_space",
        "lighting_sources",
        "lighting_cache",
        "geography_osm",
    ):
        key.update(Path(__file__).with_name(module + ".py").read_bytes())
    folder = context.cache / ".derived" / "street-lighting" / key.hexdigest()
    database = folder / "layout.sqlite"
    checksum = folder / "sha256.json"

    def valid():
        return (
            checksum.is_file() and database.is_file() and digest(database) == json.loads(checksum.read_text())
        )

    if valid():
        return database
    if context.offline:
        # A transferred raw cache may be read-only and contain no derived SQLite files.
        folder = Path(_scratch().name) / key.hexdigest()
        database = folder / "layout.sqlite"
        checksum = folder / "sha256.json"
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / "build.lock").open("a+b") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not valid():
            features, gaps = construct()
            with TemporaryDirectory(dir=folder) as temp:
                staging = Path(temp) / "layout.sqlite"
                with closing(sqlite3.connect(staging)) as conn:
                    conn.execute("create table lamps(x real, y real, feature text)")
                    conn.execute("create table gaps(x real, y real, reason text)")
                    conn.executemany(
                        "insert into lamps values(?,?,?)",
                        (
                            (*f["geometry"]["coordinates"], json.dumps(f, separators=(",", ":")))
                            for f in features
                        ),
                    )
                    conn.executemany("insert into gaps values(?,?,?)", gaps)
                    for table in ("lamps", "gaps"):
                        conn.execute(f"create index {table}_longitude on {table}(x)")
                    conn.commit()
                staging.replace(database)
                write_json(checksum, digest(database))
    return database


def crop(database, bounds):
    west, south, east, north = bounds
    query = " where x between ? and ? and y between ? and ? order by rowid"
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as conn:
        params = (west, east, south, north)
        features = [json.loads(row[0]) for row in conn.execute("select feature from lamps" + query, params)]
        gaps = list(conn.execute("select x,y,reason from gaps" + query, params))
    return features, gaps
