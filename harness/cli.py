# SPDX-License-Identifier: GPL-3.0-or-later
"""Plan research, build offline districts and package scenes for a viewer."""

import argparse
import json
import os
import sys
from datetime import date
from pathlib import Path
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile

from . import experience, research, scene_tiles, stages
from .area_pipeline import AREA, scene_of
from .context import DEFAULT_CACHE, ROOT, BuildContext, area, digest, write_json
from .geography_osm import OSM_SOURCE
from .package import package
from .street_atlas import store
from .validation import validate_scene, verify

OUTPUT = ROOT / "generated"


def load_area(name):
    config = area(name)
    if not config.get("osm_file"):
        raise ValueError("An area needs an osm_file relative to its configuration")
    source = config.get("source", {})
    if source.get("status") not in {"Observed", "Synthetic"} or not all(
        source.get(k) for k in ("name", "url", "license", "date")
    ):
        raise ValueError("Specify source name, url, license, date and status (Observed or Synthetic)")
    date.fromisoformat(source["date"])
    if source["status"] == "Observed" and source["license"] != OSM_SOURCE["license"]:
        raise ValueError("For OpenStreetMap input use ODbL 1.0")
    return config


def export(path, out, city=None):
    if path.parent.resolve() == out.resolve():
        raise ValueError("Choose a separate output directory for tiles")
    data = json.loads(path.read_text())
    if data["version"] == 1:
        if path.name == "scene.json":
            verify(path.parent)
        else:
            validate_scene(data)
    manifest = scene_tiles.export_path(path, out, city)
    verify(out, data if data["version"] == 1 else None)
    print(scene_tiles.summary(manifest, out))
    print(f"Verified {out / 'scene.json'}")


def build(args):
    config = load_area(args.config)
    if args.tiles:
        scene_tiles.city_frame(args.config)
    context = BuildContext(config, args.cache, offline=True)
    stage_cache = None if args.no_stage_cache else stages.StageStore(stages.default_root(context.cache))
    state = {}
    rows = AREA.run(context, state, args, store=stage_cache)
    scene, lanes = scene_of(state, config)
    scene["experience"] = experience.derive(scene, config.get("experience"))
    experience.validate(scene["experience"], scene)
    validate_scene(scene)
    directory = args.output / config["id"]
    directory.mkdir(exist_ok=True, parents=True)
    if lanes:
        reference = store(directory, "traffic-network", lanes)
        scene["trafficNetwork"] = dict(
            **reference, version=1, stats=lanes["stats"], coverage=lanes["coverage"]
        )
    if feed := config.get("transit"):
        from .live_transit import service

        archive = context.reference(feed["file"])
        schedule = service(archive, digest(archive), feed["date"], feed["url"], feed["terms"])
        scene["liveTransit"] = dict(**store(directory, "transit", schedule), version=1, date=schedule["date"])
    path = directory / "scene.json"
    inputs = {
        "area": digest(
            Path(args.config)
            if Path(args.config).is_file()
            else ROOT / "examples" / args.config / "area.json"
        )
    }
    for name in config.get("architecture_imports", {}):
        inputs["architecture:" + name] = digest(context.reference(name))
    if feed:
        scene["sources"].append(dict(name="GTFS", url=feed["url"], license=feed["terms"], date=feed["date"]))
        inputs["transit"] = schedule["source"]["sha256"]
    for label, name in config.items():
        if label.endswith("_file") and isinstance(name, str):
            inputs[label] = digest(context.reference(name))
    write_json(path, scene)
    write_json(
        directory / "sources.json",
        dict(
            area=config["id"],
            crs="EPSG:4326",
            bbox=config["bbox"],
            sources=scene["sources"],
            inputs=inputs,
            scene_sha256=digest(path),
        ),
    )
    hits = stages.write_manifest(directory / "stages.json", AREA, config["id"], rows, stage_cache)
    if stage_cache:
        stage_cache.record_run(config["id"])
    verify(directory)
    print(
        f"{scene['title']}  |  {len(scene['buildings']['features'])} buildings  |  "
        f"{len(scene['geography']['features'])} geographic features  |  "
        f"{len(scene['vegetation']['features'])} trees"
    )
    print(f"{hits}/{len(rows)} stages cached  |  SHA-256 {digest(path)}")
    print(path)
    if args.tiles:
        export(path, directory.with_name(directory.name + "-tiles"), args.config)
    if args.preview:
        preview(path)


def preview(path):
    from .preview import draw

    scene = json.loads(path.read_text())
    validate_scene(scene)
    output = path.with_name("preview.svg")
    output.write_text(draw(scene), encoding="utf-8")
    print(f"Open {output}")


def main():
    parser = argparse.ArgumentParser(prog="./city", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    research.register(commands)
    builder = commands.add_parser("build", help="Compile a district from a local XML extract.")
    builder.add_argument("config", help="Example name or path to an area JSON file.")
    builder.add_argument("--tiles", action="store_true", help="Write and verify a version 3 bundle too.")
    builder.add_argument("--preview", action="store_true", help="Write an illustrated SVG map.")
    builder.add_argument("--output", type=Path, default=OUTPUT)
    builder.add_argument("--cache", type=Path, default=os.environ.get("CITY_CACHE", DEFAULT_CACHE))
    builder.add_argument("--no-stage-cache", action="store_true", help="Recompute all stages.")
    builder.add_argument("--offline", action="store_true", help="Local inputs only (the default).")
    commands.add_parser("stages", help="List stages, versions and their dependencies.")
    for command, help_text in [
        ("export-tiles", "Tile a version 1 scene and verify the feature round trip."),
        ("verify", "Check a scene or bundle and its file hashes."),
        ("preview", "Draw a static SVG map of a version 1 scene."),
        ("package", "Stage a local preview site and a verified version 3 bundle for a viewer."),
    ]:
        sub = commands.add_parser(command, help=help_text)
        sub.add_argument("scene", help="Built area name, folder or scene.json path.")
        if command in {"export-tiles", "package"}:
            sub.add_argument("--out", type=Path, required=True)
        if command == "export-tiles":
            sub.add_argument("--city", help="Optional area configuration for tile size and shared origin.")
        if command == "verify":
            sub.add_argument("--against", help="Compare tiles with the original version 1 scene.")
    args = parser.parse_args()
    try:
        if args.command == "research":
            if args.action == "start":
                research.start(args)
            elif args.action == "query":
                print(research.map_query(args.bbox))
            else:
                research.review(args.folder, load_area(args.area) if args.area else None)
        elif args.command == "build":
            build(args)
        elif args.command == "stages":
            for stage in AREA.stages:
                print(
                    f"{stage.name:16} v{stage.version}  reads {', '.join(stage.reads) or '-'}  "
                    f"writes {', '.join(stage.writes)}"
                )
        else:
            path = scene_tiles.resolve_scene(args.scene)
            if args.command == "export-tiles":
                export(path, args.out, args.city)
            elif args.command == "package":
                package(path, args.out)
            elif args.command == "preview":
                preview(path)
            else:
                other = (
                    json.loads(scene_tiles.resolve_scene(args.against).read_text()) if args.against else None
                )
                verify(path.parent, other)
                print(f"Verified {path}")
    except (OSError, ValueError, KeyError, ParseError, TypeError, BadZipFile) as error:
        parser.exit(1, f"city: {error}\n")


if __name__ == "__main__":
    sys.exit(main())
