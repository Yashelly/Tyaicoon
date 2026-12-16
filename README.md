# Tyaicoon · Text to City

**Pick a city. Tell your coding agent which part you want to explore.** Tyaicoon helps it find local data and build a district you can explore in 3D. Move the camera, follow traffic, change the time of day and click a building to discover its story.

[Run the game](#build-your-first-district) · [Engine source](game/src) · [Camera](game/src/camera-rig.js) · [Traffic](game/src/traffic-sim.js) · [City research](docs/FIELDWORK.md) · [Deploy](docs/DEPLOY.md)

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

The screenshot comes from Vilnius Tycoon. **Both the [Python construction tools](harness) and the [browser game engine](game) are here.** Vilnius has its own data, detailed models and stories. The examples below are fictional and run entirely on your machine.

[![Build and tests](https://github.com/shalenchanka/Tyaicoon/actions/workflows/checks.yml/badge.svg)](https://github.com/shalenchanka/Tyaicoon/actions/workflows/checks.yml)
[![Python 3.12+](https://img.shields.io/badge/Python-3.12%2B-326C82)](https://www.python.org/)
[![License GPLv3+](https://img.shields.io/badge/license-GPLv3%2B-376E55)](LICENSE)

## Start with a place name

Open [this repository](https://github.com/shalenchanka/Tyaicoon) in a coding agent with web, file and terminal access. Try this prompt in your own language.

> Build me a district in Porto, Portugal. Start at Praça da Ribeira. I want to recognise the square, the roofs and the walk down to the river. Find the data, show me a first preview and tell me what you couldn't verify.

A city name alone is enough to start. The agent can suggest a first neighbourhood. If it needs a decision, you might hear *“Do you mean Portland in Maine or Oregon?”* You can leave the coordinate systems, file formats and download links to the agent.

The [Text to City skill](.agents/skills/text-to-city/SKILL.md) gives the agent its instructions. In Codex you can invoke `$text-to-city`. In other tools, ask the agent to read [AGENTS.md](AGENTS.md). Your agent searches the web and asks questions. The construction tools and browser engine can also run locally without an AI account.

## How a real city comes together

| Stage | What happens | What you get |
| --- | --- | --- |
| 1 · Choose a starting point | The agent locates your place, fixes a date and picks a small area around features you care about. | A short brief and a boundary you can change. |
| 2 · [Find evidence](docs/RESEARCH.md) | It searches municipal GIS portals, mapping agencies, OpenStreetMap, transit operators and local archives in the city's language. It checks dates, coverage and reuse terms. | A source list and a report of missing heights, roof shapes and other gaps. |
| 3 · [Build the district](docs/BUILD.md) | Tyaicoon combines terrain, streets, water, building footprints and trees. It can add landmark models, traffic lanes and a dated public transport schedule. | A map you can open in a browser and a scene with evidence for each building's height. |
| 4 · Check the result | The agent compares the skyline, ordinary roofs, courtyards and crossings with references. It checks whether the tiles reconstruct the district. | A preview, a list of estimates and a repeatable build. |
| 5 · [Connect a viewer](docs/SCENES.md) | Open the [3D engine](game/README.md) on the district. Inspect a roof, a junction and a story card at street level. The SVG also works on its own. | A local site and a set of files your application can read offline. |
| 6 · [Create an opening and credits](docs/PRESENTATION.md) | Pick a real building, frame the first camera move, write greetings for local time and credit the people who made the city. | A skippable 3D opening, a credit reel and a source register. |
| 7 · [Share and expand](docs/DEPLOY.md) | Review the credits, publish to your chosen host when requested, then pick the next block. | A versioned release you can roll back and a plan for the next area. |

In our [Porto trial](docs/RESEARCH.md#what-the-porto-trial-revealed), 129 of 214 building records had neither a usable height nor a storey count. That tells the agent where measured data would most improve the skyline.

Want the school wings, the shopfronts or the fountain in your square to look familiar? The agent can use [specialised builders](docs/BUILD.md#choose-the-builders-for-your-place) with local references and [connect the results to your viewer](docs/DEPLOY.md#2-connect-the-right-tools).

## Build your first district

Use **Python 3.12+**, **Node.js 22.12+** and a WebGL 2 browser on macOS or Linux. Node 24 is the tested development version. Both examples include their inputs. After setup the game needs no GIS service or AI key.

```sh
git clone https://github.com/shalenchanka/Tyaicoon.git
cd Tyaicoon
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
npm --prefix game ci
./city play harbor
```

Open [Alder Harbor at 13:30](http://127.0.0.1:8000/?time=13:30&speed=1). Click **Beacon**, the tower in the square, then look for the yellow shuttle on Quay Street. Drag to move, scroll to zoom, hold Alt while dragging to rotate and press Home to return. Try sunset on the time slider. Stop the local server with Ctrl+C.

![The included Alder Harbor example running in Tyaicoon. The tower is selected and the yellow shuttle is passing the square.](docs/harbor-game.jpg)

Alder Harbor has **41 buildings, 72 trees and 16 tiles**. Try `./city play orchard` for a quieter district with a school. For a Python-only build, skip npm and run `./city build harbor --tiles --preview` followed by `./city verify harbor-tiles --against harbor`. Open `generated/harbor/preview.svg` or [see the sample map](docs/harbor.svg).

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

## Give your city a first scene

[Replay the opening](http://127.0.0.1:8000/?intro=3&time=13:30&speed=1) while the harbor is running. The camera starts at Beacon Tower and pulls back to reveal the district. Click **Who made it?** to see the credits, then open **Data & licences**. [Make these for your own city](docs/PRESENTATION.md).

| The opening shot | The credits |
| --- | --- |
| ![Alder Harbor's title rises behind Beacon Tower](docs/harbor-opening.jpg) | ![Contributor names and controls for the rotating credits](docs/harbor-credits.jpg) |

## Pick up where you left off

Each research folder has a [work log and backlog](docs/TRACKING.md). Ask the next agent to read `PROGRESS.md`. It shows what was verified, how many objects were checked, where work stopped and which question to answer next. The log stays with the study.

## Bring your own city

Install the extra survey, point cloud and city-scale tools with `.venv/bin/python -m pip install -r requirements-city.txt`. Run `./city survey harbor` or try the [offline city study](docs/MUNICIPAL.md#try-the-city-tools-offline).

| I want to… | Start here |
| --- | --- |
| Find and check the data for my city | [Research workflow](docs/RESEARCH.md) and [field checklist](docs/FIELDWORK.md) |
| Measure terrain and building heights from LAS or LAZ | [LiDAR workflow](docs/FIELDWORK.md#2-measure-the-ground-and-roofs) |
| Choose significant buildings, local shops, schools and fountains | [Discover candidates](docs/FIELDWORK.md#3-decide-what-makes-the-place-recognisable) and [model them](docs/BUILD.md) |
| Recreate local cars, buses, routes and liveries | [Vehicle research](docs/FIELDWORK.md#5-research-the-vehicles) and [traffic configuration](game/README.md#traffic-and-public-transport) |
| Write sourced stories for a house or stop | [Facts and cards](docs/MUNICIPAL.md#facts-and-cards) |
| Change the camera, interface or simulation | [Engine guide](game/README.md) and [JavaScript source](game/src/main.js) |
| Build a city in layers and test it | [Municipal commands and input contracts](docs/MUNICIPAL.md) |
| Host my own interactive build | [Package and deploy](docs/DEPLOY.md) |

## Scope and contributions

Start with district-sized extracts. The [build guide](docs/BUILD.md) covers local OpenStreetMap XML, terrain grids, architecture and GTFS. Use `./city stages` to inspect the pipeline and `./city --help` for all commands. See the [scene format](docs/SCENES.md) for version 1 districts and version 3 tiles.

Your city might need a module nobody has built yet. Ask your agent to [add the missing part](AGENTS.md#when-a-module-is-missing), connect it to the regular build and game, and show it working. With your permission it can [send us a pull request](CONTRIBUTING.md#bring-a-fix-back-from-your-project). Small fixes are welcome too.

[Report a problem or suggest a feature](https://github.com/shalenchanka/Tyaicoon/issues). A small example and the command you ran make it easier to reproduce a problem.

## License

Copyright © 2026 Viktoryia Shalenchanka. The construction harness, game engine and fictional examples are available under the [GNU General Public License, version 3 or later](LICENSE).

[Third-party software and fonts](game/THIRD_PARTY.md) retain their own licences. The input data you use has its own terms. For OpenStreetMap, read the [attribution and database licensing guidance](https://www.openstreetmap.org/copyright). Keep the source records with any scene you distribute.

### Image credits

- **Photograph** · [Rotuses aikste by Augustas Didzgalvis.jpg](https://commons.wikimedia.org/wiki/File:Rotuses_aikste_by_Augustas_Didzgalvis.jpg) © Augustas Didžgalvis (BigHead), 14 June 2021. [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Reduced size from Wikimedia Commons.
- **Screenshot** · [Vilnius Tycoon, Town Hall Square](https://vilnius-tycoon.vitkash.workers.dev/?cam=25.28747,54.67895,185,206,59&time=14:30&hud=0&date=2026-06-14&season=summer), captured with the interface hidden. Map data [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) and [© NŽT, © VšĮ SSVA](https://data.gov.lt/datasets/2564/?resource_version=1276) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
