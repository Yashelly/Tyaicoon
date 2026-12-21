# Synthetic weather reports

Reports in the shape of `game/src/weather-report.js` (docs/WEATHER.md), with made-up values for fictional stations,
used by `game/tests/weather-report.test.js`.

| File | Content | Expected |
|---|---|---|
| `synop.json` | every field from one station, 18 UTC on 2026-01-20, snow from its 06 UTC report | all fields kept; snow expires 24 hours after 06 UTC, the rest 3 hours after 18 UTC |
| `broken.json` | a temperature as text, an unknown conditions word, a cloud cover in percent, snow without a time, a source without a provider | those fields dropped; a dry precipitation loses its type, calm wind its direction |
