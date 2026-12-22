# Who is waiting for whom

Cars in the lane simulation can stop in a ring: each waits for another, so none moves, and queues grow behind them. This page is about finding such rings.

```sh
node game/scripts/check-traffic-waits.mjs SCENE_DIRECTORY LON,LAT --from 08:00 --minutes 16 --transit off
```

The command runs the car bubble around a point as the traffic worker does and prints JSON:

- `cars`, `standing`: cars at the end, and those that have not moved 2 m for 90 s;
- `entered`: moves from one lane to the next over the run, a measure of throughput;
- `reasons`: why the long-standing cars stand;
- `rings`: groups that waited for one another for 30 s or more, with their place, lanes and reasons. `atEnd` marks one that was still there at the end.

The reasons:

| `why` | The car waits because |
|---|---|
| `body` | its next step would overlap a car on another lane (`privateAdvance`) |
| `admission` | the junction did not let it in; `rule` says which check refused |
| `room` | its exit is full |
| `leader` | of the car ahead, on its lane or the next |
| `transit` | of a bus or tram |
| `light` | of a red light, a pedestrian or a stop sign |

A car that queues behind a ring is not part of it, so a street full of standing cars usually comes down to a few pairs. `for` names the vehicles a car waits for, as far as the check that stopped it knows them.

The recorder (`explainWaits` in `traffic-drivers.js`, `traffic-waits.js`) is off in the game. `game/tests/junction-waits.test.js` has fictional junctions.
