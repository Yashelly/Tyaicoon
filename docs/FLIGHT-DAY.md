# Replay a service day

This optional viewer layer joins a private or fictional schedule to one airfield in a scene. All times are local wall time. Every path is a function of the selected second. The layer needs no map, weather or flight service. Without both `flight_day` and `airfield_network` the viewer skips the import, including all models and liveries.

## Try a fictional day

```sh
npm --prefix game ci
npm --prefix game run build:flights
python3 -m http.server 8294 --bind 127.0.0.1 --directory game/output/flight-site
```

Open [the practice runway](http://127.0.0.1:8294/flight-day.html). Press Play, drag the clock, orbit or click an aircraft. The approach, lights, touchdown, take-off, apron and cockpit cameras seek the same offline plan. Night changes the light while keeping the service time. For reproducible captures run this in another shell.

```sh
node game/scripts/flight-check.mjs http://127.0.0.1:8294 ../study/flight-check
```

The check uses local Chrome. It tests picking, compares landing lights with the same view switched off, checks four PAPI colours from the cockpit pixels and measures the main-pass draw difference with and without the layer. The practice pavement, terminal, stands, taxi routes and reference schedule are fictional. All carrier and type pairings in the scene are illustrative.

## Add a schedule to a built city

Build and package a district as usual. Run the command on the source scene with a separate output in a staging copy of the package. Keep the surrounding files in place. Never overwrite the original input. Use a matching network from the same scene frame. Skip the output flags for a dry check.

```sh
node game/scripts/flight-day.mjs ../study/airport/scene.json ../study/flights.json \
  --options ../study/options.json --out ../study/stage/generated/airport/scene.json \
  --report ../study/day-report.json
```

For a local format check with no real airport, run the following command after building Harbor. It does not change the example.

```sh
node game/scripts/flight-day.mjs generated/harbor-tiles/scene.json game/tests/fixtures/flights.json \
  --network game/tests/fixtures/flight-network.json
```

The command validates every covered date. An impossible interval, a changed hourly count in either direction, a double booking or a broken pairing fails the check. The separate report records assignment indices, original and planned seconds, shifts, runway choice, estimated models, missing stands and assumptions. The scene carries a `flight_day` reference with version, filename, byte count and SHA-256. Keep the adjacent `flight-day-<hash>.json` file with the scene when staging. It contains the schedule and options. The flight module requests it separately after the clock starts. Legacy embedded schedules still work. A failed request disables only this layer. Rebuild from the original district manifest when changing a timetable. Adding an external network marks the reference with `addedNetwork`, keeping the facts fingerprint bound to all original district fields. The viewer reconstructs the plan when an unpinned service date changes. The schedule and the airport clock must use the same local time zone. Full-day tables loop as a scenario. For a weekday table the city date selects the weekday. Use `options.date` to replay an explicit date. For a dated range the selected date must have coverage to show traffic.

## Version 1

Use the [example timetable](../game/tests/fixtures/flights.json) and [example airfield](../game/tests/fixtures/flight-network.json). Both a dated table and the [typical week](https://github.com/shalenchanka/Tyaicoon/pull/69) use this interface.

- `version: 1`, `airport` (ICAO), `timeZone`, `position` (longitude, latitude in WGS84), optional `season`, and `flights`. A single date uses `date` as YYYY-MM-DD. A range uses `days` and a date on each row. A weekly table uses integer `weekday` on each row, Monday 0 through Sunday 6, with optional `from` and `to` for the source period.
- A movement carries `minute` (0–1439), `direction` (arrival or departure), `airline` (ICAO), `flight_number`, `other_airport` (ICAO), `other_position` (longitude, latitude), `type`, `status` and optionally `gate`, `stand` or `standPreference` (contact or remote). Unknown values may be null. The weekly adapter also reads `origin` and `destination`. A public board label `airline_name` is separate from the operating code. Neither a flight number nor a carrier name proves the operator.
- Preserve evidence per field with `Observed`, `Derived`, `Estimated`, `Synthetic` or `missing`. A row override takes precedence over `fields[key].status`. Supply `source` or `sources` with HTTPS URL, date, licence (`license`) and attribution. Synthetic input declares `status: "Synthetic"`. Check reuse permission before inclusion in any public package. No collection or publication is authorised by a successful import. Keep real inputs and derived scenes private unless their terms allow distribution. Do not supply registrations, hex codes, private callsigns, API keys or personal information.
- Options may supply `position`, `airports` (ICAO to coordinates), `brands` (board label to a visual carrier code), `fleets` (carrier code to type list), `remoteAirlines` and `runway` (designator). Brand substitutions and fleet choices are estimates. Absent type evidence and a matching fleet, the visual fallback is an A320. Unknown liveries use neutral paint. A missing bearing leaves the airborne leg straight.

## How the planner treats gaps

Choose one direction per day by deterministic weighted draw from `runway_shares_monthly`. Prefer the exact month, then the same month of other years. An explicit designator overrides it. With no evidence select the first ordered end and report the assumption. Wind and observed clearance are unavailable. The timetable minute anchors touchdown or the start of take-off roll in the game. It does not establish an observed runway time. The default `intervalSeconds` is 90. A bounded fit spreads simultaneous movements around their scheduled seconds while preserving each hour. Flights at the same time are ordered by service number and then by a stable set of source fields. The interval also applies at the 10 km final gate, using the estimated approach and touchdown speeds. A gap before midnight separates runway events across the day boundary. Each day is planned independently. Cross-midnight gate spacing is unverified.

Pair the same known carrier and size class within a day with at least `minimumTurnSeconds` (1200 by default). Reserve the whole runway-to-runway interval at a compatible stand. Unpaired movements use up to `unpairedSeconds` (900 by default), bounded by the local day. Stand preference yields to size, connectivity and availability. A movement marked `unassigned_service` contributes to hourly flow and cannot establish a turnaround. When models differ, the arrival silhouette stays with the turn and both recorded types remain available. Ground time that cannot fit the reservation splits the pair. A missing stand or route gives the aircraft a short synthetic hold. For arrivals without a route, the quarter turn beyond the exit is illustrative and may cross unmapped ground. It is not a surveyed parking position. The viewer records each unavailable leg in `issues` and `dropped` and continues with valid flights. The build remains strict. With `--report` it records rejected source indices and reasons before failing for lost movements. No tail identity or real overnight rotation is inferred.

The [path model](../game/src/flight-path.js) uses estimated metres per second and synthetic curves for fixed-wing traffic. It uses a 3° final from 10 km before the threshold, a flare, a touchdown target normally 300 m down the runway, a slowing roll, a line-up, type-dependent rotation, climb and turn toward the other airport. Airframe aliases are shared with the speed table. Rotorcraft require separate paths and are excluded. Gear extends over the first kilometre of final and retracts three to six seconds after lift-off. Rotation pivots about the main wheels, limited by the actual model geometry. Initial climb speed is held until 900 m above the field. Turns and descent are game animation. They provide no aviation procedure or terrain clearance. The card identifies modelled fields. The light wash estimates two fixed-wing landing beams over a local runway plane and a shorter taxi beam. No photometric or manufacturer-specific lighting data was used.

## Network handoff

The [airfield network contract](https://github.com/shalenchanka/Tyaicoon/blob/airfield/network/docs/SCENES.md#airfield-network) supplies version 1 city metres (east X, south Z), true headings clockwise from north, stands, hold and exit nodes. The flight entry receives the original block and the viewer frame. It subtracts `frame.center` from nodes, interior edge points, runway coordinates and stand stops once before constructing the router. A mismatched origin is rejected. Legacy fixtures without an origin use world coordinates. Near the pavement the layer blends into the same local elevation as the airfield lights.

The lazy entry resolves `createAirfieldNetwork` from the sibling module for eight-column edges. No streaming property is required. The first usable exit with enough distance for estimated braking at 2.5 m/s² wins. Normal exits target 8 m/s and rapid exits up to 25 m/s. Packed centre lines retain their shape. The first route chord supplies the lead-off tangent. The taxi speed profile slows at corners, stops at the hold for six seconds and keeps the nose wheel at the stand stop. Without the router the fallback uses a synthetic bend. The line-up point, overflow side and stand span limits remain estimates until the network supplies them. Surface conflicts, vehicles, ground obstacle checks and live traffic belong to separate layers.

## Cost and limits

A minute index bounds the search before exact pose evaluation. The 40 closest visible aircraft share one mixed body draw, one light draw and a bounded paint atlas. The flight renderer reuses poses, arrays and GPU buffers on stable frames. Before playback, the layer prepares geometry for the active service types and one shared atlas. Visible-set and detail changes update slots and compact indices in the same mesh. Day changes can add new templates and paint rows. The aircraft shaders clamp distant depth without extending the city camera. The distant depth clamp cannot resolve depth between two aircraft beyond the city far plane. The desktop and phone profiles limit detailed bodies separately. Distant lamps remain visible at night. Startup indexing, the separate timetable and the optional report grow with the number of scheduled services. A physical phone and a full real airport still need separate profiling.
