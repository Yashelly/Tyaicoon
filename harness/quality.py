# SPDX-License-Identifier: GPL-3.0-or-later
"""Run the same city checks in the core checkout and linked host projects."""

import argparse
import hashlib
import json
import subprocess
from pathlib import Path

from .hydrography import check_water

NODE = ["node", "--preserve-symlinks", "--preserve-symlinks-main"]
SCRIPTS = Path("game/scripts")


def scene_path(value):
    path = Path(value)
    if not path.exists():
        path = Path("generated") / value
    return (path / "scene.json" if path.is_dir() else path).resolve(strict=True)


def scripts():
    # Resolve relative to the project, even when this module is a link to the core.
    return {p.stem[6:]: p for p in sorted(SCRIPTS.glob("check-*.mjs"))}


class DiagnosticFailure(ValueError):
    def __init__(self, reason, evidence):
        super().__init__(reason)
        self.evidence = evidence


def run_node(script, *args):
    command = [*NODE, SCRIPTS / script, *args]
    proc = subprocess.run(command, capture_output=True, text=True)
    if proc.returncode:
        try:
            evidence = json.loads(proc.stdout)
        except ValueError:
            raise ValueError((proc.stderr or proc.stdout or f"{script} failed")[-2000:].strip()) from None
        raise DiagnosticFailure(f"{script} failed (exit {proc.returncode})", evidence)
    return json.loads(proc.stdout)


def budget(directory, count):
    data = run_node("tile-budget.mjs", directory, "--workers", "2")
    if not count or data["over"] or data["failed"] or len(data["leaves"]) != count:
        raise DiagnosticFailure("Geometry budget or coverage failed", data)
    return dict(leaves=count, limits=data["budget"],
                vertices=max(t["vertices"] for t in data["leaves"].values()),
                mb=max(t["mb"] for t in data["leaves"].values()))


def terrain(directory, scene, max_gap=None):
    """Report source coverage independently of continuity between rendered leaves."""
    from .terrain_audit import audit

    surface = scene["terrain"]
    coverage = surface.get("coverage", {})
    evidence = dict(source=surface.get("source"), datum=surface.get("datum"), coverage=coverage)
    if scene["version"] == 3:
        if base := scene.get("base"):
            path = directory / base["file"]
            if path.name != base["file"] or path.is_symlink():
                raise ValueError("Invalid base layer path")
        evidence["continuity"] = audit(directory)
        if evidence["continuity"]["tile_seam_over_1cm"]:
            raise DiagnosticFailure("Terrain discontinuity over 1 cm", evidence)
    else:
        import math
        z = surface["elevations"]
        if (min(surface["columns"], surface["rows"]) < 2 or len(z) != surface["columns"] * surface["rows"]
                or not all(type(v) in (float, int) and math.isfinite(v) for v in z)):
            raise ValueError("Invalid ground grid")
        evidence.update(minimum=min(z), maximum=max(z))
    if max_gap is not None:
        gap = coverage.get("maxDistanceToGroundReturnM")
        if gap is None:
            raise DiagnosticFailure("Missing ground return coverage", evidence)
        if gap > max_gap:
            raise DiagnosticFailure("Ground return gap exceeds the requested limit", evidence)
    return evidence


def review(args):
    path = scene_path(args.scene)
    directory = path.parent
    if path.name != "scene.json":
        raise ValueError("Provide the original scene.json or its directory")
    raw = path.read_bytes()
    scene = json.loads(raw)
    digest = hashlib.sha256(raw).hexdigest()
    results = {}

    def record(name, work, skip=None):
        if skip:
            results[name] = dict(status="skipped", reason=skip)
            return
        try:
            results[name] = dict(status="passed", evidence=work())
        except DiagnosticFailure as error:
            results[name] = dict(status="failed", reason=str(error), evidence=error.evidence)
        except (OSError, ValueError, KeyError, TypeError) as error:
            results[name] = dict(status="failed", reason=str(error))

    def verify():
        command = ["./city"]
        if Path(".tyaicoon/city").is_file():
            command.append("core")
        command.extend(["verify", directory])
        if args.against:
            command.extend(["--against", scene_path(args.against)])
        proc = subprocess.run(command, capture_output=True, text=True)
        if proc.returncode:
            raise ValueError((proc.stderr or proc.stdout)[-2000:].strip())
        return proc.stdout.strip()

    record("integrity", verify)
    if results["integrity"]["status"] == "passed":
        layer = scene.get("hydrography", {"features": []})
        checks = [dict(role=role, type=kind) for role in ("surface", "channel")
                  for kind in getattr(args, "expect_" + role)]
        record("water", lambda: check_water(layer, checks),
               None if layer["features"] or checks else "No mapped water or stated expectation")
        tiled = scene["version"] == 3
        record("terrain", lambda: terrain(directory, scene, args.max_ground_gap),
               None if scene.get("terrain") or args.max_ground_gap is not None else "No terrain layer")
        record("geometry", lambda: budget(directory, len(scene["tiles"])),
               None if tiled else "Requires a tiled scene")
        if args.transport:
            record("signals", lambda: signals(directory, args.start),
                   None if tiled and scene.get("trafficNetwork") and scene.get("roadTraffic") else "Requires tiles and road simulation")
            record("transit", lambda: transit(path),
                   None if tiled and all(scene.get(k) for k in ("trafficNetwork", "liveTransit", "roadTraffic"))
                   else "Requires tiles, road simulation and a timetable")
        if args.url:
            record("browser", lambda: run_node("qa-browser.mjs", "--url", args.url, "--sha", digest,
                                              "--out", args.out, "--gpu", args.gpu,
                                              "--samples", str(args.samples)))
            views = results["browser"].get("evidence", {}).get("views", [])
            for key, field, minimum in (("roofs", "roofCheck", "passed"), ("vehicles", "trafficCheck", "sampled")):
                states = {v["label"]: v[field] for v in views}
                if "failed" in states.values():
                    results[key] = dict(status="failed", evidence=states)
                elif len(states) != 2 or any(value != minimum for value in states.values()):
                    results[key] = dict(status="skipped", reason="Insufficient samples on one or both screens",
                                        evidence=states)
                else:
                    results[key] = dict(status="passed", evidence=states)
    for key in args.require:
        if key in results and results[key]["status"] == "skipped":
            results[key]["status"] = "failed"
        elif key not in results:
            results[key] = dict(status="failed", reason="Required check did not run")
    report = dict(scene=scene.get("title"), sha256=digest, checks=results,
                  passed=all(row["status"] != "failed" for row in results.values()))
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
    for key, row in results.items():
        print(f"{key}: {row['status']}", row.get("reason", ""))
    print(args.out / "report.json")
    return int(not report["passed"])


def signals(directory, start):
    result = run_node("check-junction-conflicts.mjs", directory, str(start), str(start + 60))
    if not result["entries"]:
        raise ValueError("No junction entries sampled. Check coverage or change --start")
    if result["enteredOnRed"]["approach"]:
        raise DiagnosticFailure("Red approach entries", result)
    return result


def transit(path):
    result = run_node("check-transit-carriageway.mjs", "--scene", path)
    if not result["patterns"] or not result["measuredMetres"]:
        raise ValueError("No transit paths were measured")
    result["lateness"] = run_node("check-plan-lateness.mjs", "--scene", path.parent)
    if not result["lateness"]["trips"]:
        raise DiagnosticFailure("No scheduled trips", result)
    return result


def register(commands):
    qa = commands.add_parser("qa", help="Check a built district or run one named diagnostic.")
    qa.add_argument("scene", nargs="?", help="Area ID, folder or scene.json")
    qa.add_argument("--against", help="Original untiled scene to compare")
    qa.add_argument("--out", type=Path, default=Path("output/quality"))
    qa.add_argument("--max-ground-gap", type=float, help="Require LiDAR distance coverage within this many metres")
    qa.add_argument("--transport", action="store_true", help="Run junction and scheduled vehicle checks")
    qa.add_argument("--start", type=int, default=48600, help="Local second of day for the one-minute junction sample")
    qa.add_argument("--url", help="Preview URL for this exact scene. Capture desktop and phone views.")
    qa.add_argument("--gpu", choices=["default", "metal", "swiftshader"], default="default")
    qa.add_argument("--samples", type=int, default=8, help="Number of rendered traffic samples")
    for role in ("surface", "channel"):
        qa.add_argument("--expect-" + role, action="append", default=[])
    qa.add_argument("--require", action="append", default=[],
                    choices=["water", "terrain", "geometry", "signals", "transit", "browser", "roofs", "vehicles"])
    modes = qa.add_mutually_exclusive_group()
    modes.add_argument("--list", action="store_true", help="Show available diagnostic names")
    modes.add_argument("--run", nargs=argparse.REMAINDER, help="NAME followed by that diagnostic's arguments")


def command(args):
    available = scripts()
    if args.list:
        print("\n".join(available))
        return 0
    if args.run is not None:
        if not args.run or args.run[0] not in available:
            raise ValueError("Choose a diagnostic from ./city qa --list")
        key, *rest = args.run
        flags = ["--expose-gc"] if key == "worker-scale" else []
        return subprocess.call([*NODE, *flags, available[key], *rest])
    if not args.scene or not 0 <= args.start < 86400 or not 1 <= args.samples <= 1000:
        raise ValueError("Provide a scene, a start within the day and 1 to 1000 samples")
    if args.max_ground_gap is not None and not 0 <= args.max_ground_gap < float("inf"):
        raise ValueError("Provide a finite nonnegative ground gap")
    return review(args)
