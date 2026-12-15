# SPDX-License-Identifier: GPL-3.0-or-later
"""Benchmark runner and reference screenshots for the viewer (docs/MUNICIPAL.md Phase 0.4 and 0.5).

The browser work is done by Node + Playwright scripts in game/scripts/. This module builds the viewer when
it is stale, serves the built area exactly like `./city municipal preview`, runs the scripts against it and adds the
machine description, commit and scene checksum to what they report.
"""

import hashlib
import json
import os
import platform
import subprocess
import threading
from contextlib import contextmanager
from datetime import date
from functools import partial
from pathlib import Path

from .context import ROOT

GAME = ROOT / "game"
SCRIPTS = GAME / "scripts"
EVIDENCE = ROOT / "docs" / "evidence" / "performance"
REFERENCE_LIMIT_BYTES = 50 * 1024 * 1024


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def bundle_dir(name):
    bundle = Path(name)
    if not bundle.is_dir():
        bundle = ROOT / "generated" / name
    bundle = bundle.resolve()
    if not (bundle / "scene.json").is_file():
        raise ValueError(f"Build the area first (./city build {name} --offline). No scene in {bundle}")
    return bundle


def viewer_stale(game=GAME):
    """True when game/dist is missing or older than any viewer source."""
    built = game / "dist" / "index.html"
    if not built.is_file():
        return True
    stamp = built.stat().st_mtime
    sources = [game / "index.html", game / "package.json", game / "vite.config.js"]
    sources += [p for p in (game / "src").rglob("*") if p.is_file()]
    return any(p.is_file() and p.stat().st_mtime > stamp for p in sources)


def ensure_viewer(rebuild=None, dist=None):
    if rebuild is False or dist:
        return False
    if rebuild or viewer_stale():
        print("Building the viewer (npm --prefix game run build)", flush=True)
        subprocess.run(["npm", "--prefix", str(GAME), "run", "build"], check=True, stdout=subprocess.DEVNULL)
        return True
    return False


def ensure_node_modules():
    if (
        not (GAME / "node_modules" / "playwright-core").is_dir()
        or not (GAME / "node_modules" / "pngjs").is_dir()
    ):
        raise ValueError("Install the viewer dev dependencies first: npm --prefix game install")


@contextmanager
def serve(bundle, dist=None):
    """Serve game/dist and the generated bundles on an ephemeral localhost port, as `./city municipal preview` does."""
    from http.server import ThreadingHTTPServer

    from .municipal import ViewerHandler

    class QuietHandler(ViewerHandler):
        def log_message(self, *args):
            pass

    handler = partial(
        QuietHandler,
        directory=str(Path(dist).resolve() if dist else GAME / "dist"),
        terrain_dir=bundle.parent,
        initial=bundle.name,
    )
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}/?scene=/generated/{bundle.name}/scene.json"
    finally:
        server.shutdown()
        server.server_close()


def _run(command):
    try:
        return subprocess.run(command, capture_output=True, text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def machine():
    info = {
        "os": platform.platform(),
        "arch": platform.machine(),
        "python": platform.python_version(),
        "node": _run(["node", "--version"]),
        "cpu_count": os.cpu_count(),
    }
    if platform.system() == "Darwin":
        info["cpu"] = _run(["sysctl", "-n", "machdep.cpu.brand_string"])
        memory = _run(["sysctl", "-n", "hw.memsize"])
        info["memory_gb"] = round(int(memory) / 2**30, 1) if memory else None
        info["model"] = _run(["sysctl", "-n", "hw.model"])
        info["macos"] = _run(["sw_vers", "-productVersion"])
    else:
        try:
            lines = Path("/proc/cpuinfo").read_text().splitlines()
            info["cpu"] = next(
                (l.split(":", 1)[1].strip() for l in lines if l.startswith("model name")), None
            )
        except OSError:
            info["cpu"] = platform.processor() or None
    return info


def git_state():
    status = _run(["git", "-C", str(ROOT), "status", "--porcelain"])
    return {
        "commit": _run(["git", "-C", str(ROOT), "rev-parse", "HEAD"]),
        "dirty": bool(status),
        "changed_paths": len(status.splitlines()) if status else 0,
    }


def browser_options(args):
    options = [
        "--gpu",
        args.gpu,
        "--browser",
        args.browser,
        "--width",
        str(args.width),
        "--height",
        str(args.height),
    ]
    if args.headed:
        options.append("--headed")
    return options


def node(script, options):
    ensure_node_modules()
    result = subprocess.run(["node", str(SCRIPTS / script), *options], text=True, capture_output=True)
    if result.stderr:
        print(result.stderr.rstrip(), flush=True)
    if result.returncode:
        raise subprocess.SubprocessError(f"{script} failed with exit code {result.returncode}")
    return result.stdout


def bench(args):
    bundle = bundle_dir(args.area)
    rebuilt = ensure_viewer(args.rebuild, args.dist)
    scene_before = sha256(bundle / "scene.json")
    with serve(bundle, args.dist) as url:
        options = [
            "--url",
            url,
            "--dpr",
            str(args.dpr),
            "--timeout",
            str(args.timeout),
            *browser_options(args),
        ]
        if not args.capped:
            options.append("--uncapped")
        if args.query:
            options += ["--query", args.query]
        options += throttle_options(args)
        run = json.loads(node("bench.mjs", options))
    if getattr(args, "throttle", None) is not None:
        return cold_load_record(args, bundle, rebuilt, scene_before, run)
    record = {
        "kind": "viewer-benchmark",
        "date": date.today().isoformat(),
        "area": bundle.name,
        "scene_sha256": scene_before,
        "scene_bytes": (bundle / "scene.json").stat().st_size,
        "viewer": str(Path(args.dist).resolve()) if args.dist else "game/dist",
        "viewer_rebuilt": rebuilt,
        "git": git_state(),
        "machine": machine(),
        **run,
    }
    record["url"] = run["url"].split("?", 1)[1]
    record["scene_changed_during_run"] = check_scene(bundle, scene_before)
    suffix = f"-{args.label}" if args.label else ""
    out = Path(args.out) if args.out else EVIDENCE / f"baseline-{record['date']}-{bundle.name}{suffix}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(record, indent=2) + "\n")
    gpu = run.get("gpu", {}).get("renderer")
    print(f"{out}\nGPU: {gpu}\nClock: {(run.get('clock') or {}).get('local')}", flush=True)
    return record


def throttle_options(args):
    """bench.mjs options for a throttled cold-load measurement (docs/MUNICIPAL.md R8); empty without --throttle."""
    if getattr(args, "throttle", None) is None:
        return []
    if args.throttle < 0:
        raise ValueError("--throttle is a download rate in Mbit/s (0 = unlimited)")
    options = [
        "--throttle",
        f"{args.throttle:g}",
        "--latency",
        str(args.latency),
        "--start",
        args.start,
        "--runs",
        str(args.runs),
        "--encoding",
        args.encoding,
    ]
    if getattr(args, "playable_shot", None):
        options += ["--playable-shot", str(Path(args.playable_shot).resolve())]
    return options


def hlod_mode(bundle):
    """'baked' when scene.json lists baked HLOD parents, else 'runtime' (parents built in the viewer)."""
    data = json.loads((bundle / "scene.json").read_text())
    return "baked" if (data.get("hlod") or {}).get("parents") else "runtime"


def cold_load_record(args, bundle, rebuilt, scene_before, run):
    record = {
        "date": date.today().isoformat(),
        "area": bundle.name,
        "scene_sha256": scene_before,
        "hlod": hlod_mode(bundle),
        "viewer": str(Path(args.dist).resolve()) if args.dist else "game/dist",
        "viewer_rebuilt": rebuilt,
        "git": git_state(),
        "machine": machine(),
        **run,
    }
    record["url"] = run["url"].split("?", 1)[1]
    record["scene_changed_during_run"] = check_scene(bundle, scene_before)
    suffix = f"-{args.label}" if args.label else ""
    rate = f"{args.throttle:g}mbit" if args.throttle else "unthrottled"
    encoding = "" if args.encoding == "cf" else f"-{args.encoding}"
    out = (
        Path(args.out)
        if args.out
        else EVIDENCE / f"cold-{record['date']}-{bundle.name}-{args.start}-{rate}{encoding}{suffix}.json"
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(record, indent=2) + "\n")
    median = run["median"]
    print(
        f"{out}\nHLOD: {record['hlod']}; median of {len(run['runs'])}: first frame {median.get('first_frame_ms')} ms "
        f"({median.get('bytes_before_first_frame')} bytes), playable {median['playable_ms']} ms "
        f"({median.get('bytes_before_playable')} bytes), scene-ready {median['scene_ready_ms']} ms "
        f"({median['bytes_before_scene_ready']} bytes, {args.encoding}); long tasks over 50 ms after playable "
        f"{median.get('long_tasks_after_playable_over_50')}; first tile request "
        f"{median.get('first_tile_request_after_scene_ms')} ms after scene.json",
        flush=True,
    )
    return record


def check_scene(bundle, before):
    changed = sha256(bundle / "scene.json") != before
    if changed:
        print(f"warning: {bundle / 'scene.json'} changed during the run; results mix two scenes", flush=True)
    return changed


def manifest(root):
    """sha256 and size of every PNG under root, keyed by relative path."""
    root = Path(root)
    return {
        str(p.relative_to(root)): {"sha256": sha256(p), "bytes": p.stat().st_size}
        for p in sorted(root.rglob("*.png"))
    }


def shots(args):
    bundle = bundle_dir(args.area)
    rebuilt = ensure_viewer(args.rebuild, args.dist)
    scene_before = sha256(bundle / "scene.json")
    out = Path(args.out).resolve()
    with serve(bundle, args.dist) as url:
        options = [
            "--url",
            url,
            "--area",
            bundle.name,
            "--out",
            str(out),
            "--dprs",
            args.dprs,
            "--timeout",
            str(args.timeout),
            *browser_options(args),
        ]
        if args.only:
            options += ["--only", args.only]
        if args.query:
            options += ["--query", args.query]
        if getattr(args, "initial", False):
            options.append("--initial")
        runs = json.loads(node("shots.mjs", options))
    files = manifest(out / bundle.name)
    changed = check_scene(bundle, scene_before)
    record = {
        "kind": "reference-screenshots",
        "date": date.today().isoformat(),
        "area": bundle.name,
        "location": str(out / bundle.name),
        "scene_sha256": scene_before,
        "viewer": str(Path(args.dist).resolve()) if args.dist else "game/dist",
        "viewer_rebuilt": rebuilt,
        "git": git_state(),
        "machine": machine(),
        "canvas": {"css_width": args.width, "css_height": args.height, "dprs": args.dprs},
        "runs": runs,
        "scene_changed_during_run": changed,
        "total_bytes": sum(f["bytes"] for f in files.values()),
        "images": files,
    }
    (out / bundle.name / "manifest.json").write_text(json.dumps(record, indent=2) + "\n")
    print(f"{len(files)} images, {record['total_bytes'] / 2**20:.1f} MB in {out / bundle.name}", flush=True)
    return record


def camera_path(args):
    """Fly the game camera along a path (default: home, whole bounds, home, eye level near home) and capture a
    screenshot and the camera pose at every stop. Writes <out>/<area>/path.json next to the images."""
    bundle = bundle_dir(args.area)
    rebuilt = ensure_viewer(args.rebuild, args.dist)
    out = Path(args.out).resolve() / bundle.name
    out.mkdir(parents=True, exist_ok=True)
    with serve(bundle, args.dist) as url:
        options = [
            "--url",
            url,
            "--out",
            str(out),
            "--dpr",
            str(args.dpr),
            "--timeout",
            str(args.timeout),
            *browser_options(args),
        ]
        if args.path:
            options += ["--path", str(Path(args.path).resolve())]
        if args.query:
            options += ["--query", args.query]
        run = json.loads(node("camera-path.mjs", options))
    record = {
        "kind": "camera-path",
        "date": date.today().isoformat(),
        "area": bundle.name,
        "scene_sha256": sha256(bundle / "scene.json"),
        "viewer_rebuilt": rebuilt,
        "git": git_state(),
        "machine": machine(),
        **run,
        "images": manifest(out),
    }
    (out / "path.json").write_text(json.dumps(record, indent=2) + "\n")
    print(f"{len(record['images'])} images in {out}", flush=True)
    return record


def shots_compare(args):
    name = args.name or Path(args.new).resolve().name
    summary = (
        Path(args.summary)
        if args.summary
        else EVIDENCE / f"shots-compare-{date.today().isoformat()}-{name}.json"
    )
    diff = Path(args.diff) if args.diff else summary.with_suffix(".worst.png")
    ensure_node_modules()
    result = subprocess.run(
        [
            "node",
            str(SCRIPTS / "compare.mjs"),
            "--ref",
            str(args.ref),
            "--new",
            str(args.new),
            "--summary",
            str(summary),
            "--diff",
            str(diff),
            "--tolerance",
            str(args.tolerance),
            "--max-share",
            str(args.max_share),
        ],
        text=True,
    )
    print(summary, flush=True)
    if result.returncode not in (0, 1):
        raise subprocess.SubprocessError(f"compare.mjs failed with exit code {result.returncode}")
    return result.returncode


def add_commands(commands):
    def browser_flags(parser):
        parser.add_argument("--width", type=int, default=1024, help="Browser window width in CSS pixels.")
        parser.add_argument("--height", type=int, default=768, help="Browser window height in CSS pixels.")
        parser.add_argument("--gpu", choices=["metal", "default", "swiftshader"], default="metal")
        parser.add_argument("--browser", default="chrome", help="chrome, headless-shell or a Chromium path.")
        parser.add_argument("--headed", action="store_true", help="Show the browser window.")
        parser.add_argument("--timeout", type=int, default=300, help="Seconds to wait for the page.")
        group = parser.add_mutually_exclusive_group()
        group.add_argument("--rebuild", action="store_true", default=None, help="Always rebuild game/dist.")
        group.add_argument(
            "--no-rebuild", dest="rebuild", action="store_false", help="Never rebuild game/dist."
        )
        parser.add_argument(
            "--dist", help="Serve this built viewer instead of game/dist (e.g. a frozen copy)."
        )

    bencher = commands.add_parser("bench", help="Run the scripted viewer benchmark in Chromium.")
    bencher.add_argument("area", help="Built area directory or ID.")
    browser_flags(bencher)
    bencher.add_argument("--dpr", type=float, default=2)
    bencher.add_argument(
        "--capped",
        action="store_true",
        help="Keep vsync and the frame-rate limit. Headless Chrome then throttles to 30-60 Hz on "
        "its own clock, so frame intervals are not display-faithful; use with --headed.",
    )
    bencher.add_argument("--label", help="Suffix for the result file name.")
    bencher.add_argument(
        "--query",
        help="Extra viewer URL parameters, e.g. trees=two. The clock is fixed at "
        "time=12:00 unless the query sets time=.",
    )
    bencher.add_argument(
        "--out", help="Result file (default docs/evidence/performance/baseline-<date>-<area>.json)."
    )
    bencher.add_argument(
        "--throttle",
        type=float,
        help="Measure cold loads instead of the frame loop: download "
        "rate in Mbit/s shared by all requests, workers included (0 = unlimited). Reports time and "
        "bytes to the first frame, the playable frame and scene-ready (game/src/perf.js), long tasks "
        "after playable, and every request.",
    )
    bencher.add_argument("--latency", type=int, default=40, help="With --throttle: ms added per request.")
    bencher.add_argument(
        "--start",
        choices=["overview", "default"],
        default="overview",
        help="With --throttle: the benchmark overview or the game's default start view.",
    )
    bencher.add_argument(
        "--runs", type=int, default=3, help="With --throttle: cold loads (fresh browser contexts)."
    )
    bencher.add_argument(
        "--playable-shot",
        help="With --throttle: save the canvas at the playable mark of every run into this directory.",
    )
    bencher.add_argument(
        "--encoding",
        choices=["cf", "zstd", "br", "gzip", "none"],
        default="cf",
        help="With --throttle: wire compression. cf (default) serves what the public Cloudflare "
        "site sends: zstd for Chrome, brotli or gzip for browsers without it, only for "
        "compressible content types. gzip is the preview server's own gzip (level 6).",
    )

    shooter = commands.add_parser("shots", help="Capture a screenshot for every camera preset.")
    shooter.add_argument("area", help="Built area directory or ID.")
    shooter.add_argument(
        "--out", required=True, help="Directory; images go to <out>/<area>/<dpr>x/<preset>.png."
    )
    shooter.add_argument("--dprs", default="1,2")
    shooter.add_argument("--only", help="Comma-separated preset IDs.")
    shooter.add_argument("--query", help="Extra viewer URL parameters, e.g. time=22:00 (night presets).")
    shooter.add_argument(
        "--initial",
        action="store_true",
        help="Also capture the opening view at scene-ready, before "
        "any preset (initial.png); with --query survey=0 the game's default start view.",
    )
    browser_flags(shooter)

    flyer = commands.add_parser(
        "camera-path",
        help="Fly a scripted camera path in the game view and capture a "
        "screenshot at every stop (game/README.md).",
    )
    flyer.add_argument("area", help="Built area directory or ID.")
    flyer.add_argument("--out", required=True, help="Directory; images go to <out>/<area>/.")
    flyer.add_argument(
        "--path", help="JSON list of stops (default: derived from the scene's experience block)."
    )
    flyer.add_argument("--dpr", type=float, default=1)
    flyer.add_argument("--query", help="Extra viewer URL parameters, e.g. time=22:00.")
    browser_flags(flyer)

    comparer = commands.add_parser("shots-compare", help="Compare two screenshot sets (Class A test).")
    comparer.add_argument("ref")
    comparer.add_argument("new")
    comparer.add_argument("--name", help="Name used in the summary file name.")
    comparer.add_argument("--summary", help="Summary JSON path (default docs/evidence/performance/).")
    comparer.add_argument("--diff", help="Diff image of the worst preset (default next to the summary).")
    comparer.add_argument("--tolerance", type=int, default=2, help="Per-channel tolerance out of 255.")
    comparer.add_argument("--max-share", type=float, default=0.001, help="Allowed share of differing pixels.")


def dispatch(args):
    if args.command == "bench":
        bench(args)
        return 0
    if args.command == "shots":
        shots(args)
        return 0
    if args.command == "camera-path":
        camera_path(args)
        return 0
    return shots_compare(args)
