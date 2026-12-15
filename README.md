# Tyaicoon · Text to City

**Pick a city. Tell your coding agent which part you want to explore.** Tyaicoon helps it find local data, build the first district and show you which details it had to estimate.

<table>
  <tr>
    <th width="50%">Town Hall Square · Vilnius</th>
    <th width="50%">The same view in <a href="https://vilnius-tycoon.vitkash.workers.dev/?cam=25.28747,54.67895,185,206,59&amp;time=14:30&amp;hud=0&amp;date=2026-06-14&amp;season=summer">Vilnius Tycoon</a></th>
  </tr>
  <tr>
    <td width="50%"><img width="100%" src="docs/vilnius-town-hall.jpg" alt="Aerial photograph looking along the triangular square towards Vilnius Town Hall, with a fountain in the foreground"></td>
    <td width="50%"><a href="https://vilnius-tycoon.vitkash.workers.dev/?cam=25.28747,54.67895,185,206,59&amp;time=14:30&amp;hud=0&amp;date=2026-06-14&amp;season=summer"><img width="100%" src="docs/vilnius-town-hall-simulation.jpg" alt="In-game view from above the fountain towards the Town Hall portico, with red roofs on both sides"></a></td>
  </tr>
</table>

[Photo by Augustas Didžgalvis (BigHead)](https://commons.wikimedia.org/wiki/File:Rotuses_aikste_by_Augustas_Didzgalvis.jpg) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) · [Screenshot and map credits](#image-credits)

The right-hand image is a screenshot of the separate Vilnius Tycoon project. This repository contains the city construction harness, a map preview and an interface for 3D viewers. The Vilnius dataset and game engine stay in that project.

[![Build and tests](https://github.com/shalenchanka/Tyaicoon/actions/workflows/checks.yml/badge.svg)](https://github.com/shalenchanka/Tyaicoon/actions/workflows/checks.yml)
[![Python 3.12+](https://img.shields.io/badge/Python-3.12%2B-326C82)](https://www.python.org/)
[![License GPLv3+](https://img.shields.io/badge/license-GPLv3%2B-376E55)](LICENSE)

## Start with a place name

Open [this repository](https://github.com/shalenchanka/Tyaicoon) in a coding agent with web, file and terminal access. Try this prompt in your own language.

> Build me a district in Porto, Portugal. Start at Praça da Ribeira. I want to recognise the square, the roofs and the walk down to the river. Find the data, show me a first preview and tell me what you couldn't verify.

A city name alone is enough to start. The agent can suggest a first neighbourhood. If it needs a decision, you might hear *“Do you mean Portland in Maine or Oregon?”* You can leave the coordinate systems, file formats and download links to the agent.

The [Text to City skill](.agents/skills/text-to-city/SKILL.md) gives the agent its instructions. In Codex you can invoke `$text-to-city`. In other tools, ask the agent to read [AGENTS.md](AGENTS.md). Your agent searches the web and asks questions. The Python tools work locally and need no AI account.

## How a real city comes together

| Stage | What happens | What you get |
| --- | --- | --- |
| 1 · Choose a starting point | The agent locates your place, fixes a date and picks a small area around features you care about. | A short brief and a boundary you can change. |
| 2 · [Find evidence](docs/RESEARCH.md) | It searches municipal GIS portals, mapping agencies, OpenStreetMap, transit operators and local archives in the city's language. It checks dates, coverage and reuse terms. | A source list and a report of missing heights, roof shapes and other gaps. |
| 3 · [Build the district](docs/BUILD.md) | Tyaicoon combines terrain, streets, water, building footprints and trees. It can add landmark models, traffic lanes and a dated public transport schedule. | A map you can open in a browser and a scene with evidence for each building's height. |
| 4 · Check the result | The agent compares the skyline, ordinary roofs, courtyards and crossings with references. It checks whether the tiles reconstruct the district. | A preview, a list of estimates and a repeatable build. |
| 5 · [Connect a viewer](docs/SCENES.md) | The agent points a compatible renderer at the tile manifest when one is available. You can also use the built-in SVG preview on its own. | A local site and a set of files your application can read offline. |
| 6 · [Share and expand](docs/DEPLOY.md) | Review the credits, publish to your chosen host when requested, then pick the next block. | A versioned release you can roll back and a plan for the next area. |

In our [Porto trial](docs/RESEARCH.md#what-the-porto-trial-revealed), 129 of 214 building records had neither a usable height nor a storey count. That tells the agent where measured data would most improve the skyline.

Want the school wings, the shopfronts or the fountain in your square to look familiar? The agent can use [specialised builders](docs/BUILD.md#choose-the-builders-for-your-place) with local references and [connect the results to your viewer](docs/DEPLOY.md#2-connect-the-right-tools).

## Build your first district

You can try the whole build without an agent. Use **Python 3.12 or newer** on macOS or Linux. Both fictional districts include their inputs and work offline after setup.

```sh
git clone https://github.com/shalenchanka/Tyaicoon.git
cd Tyaicoon
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
./city build harbor --tiles --preview
./city verify harbor-tiles --against harbor
```

Open `generated/harbor/preview.svg` or [see the sample map](docs/harbor.svg). Alder Harbor has **41 buildings, 72 trees and a tower overlooking the quay**. The build creates 16 tiles. Run it again to see which of the nine stages used the cache.

Want to change the skyline? Raise the [tower spire](examples/harbor/architecture.json) from 13 to 18 metres and rebuild. Inspect `architecture` in `generated/harbor/scene.json`. The SVG illustrates roof families. The detailed parts are for a 3D renderer.

<details>
<summary>How tall is the school in the second district?</summary>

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

Three storeys at 3.2 metres each give **9.6 metres**. [Orchard Grove](examples/orchard/area.json) is synthetic. With real map data, that calculation is marked as an estimate.

</details>

## Scope and contributions

Start with district-sized extracts. The [build guide](docs/BUILD.md) covers local OpenStreetMap XML, terrain grids, architecture and GTFS. Use `./city stages` to inspect the pipeline and `./city --help` for all commands. See the [scene format](docs/SCENES.md) for version 1 districts and version 3 tiles.

Fixed a bug or built something other cities could use? [Send us a pull request](CONTRIBUTING.md#bring-a-fix-back-from-your-project). Small changes are welcome, including fixes you made with a [coding agent](AGENTS.md).

[Report a problem or suggest a feature](https://github.com/shalenchanka/Tyaicoon/issues). A small example and the command you ran make it easier to reproduce a problem.

## License

Copyright © 2026 Viktoryia Shalenchanka. Tyaicoon and its fictional examples are available under the [GNU General Public License, version 3 or later](LICENSE).

The input data you use has its own terms. For OpenStreetMap, read the [attribution and database licensing guidance](https://www.openstreetmap.org/copyright). Keep the source records with any scene you distribute.

### Image credits

- **Photograph** · [Rotuses aikste by Augustas Didzgalvis.jpg](https://commons.wikimedia.org/wiki/File:Rotuses_aikste_by_Augustas_Didzgalvis.jpg) © Augustas Didžgalvis (BigHead), 14 June 2021. [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Reduced size from Wikimedia Commons.
- **Screenshot** · [Vilnius Tycoon, Town Hall Square](https://vilnius-tycoon.vitkash.workers.dev/?cam=25.28747,54.67895,185,206,59&time=14:30&hud=0&date=2026-06-14&season=summer), captured with the interface hidden. Map data [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) and [© NŽT, © VšĮ SSVA](https://data.gov.lt/datasets/2564/?resource_version=1276) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
