import assert from 'node:assert/strict';
import test from 'node:test';
import {computeTile} from '../src/geometry.js';
import {wrapV1, tileInfo} from '../src/tile-build.js';

// docs/BRIDGES-TUNNELS.md: a generic bridge centerline is a deck profile under its own id (vehicles of the flow and
// of a bound lane ride on it), its ribbon is drawn 0.62 m above that profile like a street, and its ends meet the
// approaches; a road tunnel that meets an open road gets a portal.
const point = (x, y) => [25 + x / 64000, 54 + y / 111132];
const line = (id, coordinates, properties) => ({type: 'Feature', id, geometry: {type: 'LineString', coordinates}, properties});
// A valley 6 m deep between x = -20 and 20 (terrain on a 5 x 5 grid over +-100 m).
const elevations = [];
for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) elevations.push(c === 2 ? -6 : 0);
function scene(features) {
  const bbox = [...point(-100, -100), ...point(100, 100)];
  return wrapV1({version: 1, title: 'Structures fixture', bbox, buildings: {type: 'FeatureCollection', features: []},
    geography: {type: 'FeatureCollection', features}, terrain: {bbox, rows: 5, columns: 5, elevations}, landmarks: []});
}
const road = {kind: 'road', highway: 'primary', surface: 'asphalt', width: 7, lanes: 2, motorDirections: [true, true]};

test('a generic bridge is one deck profile for its ribbon and its vehicles', () => {
  const tile = scene([
    line('osm-way-1-bridge-0', [point(-50, 0), point(50, 0)], {...road, kind: 'bridge', structure: 'centerline', bridge: true}),
    line('osm-way-2-road-0', [point(-90, 0), point(-50, 0)], road),
  ]);
  const info = tileInfo(tile.manifest);
  const decks = computeTile(tile, info, {decksOnly: true});
  const profile = decks.roadDecks.get('osm-way-1-bridge-0');
  assert.ok(profile, 'the centerline is a deck under its own id');
  const [x0, z0] = decks.frame.project(point(-50, 0)), [xm, zm] = decks.frame.project(point(0, 0));
  assert.ok(Math.abs(profile(x0, z0) - decks.elevation(x0, z0)) < 1e-6, 'the deck meets the ground at its end');
  assert.ok(profile(xm, zm) - decks.elevation(xm, zm) > 5, 'the deck spans the valley');
  const full = computeTile(tile, info);
  // Drawn as a street on the profile (asphalt 0.62 m above it), with a shell whose parapet stands 1 m above that.
  const deck = full.decks.find(d => d.id === 'osm-way-1-bridge-0');
  assert.ok(deck, 'the bridge has a deck street');
  const asphalt = deck.street.surfaces.find(s => s.kind === 'asphalt').geometry.attributes.position.array;
  for (let i = 0; i < asphalt.length; i += 3) {
    const lift = asphalt[i + 1] - profile(asphalt[i], asphalt[i + 2]);
    assert.ok(Math.abs(lift - 0.62) < 0.08, `street lift ${lift}`);
  }
  const shell = full.items.find(i => i.material === 'geo:bridge').geometry.attributes.position.array;
  const lifts = [];
  for (let i = 0; i < shell.length; i += 3) lifts.push(shell[i + 1] - profile(shell[i], shell[i + 2]));
  assert.ok(Math.max(...lifts) > 1.5 && Math.min(...lifts) < -0.5, 'parapet above the street and a slab below it');
});

test('a tunnel end gets a portal only where it enters ground or a building', () => {
  const building = (id, ring) => ({type: 'Feature', id, geometry: {type: 'Polygon', coordinates: [ring]}, properties: {height_m: 12}});
  const make = (elev, buildings) => {
    const bbox = [...point(-100, -100), ...point(100, 100)];
    return wrapV1({version: 1, title: 'Portal fixture', bbox, buildings: {type: 'FeatureCollection', features: buildings},
      geography: {type: 'FeatureCollection', features: [
        line('osm-way-3-road-0', [point(-60, 30), point(10, 30)], {...road, tunnel: true, layer: '-1'}),
        line('osm-way-4-road-0', [point(10, 30), point(60, 30)], road),
        line('osm-way-5-path-0', [point(-60, -30), point(10, -30)], {kind: 'path', highway: 'footway', tunnel: true}),
        line('osm-way-6-path-0', [point(10, -30), point(60, -30)], {kind: 'path', highway: 'footway'}),
      ]}, terrain: {bbox, rows: 5, columns: 5, elevations: elev}, landmarks: []});
  };
  const flat = Array(25).fill(0);
  // Ground that rises 8 m westwards of x = 0 (columns 0 and 1 of the 5 x 5 grid over +-100 m).
  const hill = [];
  for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) hill.push(c <= 1 ? 8 : 0);
  const run = tile => computeTile(tile, tileInfo(tile.manifest));
  const flatResult = run(make(flat, []));
  assert.ok(!flatResult.items.some(i => i.material === 'geo:tunnel'), 'flat open ground: nothing to drive into');
  assert.deepEqual(flatResult.portals.map(p => p.kind), ['unresolved']);
  const hillResult = run(make(hill, []));
  assert.deepEqual(hillResult.portals.map(p => p.kind), ['ground']);
  assert.ok(hillResult.items.some(i => i.material === 'geo:tunnel'), 'a mouth in the slope');
  const covered = run(make(flat, [building('building-1', [point(-40, 15), point(5, 15), point(5, 45), point(-40, 45), point(-40, 15)])]));
  assert.deepEqual(covered.portals.map(p => p.kind), ['structure']);
  const mouth = covered.items.find(i => i.material === 'geo:tunnel').geometry.attributes.position.array;
  const [fx] = computeTile(make(flat, []), tileInfo(make(flat, []).manifest), {decksOnly: true}).frame.project(point(5, 30));
  for (let i = 0; i < mouth.length; i += 3) assert.ok(Math.abs(mouth[i] - fx) < 0.6, 'the opening stands at the facade');
  assert.ok(!covered.items.some(i => i.material === 'geo:bridge'), 'no concrete headwall in a facade');
  // A mapped building passage never gets a headwall in rising ground (tunnel_type from the generator).
  const passage = make(hill, []);
  for (const f of passage.geography) if (f.id === 'osm-way-3-road-0') f.properties.tunnel_type = 'building_passage';
  assert.deepEqual(run(passage).portals.map(p => p.kind), ['unresolved']);
});
