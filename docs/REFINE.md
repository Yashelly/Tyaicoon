# Update a joined city

Use this after [joining districts](MUNICIPAL.md) and exporting their tiles. Keep the original atlas and matching bundle together in `BASE/port` and `BASE/port-tiles`. Use a new output directory for each run. A single district from `./city build` cannot substitute for the joined atlas.

```json
{
  "city": "port",
  "profiles": {"sites": "construction.json", "paint": "murals.json"}
}
```

```sh
./city refine /study/edits.json /study/base /study/review-1 --passes sites paint
./city qa /study/review-1/port-tiles --require geometry --out /study/checks
```

Profile paths are relative to the settings file. Omit `--passes` to run the configured group. Each pass uses the IDs of features owned by the atlas. The [worked test](../tests/test_refine.py) constructs a synthetic block, changes a building's status, adds a mural and checks its owner, source credit, unchanged neighbours, repeatability and failure cases.

| Pass | Reviewed input |
| --- | --- |
| [sites](../harness/visible_sites.py) | Dated construction status or a model of a known stage. Only remove recorded trees where clearance is supported. |
| [heritage](../harness/visible_heritage.py) | Footprint digest, evidence, measured or inferred roof plans and volumes. The default local tangent plane can be replaced by a host survey grid. |
| [ruins](../harness/visible_ruins.py) | Condition, retained walls and documented roof damage. A vacant address alone cannot establish roof loss. |
| [paint](../harness/street_art.py) | Wall anchors, dimensions, artist, year, sources and an authorised vector drawing. A moved edge requires review. |
| [monuments](../harness/visible_monuments.py) | Reviewed window, geometry recipe, observed dimensions, estimated details and camera. |
| [power](../harness/visible_power.py) | Survey centre, dimensions, mapped stacks, towers or halls, source and terms. Set `industrialSource` for the credit label. |

Review `changes.json` for ownership, `evidence.json` for decisions and `audit.json` for changed leaves, models and cleared trees. The output invalidates the tile budget, facts index and baked parent references. Rebuild derived assets, credits and stories, then verify the release package. Publish only reviewed, referenced assets. Compare the edited block, the adjacent tile and the distant view in the game before accepting the change.

## Irregular filling stations

Before joining, a fleet of station models can use the host profile option `"outline_canopies": true`. Rebuild the fuel inventory so it retains simple mapped rings. When a combined building fills less than 60% of its rotated envelope, the canopy follows the polygon and pump islands must fit inside it. Review the long fascia, pumps, neighbouring buildings and the forecourt from the gameplay camera. Complex outlines with holes or multiple parts still need a separate review. Leave the option off to reproduce the earlier rectangular recipe.
