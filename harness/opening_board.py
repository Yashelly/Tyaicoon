# SPDX-License-Identifier: GPL-3.0-or-later
"""Build offline opening studies from scored game geometry and an art director's JSON choices."""

import hashlib
import json
import math
import subprocess
from pathlib import Path

from . import opening as op
from .context import write_json

STYLES = ("summit", "editorial", "postcard", "orbit")
RANGES = {
    "bearing": (0, 360),
    "distance": (2.5, 12),
    "eye": (-0.5, 1.5),
    "aim": (-0.3, 1.3),
    "title_y": (0.18, 0.53),
    "greeting_y": (0.54, 0.89),
    "offset": (-0.18, 0.18),
}
REQUIRED = {"shot", "style", *RANGES}


def proposals(tiles, config, ids):
    scene = tiles.scene
    o = config["opening"]
    center = o.get("city_centre") or [scene["experience"]["home"][k] for k in ("lon", "lat")]
    home = scene["experience"]["home"]
    by_id = {lm["id"]: lm for lm in scene["landmarks"]}
    result = {}
    for key in ids:
        if key not in by_id:
            continue
        lm = by_id[key]
        spec = op.model_of(tiles, lm)
        if spec:
            item = op.score(tiles, lm, spec, center, home, o["prefer"], op.lights_near(tiles, lm))
            if item:
                offset = (lm.get("camera") or {}).get("offset")
                if offset and len(offset) == 3:
                    item["front_bearing"] = math.degrees(math.atan2(offset[0], -offset[2])) % 360
                item["_spec"] = spec
                result[key] = item
        tiles.cache.clear()
    if not result:
        raise ValueError("No modelled opening landmarks in the requested area")
    return result


def brief(rows, opening):
    return {
        "version": 1,
        "task": "Return JSON only, an array of 1 to 8 alternative opening compositions. "
        "Use the supplied shot ids and styles. Prefer an unmistakable silhouette. Keep its base in frame, "
        "let a small part of the title pass behind it, and leave the greeting clear below. "
        "Use all required fields. Avoid rejected cameras. Never change words or supply code.",
        "required": sorted(REQUIRED),
        "styles": list(STYLES),
        "bounds": RANGES,
        "units": "bearing from landmark clockwise from north in degrees, distance, eye and aim in landmark "
        "heights from base, title_y and greeting_y from screen top, offset from horizontal center.",
        "copy": opening,
        "candidates": [{k: v for k, v in shot.items() if not k.startswith("_")} for shot in rows.values()],
    }


def validate(plan, rows):
    if not isinstance(plan, list) or not 1 <= len(plan) <= 8:
        raise ValueError("Expected 1 to 8 compositions")
    for item in plan:
        if not isinstance(item, dict) or set(item) != REQUIRED:
            raise ValueError("Unexpected composition fields")
        if not isinstance(item["shot"], str) or item["shot"] not in rows or item["style"] not in STYLES:
            raise ValueError("Unknown shot or style")
        if rows[item["shot"]]["status"] == "rejected":
            raise ValueError("Rejected landmark cannot be selected")
        for key, (lo, hi) in RANGES.items():
            value = item[key]
            if type(value) not in (int, float) or not lo <= value <= hi:
                raise ValueError(f"{key} outside {lo}..{hi}")
    return plan


def isolate(tile, landmark):
    """Keep the subject, omitting peripheral outbuildings, disconnected ruins and infrastructure."""
    target = landmark["target"]
    tile["buildings"] = [b for b in tile["buildings"] if b.get("id") == target]
    tile["architecture"] = [a for a in tile["architecture"] if a["target"] == target]
    if not tile["architecture"] or not tile.get("terrain"):
        raise ValueError(f"Missing target or terrain in opening tile for {target}")
    limit = landmark["height_m"] * 1.65

    def close(part):
        points = part.get("vertices") or [part[k] for k in ("start", "end", "center") if k in part]
        return not points or any(math.hypot(x, z) <= limit for x, _, z in points)

    for spec in tile["architecture"]:
        spec["parts"] = [p for p in spec["parts"] if close(p)]
        if not spec["parts"]:
            raise ValueError("Empty opening model")
    for layer in ("geography", "land_cover", "street_lighting", "vegetation"):
        tile[layer] = []


def command(args):
    config = op.load(Path(args.config))
    if not config.get("opening", {}).get("prefer") or not config["opening"].get("greetings"):
        raise ValueError("Configure opening.prefer and opening.greetings")
    tiles = op.Tiles(args.area)
    opening = op.greeting_table(config)
    ids = args.only or config["opening"]["prefer"][:6]
    rows = proposals(tiles, config, ids)
    out = Path(args.out)
    out.mkdir(exist_ok=True, parents=True)
    request = brief(rows, opening)
    write_json(out / "brief.json", request)
    if args.director:
        # Explicit opt-in local adapter. No shell, city files, credentials or runtime model dependency.
        reply = subprocess.run(
            [str(Path(args.director).resolve())],
            input=json.dumps(request),
            text=True,
            stdout=subprocess.PIPE,
            timeout=120,
            check=True,
        ).stdout
        plan = json.loads(reply)
    elif args.plan:
        plan = op.load(Path(args.plan))
    else:
        print(f"Review {out / 'brief.json'} and pass --plan or --director to render.")
        return
    plan = validate(plan, rows)
    shots = []
    for key in dict.fromkeys(p["shot"] for p in plan):
        if not key.isascii() or not key.replace("-", "").replace("_", "").isalnum():
            raise ValueError("Unsafe shot identifier")
        row = rows[key]
        body, _, _ = op.package(row, tiles)
        isolate(body["tile"], row["landmark"])
        payload = json.dumps(body, separators=(",", ":"), sort_keys=True).encode()
        sha = hashlib.sha256(payload).hexdigest()[:16]
        size = len(payload)
        name = f"opening-{key}-{sha}.json"
        (out / name).write_bytes(payload)
        shot = {k: v for k, v in row.items() if not k.startswith("_")}
        shot["assessment"] = shot.pop("status")
        shot["status"] = "proposed"  # Isolated studio only. Never an approved runtime shot.
        shot["package"] = {"file": name, "bytes": size, "sha256_16": sha}
        shots.append(shot)
    write_json(
        out / "board.json",
        {"version": 1, "studies": plan, "opening": {"version": op.VERSION, **opening, "shots": shots}},
    )
    print(f"{len(shots)} landmark packages, {len(plan)} studies. No scene changes.")
