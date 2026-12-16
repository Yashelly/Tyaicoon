# SPDX-License-Identifier: GPL-3.0-or-later
"""Refresh only land cover in a saved street-atlas snapshot, atomically."""

import copy
import json
from pathlib import Path

from .context import ROOT, area, BuildContext, digest, write_json
from . import city_defaults as defaults
from .land_cover import build_land_cover
from .street_atlas import atlas_writer, store


def refresh(directory, cache, *, offline=True, dry_run=False, fallback=None, fallback_record=None):
    directory = Path(directory).resolve()
    with atlas_writer(directory):
        path = directory / "scene.json"
        atlas = json.loads(path.read_text())
        if atlas.get("version") != 2 or atlas.get("kind") != "street-atlas":
            raise ValueError("Expected a version 2 street atlas snapshot")
        updated = copy.deepcopy(atlas)
        changed, unchanged, missing = [], [], {}
        for detail in updated["details"]:
            scene_path = directory / detail["scene"]
            receipt_path = directory / detail["sources"]["file"]
            if digest(scene_path) != detail["sha256"] or digest(receipt_path) != detail["sources"]["sha256"]:
                raise ValueError(f"Snapshot checksum mismatch: {detail['id']}")
            scene = json.loads(scene_path.read_text())
            receipt = json.loads(receipt_path.read_text())
            if receipt.get("scene_sha256") != detail["sha256"] or scene.get("bbox") != detail["bbox"]:
                raise ValueError(f"Snapshot receipt or bounds mismatch: {detail['id']}")
            config = {"id": detail["id"], "title": detail["title"], "bbox": detail["bbox"]}
            if defaults.COVER_CONFIG:
                config.update(defaults.COVER_CONFIG(scene))
            context = BuildContext(config, cache, offline)
            context.required_cover_ids = {
                f.get("id") for f in scene.get("land_cover", {}).get("features", [])
            }
            context.cover_fallback_eligible_ids = {
                f.get("id")
                for f in scene.get("land_cover", {}).get("features", [])
                if f.get("properties", {}).get("geometrySource", {}).get("kind")
                == "country PBF relation geometry"
            }
            context.cover_preflight = dry_run
            context.missing_cover_relations = []
            context.cover_fallback_relations = fallback or {}
            context.used_cover_fallback = set()
            context.cover_fallback_source = (
                None
                if not fallback_record
                else {
                    "url": fallback_record["url"],
                    "sha256": fallback_record["sha256"],
                    "cached_at_utc": fallback_record["cached_at_utc"],
                    "kind": "country PBF relation geometry",
                }
            )
            cover, metrics = build_land_cover(context, scene["buildings"], scene["geography"])
            if context.used_cover_fallback:
                context.records[fallback_record["key"]] = fallback_record
            if context.missing_cover_relations:
                missing[detail["id"]] = sorted(context.missing_cover_relations)
            # Explicit parcel overlays and their hole covers are part of the
            # immutable snapshot. Never consult a newer city configuration.
            cover["features"].extend(
                f
                for f in scene.get("land_cover", {}).get("features", [])
                if f.get("properties", {}).get("parcelCover")
            )
            old_inputs = {row["key"]: row for row in receipt.get("inputs", [])}
            for key, row in context.records.items():
                old = old_inputs.get(key)
                if old and (
                    old.get("sha256") != row.get("sha256")
                    or old.get("url") != row.get("url")
                    or old.get("request_body_sha256") != row.get("request_body_sha256")
                ):
                    raise ValueError(f"Cached source differs from snapshot for {detail['id']}: {key}")
                if not old:
                    old_inputs[key] = row
            if json.dumps(cover, sort_keys=True) == json.dumps(scene.get("land_cover"), sort_keys=True):
                unchanged.append(detail["id"])
                continue
            if dry_run:
                changed.append(detail["id"])
                continue
            scene["land_cover"] = cover
            scene.setdefault("metrics", {})["land_cover"] = metrics
            stored = store(directory, "detail-" + detail["id"], scene)
            receipt["scene_sha256"] = stored["sha256"]
            receipt["inputs"] = [old_inputs[key] for key in sorted(old_inputs)]
            detail["scene"], detail["sha256"] = stored["file"], stored["sha256"]
            detail["sources"] = store(directory, "sources-" + detail["id"], receipt)
            changed.append(detail["id"])
            print(
                f"{detail['id']}: refreshed ({len(cover['features'])} cover features; "
                f"{len(context.missing_cover_relations)} unavailable relations)",
                flush=True,
            )
        # All content-addressed files are complete before the one atomic pointer swap.
        if missing:
            updated["land_cover_refresh"] = {
                "unavailable_osm_relation_ids": missing,
                "method": "Offline snapshot refresh; unavailable new relation geometries fall back to the city base.",
            }
        else:
            updated.pop("land_cover_refresh", None)
        if not dry_run and (changed or updated != atlas):
            write_json(path, updated)
        return {"changed": changed, "unchanged": unchanged, "missing": missing}


def cached_country_relations(cache, ids, source=None):
    """Resolve new incomplete relations from the cached, independently dated city OSM extract."""
    if not ids or not source:
        return {}, None
    import osmium
    from shapely import from_wkb

    from .context import BuildContext

    key = source["key"]
    control = Path(cache).expanduser() / ".receipts" / (key + ".json")
    if not control.is_file():
        return {}, None
    receipt = json.loads(control.read_text())
    if receipt["url"] != source["url"]:
        raise ValueError(f"Country PBF receipt URL differs from configured source: {key}")
    context = BuildContext({"bbox": [0, 0, 1, 1]}, cache, True)
    path = context.fetch(key, receipt["url"])
    wanted = {int(i) for i in ids}
    found = {}
    factory = osmium.geom.WKBFactory()
    processor = (
        osmium.FileProcessor(str(path))
        .with_locations("flex_mem")
        .with_areas(osmium.filter.KeyFilter("landcover", "natural", "landuse", "leisure"))
        .with_filter(osmium.filter.KeyFilter("landcover", "natural", "landuse", "leisure"))
    )
    for obj in processor:
        if not obj.is_area() or obj.from_way() or obj.orig_id() not in wanted:
            continue
        try:
            found[str(obj.orig_id())] = from_wkb(factory.create_multipolygon(obj))
        except RuntimeError:
            continue
        if len(found) == len(wanted):
            break
    return found, context.records[key]


def standalone_relation_source(context):
    if source := context.config.get("land_cover_relation_source"):
        return source
    if not defaults.CITY or Path(context.config.get("_directory", "")).resolve() != (ROOT / "configs").resolve():
        return None
    city = area(defaults.CITY)
    w, s, e, n = city["bbox"]
    a, b, c, d = context.bbox
    if w <= a < c <= e and s <= b < d <= n:
        return json.loads((Path(city["_directory"]) / city["inventory"]).read_text())["sources"]["osm"]
    return None


def prepare_context_fallback(context, shared=None, known_missing=None):
    """Resolve incomplete area relations offline, with a single optional country-PBF read."""
    from .land_cover import _cover_polygons

    context.required_cover_ids = set()
    context.cover_fallback_eligible_ids = set()
    context.cover_preflight = True
    context.missing_cover_relations = []
    context.cover_fallback_relations = {}
    context.used_cover_fallback = set()
    if known_missing is None:
        list(_cover_polygons(context))
        missing = set(context.missing_cover_relations)
    else:
        missing = set(known_missing)
    fallback, receipt = (
        shared
        if shared is not None
        else cached_country_relations(
            context.cache, missing, standalone_relation_source(context) if missing else None
        )
    )
    if missing - fallback.keys():
        raise ValueError(f"Offline country PBF lacks relation geometry: {sorted(missing - fallback.keys())}")
    context.cover_fallback_relations = fallback
    context.cover_fallback_record = receipt
    context.cover_fallback_source = (
        None
        if not receipt
        else {
            "url": receipt["url"],
            "sha256": receipt["sha256"],
            "cached_at_utc": receipt["cached_at_utc"],
            "kind": "country PBF relation geometry",
        }
    )
    context.cover_preflight = False
    context.missing_cover_relations = []
    return missing


def refresh_with_country_fallback(directory, cache):
    scan = refresh(directory, cache, dry_run=True)
    ids = {i for values in scan["missing"].values() for i in values}
    atlas = json.loads((Path(directory) / "scene.json").read_text())
    from .context import BuildContext

    source = standalone_relation_source(
        BuildContext(
            {"bbox": atlas["bbox"], "_directory": str(ROOT / "configs")},
            cache,
            True,
        )
    )
    found, receipt = cached_country_relations(cache, ids, source)
    print(f"Offline relation fallback: {len(found)}/{len(ids)} found in cached country PBF", flush=True)
    return refresh(directory, cache, fallback=found, fallback_record=receipt)
