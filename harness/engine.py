# SPDX-License-Identifier: GPL-3.0-or-later
"""Build a scene-bound browser application without exposing the checkout to HTTP."""

import os
import subprocess
import sys
import tempfile
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from shutil import copyfile

from .context import ROOT, area

GAME = ROOT / "game"


def compile_engine(site, folder):
    if not (GAME / "node_modules/vite").is_dir():
        raise ValueError("Install the game dependencies with npm --prefix game ci")
    env = dict(
        os.environ,
        VITE_DEFAULT_SCENE=f"/generated/{folder}/scene.json",
        TYAICOON_MANIFEST=str((site / "generated" / folder / "scene.json").resolve()),
    )
    # Build into a fresh directory first. Never pass a caller's output tree to Vite's clean step.
    with tempfile.TemporaryDirectory() as work:
        result = subprocess.run(["npm", "run", "build", "--", "--outDir", work], cwd=GAME, env=env)
        if result.returncode:
            raise ValueError("The engine build failed")
        for path in Path(work).rglob("*"):
            if path.is_file():
                dest = site / path.relative_to(work)
                if dest.exists():
                    raise ValueError(f"Engine asset would replace a scene file: {dest.name}")
                dest.parent.mkdir(parents=True, exist_ok=True)
                copyfile(path, dest)


def play(config, port):
    from .package import package

    identifier = area(config)["id"]
    result = subprocess.run(
        [sys.executable, "-m", "harness.cli", "build", config, "--tiles", "--preview"], cwd=ROOT
    )
    if result.returncode:
        raise ValueError("Fix the district build before launching the game")
    with tempfile.TemporaryDirectory() as work:
        site = Path(work) / "site"
        package(ROOT / "generated" / (identifier + "-tiles") / "scene.json", site, engine=True)
        handler = partial(SimpleHTTPRequestHandler, directory=site)
        with ThreadingHTTPServer(("127.0.0.1", port), handler) as server:
            print(
                f"Explore {identifier} at http://127.0.0.1:{server.server_port}/  (Ctrl+C to stop)",
                flush=True,
            )
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass
