# Aircraft on a practice apron

[Airport inventory](AIRPORTS.md) · [Dimensions and evidence](AIRFRAME-SOURCES.md) · [Paint files](LIVERIES.md) · [Browser engine](../game/README.md)

Open [the gallery](http://127.0.0.1:8287/aircraft.html) after starting a local build from the repository root.

```sh
npm --prefix game run build
python3 -m http.server 8287 --bind 127.0.0.1 --directory game/dist
```

The gallery needs no district, airline service, map or schedule. It is also available at `/aircraft.html` on a packaged engine. The normal game entry does not import it. Drag to orbit and scroll to zoom. Pick **Full apron** to see a column per airframe and a row per paint scheme, including neutral. This view uses mid detail for every combination, even at night. Select an individual view to compare the three levels. Pairings are illustrative. Tyaicoon has no airline affiliation. Names and marks belong to their owners.

Use `?type=B738&airline=RYR&photo=front&time=22:00&landing=true` to face a 737 with landing lights. Gallery photo presets are `side`, `quarter`, `front`, `above`, `fin` (left), `reverse` (right) and `all`. Light presets are 13:30, 18:30 and 22:00. Add `shots=1` for a fixed phase without controls, or `profile=low` or `profile=minimal` for the phone pixel ratio caps. These named photo presets apply only to the gallery. The map retains its geographic camera format.

## Add a flight to a Three.js scene

```js
import {createAircraftLayer, lookupAircraft} from './aircraft.js';

const fleet = createAircraftLayer({capacity: 40});
scene.add(fleet.group);
const {createAircraft} = fleet;
const plane = createAircraft('BCS3', 'BTI');
if (plane) {
  plane.setPose([20, 1, -30], Math.PI / 2, 0, 0);
  plane.setGear(true);
  plane.setLights({navigation: true, beacon: true, strobe: true, landing: false, logo: true});
  plane.setLevel('mid');
}
fleet.setNight(false);
fleet.setTime(48600.18);
console.log(lookupAircraft('A20N', 'ZZZ').airframe.type); // A320S
// When the flight leaves, call plane?.dispose(). On scene teardown call fleet.dispose().
```

The caller selects the visible flights and their levels. Request the closest flights first. The default pool admits 40 handles, then returns null until a handle is released. Only the full catalogue opts into a larger pool. There is no automatic traffic or per-frame aircraft traversal. A new handle starts at the origin facing west, with gear extended and lights off. Position is an XYZ object or array in metres, at ground level under the middle of the fuselage when parked. East is +X, up +Y and north −Z. Heading is clockwise from north, pitch positive nose up and roll positive right wing down. Angles are radians. Set pose explicitly on placement. Changing levels preserves pose, paint, gear and lights.

Pass absolute seconds to `setTime` once per rendered frame. The GPU repeats a 120 ms red beacon and a pair of 55 ms white strobes starting 160 ms apart each second. Navigation controls the red port, green starboard and white tail lights together. Each `setLights` replaces the whole state. Booleans switch all lights together. Landing lights are luminous points. The `logo` flag lights the painted fin with a soft white wash. The gallery enables it at dusk and night. Toggle **Fin light** or use `logo=false` to compare. The main body shader computes the falloff on both fin faces, so there is no extra light object or draw. This is an Estimated approximation of [stabilizer-mounted lighting](https://www.rtx.com/collinsaerospace/what-we-do/industries/business-aviation/exteriors/lighting/logo-and-branding-lights). The individual fittings and switching rules for each operator are unverified. The timings, intensities and positions are Estimated. The gallery freezes at 80 ms for stills. Far aircraft show only lights when `setNight(true)` is active.

The [registry](../game/src/aircraft.js) accepts case-insensitive ICAO codes. It tries an exact type, then family substitutes such as A20N → A320S, B737 → B738, E295 → E195 and CRJ7 → CRJ9, then A320. Unknown airlines receive neutral paint. The S variants distinguish sharklets from tip fences without changing the ICAO code in source records. One shared [generator](../game/src/aircraft-geometry.js) lofts the hull and builds tapered surfaces, nacelles, propellers, rotor and gear from the [table](../game/src/airframes.js). Section shapes, wing breaks, cockpit glazing and detailed fittings are Estimated. The apron, camera, sample positions and lighting environment are Synthetic.

## Geometry and draw budget

| Level | Hard maximum triangles per body | Largest measured | Features |
| --- | ---: | ---: | --- |
| Near | 3,400 | 2,452 | Full sections, glazing, doors, windows, gear, engine detail, winglets |
| Mid | 480 | 354 | Simplified hull, wings, engines and tips, lower resolution paint, no gear |
| Far | 56 | 38 | Hull, wings or rotor, tail, broad paint colours |

Geometry and a generated paint atlas are shared by all instances of one type and level. Each active scheme gets one atlas row regardless of the number of aircraft using it. Rows are compacted when a scheme leaves. No bitmap is supplied. The near row is at most 1536 × 256 RGBA pixels, the mid row 576 × 96 and the far row 288 × 48. Atlas height is capped at 4096 pixels. Gear is a vertex flag, paint a row index. A single additional point draw carries up to nine lights per aircraft across all batches. A shadow pass is optional and separate. The gallery updates a shadow map only for individual views.

## Repeat the review

With the server running, use Chrome and the locked Playwright dependency.

```sh
node game/scripts/aircraft-check.mjs http://127.0.0.1:8287 output/playwright/aircraft
```

The script rejects scene requests, external services and browser errors. Inspect the 72 individual near views side-on and three-quarter, in daylight and at night. Compare the rounded A320 nose and small fences, the flatter 737-800 intake and dorsal fillet, and the slim E195 body and swept tips. Check both prop installations, rear-mounted jets, T-tails and the R44 rotor clearance. The script checks that the fin wash brightens the expected region at near and mid levels and captures both sides of each tail, the two full aprons, dusk, landing, overhead, distant lights and the controls. It compares pixels across beacon and double-flash phases and after a one-second seek.

### Measured on 20 December 2026

Headless Chrome on Apple M4 Pro with ANGLE Metal, 390 × 844 CSS pixels at device scale 3. Low rendered 585 × 1266 and minimal 390 × 844. For each case the script warmed up 25 frames and sampled 120 animation frame intervals. The empty apron uses one draw. Forty A320S in ten paints with lights on add two draws at each level, one body batch and 360 light points. The benchmark uses a fixed overhead camera, daylight and no shadow pass.

| Profile | View | Total calls | Total triangles | Frame median / p95 (ms) | CPU render median / p95 (ms) |
| --- | --- | ---: | ---: | ---: | ---: |
| low | Empty | 1 | 2 | 16.7 / 16.7 | 0.1 / 0.2 |
| low | Near | 3 | 84,482 | 16.7 / 16.8 | 0.1 / 0.2 |
| low | Mid | 3 | 13,362 | 16.7 / 16.8 | 0.1 / 0.1 |
| low | Far | 3 | 1,522 | 16.7 / 16.7 | 0.1 / 0.2 |
| minimal | Empty | 1 | 2 | 16.7 / 16.8 | 0.1 / 0.2 |
| minimal | Near | 3 | 84,482 | 16.7 / 16.7 | 0.1 / 0.2 |
| minimal | Mid | 3 | 13,362 | 16.7 / 16.8 | 0.1 / 0.2 |
| minimal | Far | 3 | 1,522 | 16.7 / 16.7 | 0.1 / 0.2 |

The intervals include display pacing. CPU render measures submission time. No GPU timer, physical phone, mixed-airport frame budget, expert recognition test or live flight integration was verified. Propellers and rotors are parked. A scheduler and distance policy belong to the flight driver.
