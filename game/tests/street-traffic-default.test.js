import test from 'node:test';
import assert from 'node:assert/strict';
import {PerspectiveCamera, Scene, Fog} from 'three';
import {streetTraffic} from '../src/road-traffic.js';

// The default path since 13 December starts no lane simulation: street traffic is the estimated flow alone. A tick
// must run (d5761fd: a `false` simulation made every tick throw, so no street traffic was drawn at all).
function element() { return {hidden: true, checked: true, value: 'day', textContent: '', dataset: {}, clientHeight: 800, addEventListener() {}}; }
function world(simulation) {
  globalThis.document = {getElementById: () => element(), createElement: () => element()};
  const camera = new PerspectiveCamera(50, 1, 1, 20000); camera.position.set(0, 300, 300); camera.lookAt(0, 0, 0);
  const scene = new Scene(); scene.fog = new Fog(0, 350, 2200);
  const model = {project: ([lon, lat]) => [lon * 64000, -lat * 111132], unproject: (x, z) => [x / 64000, -z / 111132],
    elevation: () => 0, roadDecks: new Map(), streetSpace: {children: []}};
  const roads = [{type: 'Feature', id: 'w1', properties: {kind: 'road', highway: 'primary', lanes: 2},
    geometry: {type: 'LineString', coordinates: [[-0.003, 0], [0.003, 0]]}}];
  const streaming = {onChange() {}, manager: {loaded: () => [{key: 't', result: {trafficRoads: roads}, box: {min: {x: -500, z: -500}, max: {x: 500, z: 500}}}]}};
  const controls = {target: {x: 0, z: 0}, object: camera, domElement: element()};
  const profile = {version: 2, weekly: Array.from({length: 7}, () => Array(24).fill(.8)), behaviour: {}};
  return streetTraffic({profile, date: '2026-12-04', model, streaming, controls, clock: {seconds: () => 13 * 3600, speed: 1}, scene, simulation});
}

for (const [name, simulation] of [['null', null], ['false', false], ['undefined', undefined]])
  test(`street traffic ticks with no lane simulation (${name})`, () => {
    const tick = world(simulation);
    assert.doesNotThrow(() => tick(0));
  });
