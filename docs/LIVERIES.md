# Aircraft liveries

Each `game/liveries/CODE.json` describes one airline using colours and simple shapes. Use its three-letter ICAO designator as CODE. Delete one file to withdraw that airline. `DEFAULT.json` supplies the neutral scheme. A built-in neutral scheme also covers a missing or invalid default. The game draws its own geometry and paint. Photographs, logo artwork, fonts and source documents remain with their respective owners. The references are for visual review only.

## Editing a scheme

Use six-digit sRGB colours (`#rrggbb`). The table lists the required fields.

| Field | Meaning |
| --- | --- |
| `code`, `name` | ICAO code matching the filename, and display name |
| `status`, `date` | Observed, Derived, Estimated or Synthetic and the ISO date of review |
| `reference` | Public HTTPS reference for Observed schemes |
| `base`, `belly`, `tail` | Main fuselage, lower fuselage and vertical tail colours |
| `tailShape` | `solid`, `sweep`, `band` or `split` |
| `accent`, `engine`, `winglet` | Detail, nacelle and winglet colours |

Optional `cheatline` has `color`, `y` and `width`. Optional `title` has `text`, `color`, `weight`, `x`, `y` and `size`. Text uses ordinary type. X is a fraction of length from the nose. Y is a fraction of diameter from the top. Width and size are fractions of diameter. Optional `aft` has `color`, `from` (fraction of length from the nose) and `slant` (change in length fraction at the bottom). Optional `aft.band` is the width of an accent stripe along the leading edge, as a fraction of length. Optional `nose` has `color`, `to` (length fraction from the nose) and `slant` (change at the bottom). Optional `overrides` maps ICAO aircraft type designators to partial paint objects. Overrides replace whole fields, including nested objects.

The parser skips malformed files with a warning and checks the filename, fields, colours, dates and optional values. A missing airline uses the default. Vite loads raw strings so one malformed JSON file cannot break the bundle. Run the coverage command against a list of ICAO codes or a JSON file.

```sh
node game/scripts/missing-liveries.mjs BTI RYR WZZ XYZ
node game/scripts/missing-liveries.mjs --file timetable.json
node --test game/tests/liveries.test.js
```

The file form accepts an array of codes or objects with `airline` or `code`, or an object containing an `airlines` or `flights` array. The command prints distinct missing codes, one per line.

## Evidence and limits

The initial nine carriers were selected on 20 December 2026 from a public [airport timetable](https://vilnius-airport.lt/en/flights/flight-schedule/) and its [summer 2026 route map](https://www.govilnius.lt/api/files/69ce2dbbb2598dee70fc95af/Krypciu%20Zemelapis_2026_Summer_VNO_EN.pdf). Seasonal service does not establish a flight on any given day. The catalogue contains no routes, airport settings or timetable records.

Each airline file links its public visual reference. The date records when the reference was reviewed. Observed describes the broad standard colour scheme. Hex values, shape presets and text placement are visual estimates. Special liveries, individual aircraft variation, exact paint boundaries and emblems are omitted. Norwegian's portrait and Finnair's tail symbol are omitted. The neutral scheme is synthetic.
