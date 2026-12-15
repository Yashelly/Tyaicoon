# Tyaicoon

[![Build and tests](https://github.com/shalenchanka/Tyaicoon/actions/workflows/checks.yml/badge.svg)](https://github.com/shalenchanka/Tyaicoon/actions/workflows/checks.yml)
[![Python 3.12+](https://img.shields.io/badge/Python-3.12%2B-326C82)](https://www.python.org/)
[![License GPLv3+](https://img.shields.io/badge/license-GPLv3%2B-376E55)](LICENSE)

**Turn a local map extract into a city scene you can inspect, rebuild and load one tile at a time.**

Tyaicoon is a Python city construction harness for people building simulations, map tools and game worlds. It reads streets, buildings, trees and water from OpenStreetMap XML, estimates missing details and records where those estimates came from. Your renderer can read the resulting JSON offline.

![Oblique view of Alder Harbor showing the waterfront, a tower in the town square, tree-lined roads and several roof shapes](docs/harbor.svg)

*Alder Harbor is fictional. The map above comes from the same command you can run below.*

## Build your first district

Use **Python 3.12 or newer** on macOS or Linux. Both examples include their inputs. Once the dependencies are installed you can disconnect from the network.

```sh
git clone https://github.com/shalenchanka/Tyaicoon.git
cd Tyaicoon
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
./city build harbor --tiles --preview
```

Open `generated/harbor/preview.svg` in your browser. You should see **41 buildings, 72 trees and a tower overlooking the quay**. The build also writes 16 tiles and checks that their features can be put back together.

Try changing the height of the tower's [spire](examples/harbor/architecture.json) from 13 to 18 metres. Run the build again and compare `architecture` in `generated/harbor/scene.json`. The stage report shows which work ran again. The SVG illustrates footprints and roof families, so detailed model parts appear in the JSON only.

## What you can do

| Goal | Start here |
| --- | --- |
| Understand a small example | [Orchard Grove](examples/orchard/area.json) has seven buildings, two roads and a school whose height comes from its storey count. |
| Bring your own map | [Create an area](docs/BUILD.md) from a local XML file. Add an elevation grid, a dated transport schedule or custom architecture. |
| Read data in another program | [Scene format](docs/SCENES.md) explains coordinates, properties, geometry and tile ownership. |
| Add a processing step | [Contributing](CONTRIBUTING.md) covers the pipeline, tests and reproducibility checks. |

## Look inside the result

This prints how the harness chose the height of each building in Orchard Grove.

```sh
./city build orchard
.venv/bin/python - <<'PY'
import json
from pathlib import Path

scene = json.loads(Path("generated/orchard/scene.json").read_text())
for building in scene["buildings"]["features"]:
    p = building["properties"]
    print(p["name"] or building["id"], f'{p["height_m"]:.1f} m', p["height_method"])
PY
```

For the school, three storeys at 3.2 metres each give **9.6 metres**. The example is marked synthetic. With real map data, that calculation is marked as an estimate.

## Useful commands

```sh
./city stages
./city build harbor --tiles --preview
./city verify harbor-tiles --against harbor
./city build orchard --no-stage-cache
./city --help
```

Use the **version 1 scene** for a single-file view of the district. Choose the **version 3 bundle** to stream geometry and look up descriptive properties separately. Keep the referenced files together when moving either output.

## Scope and contributions

This first release targets district-sized extracts with complete way and relation members. The CLI works with local files. It includes a static SVG preview. Interactive rendering and gameplay belong to the application that consumes your scene.

Fixed a bug or built something other cities could use? [Send us a pull request](CONTRIBUTING.md#bring-a-fix-back-from-your-project). Small changes are welcome, including fixes you made with a [coding agent](AGENTS.md).

[Report a problem or suggest a feature](https://github.com/shalenchanka/Tyaicoon/issues). A small example and the command you ran make it easier to reproduce a problem.

## License

Copyright © 2026 Viktoryia Shalenchanka. Tyaicoon and its fictional examples are available under the [GNU General Public License, version 3 or later](LICENSE).

The input data you use has its own terms. For OpenStreetMap, read the [attribution and database licensing guidance](https://www.openstreetmap.org/copyright). Keep the source records with any scene you distribute.
