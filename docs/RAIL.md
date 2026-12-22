# Rail station profiles

A city or area profile may set `rail_station_file` to a JSON file relative to
the profile. The normal build validates the file and embeds it as
`rail_station` in the version 1 scene and tiled manifest. Without the setting,
the scene has no rail station. A change to the file invalidates the build stage
that reads it. The scene works offline.

See [the fictional harbor example](../examples/harbor/rail-station.json).
The profile contains `version` 1, `id`, `name`, `source`, `sourceUrl`,
and an ISO `date` for the timetable. Record the source terms and the evidence
for estimated fields alongside the city profile.

`track` is an ordered list of WGS84 longitude and latitude pairs. Its order
defines direction 1. `stop` is a longitude and latitude pair on the track.
`side` is 1 or -1 relative to the directed track. Platform dimensions are in
metres. `color` is a six-digit hex color and `crowd` is the representative
number of people.

Each call has a string `number` and `destination`, local `arrival` and
`departure` in HH:MM:SS, a `direction` of 1 or -1, and boolean
`estimatedArrival` and `estimatedDeparture`. Allow at least 60 seconds of
dwell and avoid overlapping calls on the track. Preserve source times and mark
estimates explicitly. A joined tiled manifest uses `rail_stations` when it contains multiple distinct
profiles. Conflicting profiles with the same ID are rejected.

## Build and watch

Set `station_rail` to true to include the mapped rails in the area. Inspect the
railway way and platform separately from nearby bus stops. The timetable
provides movement along the reviewed centreline. It does not create track
geometry. Keep the stop within 3 m of that line with at least 44 m of track
on either side. Use a straight section through the doors. Allow 130 seconds
between one departure and the next arrival, including across midnight.
The scene can show one train at a time per station.

Run `./city build harbor --tiles`, then `./city preview harbor-tiles`. Look
near Alder Harbor and open the train board. Choose **Watch** on 951.
The local clock changes to 21 June 2026 just before the train arrives.
Check that the train slows to a stop, doors face the yellow edge, travellers
leave before others board and doors close before the train moves. Try
**Follow train** while it is visible. Moving the camera ends tracking.
Scrub outside the call and change the date to check for stray actors.
Build Orchard as a control with no station.

## Local choices

- Set `kind` to `origin` for boarding, `terminal` for alighting or `through`
  for both (default). Give terminal calls an `origin` for the board.
  Reserve estimated times for positioning when an endpoint has only one
  published time. Verify passenger timing against dwell for each layout.
- Set `crowd` from 0 to 36. People, luggage, exact stops, door cycles and
  motion are simulations. Describe uncertainty in `evidence` on the board.
- Omit `consist` for the two-car regional model. Use
  `{"style":"dmu","cars":1}` for the single 26.4 × 3 × 4.2 m railcar.
  Its optional dimensions are `length_m`, `width_m` and `height_m`. Keep
  the default length for the fixed passenger targets at ±6.5 m. Color
  overrides are `body`, `accent`, `roof`, `lower`, `door` and `windows`.
- Use `building` for the clickable station feature ID and `cameraOffset`
  for a local [x, height, z] view in metres. Check both travel directions,
  near and far, in desktop and phone layouts.

The nearest station owns the active objects. Other platforms have no active
crowd. Profiles and their calls remain in the base manifest, so measure
download size and selection cost as the city grows. The service ends at
the reviewed track boundary. Joining districts does not invent a connection.

The approach and departure model adapts [Zahhar's station motion](https://github.com/zahhar/Tyaicoon/blob/schaffhausen/game/src/station-trains.js)
under GPL-3.0-or-later. The [train body](https://github.com/zahhar/Tyaicoon/blob/schaffhausen/game/src/train-body.js)
informed the consist fields. Acceleration of 0.45 m/s², braking of 0.55 m/s²
and a 16 m/s cap are illustrative.
