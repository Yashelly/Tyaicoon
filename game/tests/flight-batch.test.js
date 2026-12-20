import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { createAircraftLayer, lookupAircraft } from '../src/aircraft.js';
import { mixedBodies } from '../src/flight-batch.js';

const catalogue = {
  QZX: { code: 'QZX', name: 'Fictional A', base: '#ffffff' },
  QZY: { code: 'QZY', name: 'Fictional B', base: '#ffffff' },
  DEFAULT: { code: 'DEFAULT', name: 'Neutral', base: '#ffffff' }
};

test('prepared mixed bodies reuse one mesh and atlas across visibility and level changes', () => {
  let paints = 0;
  const bodies = mixedBodies(3, () => {
    paints++;
    const texture = new T.Texture();
    texture.userData.bytes = 123;
    return texture;
  });
  const a = lookupAircraft('A320', 'QZX', catalogue);
  const b = lookupAircraft('E190', 'QZY', catalogue);
  bodies.prepare([a, b, a]);
  assert.equal(paints, 1);
  const mesh = bodies.mesh, geometry = mesh.geometry, map = mesh.material.map;
  const layer = createAircraftLayer({ capacity: 3, catalogue, bodies });
  const first = layer.createAircraft('A320', 'QZX', 'near');
  const second = layer.createAircraft('E190', 'QZY', 'far');
  layer.setTime(0);
  assert.equal(bodies.stats().drawCalls, 1);
  assert.equal(bodies.stats().paintBytes, 123);
  const nearTriangles = bodies.stats().triangles;
  const version = geometry.index.version;
  layer.setTime(1);
  assert.equal(geometry.index.version, version);
  first.setLevel('far');
  layer.setTime(2);
  assert.ok(bodies.stats().triangles < nearTriangles);
  second.dispose();
  const replacement = layer.createAircraft('E190', 'QZY', 'mid');
  replacement.setPose([1, 2, 3]);
  layer.setTime(3);
  assert.equal(mesh.geometry, geometry);
  assert.equal(mesh.material.map, map);
  assert.equal(paints, 1);
  first.dispose();
  replacement.dispose();
  layer.setTime(4);
  assert.equal(bodies.stats().drawCalls, 0);
  assert.equal(geometry.drawRange.count, 0);
  layer.dispose();
});
