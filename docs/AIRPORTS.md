# Find the airports and say what is known

[Field guide](FIELDWORK.md) · [Municipal tools](MUNICIPAL.md) · [Research](RESEARCH.md) · [Rules](../harness/airports.py) · [Reader and command](../harness/airports_inventory.py)

A city may have no airport, one or several: an international airport, a small airfield, a heliport on a hospital roof, a military field. This guide covers the first step of the airport work (part 1 of [issue #50](https://github.com/shalenchanka/Tyaicoon/issues/50)). It finds every aerodrome in or near the area, writes one record for each and reports what the open map has and what it lacks. It draws nothing and needs no network.

## Try it locally

After [setup](../README.md#build-your-first-district) run these commands from the repository root. The bundled examples have no airport, so each writes an empty list and succeeds.

```sh
./city municipal airports harbor --output ../study/airports
./city municipal airports orchard --output ../study/airports
```

For a real city, point the command at a profile and a local extract, and add the [OurAirports](https://ourairports.com/data/) files if you have them.

```sh
./city municipal airports ../study/area.json --map ../study/region.osm.pbf --boundary ../study/city.geojson \
  --ourairports ../data/ourairports --ourairports-date 2026-12-20 --out ../study/airports.json
```

`./city survey PROFILE` writes the same inventory as `airports.json` beside the fuel, fountain and education catalogues. Put an `airports` block in the profile to name the OurAirports folder and change the limits. All keys are optional.

```json
{
  "airports": {
    "ourairports_dir": "../data/ourairports",
    "ourairports_date": "2026-12-20",
    "near_km": 10,
    "ourairports_radius_km": 30,
    "ourairports_types": ["large_airport", "medium_airport", "small_airport", "heliport"]
  }
}
```

Only the survey and this command read the block. A `build --tiles` reports that it did not read `airports`, which is expected.

The command is `./city municipal airports CITY`. `CITY` is a profile with an `inventory` file (a municipal study), or any profile with an `osm_file`. `--map` replaces the extract, `--boundary` replaces the bounding box with a municipal polygon, `--ourairports DIR` names the folder with `airports.csv` and `runways.csv`, `--out FILE` sets the output and `--output DIR` the parent folder (default `generated/ID/airports.json`). There is no download option. Fetch the OurAirports files yourself, keep them outside Git and record the download date.

## What it reads

| Source | What it gives | Terms |
| --- | --- | --- |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) `aeroway=*` and a few related tags | Aerodromes and heliports, runways with `ref`, geometry, `width`, `surface`, `lit`, taxiways, aprons, stands, gates, jet bridges, holding positions, navigation aids, towers, windsocks, hangars, terminals, fence, fuel | ODbL 1.0. Credit OpenStreetMap contributors and share derived databases alike. |
| [OurAirports](https://ourairports.com/data/) `airports.csv`, `runways.csv` | ICAO, IATA and local identifiers, names, types, elevations, runway end headings, displaced thresholds, end elevations, lighting flag | Public domain. The files change nightly, so record the download date. |

The reader takes an OSM XML or PBF extract. A PBF is filtered by tag inside osmium before any geometry is built, and ways whose first node is more than about 5 km outside the area are skipped. A whole-country PBF takes about 10 seconds. Tags read: `aeroway` (aerodrome, heliport, helipad, runway, taxiway, taxilane, apron, parking_position, gate, jet_bridge, holding_position, navigationaid, windsock, tower, terminal, hangar), `man_made=tower` with `tower:type=aircraft_control`, `building=hangar|terminal|control_tower`, `barrier=fence`, `landuse=military`, `military=airfield`, `aerodrome`, `aerodrome:type`, `icao`, `iata`, `ele`, `ref`, `width`, `surface`, `lit`, `name`, `name:en`, and, as a name for a nameless heliport, named places with `amenity=hospital|clinic|university|college`, `healthcare=hospital`, `building=hospital|hotel` or `tourism=hotel`, and for fuel `amenity=fuel`, `aeroway=fuel`, `fuel:jet_a1`, `fuel:avgas`, `fuel:100ll` and `content` of kerosene or avgas. No displaced-threshold tag is read from OSM. The values come from OurAirports. Closed OurAirports runways and airports of type `closed` or `balloonport` are ignored.

## Which airports are found

- Every `aeroway=aerodrome` or `heliport` object (node, way or relation) whose ground lies within `near_km` of the area (default 10 km). The ground is the mapped area or, for a point, a 1 km disc, plus the runways.
- Objects with the same ICAO code, or a point mapped inside the area of another, are one airport.
- Runways that no aerodrome object claims (within 3 km) form an airport of their own. A helipad outside every aerodrome and heliport is a heliport. Pads within 150 m belong to one heliport.
- An OurAirports airport within `ourairports_radius_km` of the area (default 30 km) that OSM does not have becomes a gateway without geometry (`"geometry": "ourairports_only"`). Without an area no gateway is added.
- The OSM airport and the OurAirports row are paired by ICAO code, then IATA code, then by position within 2 km (a heliport only pairs with a heliport). The pairing method is in the record.
- The key `id` is the ICAO code. With none, it is the OurAirports identifier, else `local-way-123`, taken from the first OSM object of the airport (by type, then by number, so `node/9` comes before `node/10`). A note says which. Adding unrelated features never changes it. The ICAO code is the OSM `icao` tag, else the four-letter `icao_code`, `gps_code` or `ident` of OurAirports.

Kind is one of `international_airport`, `regional_airport`, `airfield`, `heliport` and `military`. The first rule that applies decides:

1. `aeroway=heliport`, or a helipad alone: heliport.
2. `military=airfield`, an `aerodrome` or `aerodrome:type` of `military` (observed), or a position inside `landuse=military` (derived): military.
3. `aerodrome=international` or `regional` (observed), `airstrip`, `private`, `other` or `gliding` (airfield, observed).
4. The OurAirports type: large, medium, small and seaplane base become international, regional and airfield, and heliport stays heliport (derived).
5. A rule (estimated): an IATA code and a runway of 2,500 m or more is international, any IATA code is regional, the rest is an airfield.

## The record

`airports.json` has `"version": 1`, the usual survey header (`crs`, `osm_snapshot`, `sources`, `sha256`), `inputs.ourairports` (name, URL, licence, date and SHA-256 of each file, or null), `airports` and `report`. Keys are sorted and floats rounded, so two runs on the same input give the same bytes.

Every value is `{"value": …, "status": …, "source": …}`.

| Status | Meaning |
| --- | --- |
| `observed` | Stated by a source: an OSM tag, a CSV column, a mapped position. A unit conversion (feet to metres) keeps it. |
| `derived` | Computed from observed values: a heading from the runway geometry, a threshold from the end and its displacement, an area centre. |
| `estimated` | A rule or a default, never a source. The `source` field says which rule. |
| `missing` | Nothing is known. `value` is null. |

`source` is `osm:way/12` (with the tag or `geometry` where it matters), `ourairports:airports:IDENT`, `ourairports:runways:ID` or `rule: …`.

An airport record holds:

| Field | Content |
| --- | --- |
| `id` | The stable key. |
| `icao`, `iata`, `name`, `name_en` | Values with status. OSM wins; OurAirports fills a gap. A heliport with no name takes the name of the named place around it, else the nearest within 150 m (status `derived`, the source names the object). Otherwise the name stays missing. |
| `kind` | One of the five kinds, with the rule that chose it. |
| `reference_point` | `[lon, lat]`: the mapped node, else the centre of the area, else the centre of the runways, else the OurAirports point. |
| `elevation_m` | OSM `ele`, else OurAirports, else missing. |
| `geometry` | `osm` or `ourairports_only`. |
| `osm`, `ourairports` | The OSM objects and the OurAirports row (`ident`, `id`, `match`). |
| `runways` | One entry per runway. |
| `helipads` | Mapped pads: OSM id, position, `ref`. |
| `notes` | Plain sentences, such as a missing ICAO code. |

A runway holds `designators` (such as `01/19`), `osm` (way id or null), `geometry` (`osm` or `ourairports`), `length_m`, `width_m`, `surface`, `lit` and two `ends`, ordered by heading. Length is measured along the mapped way (derived). Width, surface and lighting come from the tag, then OurAirports, then a rule (estimated: width from the length, asphalt, lit from 1,200 m).

Each end holds:

| Field | Content |
| --- | --- |
| `designator` | From the way's `ref` (`01/19`, `09L/27R`), else from OurAirports, else estimated: the heading in tens of degrees, with L, C and R for two or three parallel runways. |
| `true_heading_deg` | Computed from the geometry (derived). Without geometry the OurAirports value, else the designator times ten (estimated). |
| `runway_end` | The end of the mapped path (observed). |
| `threshold` | The end moved inward along the heading by the displacement (derived). |
| `displaced_threshold_m` | OurAirports, else 0 (estimated). |
| `elevation_m` | OurAirports, else the airport elevation (estimated). |

Which end is which: the way has no direction that means anything, so the end at the start of the path takes the designator of the `ref` whose number is nearer to the path heading, and the other end takes the other. A `ref` whose numbers do not differ by 18, or whose nearer number is more than 30 degrees from the heading, adds a note to the runway. Headings are true, so a designator can differ from the heading by the magnetic declination.

### Merging with OurAirports

OSM geometry wins for positions. OurAirports fills identifiers, elevations, displaced thresholds and any runway attribute OSM lacks. A runway is paired by its designators, else by both ends within 400 m. The value OSM gave stays, and the report records the disagreement:

| Field | Reported when |
| --- | --- |
| `heading` | the computed true heading differs from `le_heading_degT` or `he_heading_degT` by more than 3 degrees |
| `length` | the mapped length differs from `length_ft` by more than 5% |
| `elevation` | OSM `ele` differs from OurAirports by more than 10 m |
| `surface` | both give a surface and the families differ |
| `reference_point` | the points are more than 2 km apart |
| `iata` | the codes differ |
| `runway` | OurAirports lists an open runway that OSM does not have |

## The coverage report

`report.summary` counts airports, mapped airports, gateways, kinds, airports outside the area and disagreements. `report.parameters` lists the limits in use. `report.airports` has one entry per airport: `coverage`, `missing` and `disagreements`.

In the runway detail, `with_ref`, `with_width`, `with_surface` and `with_lit` count values taken from OSM tags. A value that OurAirports filled in is observed in the record but does not count there: the report says what the map has.

Each coverage item has `count`, `status` (`observed` or `missing`), `detail` and `fallback`. A missing item names the rule a later part uses, and marks it `estimated`. A fixed-wing airport reports these items; a heliport reports `helipads` and the common ones.

| Item | Counted from | Fallback when missing |
| --- | --- | --- |
| `runways` | mapped runway ways (detail: with `ref`, `width`, `surface`, `lit`) | no pavement; OurAirports ends only |
| `stands` | `aeroway=parking_position`, with and without `ref` | derived along the terminal and on the apron from the catalogue stand sizes (part 5) |
| `gates`, `jet_bridges` | `aeroway=gate`, `aeroway=jet_bridge` | numbered along the terminal; stairs at every stand (part 5) |
| `holding_positions` | `aeroway=holding_position` | bars at the Annex 14 distance where a taxiway meets a runway |
| `taxiways`, `taxiway_names` | taxiway and taxilane ways; those with `ref` | pavement not drawn; no designator painted |
| `navaid_papi`, `als`, `rwe`, `rwc`, `rwt`, `tdz`, `txe`, `txc`, `vasi` | `aeroway=navigationaid` by `navigationaid` value (a `;` list counts each) | PAPI on the left at 3.00 degrees, approach lights by runway length, edge, centre, threshold and touchdown lights from spacing rules (part 3); VASI is replaced by PAPI |
| `tower`, `windsocks` | towers; `aeroway=windsock` | a standard tower beside the apron; one windsock per runway |
| `hangars`, `terminals` | `aeroway` or `building` of that kind | nothing drawn; buildings keep their type |
| `perimeter_fence` | `barrier=fence` within 150 m of the airport (detail: mapped length, whether a closed ring surrounds it) | none |
| `fuel` | fuel tags listed above | a synthetic fuel farm (part 5) |
| `helipads` | `aeroway=helipad` | one pad at the reference point |

Objects attach to the nearest airport whose ground lies within 100 m of them, 150 m for fences and 1.5 km for navigation aids. An airfield with no mapped object other than its runway therefore reports nearly everything as missing, and that is the useful answer.

## Check a result

1. Compare the count of airports with a flight map or the operator's list. A missing airport is a gap in the extract or in the area, a surplus one is often a duplicate. Read `notes` for local ids.
2. Read `report.disagreements` before using any runway number. Decide which source is right from the operator or the national AIP and fix OSM or record the choice in the study.
3. Read each `missing` list and treat the fallback as an estimate in every later report.
4. Run it again and compare the bytes. Run it on an area with no airport and check that the list is empty.

## What is not built yet

This is part 1. The remaining parts of the issue are not here:

- Part 2: runway paint, objects such as the tower and windsock, the flatness check.
- Part 3: runway and taxiway lights, approach lights, the PAPI.
- Part 4: aircraft and liveries.
- Part 5: stands, turnarounds and ground equipment.
- Part 6: the schedule and the flights, taxi routes and clearance checks.
- Part 7: the `airports` block in the scene manifest, the city card and the registry.
- Part 8: live aircraft.

The X-Plane Scenery Gateway is not read, pending permission. The inventory does not enter the scene or the cache of any build stage, so a build with or without it gives the same scene hash.
