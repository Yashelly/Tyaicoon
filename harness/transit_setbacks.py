# SPDX-License-Identifier: GPL-3.0-or-later
"""Transit hold setbacks as derived scene data (docs/evidence/ux-mobile/REPORT.md section 17).

The setback a car keeps before a stop line so that a turning bus or tram fits is a pure function of the lane network,
the timetable shapes and the transit models. The game computed it in the traffic worker's first sample; the scene
build now runs the same JavaScript calculation (game/scripts/derive-transit-setbacks.mjs) and stores the result as
`transit-setbacks-<hash>.json`. The scene reference records the calculation version and the SHA-256 of both inputs;
the game ignores a file that does not match them and computes the setbacks itself.
"""

import json
import shutil
import subprocess
import tempfile
from pathlib import Path

GAME = Path(__file__).absolute().parent.parent / "game"


def derive(directory, scene):
    """Store the setbacks next to the scene and return the scene reference, or None without Node or inputs."""
    if not scene.get("trafficNetwork") or not scene.get("liveTransit") or not scene.get("roadTraffic"):
        return None
    node = shutil.which("node")
    if node is None:
        print("transit setbacks: node not found; the game will compute them at run time", flush=True)
        return None
    from .bundle_io import store

    spec = dict(
        directory=str(directory),
        trafficNetwork=scene["trafficNetwork"],
        liveTransit=scene["liveTransit"],
        roadTraffic=scene["roadTraffic"],
        date=scene["clock"]["date"],
    )
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
        json.dump(spec, handle)
    try:
        result = subprocess.run(
            [node, str(GAME / "scripts" / "derive-transit-setbacks.mjs"), handle.name],
            capture_output=True,
            text=True,
            check=True,
            cwd=GAME.parent,
        )
    finally:
        Path(handle.name).unlink(missing_ok=True)
    document = json.loads(result.stdout)
    print(f"transit setbacks: {result.stderr.strip()}", flush=True)
    reference = store(Path(directory), "transit-setbacks", document)
    return dict(
        **reference,
        version=document["version"],
        algorithm=document["algorithm"],
        inputs=document["inputs"],
        lanes=len(document["lanes"]),
        status=document["status"],
    )


def command(args):
    """`./city municipal setbacks <scene directory>`: derive the setbacks of a scene that is already built.

    For a scene built before the build derived them, such as the packaged release: everything else stays byte for
    byte, the setbacks file is added and scene.json gains its `transitSetbacks` reference (docs/DEPLOY.md).
    """
    from .context import write_json

    directory = Path(args.scene).resolve()
    scene = json.loads((directory / "scene.json").read_text(encoding="utf-8"))
    reference = derive(directory, scene)
    if reference is None:
        raise SystemExit(
            "transit setbacks: the scene has no traffic network, timetable or road traffic, or node is missing"
        )
    previous = scene.get("transitSetbacks")
    if previous and previous["file"] != reference["file"]:
        (directory / previous["file"]).unlink(missing_ok=True)
    scene["transitSetbacks"] = reference
    write_json(directory / "scene.json", scene)
    print(f"{directory / reference['file']}: {reference['lanes']} lanes, {reference['status']}")
