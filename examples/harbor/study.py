# SPDX-License-Identifier: GPL-3.0-or-later
"""Make a self-contained fictional municipal study outside the source checkout."""

import argparse
import json
import shutil
import sys
from pathlib import Path
from xml.etree import ElementTree

HOME = Path(__file__).resolve().parent
sys.path.insert(0, str(HOME.parents[1]))
from harness.context import BuildContext, ROOT, write_json


def study(root):
    root = root.resolve()
    if root.is_relative_to(ROOT) or root.exists():
        raise ValueError("Choose a new study directory outside Tyaicoon")
    cache = root / "sources"
    cache.mkdir(parents=True)
    area = json.loads((HOME / "area.json").read_text())
    w, s, e, n = area["bbox"]
    xml = ElementTree.parse(HOME / "district.osm").getroot()
    xml[:] = sorted(xml, key=lambda f: ({"node": 0, "way": 1, "relation": 2}[f.tag], int(f.get("id"))))
    ElementTree.ElementTree(xml).write(cache / "map.osm", encoding="utf-8", xml_declaration=True)
    shutil.copyfile(HOME / "shuttle.zip", cache / "bus.zip")
    region = dict(
        type="Feature",
        properties=dict(id=1, name="Alder Harbor"),
        geometry=dict(type="Polygon", coordinates=[[[w, s], [w, n], [e, n], [e, s], [w, s]]]),
    )
    write_json(cache / "districts.geojson", dict(type="FeatureCollection", features=[region]))
    info = dict(bbox=area["bbox"], service_date="2026-06-21", sources={})
    ctx = BuildContext(area, cache, offline=True)
    for key, filename in [("osm", "map.osm"), ("gtfs", "bus.zip"), ("districts", "districts.geojson")]:
        url = "https://example.org/" + filename
        info["sources"][key] = dict(
            key=filename,
            url=url,
            name="Fictional " + key,
            terms="GPL-3.0-or-later",
            status="Synthetic",
            date=area["source"]["date"],
        )
        ctx.fetch(filename, url)
    write_json(root / "inventory.json", info, pretty=True)
    config = dict(
        area="harbor",
        frame="harbor",
        scene="harbor-tiles",
        inventory="inventory.json",
        adapters={},
        cards="cards.json",
    )
    write_json(root / "facts.json", config, pretty=True)
    write_json(root / "cards.json", {})
    write_json(
        root / "city.json",
        dict(
            id="alder",
            title=area["title"],
            bbox=area["bbox"],
            inventory="inventory.json",
            source=area["source"],
            osm_file="sources/map.osm",
        ),
        pretty=True,
    )
    print(f"Created {root}. Follow docs/MUNICIPAL.md to build facts and cards.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    study(parser.parse_args().folder)
