# Who is waiting for whom

Cars in the lane simulation can stop in a ring: each waits for another, so none moves, and queues grow behind them. This page is about finding such rings.

```sh
node game/scripts/check-traffic-waits.mjs SCENE_DIRECTORY LON,LAT --from 08:00 --minutes 16 --transit off
```

The command runs the car bubble around a point as the traffic worker does and prints JSON:

- `cars`, `standing`: cars at the end, and those that have not moved 2 m for 90 s;
- `entered`: moves from one lane to the next over the run, a measure of throughput;
- `overlapSeconds`: how long pairs of cars overlapped by more than 0.1 m;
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

## What keeps cars from blocking one another

In the car bubble:

- **Where a car waits.** At a junction without a mapped stop line its front stays clear of the turns of the others (`clearOfMovements`). This is static geometry, worked out once per lane when a car first needs it.
- **When it may go.** It is let in only if its way through does not touch the way of a car already committed to the junction, or a car standing there. This looks at the junction in front of the car and no further. A committed car keeps its way claimed for 20 s of waiting, then only the ground it stands on.
- **Narrow streets.** On a two-way street mapped narrower than two cars, each keeps 1 m from the middle.

A few places still lock over a longer time, mostly where several short links meet.
