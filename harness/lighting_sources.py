# SPDX-License-Identifier: GPL-3.0-or-later
"""Read-only, paginated lighting inventory acquisition in the external source cache."""

import json
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlencode


def layer_files(context, namespace, name, spec):
    root = spec["service"]
    prefix = f"{namespace}-lighting/v1/{name}"

    def query(key, **params):
        url = root + "/query?" + urlencode(dict(where="1=1", f="json", **params))
        path = context.fetch(f"{prefix}/{key}.json", url)
        return path

    count = json.loads(query("count", returnCountOnly="true").read_text())["count"]
    files = []
    for offset in range(0, count, 2000):
        page = query(
            f"page-{offset}",
            outFields=spec["fields"],
            outSR=4326,
            orderByFields=spec["oid"],
            resultOffset=offset,
            resultRecordCount=2000,
        )
        files.append(page)
    return count, files


def read_layer(name, spec, count, files):
    records = {}
    for page_index, path in enumerate(files):
        offset = page_index * 2000
        page = json.loads(path.read_text())
        if "error" in page:
            raise ValueError(f"{name} lighting source: {page['error']}")
        rows = page["features"]
        if len(rows) != min(2000, count - offset):
            raise ValueError(f"Incomplete {name} lighting page at {offset}")
        for row in rows:
            oid = row["attributes"][spec["oid"]]
            if oid in records:
                raise ValueError(f"Duplicate {name} source ID {oid}")
            records[oid] = row
    return list(records.values())


def acquire(context, spec):
    with ThreadPoolExecutor(max_workers=3) as pool:
        jobs = {
            key: pool.submit(layer_files, context, spec["id"], key, layer)
            for key, layer in spec["sources"].items()
        }
        return {key: job.result() for key, job in jobs.items()}
