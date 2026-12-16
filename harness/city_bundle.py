# SPDX-License-Identifier: GPL-3.0-or-later
"""`./city municipal bundle <city> --out <dir>`: every step of a deployable city bundle, in order (docs/MUNICIPAL.md,
"Deployable city bundle").

The steps are the existing commands, run as child processes so that each keeps its own memory and exit status. The
first failure stops the run. Every step's command, duration, exit status and load average go into
`<dir>/bundle-run.json`. Packing (`deploy/pack_scene.py`) is not a step: it stays separate and explicit.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).absolute().parents[1]


def plan(city, out, offline=True, massing=True, stage_cache=None, stage_cache_cap=None):
    """The ordered steps for a city bundle in `out`: (name, argv, purpose)."""
    out = Path(out)
    cli = [sys.executable, "-m", "harness.municipal"]
    online = ["--offline"] if offline else []
    staged = ["--stage-cache", str(stage_cache)] if stage_cache else []
    if stage_cache_cap is not None:
        staged += ["--stage-cache-cap", str(stage_cache_cap)]
    atlas, tiles = out / city, out / f"{city}-tiles"
    table = out / f"{city}-far-traffic.bin"
    steps = [
        (
            "transit-match",
            cli
            + ["transit-match", city, "--mode", "all", "--out", str(out / f"{city}-transit-match")]
            + online
            + staged,
            "matched shapes in the stage registry; fails on a retrace (docs/MUNICIPAL.md)",
        ),
        (
            "build",
            cli + ["build", city, "--tiles", "--output", str(out)] + online + staged,
            "street atlas, detailed scenes and tiles with the matched timetable and the transit setbacks; refuses a "
            "match with a mid-route reversal",
        ),
        (
            "far-traffic-table",
            [sys.executable, "-m", "harness.far_traffic", str(atlas), str(table), city],
            "far-traffic table from the street atlas road graph",
        ),
        (
            "far-traffic-lines",
            [sys.executable, "-m", "harness.far_traffic_lines", str(table), str(tiles)],
            "far-traffic files and the farTraffic block in scene.json",
        ),
    ]
    if massing:
        steps.append(
            (
                "massing",
                cli
                + [
                    "massing",
                    city,
                    "--atlas",
                    str(atlas),
                    "--bundle",
                    str(tiles),
                    "--out",
                    str(out / f"{city}-massing"),
                ]
                + online
                + staged,
                "M levels (the scene does not reference them yet; the game takes ?massingUrl=)",
            )
        )
    transit = out / f"{city}-transit-match"
    corridors = ROOT / "configs" / f"{city}-transit-corridors.json"
    if corridors.is_file():
        steps.append(
            (
                "reviewed-transit",
                [sys.executable, "-m", "harness.transit_corridors", str(out), city, str(corridors)],
                "trace reviewed way chains and refresh both sets of transit setbacks before facts",
            )
        )
        transit = transit / "reviewed"
    steps += [
        (
            "facts",
            cli + ["facts", city, "--builds", str(out), "--out", str(out / f"{city}-facts")],
            "facts bundle and its pointer in scene.json; last of the steps that write scene.json",
        ),
        (
            "facts-check",
            cli + ["facts", city, "--check", "--builds", str(out), "--out", str(out / f"{city}-facts")],
            "the facts bundle and the pointer validate against the final scene",
        ),
        (
            "carriageway-gate",
            cli
            + [
                "carriageway-gate",
                str(tiles),
                "--transit",
                str(transit),
                "--out",
                str(out / "carriageway-gate.json"),
            ]
            + (
                ["--baseline", str(baseline)]
                if (baseline := ROOT / "configs" / f"{city}-carriageway-baseline.json").is_file()
                else []
            ),
            "every lane and transit route inside a detailed leaf runs on a drawn carriageway (carriageway_gate.py)",
        ),
    ]
    return steps


def run(steps, out, log=print):
    """Run the steps in order; stop at the first failure. Returns the run record (also written to out)."""
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    record = dict(started=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), steps=[])
    for name, argv, purpose in steps:
        log(f"[bundle] {name}: {' '.join(argv)}")
        before, start = os.getloadavg(), time.time()
        status = subprocess.run(argv, cwd=ROOT).returncode
        entry = dict(
            step=name,
            purpose=purpose,
            argv=argv,
            status=status,
            seconds=round(time.time() - start, 1),
            load_before=[round(v, 2) for v in before],
            load_after=[round(v, 2) for v in os.getloadavg()],
        )
        record["steps"].append(entry)
        (out / "bundle-run.json").write_text(json.dumps(record, indent=2) + "\n")
        if status:
            record["failed"] = name
            break
    record["finished"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    (out / "bundle-run.json").write_text(json.dumps(record, indent=2) + "\n")
    return record


def timetable_figures(tiles):
    """Size and shape vertices of the timetable a tiled scene ships (liveTransit), or None."""
    scene_path = Path(tiles) / "scene.json"
    if not scene_path.exists():
        return None
    reference = (json.loads(scene_path.read_text()).get("liveTransit") or {}).get("file")
    if not reference or not (Path(tiles) / reference).exists():
        return None
    import gzip

    raw = (Path(tiles) / reference).read_bytes()
    shapes = json.loads(raw).get("shapes", {})
    return dict(
        file=reference,
        bytes=len(raw),
        gzip_bytes=len(gzip.compress(raw, 6)),
        shapes=len(shapes),
        vertices=sum(len(v) for v in shapes.values()),
    )


def compare_timetables(new_tiles, previous_tiles):
    """The new and the previous bundle's timetable figures, printed side by side (the timetable is city-wide)."""
    new, old = timetable_figures(new_tiles), timetable_figures(previous_tiles) if previous_tiles else None
    for label, f in (("timetable", new), ("previous", old)):
        if f:
            print(
                f"[bundle] {label}: {f['file']} {f['bytes'] / 1e6:.2f} MB ({f['gzip_bytes'] / 1e6:.2f} MB gzip), "
                f"{f['shapes']} shapes, {f['vertices']} vertices"
            )
    return dict(timetable=new, previous=old)


def add_parser(commands):
    bundle = commands.add_parser(
        "bundle",
        help="Build every step of a deployable city bundle, in order "
        "(docs/MUNICIPAL.md). Packing stays separate.",
    )
    bundle.add_argument("city", help="City configuration (e.g. city).")
    bundle.add_argument(
        "--out",
        type=Path,
        required=True,
        help="Bundle directory; for a candidate, a folder ending in .noindex.",
    )
    bundle.add_argument(
        "--online", action="store_true", help="Allow source downloads (default: cached only)."
    )
    bundle.add_argument("--no-massing", action="store_true", help="Skip the massing levels.")
    bundle.add_argument("--stage-cache-cap", type=int, help="Stage cache limit in bytes for each build step.")
    bundle.add_argument(
        "--stage-cache", type=Path, help="Stage registry root (default: beside the source cache)."
    )
    bundle.add_argument("--dry-run", action="store_true", help="Print the steps; run nothing.")
    bundle.add_argument(
        "--previous",
        type=Path,
        help="Tiled scene to compare the timetable with (default generated/<city>-tiles in this checkout).",
    )
    return bundle


def command(args):
    steps = plan(
        args.city,
        args.out,
        offline=not args.online,
        massing=not args.no_massing,
        stage_cache=args.stage_cache,
        stage_cache_cap=args.stage_cache_cap,
    )
    if args.dry_run:
        for i, (name, argv, purpose) in enumerate(steps, 1):
            print(f"{i}. {name}: {' '.join(argv)}\n   {purpose}")
        return 0
    record = run(steps, args.out)
    previous = args.previous or ROOT / "generated" / f"{args.city}-tiles"
    record["timetable"] = compare_timetables(Path(args.out) / f"{args.city}-tiles", previous)
    (Path(args.out) / "bundle-run.json").write_text(json.dumps(record, indent=2) + "\n")
    if record.get("failed"):
        print(f"[bundle] stopped at {record['failed']}; see {Path(args.out) / 'bundle-run.json'}")
        return 1
    print(
        f"[bundle] {len(record['steps'])} steps done; pack only on the project's word: "
        f"python3 deploy/pack_scene.py {Path(args.out) / (args.city + '-tiles')} deploy/<city>-tiles.zip"
    )
    return 0
