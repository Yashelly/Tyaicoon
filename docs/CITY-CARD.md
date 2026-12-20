# Publish a city card for airport journeys

Enable travel in a game site by building the game with `VITE_CITY_TRAVEL=1`. Keep `city.json` and `cities.json` in the same deployed directory as the play page. The game reads these files from its own site. Each build carries a copy of the registry index and can be served without a live registry connection.

## Prepare the deployment

Add a `travel` object to the city's JSON configuration. This example uses a fictional city and airport. Replace the values with your published URL, display names and airport coordinates in WGS84.

```json
{
  "travel": {
    "id": "example-harbor",
    "name": "Example Harbor",
    "play": "https://game.example.org/harbor/",
    "airports": [
      {"icao": "XXAH", "iata": "XAH", "name": "Example Harbor Airport", "lon": -3.2, "lat": 53.1}
    ],
    "preview": "https://game.example.org/harbor/preview.png",
    "credits": "Example Harbor contributors"
  }
}
```

Use a city ID of at most 48 characters made from lowercase letters and digits, with hyphens between words and a letter first. The play URL is the canonical public HTTPS directory URL. Use a lowercase hostname, end the path in `/` and omit credentials, ports, query strings and fragments. Use four uppercase letters for ICAO and three for optional IATA. A city can advertise 1 to 32 airports. Each ICAO must match an airfield with a runway for the in-game A320 in the deployed scene. The exporter requires a width of at least 30 m and an end with at least 1,800 m available after its threshold displacement. When the scene supplies the airfield network origin, the airport coordinates must be within 10 km of a supported threshold. More than one edition of a city can use the same ICAO when each edition has its own city ID and play URL.

Run the normal game build with the opt-in flag, for example `VITE_CITY_TRAVEL=1 npm --prefix game run build` from the engine root. The build inserts the registry marker in the play page. Serve the page at the declared URL with HTTP 200 and `text/html`. Serve both JSON files with `application/json`. Avoid redirects. Allow the game to connect to `https://raw.githubusercontent.com` if you set a content security policy.

Download the registry's generated `index.json` at release time, or use an existing checked copy. The export itself is offline.

```sh
curl --fail --silent --show-error \
  https://raw.githubusercontent.com/shalenchanka/Tyaicoon-cities/published/index.json \
  --output index.json
./city city-card /path/to/city-config.json \
  --scene /path/to/deployed/scene.json \
  --out /path/to/site/dist \
  --index index.json \
  --entry /path/to/registry-fork/cities
```

The exporter writes the site's own `city.json` and a validated, city-ID-sorted snapshot named `cities.json`. A city can deploy before it appears in the registry. The entry under `--entry` is optional and contains only the city card. The card includes the engine checkout's Git `HEAD`. Set `--engine <revision>` if the deployed build was produced by a different checkout or in a source archive. Omit the build flag and the export command for a city without travel.

## Submit the public entry

After publishing and checking the site, open a pull request from your fork to the `main` branch of [Tyaicoon-cities](https://github.com/shalenchanka/Tyaicoon-cities) if you have permission to publish the entry. Commit the `cities/<city-id>.json` entry, and let the registry generate its index. Run these commands from the branch containing your change, using your own fork as `origin`.

```sh
git add cities/example-harbor.json
git commit -m "Register Example Harbor"
git push -u origin HEAD
gh pr create --draft --repo shalenchanka/Tyaicoon-cities --base main --fill
```

Refresh the bundled snapshot when updating a city's release. Check that the ordinary play URL opens the game and that a supported journey can hand off to another city's airport. The destination link carries `?trip=1&fromCity=<id>&fromAirport=<icao>&toAirport=<icao>`.

## What a player sees

Click a runway or stand, or centre the camera over it and use **Fly from**. Choosing an airport opens another builder's site in the same tab after a short departure. Check the displayed host and path. No account, payment or software installation is needed. Escape cancels departure. **Skip flight** navigates immediately. Reduced motion skips the moving camera.

A fictional Tyaicoon Air A320 uses a mapped runway entry where available, rolls down the runway and turns toward the destination. The receiving game approaches from the origin's direction, lands, welcomes the player and returns control. Both legs compress time to about nine seconds each, plus loading and a short welcome. These are synthetic paths based on runway geometry, map bounds and geographic bearings. They do not represent scheduled traffic, observed procedures or real-world runway availability. Other aircraft are hidden during the sequence and resume at the current city time.

The URL carries only a protocol version, origin city ID and two ICAO codes. The receiving game consumes these fields with `history.replaceState`, skipping the opening tour for a recognized arrival. Transit links that use `trip` by itself keep their normal meaning. Reloading or sharing the cleaned address opens the city normally. The handoff is a public view instruction. It cannot grant privileges, transfer an account or supply a redirect target. City identity is independent of airport identity, so future train, bus or ferry gateways can reuse the directory through a versioned extension.

## Availability and trust

The client fetches the published index when listing destinations and checks again on selection. A departure needs both airports listed, a matching host and path, and a successful fetch of an index checked less than 48 hours ago. Offline or expired data can show saved destinations but cannot start a trip. A new city can test using a locally intercepted two-city index before joining. No production override for the directory URL is provided.

The registry checks DNS, HTTPS, domain reputation, HTML and the hosted card during review and twice daily. The browser sends no referrer on the handoff. **The destination still receives a web request**, including network information and the four public travel fields. Its operator can run scripts and change the site after inspection. Read the [safety and removal guide](https://github.com/shalenchanka/Tyaicoon-cities/blob/main/SECURITY.md) before publishing.

Test each direction on two distinct origins. Verify the addresses in the picker, the same livery, a clean arrival URL and a normal reload. Remove the selected entry while the picker is open and verify the trip is blocked. Check Escape, Skip, a phone viewport, reduced motion and a disconnected registry. Keep a city without the build flag in your regression checks.

Run the cross-origin regression locally from the engine root with Chrome installed. It maps two fictional hosts and a registry to local files inside the browser, including a scenario where both sites use the same airport code.

```sh
./city build harbor --tiles
VITE_CITY_TRAVEL=1 npm --prefix game run build
node game/scripts/journey-smoke.mjs
```
