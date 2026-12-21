# Live weather

The [calendar](../game/README.md#seasons) gives each day its typical snow. A city can also show the snow that is really on the ground today. The browser asks a small JSON feed for a reading, and the reading replaces the calendar's snow while it is valid. A city without a feed, a stale or missing reading and an unreachable feed all leave the calendar in place. Only snow on the ground is read for now: snow falling, rain and fog are not.

## Snow on the ground from SYNOP reports

Synoptic weather stations report lying snow in section 3 (`333`) of their SYNOP messages. Most European stations do so in the 06 UTC report, some also at other main hours:

- `4E'sss`: E' is the state of the snow cover (code table 0975), sss its depth in centimetres (code table 3889). 997 is less than 0.5 cm, 998 a cover that is not continuous and 999 a depth that could not be measured.
- `3Ejjj` with a digit E: the state of ground without snow or measurable ice (code table 0901). This is an explicit zero.

The code tables are in the WMO Manual on Codes (WMO-No. 306), Volume I.1, FM 12 SYNOP.

A report with neither group says nothing about snow. It does not count as a zero.

Deutscher Wetterdienst republishes the SYNOP bulletins it receives over the WMO Global Telecommunication System as plain text on its [open data server](https://opendata.dwd.de/weather/weather_reports/synoptic/international/). There's a `gda01-synop-YYYYMMDDHHMM.txt` file every few minutes, covering about the last day. No registration is needed. DWD's [legal notice](https://www.dwd.de/EN/service/legal_notice/legal_notice_node.html) allows re-use of its open data under CC BY 4.0 with the source acknowledged. SYNOP reports are also core data that WMO members exchange without charge or conditions. The same directory also has the reports as BUFR. The text is simpler to read on the edge and carries the same groups.

[`deploy/live-snow.js`](../deploy/live-snow.js) reads these files on the edge. Install it like the [live vehicle feed](LIVE_TRANSIT.md#enable-it): as a Worker (`wrangler deploy deploy/live-snow.js --name CITY-snow`), or as a Pages Function that imports it. It needs no settings. The viewer sends the city's stations and window: `GET /api/snow?stations=12195,12295&hours=24`.

1. The adapter lists the directory. Newest first, it reads the files received within the window in the hour after each main synoptic hour (`TERMS`, default 0, 6, 12 and 18 UTC, from ten minutes before the hour to `SLOT` = 60 minutes after it).
2. For each station, the newest report about snow within the window counts. A correction (`CCx`, `RRx`) received later replaces the report it corrects.
3. The stations are tried in the given order. The first with such a report gives the reading. A fresh explicit zero is a reading too: it clears the snow and the search ends there. A station whose reports are missing, older than the window or silent about snow is passed over.
4. Reading stops once the first station's newest report is known, or after `MAX_FILES` files (default 40, below the 50 requests a free Cloudflare Worker may make; `complete: false` says so). The answer is cached for `CACHE` seconds (default 1800). Each bulletin file is cached by Cloudflare for a day, because it never changes.

An answer, with illustrative values:

```json
{"version": 1, "time": 1768921200, "hours": 24,
 "source": "https://opendata.dwd.de/weather/weather_reports/synoptic/international/",
 "attribution": "Snow cover: Deutscher Wetterdienst (DWD), SYNOP reports, CC BY 4.0",
 "stations": [{"station": "12195", "status": "missing"}, {"station": "12295", "status": "snow", "time": 1768888800}],
 "reading": {"station": "12295", "time": 1768888800, "depth": 24, "cover": 1, "state": "snow", "group": "47024",
   "source": "https://opendata.dwd.de/…/gda01-synop-202601200609.txt",
   "attribution": "Snow cover: Deutscher Wetterdienst (DWD), SYNOP reports, CC BY 4.0"},
 "files": 3, "complete": true}
```

| Field | Meaning |
|---|---|
| `reading` | `null` when no station has a valid reading: the viewer keeps the calendar |
| `reading.station`, `.time` | the WMO station that gave it and the observation time (Unix seconds) |
| `reading.cover` | the share of the ground covered, 0–1; the viewer's snow amount |
| `reading.depth` | centimetres; 0 for an explicit zero or less than 0.5 cm, `null` where only the cover is known |
| `reading.state` | `snow` or `clear` (explicit zero) |
| `reading.group`, `.source`, `.attribution` | the SYNOP group read, the file it came from and the licence line |
| `stations[].status` | `snow`, `clear`, `silent` (reports, none about snow), `stale` (only reports older than the window) or `missing` |

The cover comes from E': a quarter for less than half the ground (1 and 5), three quarters for at least half (2 and 6) and all of it for 3, 4 and 7–9. Where E' is missing or 0, the depth decides: 1 cm or more covers all of it, a cover that is not continuous half and less than 0.5 cm a quarter.

Settings, all optional: `FEED` (another directory in the same text format), `ATTRIBUTION`, `CACHE`, `ORIGINS`, `STATIONS` and `HOURS` (used when a request names none), `TERMS`, `SLOT` and `MAX_FILES`. A city with another source of snow observations writes the same JSON.

## Enable it

Pick stations near the city with the SYNOP station list ([WMO OSCAR/Surface](https://oscar.wmo.int/surface/)), then check that they appear in the feed and report the snow groups. A national service may send a station's report late, or not at all on some days, so list a second station. For example, a city in north-eastern Poland might list Suwałki (12195), then Białystok (12295). Add the feed to the area or city profile:

```json
"experience": {
  "weather": {"snow": {"url": "/api/snow", "stations": ["12195", "12295"], "hours": 24, "interval": 1800,
    "attribution": "Snow cover: Deutscher Wetterdienst (DWD), SYNOP reports, CC BY 4.0",
    "source": "https://opendata.dwd.de/weather/weather_reports/synoptic/international/"}}
}
```

`url` may be relative to the site. `stations` lists one to eight WMO numbers, in the order they are tried. `hours` is how long a reading stays valid after its observation, 24 by default. It also bounds the reports searched. `interval` is the polling period in seconds: 1800 by default, at least 300. `attribution` and `source` go into the credits. Rebuild. The build fetches nothing.

## What the viewer does

[`snow-report.js`](../game/src/snow-report.js) asks the feed on opening and then every `interval`. It sets the reading's cover with `setWeather` from [weather.js](../game/src/weather.js), so the roofs, ground, trees and ice follow it as they follow the calendar. `weatherReport()` returns the reading in place (station, time, depth, source and attribution), or `null` while the calendar shows.

- The reading holds only while it is valid: up to `hours` after its observation. After that the calendar returns, even if the feed cannot be reached.
- It holds only while the clock is live, which is the default on opening. A clock moved to another hour or day shows the calendar until **Now** is pressed.
- Pinned views keep the calendar: `?season=`, `?snow=`, `?date=`, `?time=`, screenshots (`?shots=1`), benchmarks and survey mode. `?weather=calendar` turns the live reading off.

The offline tests use synthetic bulletins in DWD's layout, `game/tests/fixtures/synop-snow/`: an explicit zero, snow, a missing, silent and stale station, a correction, wind in knots and radiation groups that look like snow groups.
