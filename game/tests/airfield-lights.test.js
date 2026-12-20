import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  GLOW_M, KIND_ORDER, MAX_PX, MIN_PX, PALETTE, PAPI_KIND, PAPI_RED, PAPI_WHITE, TIERS, VERTEX_SHADER,
  columnIndex, createAirfieldLights, lightArrays, lightBudget, lightLook, mergeLights, papiAspect, papiBeam, papiWhite,
  thinning,
} from '../src/airfield-lights.js';
import {PROFILES} from '../src/device-profile.js';

const COLUMNS = ['id', 'lon', 'lat', 'kind', 'bearing', 'fwd', 'back', 'angle', 'status', 'angleStatus'];
const [NONE, WHITE, YELLOW, RED, GREEN, BLUE] = [0, 1, 2, 3, 4, 5];
const kind = name => KIND_ORDER.indexOf(name);
const row = (id, lon, lat, name, bearing, fwd, back, angle = null) => [id, lon, lat, kind(name), bearing, fwd, back, angle, 2, null];
// A flat world where x = lon and z = -lat (metres), so a bearing of 0 (north) is -z.
const project = ([lon, lat]) => [lon, -lat];
const flat = () => 0;

// The standard setting of the four units of a 3.00 degree path, the unit nearest the runway first.
const ANGLES = [3.5, 3.167, 2.833, 2.5];

test('a PAPI unit is white above its angle and red below, over a transition of 0.05 degrees', () => {
  assert.equal(papiWhite(3.0, 2.5), 1);
  assert.equal(papiWhite(2.4, 2.5), 0);
  assert.equal(papiWhite(2.5, 2.5), 0.5);
  assert.ok(papiWhite(2.51, 2.5) > 0.5 && papiWhite(2.51, 2.5) < 1);
  assert.equal(papiWhite(2.526, 2.5), 1);
  assert.equal(papiWhite(2.474, 2.5), 0);
  assert.ok(papiWhite(2.49, 2.5) > 0 && papiWhite(2.49, 2.5) < 0.5);
});

test('the four units show 2 white and 2 red on the path, 4 white high and 4 red low', () => {
  const pattern = degrees => { const {white, red} = papiAspect(degrees, ANGLES); return `${white}/${red}`; };
  assert.equal(pattern(3.0), '2/2');      // on the glide path
  assert.equal(pattern(3.6), '4/0');      // high
  assert.equal(pattern(2.4), '0/4');      // low
  assert.equal(pattern(2.9), '2/2');      // 2.83 < 2.9 < 3.17: still on the slope band
  assert.equal(pattern(3.1), '2/2');
  assert.equal(pattern(3.3), '3/1');      // slightly high: 3.17 < 3.3 < 3.5
  assert.equal(pattern(2.7), '1/3');      // slightly low: 2.5 < 2.7 < 2.83
  assert.equal(pattern(3.5 + 0.03), '4/0');
  assert.equal(pattern(2.5 - 0.03), '0/4');
});

test('a PAPI unit is seen within 10 degrees of the approach course and fades out at its edge', () => {
  assert.equal(papiBeam(0), 1);
  assert.equal(papiBeam(8.9), 1);
  assert.ok(papiBeam(9.5) > 0 && papiBeam(9.5) < 1);
  assert.equal(papiBeam(10), 0);
  assert.equal(papiBeam(25), 0);
});

// One unit at the origin, its axis the direction of a landing aircraft: flying north, bearing 0, axis (0, -1).
const unit = angle => ({x: 0, y: 1, z: 0, ax: 0, az: -1, fwd: NONE, back: WHITE, kind: PAPI_KIND, angle});
// The camera on the approach: `distance` m south of the unit (behind it, as an aircraft that flies north), `degrees`
// of elevation above the unit.
const onApproach = (distance, degrees, aside = 0) => ({x: aside, y: 1 + distance * Math.tan(degrees * Math.PI / 180), z: distance});

test('lightLook: the camera at a given elevation sees white or red and the unit shows from behind only', () => {
  const white = PAPI_WHITE, red = PAPI_RED;
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
  assert.ok(near(lightLook(unit(2.5), onApproach(3000, 3.0)).rgb, white));
  assert.ok(near(lightLook(unit(3.5), onApproach(3000, 3.0)).rgb, red));
  // the same camera sees all four units of the row: two white, two red
  const seen = ANGLES.map(angle => lightLook(unit(angle), onApproach(3000, 3.0)).rgb[1] > 0.5);
  assert.deepEqual(seen, [false, false, true, true]);
  assert.equal(lightLook(unit(2.5), onApproach(3000, 3.0)).seen, 1);
  // from the far side (the camera is ahead of the unit along its axis) nothing shows
  assert.equal(lightLook(unit(2.5), {x: 0, y: 40, z: -3000}).seen, 0);
  // off the course: inside the beam still seen, outside not (a unit 3 km away, camera 600 m to the side is 11 degrees)
  assert.equal(lightLook(unit(2.5), onApproach(3000, 3.0, 300)).seen, 1);
  assert.equal(lightLook(unit(2.5), onApproach(3000, 3.0, 600)).seen, 0);
});

test('lightLook: a runway light shows each side its own colour, a taxiway light the same colour to both', () => {
  // runway edge light, axis along the runway start to end (north): yellow to the far end's side, white to the start's
  const edge = {x: 0, y: 0.4, z: 0, ax: 0, az: -1, fwd: YELLOW, back: WHITE, kind: kind('rwe'), angle: 0};
  assert.equal(lightLook(edge, {x: 0, y: 50, z: -2000}).code, YELLOW);     // north of it, ahead along the axis
  assert.equal(lightLook(edge, {x: 0, y: 50, z: 2000}).code, WHITE);
  const threshold = {...edge, kind: kind('rwt'), fwd: RED, back: GREEN};
  assert.deepEqual(lightLook(threshold, {x: 0, y: 50, z: 2000}).rgb, PALETTE[GREEN]);   // the approach side
  assert.deepEqual(lightLook(threshold, {x: 0, y: 50, z: -2000}).rgb, PALETTE[RED]);
  const approach = {...edge, kind: kind('als'), fwd: NONE, back: WHITE};
  assert.equal(lightLook(approach, {x: 0, y: 50, z: -500}).seen, 0);
  assert.equal(lightLook(approach, {x: 0, y: 50, z: 500}).seen, 1);
  const taxi = {...edge, kind: kind('txe'), fwd: BLUE, back: BLUE};
  assert.equal(lightLook(taxi, {x: 300, y: 50, z: -300}).code, BLUE);
  assert.equal(lightLook(taxi, {x: -300, y: 50, z: 300}).code, BLUE);
});

test('lightArrays reads a tile of rows into scene-frame arrays', () => {
  const rows = [row('rwe-1', 10, -20, 'rwe', 90, YELLOW, WHITE), row('papi-1', -5, 30, 'papi', 0, NONE, WHITE, 3.167)];
  const a = lightArrays(rows, COLUMNS, project, (x, z) => 100 + x);
  assert.equal(a.count, 2);
  assert.deepEqual([...a.position.subarray(0, 3)].map(v => +v.toFixed(3)), [10, 110.45, 20]);   // z = -lat
  const [ax, az, fwd, back] = a.axis.subarray(0, 4);
  assert.ok(Math.abs(ax - 1) < 1e-6 && Math.abs(az) < 1e-6 && fwd === YELLOW && back === WHITE);   // bearing 90 = east
  assert.deepEqual([...a.axis.subarray(4, 8)].map(v => +v.toFixed(6)), [0, -1, NONE, WHITE]);        // bearing 0 = north = -z
  assert.deepEqual([...a.spec], [kind('rwe'), 0, PAPI_KIND, Math.fround(3.167)]);
  assert.deepEqual(a.ids, ['rwe-1', 'papi-1']);
  assert.throws(() => columnIndex(['id', 'lon']), /no column/);
});

test('thinning keeps the first tiers whole and thins the tier that does not fit', () => {
  assert.deepEqual(thinning([4, 10, 20, 0, 5, 3, 2], 100), [1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(thinning([4, 10, 20, 0, 5, 3, 2], 20), [1, 1, 4, 0, 0, 0, 0]);   // 6 left for 20 lights: every 4th, 5 kept
  assert.deepEqual(thinning([8, 10], 4), [2, 0]);
  assert.deepEqual(thinning([8, 10], 0), [0, 0]);
});

test('mergeLights never writes more than the cap and keeps the important kinds', () => {
  const rows = [];
  for (let i = 0; i < 30; i++) rows.push(row(`tdz-${i}`, i, 0, 'tdz', 0, NONE, WHITE));
  for (let i = 0; i < 30; i++) rows.push(row(`rwe-${i}`, i, 5, 'rwe', 0, WHITE, WHITE));
  for (let i = 0; i < 8; i++) rows.push(row(`papi-${i}`, i, 9, 'papi', 0, NONE, WHITE, 3));
  const tile = lightArrays(rows, COLUMNS, project, flat);
  const cap = 25;
  const into = {position: new Float32Array(3 * cap), axis: new Float32Array(4 * cap), spec: new Float32Array(2 * cap)};
  const n = mergeLights([tile], cap, into);
  assert.ok(n <= cap && n >= cap - 2);
  const kinds = Array.from({length: n}, (_, i) => into.spec[2 * i]);
  assert.equal(kinds.filter(k => k === PAPI_KIND).length, 8);                       // all the PAPI units
  assert.equal(kinds.filter(k => k === kind('tdz')).length, 0);                     // the least important kind goes first
  assert.ok(kinds.filter(k => k === kind('rwe')).length > 0);
  // everything fits: everything is drawn, in tile order
  const big = {position: new Float32Array(3 * 100), axis: new Float32Array(400), spec: new Float32Array(200)};
  assert.equal(mergeLights([tile], 100, big), 68);
  assert.equal(TIERS.flat().length, KIND_ORDER.length);
});

test('the budget comes from the device profile and the URL', () => {
  assert.equal(lightBudget('', PROFILES.high), 12000);
  assert.equal(lightBudget('', PROFILES.low), 4000);
  assert.equal(lightBudget('', PROFILES.minimal), 1500);
  assert.equal(lightBudget('?airfieldLights=0', PROFILES.high), 0);
  assert.equal(lightBudget('?airfieldLights=250', PROFILES.low), 250);
  assert.ok(PROFILES.minimal.airfieldLights < PROFILES.low.airfieldLights && PROFILES.low.airfieldLights < PROFILES.high.airfieldLights);
});

test('the vertex shader is built from the same constants as the function', () => {
  assert.match(VERTEX_SHADER, new RegExp(`const float PAPI = ${PAPI_KIND}\\.;`));
  assert.match(VERTEX_SHADER, /const float TRANSITION = 0\.05;/);
  assert.match(VERTEX_SHADER, /const float BEAM = 10\.;/);
  const glsl = values => values.map(v => (Number.isInteger(v) ? v.toFixed(1) : String(v))).join(', ');
  assert.ok(VERTEX_SHADER.includes(`MIN_PX[${KIND_ORDER.length}] = float[](${glsl(MIN_PX)})`));
  assert.ok(VERTEX_SHADER.includes(`MAX_PX[${KIND_ORDER.length}] = float[](${glsl(MAX_PX)})`));
  assert.ok(VERTEX_SHADER.includes(`PAPI_RED = vec3(${glsl(PAPI_RED)})`));
  assert.ok(VERTEX_SHADER.includes(`PAPI_WHITE = vec3(${glsl(PAPI_WHITE)})`));
  assert.ok(MIN_PX.every(v => v >= 1.5) && MIN_PX[PAPI_KIND] > Math.max(...MIN_PX.slice(0, PAPI_KIND)));
  assert.ok(MAX_PX.every((v, i) => v > MIN_PX[i]) && GLOW_M[PAPI_KIND] > Math.max(...GLOW_M.slice(0, PAPI_KIND)));
  assert.equal(KIND_ORDER.join(), 'rwe,rwc,rwt,tdz,txe,txc,als,papi');
});

function record(key, rows, extra = {}) {
  return {key, entry: {}, render: {airfield_lights: rows}, result: {group: {position: {x: 0, z: 0}}, elevation: () => 0}, ...extra};
}

test('the layer is one Points object that follows the clock and the tiles', () => {
  const scene = new THREE.Scene();
  let renders = 0;
  const layer = createAirfieldLights({scene, manifest: {airfield_lights: {columns: COLUMNS}}, project, render: () => { renders++; },
    profile: PROFILES.low, search: ''});
  assert.equal(scene.children.length, 1);
  const points = layer.object;
  assert.equal(points.isPoints, true);
  assert.equal(points.visible, false);                            // by day, and with no tiles: nothing is drawn
  layer.add(record('1,0', [row('a', 0, 0, 'rwe', 0, WHITE, WHITE), row('b', 5, 0, 'rwe', 0, WHITE, WHITE)]));
  layer.add(record('2,0', [row('c', 10, 0, 'papi', 0, NONE, WHITE, 3)]));
  layer.add({...record('parent', [row('d', 0, 0, 'rwe', 0, 1, 1)]), entry: {parent: true}});   // parents carry no lights
  assert.ok(renders >= 2);
  assert.equal(points.visible, false);
  layer.setNight(0.02);
  assert.equal(points.visible, false);                            // dusk has not begun
  layer.setNight(1);
  assert.equal(points.visible, true);
  const target = new THREE.WebGLRenderTarget(4, 4);
  points.onBeforeRender({getRenderTarget: () => null, getDrawingBufferSize: v => v.set(1920, 1080)});
  assert.equal(points.material.uniforms.viewportHeight.value, 1080);
  assert.deepEqual(layer.stats(), {enabled: true, loaded: 3, tiles: 2, drawn: 3, cap: 4000, drawCalls: 1, night: 1});
  assert.equal(points.geometry.drawRange.count, 3);
  assert.deepEqual([...points.geometry.getAttribute('aSpec').array.subarray(0, 6)], [0, 0, 0, 0, PAPI_KIND, 3]);
  layer.remove(record('1,0', []));
  points.onBeforeRender({getRenderTarget: () => null, getDrawingBufferSize: v => v.set(1920, 1080)});
  assert.equal(layer.stats().drawn, 1);
  layer.setNight(0);
  assert.equal(points.visible, false);                            // off by day
  layer.dispose();
  assert.equal(scene.children.length, 0);
  target.dispose();
});

test('a scene without lights, a budget of 0 and a v1 scene', () => {
  const scene = new THREE.Scene();
  const off = createAirfieldLights({scene, manifest: {}, project});
  off.add(record('1,0', [row('a', 0, 0, 'rwe', 0, 1, 1)]));
  off.setNight(1);
  assert.equal(off.stats().drawCalls, 0);
  assert.equal(scene.children.length, 0);
  const none = createAirfieldLights({scene, manifest: {airfield_lights: {columns: COLUMNS}}, project, search: '?airfieldLights=0'});
  assert.equal(none.object, null);
  const single = createAirfieldLights({scene, manifest: {airfield_lights: {columns: COLUMNS}}, project});
  single.add({key: '0,0', entry: {}, render: {manifest: {airfield_lights: {rows: [row('a', 0, 0, 'rwe', 0, 1, 1)]}}},
    result: {group: {position: {x: 0, z: 0}}, elevation: () => 0}});
  single.setNight(1);
  single.object.onBeforeRender({getRenderTarget: () => null, getDrawingBufferSize: v => v.set(1, 800)});
  assert.equal(single.stats().drawn, 1);
});
